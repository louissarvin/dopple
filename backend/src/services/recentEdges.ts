import type { EdgeLike } from './detect.ts';

/** Identity of a repeated payment: same parties (incl. muxed ids), asset and memo value. */
export const edgeKey = (e: {
  from: string;
  to: string;
  fromMuxed: string | null;
  toMuxed: string | null;
  asset: string;
  memo: string | null;
}): string => `${e.from}|${e.to}|${e.fromMuxed ?? ''}|${e.toMuxed ?? ''}|${e.asset}|${e.memo ?? ''}`;

/**
 * In-memory index of the live tail's own recent edges, so matching dust needs no DB probes once the
 * window is covered. The tail writes edges in chain order, so everything since `coverageStart` is here.
 * Bounded by the detection window: about 100 edges per ledger times 720 ledgers for a one-hour window.
 */
export class RecentEdges {
  private byAddress = new Map<string, EdgeLike[]>();
  private lastByKey = new Map<string, number>();
  private coverageStart: number | null = null;
  private newest = 0;

  constructor(private readonly windowMs: number) {}

  /**
   * Add a page of stored edges (chain order) with their `edgeKey`s. The first call starts coverage at the
   * page's oldest edge.
   */
  add(edges: EdgeLike[], pageStart: Date, keys: string[] = []): void {
    if (this.coverageStart === null) this.coverageStart = pageStart.getTime();
    for (const [i, e] of edges.entries()) {
      if (keys[i]) this.lastByKey.set(keys[i]!, e.ts.getTime());
      for (const k of [e.from, e.to]) {
        const list = this.byAddress.get(k);
        if (list) list.push(e);
        else this.byAddress.set(k, [e]);
      }
      if (e.ts.getTime() > this.newest) this.newest = e.ts.getTime();
    }
    this.prune();
  }

  /** Time of the last stored edge with this identity, if still in memory. */
  lastSeen(key: string): number | undefined {
    return this.lastByKey.get(key);
  }

  /** True when every edge in [at - window, at] is in memory. */
  covers(at: Date): boolean {
    return this.coverageStart !== null && at.getTime() - this.windowMs >= this.coverageStart;
  }

  edgesOf(address: string): EdgeLike[] {
    return this.byAddress.get(address) ?? [];
  }

  /** Forget coverage, e.g. after the tail jumped (a gap or a rewind). */
  reset(): void {
    this.byAddress.clear();
    this.lastByKey.clear();
    this.coverageStart = null;
    this.newest = 0;
  }

  get size(): number {
    return this.byAddress.size;
  }

  private prune(): void {
    const cutoff = this.newest - this.windowMs;
    if (this.coverageStart !== null && cutoff > this.coverageStart) this.coverageStart = cutoff;
    for (const [k, t] of this.lastByKey) if (t < cutoff) this.lastByKey.delete(k);
    for (const [k, list] of this.byAddress) {
      let i = 0;
      while (i < list.length && list[i]!.ts.getTime() < cutoff) i++;
      if (i === list.length) this.byAddress.delete(k);
      else if (i > 0) this.byAddress.set(k, list.slice(i));
    }
  }
}
