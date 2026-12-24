import { describe, expect, test } from 'bun:test';
import { Keypair, MuxedAccount, Account, StrKey } from '@stellar/stellar-sdk';
import vectors from '../vectors.json';
import { compareAddresses, bestMatch, sharedPrefix, sharedSuffix, parseAddress, muxAddress, isValidAddress } from '../src/index.ts';

interface Pair {
  real: string;
  lookalike: string;
  pre: number;
  suf: number;
  expect: 'STRONG' | 'SUFFIX';
  source: string;
}
const pairs = vectors.pairs as Pair[];

// Real mainnet addresses from the census and the D3/D4 evidence (01_BUILD_SPEC, 14_DOPPEL_FINAL_SPEC).
const MB_WALLET = 'GDQE7YHNL7L7M664GJXU5VVEIBTYG44O3PHWVZCZJZQ2FDFO4S2XGAFE';
const D3_REAL = 'GCHJ2FMFITRIN247AIGCOEKLFJSX66CWVN3PJ5MJRJOVJI3HP7R3MNUC';
const D3_FAKE = 'GCHJOT7PXE3B2FMVTRDKP5Y2U2FQ4K3ZH22PK5K5XVYNG63TANE4MNUC';
const COINBASE = 'GCVEON7LARMBNCCJCYLXO4FNFENL6R74NWCC2V6YZN5Z6L5W4GUZDMWC';
const D4_FAKE_ID = 'GCVE6TXKOPO5DBDB2XBJNIBUTBZUUOUX4UU7FL6LWEZRJYBTRDKJDMWC';
const D4_FAKE_TEXT = 'GCVECKVW7LDICTWYKV544ARHWKPU7WALZYLZUFWAUXV46KE55GQGDMWC';
const FUNDER_GDNHPX = 'GDNHPXSFIZQMJJFBAFWUWG3442AHGI3WEWUYRYXIGMJRHDUQOPHTKLDC';
const FUNDER_GBC7NM = 'GBC7NMD7UZBEEV2ONYQ73X3J6PBOCE57W574F5GIRFM7XX4L6BVGQQLU';

describe('vectors.json (59 live mainnet pairs)', () => {
  test('file has the expected shape and size', () => {
    expect(vectors.version).toBe(1);
    expect(pairs.length).toBe(59);
  });

  for (const [i, p] of pairs.entries()) {
    test(`#${i} ${p.expect} ${p.pre}+${p.suf} ${p.source.slice(0, 40)}`, () => {
      expect(sharedPrefix(p.real, p.lookalike)).toBe(p.pre);
      expect(sharedSuffix(p.real, p.lookalike)).toBe(p.suf);
      const m = compareAddresses(p.lookalike, p.real);
      expect(m).not.toBeNull();
      expect(m!.tier).toBe(p.expect);
      expect(m!.pre).toBe(p.pre);
      expect(m!.suf).toBe(p.suf);
      expect(m!.muxed).toBe(false);
      // The relation is symmetric.
      expect(compareAddresses(p.real, p.lookalike)?.tier).toBe(p.expect);
      expect(isValidAddress(p.real) && isValidAddress(p.lookalike)).toBe(true);
    });
  }

  test('every census loss pair is caught (all SUFFIX tier)', () => {
    const losses = pairs.filter((p) => p.source.startsWith('census-loss'));
    expect(losses.length).toBe(5);
    for (const p of losses) expect(compareAddresses(p.lookalike, p.real)?.tier).toBe('SUFFIX');
  });

  test('no cross-pair matches between unrelated real and lookalike addresses', () => {
    let matches = 0;
    for (const a of pairs) {
      for (const b of pairs) {
        if (a.real === b.real) continue;
        const m = compareAddresses(b.lookalike, a.real);
        if (m) {
          // Only a genuine shared suffix may produce a match.
          expect(sharedSuffix(b.lookalike, a.real)).toBeGreaterThanOrEqual(4);
          matches++;
        }
      }
    }
    expect(matches).toBe(0);
  });
});

describe('compareAddresses negatives', () => {
  test('equal addresses never match', () => {
    for (const p of pairs) expect(compareAddresses(p.real, p.real)).toBeNull();
  });

  test('unrelated mainnet addresses do not match', () => {
    expect(compareAddresses(FUNDER_GDNHPX, FUNDER_GBC7NM)).toBeNull();
    expect(compareAddresses(MB_WALLET, D3_REAL)).toBeNull();
    expect(compareAddresses(COINBASE, D3_FAKE)).toBeNull();
  });

  test('3 trailing chars are not enough, whatever the prefix', () => {
    const a = 'GCHJ2FMFITRIN247AIGCOEKLFJSX66CWVN3PJ5MJRJOVJI3HP7R3MNUC';
    // Same first 4 and last 3, built by flipping the 4th-from-last char; validity is irrelevant to the string rule.
    const b = `${a.slice(0, 52)}X${a.slice(53)}`;
    expect(sharedSuffix(a, b)).toBe(3);
    expect(compareAddresses(b, a)).toBeNull();
  });

  test('different kinds never match even with identical tails', () => {
    const g = D3_REAL;
    const c = `C${g.slice(1)}`;
    expect(compareAddresses(c, g)).toBeNull();
  });

  test('different lengths never match', () => {
    expect(compareAddresses(D3_REAL.slice(1), D3_REAL.slice(0, -1))).toBeNull();
    expect(compareAddresses(`${D3_REAL}A`, D3_REAL)).toBeNull();
  });

  test('D3 and D4 evidence pairs are STRONG', () => {
    expect(compareAddresses(D3_FAKE, D3_REAL)).toMatchObject({ tier: 'STRONG', pre: 4, suf: 4 });
    expect(compareAddresses(D4_FAKE_ID, COINBASE)?.tier).toBe('STRONG');
    expect(compareAddresses(D4_FAKE_TEXT, COINBASE)?.tier).toBe('STRONG');
  });
});

