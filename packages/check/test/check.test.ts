import { describe, expect, test } from 'bun:test';
import vectors from '../vectors.json';
import { checkRecipient, muxAddress, normalizeMemo, memosEqual } from '../src/index.ts';

const pairs = vectors.pairs as { real: string; lookalike: string; expect: 'STRONG' | 'SUFFIX'; source: string }[];

// D3: Mercado Bitcoin wallet paid the real address, the lookalike dusted it 20 s later (txs 09722731..., 070184d4...).
const MB_WALLET = 'GDQE7YHNL7L7M664GJXU5VVEIBTYG44O3PHWVZCZJZQ2FDFO4S2XGAFE';
const D3_REAL = 'GCHJ2FMFITRIN247AIGCOEKLFJSX66CWVN3PJ5MJRJOVJI3HP7R3MNUC';
const D3_FAKE = 'GCHJOT7PXE3B2FMVTRDKP5Y2U2FQ4K3ZH22PK5K5XVYNG63TANE4MNUC';
// D4: deposit to Coinbase with memo 586987697, lookalikes dusted back with the same memo (txs 0a3515f5..., ed9691c5...).
const D4_USER = 'GBLCP2IC7NI3R7TON2GYF36V3QPSDXOOIFKQPUV2TRFB772MPDZHDSE3';
const COINBASE = 'GCVEON7LARMBNCCJCYLXO4FNFENL6R74NWCC2V6YZN5Z6L5W4GUZDMWC';
const D4_FAKE_ID = 'GCVE6TXKOPO5DBDB2XBJNIBUTBZUUOUX4UU7FL6LWEZRJYBTRDKJDMWC';
// Census loss #8: sender paid the real twin, then created the suffix-only lookalike with 100 XLM (tx d5f3788b...).
const LOSS8_SENDER = 'GAQF7FF7I6O7KT47XJTINYTXLFKLOH4G7OSVNUXVYHNWV5Y4N5GRLBOP';
const LOSS8_REAL = 'GBCUHRFJRYFVM3PB5OLPWKRUPYY7LMW3X7GDNVWA3RCGOMGXLHBPX5NT';
const LOSS8_FAKE = 'GBTOV32BBCH3W4TQR3JJ7FMITLT77XB73QMN5UFZXEIVR3CAU4IZX5NT';
const FUNDER_GBC7NM = 'GBC7NMD7UZBEEV2ONYQ73X3J6PBOCE57W574F5GIRFM7XX4L6BVGQQLU';

const codes = (r: ReturnType<typeof checkRecipient>) => r.reasons.map((x) => x.code);

