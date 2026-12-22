import './helpers.ts';
import { describe, expect, test } from 'bun:test';
import { Asset, Networks } from '@stellar/stellar-sdk';
import { decodeTransferEvent, sacContractId } from '../src/lib/stellar/decode.ts';
import { isEventsCursor } from '../src/lib/stellar/rpc.ts';
import { splitEvents, trimPartialOp } from '../src/services/ingest.ts';
import { matchDust, type DetectOptions, type EdgeLike, type Transfer } from '../src/services/detect.ts';
import { eventsFixture } from './helpers.ts';

const OPTS: DetectOptions = { dustMax: 0.01, strongWindowSec: 3600, suffixWindowSec: 600 };
const NATIVE_SAC = 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA';
const D3 = eventsFixture('events_d3');
const LIVE = eventsFixture('events_live');

const asEdges = (ts: Transfer[]): EdgeLike[] =>
  ts.map((t) => ({ ...t, memoType: t.memo?.type ?? null, memo: t.memo?.value ?? null }));

function detect(events: typeof D3.events) {
  const split = splitEvents(events, OPTS);
  const byTarget = new Map<string, EdgeLike[]>();
  for (const e of asEdges(split.edges)) for (const k of [e.from, e.to]) byTarget.set(k, [...(byTarget.get(k) ?? []), e]);
  return split.dust.map((d) => matchDust(d, byTarget.get(d.to) ?? [], OPTS)).filter((m) => m !== null);
}

describe('SAC contract ids', () => {
  test('native SAC on mainnet is the well-known id', () => {
    expect(sacContractId('native')).toBe(NATIVE_SAC);
    expect(sacContractId('native', Networks.PUBLIC)).toBe(Asset.native().contractId(Networks.PUBLIC));
  });

  test('malformed asset strings have no SAC', () => {
    expect(sacContractId('USDC')).toBeNull();
    expect(sacContractId('USDC:notanissuer')).toBeNull();
    expect(sacContractId('A:B:C')).toBeNull();
  });
});

describe('decodeTransferEvent on a recorded getEvents page', () => {
  const decoded = LIVE.events.map((e) => decodeTransferEvent(e)).filter((t) => t !== null);

  test('every authentic transfer decodes with a tx-path compatible id and 7-decimal amount', () => {
    expect(decoded.length).toBeGreaterThan(100);
    for (const t of decoded) {
      expect(t.id).toMatch(/^[0-9a-f]{64}:\d+:\d+$/);
      expect(t.amount).toMatch(/^\d+\.\d{7}$/);
      expect(t.kind).toBe('transfer');
      expect(t.from[0] === 'G' || t.from[0] === 'C').toBe(true);
      expect(t.to[0] === 'G' || t.to[0] === 'C').toBe(true);
    }
  });

  test('memos ride in to_muxed_id: string is text, u64 to a G account is a memo id', () => {
    const types = new Set(decoded.map((t) => t.memo?.type ?? 'none'));
    expect(types.has('text')).toBe(true);
    expect(types.has('id')).toBe(true);
    for (const t of decoded.filter((x) => x.memo?.type === 'id')) {
      expect(t.memo!.value).toMatch(/^\d+$/);
      expect(t.toMuxed).toBeNull();
    }
  });

  test('a spoofed "native" transfer from another contract is rejected', () => {
    const real = D3.events.find((e) => e.contractId === NATIVE_SAC && decodeTransferEvent(e))!;
    const usdcSac = sacContractId('USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN')!;
    expect(decodeTransferEvent({ ...real, contractId: usdcSac })).toBeNull();
  });

  test('liquidity pool sides are not counterparties', () => {
    const pool = D3.events.filter((e) => decodeTransferEvent(e) === null);
    expect(pool.length).toBeGreaterThan(0);
  });

  test('getEvents and getTransactions cursors are told apart', () => {
    expect(isEventsCursor(LIVE.cursor)).toBe(true);
    expect(isEventsCursor('284041533203099649')).toBe(false);
    expect(isEventsCursor(null)).toBe(false);
  });
});

