import { describe, expect, test } from 'bun:test';
import { xdr } from '@stellar/stellar-sdk';
import { contractErrors, contractEventsFromMeta, diagnosticsFromMeta, errorCodeFrom, footprintMisses, statusFromResult } from '../src/diagnostics.ts';
import f3902 from './fixtures/failed-tx-3902.json';
import f3907 from './fixtures/failed-tx-3907.json';
import f3913 from './fixtures/failed-tx-3913.json';
import proposed from './fixtures/upgrade-proposed.json';

// Recorded from testnet demo run 1 (bun src/fixture.ts): demo policy and wallet A of that run.
const POLICY = 'CBUTFCU6A7VE22JDZBXXVR4F7ZR2T3X7HSCCVIOJQ2ASACO46FZ2UPVF';
const WALLET_A = 'CCIU4WGT2GAHH3KI72L46RR3WSVUTMCXBFIQ665TY7JDZFIDFEEQKUMJ';

describe('diagnostic error extraction on recorded failed testnet txs', () => {
  test('#3902: the policy raises first, then the wallet propagates it', () => {
    const errs = contractErrors(f3902.diagnosticEventsXdr);
    expect(errs[0]).toEqual({ contract: POLICY, code: 3902, message: 'failing with contract error' });
    expect(errs.filter((e) => e.contract === WALLET_A).map((e) => e.code)).toContain(3902);
    expect(errorCodeFrom(f3902.diagnosticEventsXdr, POLICY)).toBe(3902);
  });

  test('#3907 suffix lookalike', () => {
    expect(errorCodeFrom(f3907.diagnosticEventsXdr, POLICY)).toBe(3907);
  });

  test('no code for a contract that raised nothing', () => {
    expect(errorCodeFrom(f3902.diagnosticEventsXdr, 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC')).toBeUndefined();
    expect(contractErrors([])).toEqual([]);
    expect(contractErrors(undefined)).toEqual([]);
  });

  test('the result XDR only says FAILED; the fee is what was charged', () => {
    const r = statusFromResult(f3902.resultXdr);
    expect(r.status).toBe('FAILED');
    expect(r.feeCharged).toBeGreaterThan(0n);
    const res = xdr.TransactionResult.fromXdr(f3902.resultXdr, 'base64');
    expect(JSON.stringify(res.toJSON())).toContain('trapped');
  });

  test('the hand-built footprint covered every key', () => {
    expect(footprintMisses(f3902.diagnosticEventsXdr)).toEqual([]);
    expect(footprintMisses(f3907.diagnosticEventsXdr)).toEqual([]);
  });

  test('meta v4 holds the same diagnostics (stellar.expert fallback path)', () => {
    const fromMeta = diagnosticsFromMeta(f3902.resultMetaXdr);
    expect(fromMeta.length).toBe(f3902.diagnosticEventsXdr.length);
    expect(errorCodeFrom(fromMeta, POLICY)).toBe(3902);
  });
});

// Recorded from testnet demo run 2 (audited contracts): policy with upgrade_delay 10.
const POLICY2 = 'CALVUMY24OPAQ4Z52ZAOYO3HH2SSM2JP6SYZUBJYKDEKOMNZHQPHLQWW';

describe('run 2 fixtures (audited contracts)', () => {
  test('#3913 strict mode refusal from the policy, no footprint miss', () => {
    expect(statusFromResult(f3913.resultXdr).status).toBe('FAILED');
    expect(errorCodeFrom(f3913.diagnosticEventsXdr, POLICY2)).toBe(3913);
    expect(footprintMisses(f3913.diagnosticEventsXdr)).toEqual([]);
  });

  test('upgrade_proposed event carries the wasm hash and eta = ledger + delay', () => {
    const evs = contractEventsFromMeta(proposed.resultMetaXdr);
    const ev = evs.find((e) => e.name === 'upgrade_proposed');
    expect(ev?.contract).toBe(POLICY2);
    expect(ev?.data).toEqual({ eta: proposed.ledger + 10, wasm_hash: 'f040dcc4422945f0047de207d74e235a006e763ba3072eeba7f4c5ea6a38930e' });
    expect(ev?.topics).toEqual(['upgrade_proposed']);
  });

  test('no contract events in a failed tx', () => {
    expect(contractEventsFromMeta(f3913.resultMetaXdr)).toEqual([]);
  });
});