describe('checkRecipient verdict table (build spec section 1, off-chain)', () => {
  test('STRONG lookalike of a past counterparty: BLOCK (D3)', () => {
    const r = checkRecipient({ sender: MB_WALLET, destination: D3_FAKE }, { history: [D3_REAL] });
    expect(r.verdict).toBe('BLOCK');
    expect(codes(r)).toContain('LOOKALIKE');
    expect(r.match).toMatchObject({ address: D3_REAL, tier: 'STRONG', pre: 4, suf: 4 });
  });

  test('SUFFIX alone: WARN', () => {
    const r = checkRecipient({ sender: LOSS8_SENDER, destination: LOSS8_FAKE }, { history: [LOSS8_REAL] });
    expect(r.verdict).toBe('WARN');
    expect(codes(r)).toEqual(['SUFFIX_LOOKALIKE']);
  });

  test('SUFFIX + destination does not exist: BLOCK', () => {
    const r = checkRecipient(
      { sender: LOSS8_SENDER, destination: LOSS8_FAKE },
      { history: [LOSS8_REAL], destinationExists: false }
    );
    expect(r.verdict).toBe('BLOCK');
    expect(codes(r)).toEqual(['SUFFIX_LOOKALIKE', 'DESTINATION_MISSING']);
  });

  test('SUFFIX + destination dusted the sender: BLOCK', () => {
    const r = checkRecipient(
      { sender: LOSS8_SENDER, destination: LOSS8_FAKE },
      { history: [LOSS8_REAL], dustedSender: true, destinationExists: true }
    );
    expect(r.verdict).toBe('BLOCK');
    expect(codes(r)).toContain('DUSTED_SENDER');
  });

  test('SUFFIX + destination in feed: BLOCK', () => {
    const r = checkRecipient({ sender: LOSS8_SENDER, destination: LOSS8_FAKE }, { history: [LOSS8_REAL], listed: true });
    expect(r.verdict).toBe('BLOCK');
    expect(codes(r)).toEqual(['KNOWN_POISONER', 'SUFFIX_LOOKALIKE']);
  });

  test('listed poisoner with no history: BLOCK', () => {
    const r = checkRecipient({ sender: LOSS8_SENDER, destination: LOSS8_FAKE }, { history: [], listed: true });
    expect(r.verdict).toBe('BLOCK');
    expect(r.match).toBeNull();
  });

  test('detected but unconfirmed: WARN, never BLOCK on its own', () => {
    const r = checkRecipient({ sender: MB_WALLET, destination: FUNDER_GBC7NM }, { history: [], detected: true });
    expect(r.verdict).toBe('WARN');
    expect(codes(r)).toEqual(['DETECTED_UNCONFIRMED']);
    const both = checkRecipient({ sender: MB_WALLET, destination: FUNDER_GBC7NM }, { history: [], listed: true, detected: true });
    expect(codes(both)).toEqual(['KNOWN_POISONER']);
  });

  test('Stellar Expert malicious tag: BLOCK; harmless tags: GO', () => {
    const bad = checkRecipient({ sender: MB_WALLET, destination: FUNDER_GBC7NM }, { history: [], directoryTags: ['malicious', 'unsafe'] });
    expect(bad.verdict).toBe('BLOCK');
    expect(codes(bad)).toEqual(['DIRECTORY_FLAG']);
    const ok = checkRecipient({ sender: MB_WALLET, destination: COINBASE }, { history: [], directoryTags: ['exchange'] });
    expect(ok.verdict).toBe('GO');
  });

  test('memo copy from a lookalike: WARN, and the exact memo is called out (D4)', () => {
    const r = checkRecipient(
      { sender: D4_USER, destination: COINBASE, memo: { type: 'text', value: '586987697' } },
      { history: [COINBASE], copiedMemos: [{ type: 'id', value: '586987697' }] }
    );
    expect(r.verdict).toBe('WARN');
    expect(codes(r)).toEqual(['KNOWN_COUNTERPARTY', 'MEMO_COPY']);
    expect(r.reasons[1]!.message).toContain('exact memo');
  });

  test('D4 lookalike that copied the memo and dusted the sender: BLOCK', () => {
    const r = checkRecipient(
      { sender: D4_USER, destination: D4_FAKE_ID, memo: '586987697' },
      { history: [COINBASE], dustedSender: true, copiedMemos: ['586987697'] }
    );
    expect(r.verdict).toBe('BLOCK');
    expect(codes(r)).toEqual(['LOOKALIKE', 'DUSTED_SENDER', 'MEMO_COPY']);
  });

  test('a past payment to a listed poisoner does not make it a known counterparty (census loss #8)', () => {
    const r = checkRecipient(
      { sender: LOSS8_SENDER, destination: LOSS8_FAKE },
      { history: [LOSS8_REAL, LOSS8_FAKE], listed: true, dustedSender: true }
    );
    expect(r.verdict).toBe('BLOCK');
    expect(codes(r)).not.toContain('KNOWN_COUNTERPARTY');
    expect(r.match?.address).toBe(LOSS8_REAL);
  });

  test('a past payment to a merely detected poisoner does not make it known either', () => {
    const r = checkRecipient(
      { sender: LOSS8_SENDER, destination: LOSS8_FAKE },
      { history: [LOSS8_REAL, LOSS8_FAKE], detected: true, dustedSender: true }
    );
    expect(r.verdict).toBe('BLOCK');
    expect(codes(r)).toEqual(['DETECTED_UNCONFIRMED', 'SUFFIX_LOOKALIKE', 'DUSTED_SENDER']);
  });

  test('known counterparty: GO', () => {
    const r = checkRecipient({ sender: MB_WALLET, destination: D3_REAL }, { history: [D3_REAL, COINBASE] });
    expect(r.verdict).toBe('GO');
    expect(codes(r)).toEqual(['KNOWN_COUNTERPARTY']);
  });

  test('unrelated new recipient: GO with no reasons', () => {
    const r = checkRecipient({ sender: MB_WALLET, destination: COINBASE }, { history: [D3_REAL] });
    expect(r).toEqual({ verdict: 'GO', reasons: [], match: null });
  });

  test('paying yourself: GO', () => {
    expect(checkRecipient({ sender: MB_WALLET, destination: MB_WALLET }, { history: [] }).verdict).toBe('GO');
  });

  test('invalid addresses: BLOCK', () => {
    expect(checkRecipient({ sender: MB_WALLET, destination: 'GABC' }, { history: [] }).reasons[0]!.code).toBe('INVALID_ADDRESS');
    expect(checkRecipient({ sender: 'nope', destination: COINBASE }, { history: [] }).verdict).toBe('BLOCK');
  });

  test('invalid history entries are ignored', () => {
    const r = checkRecipient({ sender: MB_WALLET, destination: D3_FAKE }, { history: ['junk', D3_REAL.toLowerCase()] });
    expect(r.verdict).toBe('GO');
  });
});