describe('splitEvents', () => {
  test('path payments keep only the delivery, never the maker or pool hops', () => {
    const split = splitEvents(D3.events, OPTS);
    const byOp = new Map<string, number>();
    for (const e of split.edges) byOp.set(`${e.txHash}:${e.opIndex}`, (byOp.get(`${e.txHash}:${e.opIndex}`) ?? 0) + 1);
    const ops = new Map<string, typeof D3.events>();
    for (const e of D3.events) ops.set(`${e.txHash}:${e.operationIndex}`, [...(ops.get(`${e.txHash}:${e.operationIndex}`) ?? []), e]);
    const multi = [...ops.entries()].filter(([, evs]) => evs.length > 2);
    expect(multi.length).toBeGreaterThan(0);
    for (const [key] of multi) expect(byOp.get(key) ?? 0).toBeLessThanOrEqual(1);
  });

  test('dust is only ever the sole event of its operation', () => {
    const split = splitEvents(D3.events, OPTS);
    const raw = new Map<string, number>();
    for (const e of D3.events) raw.set(`${e.txHash}:${e.operationIndex}`, (raw.get(`${e.txHash}:${e.operationIndex}`) ?? 0) + 1);
    expect(split.dust.length).toBeGreaterThan(0);
    for (const d of split.dust) expect(raw.get(`${d.txHash}:${d.opIndex}`)).toBe(1);
  });
});

describe('detector on the recorded D3 event stream', () => {
  const matches = detect(D3.events);

  test('finds the D3 dust 20 s after the Mercado Bitcoin payment', () => {
    const d3 = matches.find((m) => m.dust.txHash === '070184d49fb386d4e696a7ca932eef78827e4365151002246fe9ceb8bde83e77')!;
    expect(d3).toBeDefined();
    expect(d3.edge.txHash).toBe('09722731acc261c85daf812c548a45bdd910bd8fbc641609d44953c1708ce9ef');
    expect(d3.match).toMatchObject({ tier: 'STRONG', pre: 4, suf: 4 });
    expect(d3.delaySec).toBe(20);
    expect(d3.dust.memo).toEqual({ type: 'text', value: 'undefined' });
  });

  test('also finds a second lookalike that dusted the same payment 10 s after it', () => {
    const second = matches.find((m) => m.dust.txHash.startsWith('2858b1bf'))!;
    expect(second.edge.txHash).toBe('09722731acc261c85daf812c548a45bdd910bd8fbc641609d44953c1708ce9ef');
    expect(second.dust.from).not.toBe('GCHJOT7PXE3B2FMVTRDKP5Y2U2FQ4K3ZH22PK5K5XVYNG63TANE4MNUC');
    expect(second.delaySec).toBe(10);
  });

  test('the same page split twice gives identical results (pure)', () => {
    expect(detect(D3.events).map((m) => m.dust.id)).toEqual(matches.map((m) => m.dust.id));
  });
});

describe('page boundaries (doppel/07 M4)', () => {
  const all = D3.events;
  const ids = (events: typeof all) => {
    const s = splitEvents(events, OPTS);
    return { edges: s.edges.map((e) => e.id).sort(), dust: s.dust.map((d) => d.id).sort() };
  };
  const whole = ids(all);

  // Cuts that split an operation plus a stride of ordinary cuts, sampled evenly to keep the test fast
  // (all 574 pass; checked once in full).
  const allCuts = Array.from({ length: all.length - 1 }, (_, i) => i + 1).filter(
    (k) => (all[k - 1]!.txHash === all[k]!.txHash && all[k - 1]!.operationIndex === all[k]!.operationIndex) || k % 97 === 0
  );
  const cuts = allCuts.filter((_, i) => i % Math.ceil(allCuts.length / 60) === 0);

  test('there are real operation-splitting cuts in the recorded page', () => {
    expect(allCuts.length).toBeGreaterThan(100);
    expect(cuts.length).toBeGreaterThan(40);
  });

  test('trimming a full page at any cut and resuming after the last kept event changes nothing', () => {
    for (const k of cuts) {
      const { kept, cursor } = trimPartialOp(all.slice(0, k));
      const resumeAt = cursor ? all.findIndex((e) => e.id === cursor) + 1 : k;
      const a = ids(kept);
      const b = ids(all.slice(resumeAt));
      expect({ edges: [...a.edges, ...b.edges].sort(), dust: [...a.dust, ...b.dust].sort() }).toEqual(whole);
    }
  }, 30_000);

  test('without trimming, some cut does change the result (the bug this guards)', () => {
    const broken = cuts.some((k) => {
      const a = ids(all.slice(0, k));
      const b = ids(all.slice(k));
      return JSON.stringify({ edges: [...a.edges, ...b.edges].sort(), dust: [...a.dust, ...b.dust].sort() }) !== JSON.stringify(whole);
    });
    expect(broken).toBe(true);
  }, 30_000);

  test('a page that is one single operation is kept whole', () => {
    const op = all.filter((e) => e.txHash === all[0]!.txHash && e.operationIndex === all[0]!.operationIndex);
    expect(trimPartialOp(op)).toEqual({ kept: op, cursor: null });
  });
});
