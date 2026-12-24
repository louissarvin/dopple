import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { Networks, TransactionBuilder } from '@stellar/stellar-sdk';
import { Claim, type ClaimT } from '../src/claims.ts';
import { DataLake, PUBNET_BASE, decompress, objectKey, sha256Hex } from '../src/datalake.ts';
import { decodeBatch, envelopeHash, openLedger } from '../src/ledger.ts';
import { transferEvents, verifyClaim } from '../src/transfer.ts';

// Real pubnet ledger 61,246,552 from the data lake: loss r05-4a (400 XLM create_account).
const FIXTURE = new URL('./fixtures/FC5973A7--61246552.xdr.zst', import.meta.url).pathname;
const FIXTURE_SHA = '162c5a9a126694ed9eba9441ecae77237307a15a6c98b8af7d4ddc26ae97ffdd';
const SEQ = 61_246_552;
const PASS = Networks.PUBLIC;
const bytes = new Uint8Array(readFileSync(FIXTURE));
const fresh = () => decodeBatch(decompress(bytes));

const CLAIM: ClaimT = Claim.parse({
  id: 'r05-4a',
  tx: '6e0fe42e1e8b7f1ce59a6013f6965537c2fcdfe77319314bc6eed4bcadf7b712',
  ledger: SEQ,
  from: 'GABBUVF4KUAHIV52BG2JMRE3C6QFICMU37XPUOFK5FM5EQKL4OYIQBAT',
  to: 'GD47CJZDMIYL5UATZCFFZUZE5YRBWBZW7N5TZKMGT4EH4HXDQQMFTJGY',
  amount: '400.0000000',
  opIndex: 0,
  opId: '263051937833148417',
  at: '2026-02-15T17:02:23Z',
});

describe('fixture ledger decode', () => {
  const view = openLedger(fresh(), SEQ, PASS);

  test('fixture bytes are the object the verifier downloaded', () => {
    expect(sha256Hex(bytes)).toBe(FIXTURE_SHA);
  });

  test('one ledger per batch, header and commitments check out', () => {
    const b = fresh();
    expect([b.startSequence, b.endSequence, b.ledgerCloseMetas.length]).toEqual([SEQ, SEQ, 1]);
    expect(view.closeTime.toISOString()).toBe('2026-02-15T17:02:23.000Z');
    expect(view.integrity).toEqual({ headerHash: true, txSetHash: true, resultSetHash: true });
    expect(view.envelopes.size).toBe(view.results.length);
  });

  test('envelope hash matches the SDK for every tx and every result pair', () => {
    for (const [h, env] of view.envelopes) {
      expect(Buffer.from(TransactionBuilder.fromXDR(env.toXDR('base64'), PASS).hash()).toString('hex')).toBe(h);
    }
    const resultHashes = new Set(view.results.map((r) => Buffer.from(r.result.transactionHash.value).toString('hex')));
    expect([...view.envelopes.keys()].every((h) => resultHashes.has(h))).toBe(true);
  });

  test('a different network passphrase yields different hashes', () => {
    const env = view.envelopes.get(CLAIM.tx)!;
    expect(envelopeHash(env, Networks.TESTNET)).not.toBe(CLAIM.tx);
  });

  test('asking for a ledger outside the batch throws', () => {
    expect(() => openLedger(fresh(), SEQ + 1, PASS)).toThrow();
  });

  test('reordering the results breaks the committed result set hash', () => {
    const b = fresh();
    const lcm = b.ledgerCloseMetas[0]!;
    if (lcm.type !== 'v2') throw new Error(`expected v2, got ${lcm.type}`);
    (lcm.v2.txProcessing as unknown[]).reverse();
    expect(openLedger(b, SEQ, PASS).integrity).toEqual({ headerHash: true, txSetHash: true, resultSetHash: false });
  });
});

describe('verifyClaim on the fixture', () => {
  const view = openLedger(fresh(), SEQ, PASS);

  test('the measured loss verifies from the op and its CAP-67 event', () => {
    const v = verifyClaim(view, CLAIM, PASS);
    expect(v.failures).toEqual([]);
    expect(v.verified).toBe(true);
    expect(v.amountSource).toBe('cap67-event');
    expect(v.observed.op).toMatchObject({ type: 'createAccount', amount: '400.0000000', resultOk: true });
    expect(v.observed.event).toMatchObject({ contract: 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA', amount: '400.0000000', asset: 'native' });
  });

  test('without opIndex the op is found by from and to', () => {
    expect(verifyClaim(view, { ...CLAIM, opIndex: undefined, opId: undefined }, PASS).verified).toBe(true);
  });

  test('a wrong amount fails both the op and the event check', () => {
    const v = verifyClaim(view, { ...CLAIM, amount: '400.0000001' }, PASS);
    expect(v.verified).toBe(false);
    expect(v.checks.amount).toBe(false);
    expect(v.checks.events).toBe(false);
  });

  test('a wrong destination fails', () => {
    const v = verifyClaim(view, { ...CLAIM, to: CLAIM.from }, PASS);
    expect(v.verified).toBe(false);
    expect(v.checks.destination).toBe(false);
  });

  test('a tx hash not in this ledger fails', () => {
    const v = verifyClaim(view, { ...CLAIM, tx: '00'.repeat(32) }, PASS);
    expect(v.verified).toBe(false);
    expect(v.checks.txInLedger).toBe(false);
    expect(v.checks.envelopeHash).toBe(false);
  });

  test('a wrong close time or operation id fails', () => {
    expect(verifyClaim(view, { ...CLAIM, at: '2026-02-15T17:02:30Z' }, PASS).checks.closeTime).toBe(false);
    expect(verifyClaim(view, { ...CLAIM, opId: '263051937833148418' }, PASS).checks.toid).toBe(false);
  });

  test('events from a contract other than the asset SAC are ignored', () => {
    const r = view.results.find((x) => Buffer.from(x.result.transactionHash.value).toString('hex') === CLAIM.tx)!;
    const tm = r.txApplyProcessing;
    if (tm.type !== 'v4') throw new Error('expected meta v4');
    const evs = tm.v4.operations[0]!.events;
    expect(transferEvents(evs, PASS, 'native').matched).toHaveLength(1);
    // Testnet passphrase gives a different native SAC id, so the same event no longer counts.
    expect(transferEvents(evs, Networks.TESTNET, 'native').matched).toHaveLength(0);
  });
});

// Network test: DATALAKE_LIVE=1 bun test
describe.if(process.env.DATALAKE_LIVE === '1')('live data lake', () => {
  test('config and fixture object match the bucket', async () => {
    const dir = `${process.env.TMPDIR ?? '/tmp'}/doppel-datalake-live-${process.pid}`;
    const lake = new DataLake(PUBNET_BASE, dir);
    const { cfg } = await lake.config();
    expect(cfg).toMatchObject({ ledgersPerBatch: 1, batchesPerPartition: 64000, compression: 'zstd', networkPassphrase: PASS });
    const obj = await lake.ledgerObject(SEQ, cfg);
    expect(obj.key).toBe(objectKey(SEQ, cfg));
    expect(obj.sha256).toBe(FIXTURE_SHA);
  }, 60_000);
});