describe('muxed destinations', () => {
  test('M of a known base is a known counterparty', () => {
    const m = muxAddress(COINBASE, 586987697n);
    const r = checkRecipient({ sender: D4_USER, destination: m }, { history: [COINBASE] });
    expect(r.verdict).toBe('GO');
  });

  test('M whose base is a STRONG lookalike of a past G counterparty: BLOCK with MUXED_LOOKALIKE', () => {
    const m = muxAddress(D3_FAKE, 1n);
    const r = checkRecipient({ sender: MB_WALLET, destination: m }, { history: [D3_REAL] });
    expect(r.verdict).toBe('BLOCK');
    expect(codes(r)).toEqual(['LOOKALIKE', 'MUXED_LOOKALIKE']);
  });

  test('history of M deposits also protects the base G', () => {
    const r = checkRecipient({ sender: MB_WALLET, destination: D3_FAKE }, { history: [muxAddress(D3_REAL, 99n)] });
    expect(r.verdict).toBe('BLOCK');
  });
});

describe('every vector pair through checkRecipient', () => {
  test('STRONG pairs BLOCK, SUFFIX pairs WARN alone and BLOCK when the lookalike does not exist', () => {
    for (const p of pairs) {
      const alone = checkRecipient({ sender: MB_WALLET, destination: p.lookalike }, { history: [p.real] });
      expect(alone.verdict).toBe(p.expect === 'STRONG' ? 'BLOCK' : 'WARN');
      const missing = checkRecipient(
        { sender: MB_WALLET, destination: p.lookalike },
        { history: [p.real], destinationExists: false }
      );
      expect(missing.verdict).toBe('BLOCK');
      // The real address stays GO for the same sender.
      expect(checkRecipient({ sender: MB_WALLET, destination: p.real }, { history: [p.real] }).verdict).toBe('GO');
    }
  });
});

describe('normalizeMemo', () => {
  test('numeric text and id compare equal (D4 copy)', () => {
    expect(memosEqual({ type: 'text', value: '586987697' }, { type: 'id', value: '586987697' })).toBe(true);
    expect(normalizeMemo({ type: 'text', value: ' 0586987697 ' })).toBe('586987697');
    expect(normalizeMemo('586987697')).toBe('586987697');
  });

  test('non-numeric text stays case-sensitive', () => {
    expect(normalizeMemo({ type: 'text', value: 'First Half' })).toBe('First Half');
    expect(memosEqual('T3', 't3')).toBe(false);
  });

  test('hash memos accept hex or base64 and keep their type', () => {
    const hex = 'ab'.repeat(32);
    const b64 = Buffer.from(hex, 'hex').toString('base64');
    expect(normalizeMemo({ type: 'hash', value: hex.toUpperCase() })).toBe(`hash:${hex}`);
    expect(normalizeMemo({ type: 'hash', value: b64 })).toBe(`hash:${hex}`);
    expect(memosEqual({ type: 'hash', value: hex }, { type: 'return', value: hex })).toBe(false);
    expect(normalizeMemo({ type: 'hash', value: 'zz' })).toBeNull();
  });

  test('empty, none, and out-of-range values are null', () => {
    expect(normalizeMemo(undefined)).toBeNull();
    expect(normalizeMemo({ type: 'none' })).toBeNull();
    expect(normalizeMemo({ type: 'text', value: '   ' })).toBeNull();
    expect(normalizeMemo({ type: 'id', value: '18446744073709551616' })).toBeNull();
    expect(normalizeMemo({ type: 'id', value: '18446744073709551615' })).toBe('18446744073709551615');
    expect(memosEqual(undefined, undefined)).toBe(false);
  });

  test('an over-u64 numeric text stays text', () => {
    expect(normalizeMemo({ type: 'text', value: '99999999999999999999' })).toBe('99999999999999999999');
  });
});
