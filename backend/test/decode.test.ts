import './helpers.ts';
import { describe, expect, test } from 'bun:test';
import { parseAddress } from '@doppel/check';
import { decodeTransaction, fromStroops } from '../src/lib/stellar/decode.ts';
import { fixture } from './helpers.ts';

describe('decodeTransaction on recorded mainnet transactions', () => {
  test('D3 real payment: 399.99989 XLM, no memo', () => {
    const d = decodeTransaction(fixture('d3_real'));
    expect(d.ok).toBe(true);
    expect(d.txHash).toBe('09722731acc261c85daf812c548a45bdd910bd8fbc641609d44953c1708ce9ef');
    expect(d.ledger).toBe(66106285);
    expect(d.ts.toISOString()).toBe('2026-12-21T03:13:28.000Z');
    expect(d.memo).toBeNull();
    expect(d.transfers).toEqual([
      {
        id: '09722731acc261c85daf812c548a45bdd910bd8fbc641609d44953c1708ce9ef:0:0',
        kind: 'payment',
        from: 'GDQE7YHNL7L7M664GJXU5VVEIBTYG44O3PHWVZCZJZQ2FDFO4S2XGAFE',
        fromMuxed: null,
        to: 'GCHJ2FMFITRIN247AIGCOEKLFJSX66CWVN3PJ5MJRJOVJI3HP7R3MNUC',
        toMuxed: null,
        amount: '399.9998900',
        asset: 'native',
        memo: null,
        opIndex: 0,
      },
    ]);
  });

  test('D3 dust: 0.001 XLM with the bot\'s literal "undefined" text memo', () => {
    const d = decodeTransaction(fixture('d3_dust'));
    expect(d.memo).toEqual({ type: 'text', value: 'undefined' });
    expect(d.transfers[0]).toMatchObject({
      from: 'GCHJOT7PXE3B2FMVTRDKP5Y2U2FQ4K3ZH22PK5K5XVYNG63TANE4MNUC',
      to: 'GDQE7YHNL7L7M664GJXU5VVEIBTYG44O3PHWVZCZJZQ2FDFO4S2XGAFE',
      amount: '0.0010000',
    });
  });

  test('D4 memo copies: text memo on the deposit, id and text on the dust', () => {
    expect(decodeTransaction(fixture('d4_real')).memo).toEqual({ type: 'text', value: '586987697' });
    expect(decodeTransaction(fixture('d4_dust_id')).memo).toEqual({ type: 'id', value: '586987697' });
    expect(decodeTransaction(fixture('d4_dust_text')).memo).toEqual({ type: 'text', value: '586987697' });
    expect(decodeTransaction(fixture('d4_dust_id')).transfers[0]!.amount).toBe('0.0001000');
  });

  test('census loss #8: victim create_account into the nonexistent lookalike', () => {
    const d = decodeTransaction(fixture('loss8_create'));
    expect(d.transfers).toHaveLength(1);
    expect(d.transfers[0]).toMatchObject({
      kind: 'create_account',
      from: 'GAQF7FF7I6O7KT47XJTINYTXLFKLOH4G7OSVNUXVYHNWV5Y4N5GRLBOP',
      to: 'GBTOV32BBCH3W4TQR3JJ7FMITLT77XB73QMN5UFZXEIVR3CAU4IZX5NT',
      amount: '100.0000000',
      asset: 'native',
      memo: { type: 'text', value: 'T3' },
    });
  });

  test('census loss #8 merge-back: balance from the op result, into funder GBC7NM', () => {
    const d = decodeTransaction(fixture('loss8_merge'));
    expect(d.transfers).toHaveLength(0);
    expect(d.merges).toEqual([
      {
        id: '80f335c1460239a8a86571245a6fe8e761bcc8427b7fb0b27dcb1441db445f7e:0:0',
        account: 'GBTOV32BBCH3W4TQR3JJ7FMITLT77XB73QMN5UFZXEIVR3CAU4IZX5NT',
        into: 'GBC7NMD7UZBEEV2ONYQ73X3J6PBOCE57W574F5GIRFM7XX4L6BVGQQLU',
        intoMuxed: null,
        amount: '99.9999900',
        opIndex: 0,
      },
    ]);
  });

  test('path payment: delivered amount comes from the result, asset is the destination asset', () => {
    const f = fixture('path_payment');
    const d = decodeTransaction(f);
    const t = d.transfers.find((x) => x.kind === 'path_payment')!;
    expect(t).toBeDefined();
    expect(t.from).not.toBe(t.to);
    expect(t.amount).toMatch(/^\d+\.\d{7}$/);
    expect(t.asset).toMatch(/^(native|[A-Za-z0-9]{1,12}:G[A-Z2-7]{55})$/);
  });

  test('fee bump: inner transaction operations are decoded', () => {
    const f = fixture('fee_bump');
    expect(f.feeBump).toBe(true);
    const d = decodeTransaction(f);
    expect(d.feeBump).toBe(true);
    expect(d.ok).toBe(true);
    expect(d.transfers.some((t) => t.kind === 'payment')).toBe(true);
  });

  test('hash memo is lowercase hex', () => {
    const d = decodeTransaction(fixture('memo_hash'));
    expect(d.memo?.type).toBe('hash');
    expect(d.memo?.value).toMatch(/^[0-9a-f]{64}$/);
  });

  test('failed transaction yields no transfers', () => {
    const d = decodeTransaction(fixture('failed'));
    expect(d.ok).toBe(false);
    expect(d.transfers).toEqual([]);
  });

  test('muxed M destination keeps the M and resolves the base G', () => {
    const d = decodeTransaction(fixture('muxed'));
    const t = d.transfers.find((x) => x.toMuxed)!;
    expect(t.toMuxed).toMatch(/^M[A-Z2-7]{68}$/);
    const parsed = parseAddress(t.toMuxed!);
    expect(parsed?.base).toBe(t.to);
  });

  test('SAC transfer events of a Soroban call become transfers with the SAC asset', () => {
    const d = decodeTransaction(fixture('sac_transfer'));
    const sac = d.transfers.filter((t) => t.kind === 'sac_transfer');
    expect(sac.length).toBeGreaterThan(0);
    for (const t of sac) {
      expect(t.id).toMatch(/^[0-9a-f]{64}:\d+:\d+$/);
      expect(parseAddress(t.from)).not.toBeNull();
      expect(parseAddress(t.to)).not.toBeNull();
      expect(t.asset === 'native' || /^[A-Za-z0-9]{1,12}:G[A-Z2-7]{55}$/.test(t.asset)).toBe(true);
    }
    expect(new Set(sac.map((t) => t.id)).size).toBe(sac.length);
  });

  test('classic payments are not double counted from their CAP-67 events', () => {
    const d = decodeTransaction(fixture('d3_real'));
    expect(d.transfers).toHaveLength(1);
  });
});

describe('fromStroops', () => {
  test('formats with 7 decimals', () => {
    expect(fromStroops(0n)).toBe('0.0000000');
    expect(fromStroops(1n)).toBe('0.0000001');
    expect(fromStroops(3999998900n)).toBe('399.9998900');
    expect(fromStroops(-15n)).toBe('-0.0000015');
  });
});