describe('bestMatch', () => {
  test('prefers STRONG over a longer SUFFIX-only match', () => {
    const real = pairs.find((p) => p.expect === 'STRONG')!;
    const m = bestMatch(real.lookalike, [FUNDER_GDNHPX, real.real, COINBASE]);
    expect(m?.address).toBe(real.real);
    expect(m?.tier).toBe('STRONG');
  });

  test('returns null when nothing matches', () => {
    expect(bestMatch(D3_FAKE, [COINBASE, FUNDER_GBC7NM])).toBeNull();
    expect(bestMatch(D3_FAKE, [])).toBeNull();
  });
});

describe('strkey codec agrees with @stellar/stellar-sdk 17.5', () => {
  test('random G, M and C round trips', () => {
    for (let i = 0; i < 50; i++) {
      const g = Keypair.random().publicKey();
      expect(parseAddress(g)).toEqual({ kind: 'G', address: g, base: g, muxedId: null });

      // Keep the id within u64; 2^52 * 4099 can exceed it.
      const id = (BigInt(Math.floor(Math.random() * 2 ** 52)) * 4099n) & ((1n << 64n) - 1n);
      const sdkM = new MuxedAccount(new Account(g, '0'), id.toString()).accountId();
      expect(muxAddress(g, id)).toBe(sdkM);
      expect(parseAddress(sdkM)).toEqual({ kind: 'M', address: sdkM, base: g, muxedId: id.toString() });

      const c = StrKey.encodeContract(Keypair.random().rawPublicKey());
      expect(parseAddress(c)?.kind).toBe('C');
    }
  });

  test('W (muxed contract) decodes to its C base and id', () => {
    const c = StrKey.encodeContract(Keypair.random().rawPublicKey());
    const w = muxAddress(c, 42n);
    expect(w[0]).toBe('W');
    expect(w.length).toBe(69);
    expect(StrKey.isValidMuxedContract(w)).toBe(true);
    expect(parseAddress(w)).toEqual({ kind: 'W', address: w, base: c, muxedId: '42' });
  });

  test('u64 max id and id 0', () => {
    const g = MB_WALLET;
    const max = ((1n << 64n) - 1n).toString();
    expect(parseAddress(muxAddress(g, max))?.muxedId).toBe(max);
    expect(parseAddress(muxAddress(g, 0n))?.muxedId).toBe('0');
    expect(() => muxAddress(g, 1n << 64n)).toThrow();
    expect(() => muxAddress(g, '-1')).toThrow();
  });

  test('rejects bad checksum, case, length, seeds and non-canonical padding', () => {
    const g = MB_WALLET;
    const flipped = `${g.slice(0, 10)}${g[10] === 'A' ? 'B' : 'A'}${g.slice(11)}`;
    expect(parseAddress(flipped)).toBeNull();
    expect(parseAddress(g.toLowerCase())).toBeNull();
    expect(parseAddress(g.slice(0, 55))).toBeNull();
    expect(parseAddress(Keypair.random().secret())).toBeNull();
    expect(parseAddress('')).toBeNull();
    expect(parseAddress(null)).toBeNull();
    expect(parseAddress(42)).toBeNull();
    // A 69-char M ends with one padding bit; setting it must be rejected even if the CRC bytes match.
    const m = muxAddress(g, 7n);
    const last = m.at(-1)!;
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    const padded = m.slice(0, -1) + alphabet[alphabet.indexOf(last) | 1];
    if (padded !== m) expect(parseAddress(padded)).toBeNull();
  });
});

describe('muxed lookalikes', () => {
  // G addresses with equal last 4 chars share the checksum, and CRC16 is linear, so their M strkeys
  // for the same id also share the tail. Every G lookalike is an M lookalike for free.
  test('the M of a lookalike imitates the M of the real address for any id', () => {
    for (const p of pairs) {
      const id = 1910405731n;
      const m = compareAddresses(muxAddress(p.lookalike, id), muxAddress(p.real, id));
      expect(m).not.toBeNull();
      expect(m!.muxed).toBe(true);
      expect(m!.tier).toBe(p.expect);
    }
  });

  test('two muxed ids of the same base are the same account, never a lookalike', () => {
    const strong = pairs.find((p) => p.expect === 'STRONG')!;
    // Ids 1910405731 and 220123 give the same last 4 chars on this base (found by search).
    const a = muxAddress(strong.real, 1910405731n);
    const b = muxAddress(strong.real, 220123n);
    expect(a.slice(-4)).toBe(b.slice(-4));
    expect(compareAddresses(b, a)).toBeNull();
  });
});
