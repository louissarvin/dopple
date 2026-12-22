import './helpers.ts';
import { describe, expect, test } from 'bun:test';
import { splitPage } from '../src/services/ingest.ts';
import { isDust, isEdge, matchDust, type DetectOptions, type EdgeLike, type Transfer } from '../src/services/detect.ts';
import { fixture } from './helpers.ts';

const OPTS: DetectOptions = { dustMax: 0.01, strongWindowSec: 3600, suffixWindowSec: 600 };

function load(names: string[]): { edges: EdgeLike[]; dust: Transfer[] } {
  const split = splitPage(names.map(fixture), OPTS);
  const edges = split.edges.map((t) => ({
    id: t.id,
    from: t.from,
    fromMuxed: t.fromMuxed,
    to: t.to,
    toMuxed: t.toMuxed,
    memoType: t.memo?.type ?? null,
    memo: t.memo?.value ?? null,
    ts: t.ts,
    txHash: t.txHash,
  }));
  return { edges, dust: split.dust };
}

describe('detector on recorded mainnet poisoning sequences', () => {
  test('D3: 4+4 lookalike dusts the Mercado Bitcoin wallet 20 s after its real payment', () => {
    const { edges, dust } = load(['d3_real', 'd3_dust']);
    expect(edges).toHaveLength(1);
    expect(dust).toHaveLength(1);
    const m = matchDust(dust[0]!, edges, OPTS);
    expect(m).not.toBeNull();
    expect(m!.dust.txHash).toBe('070184d49fb386d4e696a7ca932eef78827e4365151002246fe9ceb8bde83e77');
    expect(m!.edge.txHash).toBe('09722731acc261c85daf812c548a45bdd910bd8fbc641609d44953c1708ce9ef');
    expect(m!.imitates).toBe('GCHJ2FMFITRIN247AIGCOEKLFJSX66CWVN3PJ5MJRJOVJI3HP7R3MNUC');
    expect(m!.match).toEqual({ tier: 'STRONG', pre: 4, suf: 4, muxed: false });
    expect(m!.variant).toBe('LOOKALIKE');
    expect(m!.direction).toBe('OUT');
    expect(m!.delaySec).toBe(20);
  });

  test('D4: both lookalikes copy the Coinbase deposit memo (as id and as text)', () => {
    const { edges, dust } = load(['d4_real', 'd4_dust_id', 'd4_dust_text']);
    expect(dust).toHaveLength(2);
    const results = dust.map((d) => matchDust(d, edges, OPTS)!);
    expect(results.map((r) => [r.dust.txHash.slice(0, 8), r.variant, r.match.tier, r.delaySec])).toEqual([
      ['ed9691c5', 'MEMO_COPY', 'STRONG', 10],
      ['0962ae5c', 'MEMO_COPY', 'STRONG', 40],
    ]);
    for (const r of results) expect(r.imitates).toBe('GCVEON7LARMBNCCJCYLXO4FNFENL6R74NWCC2V6YZN5Z6L5W4GUZDMWC');
  });

  test('census loss #8: suffix-only lookalike from funder GBC7NM copies memo "T1", 23 s later', () => {
    const { edges, dust } = load(['loss8_real', 'loss8_fund', 'loss8_dust', 'loss8_recycle']);
    // The funder's 1.01 XLM create_account is an edge too; it must not be mistaken for the real payment.
    expect(edges.map((e) => e.txHash.slice(0, 8)).sort()).toEqual(['390c25e9', '656ebe62']);
    const m = matchDust(dust[0]!, edges, OPTS)!;
    expect(m.edge.txHash).toBe('390c25e97ee0f1be8b8248f7d3a8f8b57006accdc61b9e474a10f0df2fa9b93f');
    expect(m.match).toEqual({ tier: 'SUFFIX', pre: 2, suf: 4, muxed: false });
    expect(m.variant).toBe('MEMO_COPY');
    expect(m.delaySec).toBe(23);
  });

  test('SUFFIX matches outside the tighter suffix window are dropped', () => {
    const { edges, dust } = load(['loss8_real', 'loss8_dust']);
    expect(matchDust(dust[0]!, edges, { ...OPTS, suffixWindowSec: 22 })).toBeNull();
    expect(matchDust(dust[0]!, edges, { ...OPTS, suffixWindowSec: 23 })).not.toBeNull();
  });

  test('STRONG matches outside the window are dropped', () => {
    const { edges, dust } = load(['d3_real', 'd3_dust']);
    expect(matchDust(dust[0]!, edges, { ...OPTS, strongWindowSec: 19 })).toBeNull();
  });

  test('dust never matches a payment that came after it', () => {
    const { edges, dust } = load(['d3_real', 'd3_dust']);
    const later = edges.map((e) => ({ ...e, ts: new Date(dust[0]!.ts.getTime() + 1000) }));
    expect(matchDust(dust[0]!, later, OPTS)).toBeNull();
  });

  test('dust is not matched against an unrelated target\'s history', () => {
    const d3 = load(['d3_dust']);
    const d4 = load(['d4_real']);
    expect(matchDust(d3.dust[0]!, d4.edges, OPTS)).toBeNull();
  });

  test('real payments are edges, not dust; create_account is never dust', () => {
    const { edges } = load(['d3_real', 'loss8_create']);
    expect(edges.every((e) => e.id)).toBe(true);
    const split = splitPage([fixture('loss8_fund')], OPTS);
    expect(split.dust).toHaveLength(0);
    expect(split.edges[0]!.kind).toBe('create_account');
    expect(isDust(split.edges[0]!, OPTS.dustMax)).toBe(false);
    expect(isEdge(split.edges[0]!, OPTS.dustMax)).toBe(true);
  });

  test('self-transfers (arbitrage loops) are neither edges nor dust', () => {
    const t = splitPage([fixture('d3_real')], OPTS).edges[0]!;
    const self = { ...t, to: t.from };
    expect(isEdge(self, OPTS.dustMax)).toBe(false);
    expect(isDust({ ...self, amount: '0.0001000' }, OPTS.dustMax)).toBe(false);
  });

  test('merges are collected for funder attribution', () => {
    const split = splitPage([fixture('loss8_recycle'), fixture('loss8_merge')], OPTS);
    expect(split.merges.map((m) => m.into)).toEqual([
      'GBC7NMD7UZBEEV2ONYQ73X3J6PBOCE57W574F5GIRFM7XX4L6BVGQQLU',
      'GBC7NMD7UZBEEV2ONYQ73X3J6PBOCE57W574F5GIRFM7XX4L6BVGQQLU',
    ]);
  });

  test('a corrupt transaction is skipped and counted, not fatal', () => {
    const bad = { ...fixture('d3_real'), envelopeXdr: 'AAAA' };
    const split = splitPage([bad, fixture('d3_dust')], OPTS);
    expect(split.decodeErrors).toBe(1);
    expect(split.dust).toHaveLength(1);
  });
});
