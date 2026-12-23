import './helpers.ts';
import { describe, expect, test } from 'bun:test';
import { RecentEdges } from '../src/services/recentEdges.ts';
import { EDGE_DEDUPE_MS, dedupeEdges, matchPage, splitEvents, transferKey } from '../src/services/ingest.ts';
import { matchDust, type DetectOptions, type EdgeLike } from '../src/services/detect.ts';
import { eventsFixture } from './helpers.ts';

const edge = (id: string, from: string, to: string, ts: number): EdgeLike => ({
  id,
  from,
  to,
  fromMuxed: null,
  toMuxed: null,
  memoType: null,
  memo: null,
  ts: new Date(ts),
  txHash: id,
});

describe('RecentEdges', () => {
  test('covers a dust only once its whole window is in memory', () => {
    const r = new RecentEdges(60_000);
    expect(r.covers(new Date(1_000_000))).toBe(false);
    r.add([edge('a', 'GA', 'GB', 1_000_000)], new Date(1_000_000));
    expect(r.covers(new Date(1_030_000))).toBe(false); // window reaches before coverage
    expect(r.covers(new Date(1_060_000))).toBe(true);
    expect(r.edgesOf('GA').map((e) => e.id)).toEqual(['a']);
    expect(r.edgesOf('GB').map((e) => e.id)).toEqual(['a']);
  });

  test('prunes edges older than the window and moves coverage forward', () => {
    const r = new RecentEdges(60_000);
    r.add([edge('old', 'GA', 'GB', 1_000_000)], new Date(1_000_000));
    r.add([edge('new', 'GA', 'GC', 1_200_000)], new Date(1_200_000));
    expect(r.edgesOf('GA').map((e) => e.id)).toEqual(['new']);
    expect(r.edgesOf('GB')).toEqual([]);
    expect(r.covers(new Date(1_200_000))).toBe(true);
  });

  test('reset forgets coverage', () => {
    const r = new RecentEdges(60_000);
    r.add([edge('a', 'GA', 'GB', 1_000_000)], new Date(1_000_000));
    r.reset();
    expect(r.size).toBe(0);
    expect(r.covers(new Date(9_000_000))).toBe(false);
  });
});

describe('matching from memory equals matching against all earlier edges (recorded D3 page)', () => {
  test('every covered dust gets the same result', async () => {
    const opts: DetectOptions = { dustMax: 0.01, strongWindowSec: 10, suffixWindowSec: 10 };
    // First page: the ledger of the real D3 payment; second page: the rest, with both lookalikes' dust.
    const events = eventsFixture('events_d3').events;
    const half = events.findIndex((e) => e.ledger > 66106285);
    const first = splitEvents(events.slice(0, half), opts);
    const second = splitEvents(events.slice(half), opts);
    const toEdge = (t: (typeof first.edges)[number]): EdgeLike => ({ ...t, memoType: t.memo?.type ?? null, memo: t.memo?.value ?? null });

    const recent = new RecentEdges(10_000);
    recent.add(first.edges.map(toEdge), new Date(events[0]!.ledgerClosedAt));
    const covered = second.dust.filter((d) => recent.covers(d.ts));
    expect(covered.length).toBeGreaterThan(0);

    // Only covered dust, so matchPage never needs the database here.
    const { matches, fromMemory } = await matchPage({ ...second, dust: covered }, opts, recent);
    expect(fromMemory).toBe(covered.length);

    const all = [...first.edges, ...second.edges].map(toEdge);
    const expected = covered.map((d) => matchDust(d, all, opts)).filter((m) => m !== null);
    expect(matches.map((m) => [m.dust.id, m.edge.id])).toEqual(expected.map((m) => [m!.dust.id, m!.edge.id]));
    // 2858b1bf dusted exactly 10 s after the real payment: found from memory alone.
    expect(matches.some((m) => m.dust.txHash.startsWith('2858b1bf') && m.edge.txHash.startsWith('09722731'))).toBe(true);
  });
});

describe('edge dedupe', () => {
  const opts: DetectOptions = { dustMax: 0.01, strongWindowSec: 3600, suffixWindowSec: 600 };
  const d3 = splitEvents(eventsFixture('events_d3').events, opts);
  const t0 = d3.edges[0]!;
  const at = (ms: number) => ({ ...t0, id: `${t0.id}-${ms}`, ts: new Date(t0.ts.getTime() + ms) });

  test('a repeat of the same payment inside the window is dropped; after the window it is kept', () => {
    const kept = dedupeEdges([at(0), at(30_000), at(EDGE_DEDUPE_MS - 1), at(EDGE_DEDUPE_MS + 5_000)]);
    expect(kept.map((e) => e.id)).toEqual([at(0).id, at(EDGE_DEDUPE_MS + 5_000).id]);
  });

  test('a different memo or asset is a different payment', () => {
    const otherMemo = { ...at(1000), memo: { type: 'text' as const, value: `${t0.memo?.value ?? ''}x` } };
    const otherAsset = { ...at(2000), asset: t0.asset === 'native' ? 'USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN' : 'native' };
    expect(dedupeEdges([at(0), otherMemo, otherAsset])).toHaveLength(3);
  });

  test('across pages, the live tail memory suppresses the repeat', () => {
    const recent = new RecentEdges(3_600_000);
    const first = at(0);
    recent.add([{ ...first, memoType: null, memo: null }], first.ts, [transferKey(first)]);
    expect(dedupeEdges([at(60_000)], recent)).toHaveLength(0);
    expect(dedupeEdges([at(EDGE_DEDUPE_MS + 1)], recent)).toHaveLength(1);
  });

  test('the real D3 page shrinks and its detections are unchanged', () => {
    const deduped = dedupeEdges(d3.edges);
    expect(deduped.length).toBeLessThanOrEqual(d3.edges.length);
    const toEdge = (t: (typeof d3.edges)[number]): EdgeLike => ({ ...t, memoType: t.memo?.type ?? null, memo: t.memo?.value ?? null });
    const hits = (edges: EdgeLike[]) =>
      d3.dust.map((d) => matchDust(d, edges, opts)).filter((m) => m !== null).map((m) => m!.dust.txHash).sort();
    expect(hits(deduped.map(toEdge))).toEqual(hits(d3.edges.map(toEdge)));
    expect(hits(deduped.map(toEdge)).some((h) => h.startsWith('070184d4'))).toBe(true);
  });
});
