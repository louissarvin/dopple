import { describe, expect, test } from 'bun:test';
import { type LakeConfigT, hexPrefix, objectKey } from '../src/datalake.ts';
import { fromStroops, parseToid, toStroops, fromCensus } from '../src/claims.ts';

const PUBNET: LakeConfigT = {
  networkPassphrase: 'Public Global Stellar Network ; September 2015',
  version: '1.0',
  compression: 'zstd',
  ledgersPerBatch: 1,
  batchesPerPartition: 64000,
};

describe('object key', () => {
  test('matches the data-lake-format page example for ledger 50,000,000', () => {
    expect(hexPrefix(50_000_000)).toBe('FD050F7F');
    expect(objectKey(50_000_000, PUBNET)).toBe('FD054DFF--49984000-50047999/FD050F7F--50000000.xdr.zst');
  });

  test('single-ledger batch without partitions, as in the page example FFFFFFFD--2', () => {
    expect(objectKey(2, { ...PUBNET, batchesPerPartition: 1 })).toBe('FFFFFFFD--2.xdr.zst');
  });

  test('multi-ledger batches name the first and last ledger', () => {
    expect(objectKey(100, { ...PUBNET, ledgersPerBatch: 64, batchesPerPartition: 1 })).toBe('FFFFFFBF--64-127.xdr.zst');
    expect(objectKey(100, { ...PUBNET, ledgersPerBatch: 64, batchesPerPartition: 10 })).toBe('FFFFFFFF--0-639/FFFFFFBF--64-127.xdr.zst');
  });

  test('partition boundaries', () => {
    expect(objectKey(63_871_999, PUBNET)).toBe('FC325DFF--63808000-63871999/FC316400--63871999.xdr.zst');
    expect(objectKey(63_872_000, PUBNET)).toBe('FC3163FF--63872000-63935999/FC3163FF--63872000.xdr.zst');
  });

  test('keys fetched from the live bucket for two measured losses', () => {
    expect(objectKey(61_246_552, PUBNET)).toBe('FC5A67FF--61184000-61247999/FC5973A7--61246552.xdr.zst');
    expect(objectKey(63_864_266, PUBNET)).toBe('FC325DFF--63808000-63871999/FC318235--63864266.xdr.zst');
  });

  test('rejects impossible ledgers', () => {
    expect(() => objectKey(1.5, PUBNET)).toThrow(RangeError);
    expect(() => objectKey(-1, PUBNET)).toThrow(RangeError);
    expect(() => objectKey(2 ** 32, PUBNET)).toThrow(RangeError);
  });
});

describe('claims helpers', () => {
  test('stroop conversion is exact', () => {
    expect(toStroops('3313.9878043')).toBe(33_139_878_043n);
    expect(toStroops('5')).toBe(50_000_000n);
    expect(toStroops('0.1')).toBe(1_000_000n);
    expect(fromStroops(93_102_820_190n)).toBe('9310.2820190');
  });

  test('TOID decodes ledger, apply order and 0-based op index', () => {
    // r05-1: Horizon op id; the ledger file shows apply order 7.
    expect(parseToid('274294835068825601')).toEqual({ ledger: 63_864_243, txOrder: 7, opIndex: 0 });
  });

  test('census results.json becomes one claim per loss op', () => {
    const census = {
      generatedAt: '2026-12-24T00:00:00Z',
      complete: true,
      losses: [
        {
          label: 'CONFIRMED-like',
          sender: 'GABBUVF4KUAHIV52BG2JMRE3C6QFICMU37XPUOFK5FM5EQKL4OYIQBAT',
          lookalike: 'GD47CJZDMIYL5UATZCFFZUZE5YRBWBZW7N5TZKMGT4EH4HXDQQMFTJGY',
          ops: [
            { tx: '6e0fe42e1e8b7f1ce59a6013f6965537c2fcdfe77319314bc6eed4bcadf7b712', op: '263051937833148417', at: '2026-02-15T17:02:23Z', type: 'create_account', amount: '400.0000000' },
            { tx: '220c268462fdc0d89200e9e57a80935fd4be1f673f3ff5970bbff76e62a35af0', op: '263052217005793281', at: '2026-02-15T17:08:40Z', type: 'payment', amount: '400.0000000' },
          ],
        },
      ],
    };
    const set = fromCensus(census, 'results.json');
    expect(set.kind).toBe('census');
    expect(set.claims.map((c) => [c.id, c.ledger, c.opIndex])).toEqual([
      ['census-1.1', 61_246_552, 0],
      ['census-1.2', 61_246_617, 0],
    ]);
  });

  test('census input with a bad address is rejected, not skipped', () => {
    expect(() => fromCensus({ generatedAt: 'x', complete: false, losses: [{ label: 'X', sender: 'GNOPE', lookalike: 'GNOPE', ops: [] }] }, 'r.json')).toThrow();
  });
});
