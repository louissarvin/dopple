import { compareAddresses, memosEqual, suffixKey, type LookalikeMatch } from '@doppel/check';
import type { DecodedMemo, DecodedTransfer } from '../lib/stellar/decode.ts';

/** A transfer with its transaction context, as the indexer sees it. */
export interface Transfer extends DecodedTransfer {
  ledger: number;
  ts: Date;
  txHash: string;
}

/** The subset of a stored PaymentEdge the matcher needs. */
export interface EdgeLike {
  id: string;
  from: string;
  fromMuxed: string | null;
  to: string;
  toMuxed: string | null;
  memoType: string | null;
  memo: string | null;
  ts: Date;
  txHash: string;
}

export type Variant = 'LOOKALIKE' | 'MEMO_COPY' | 'MUXED';
export type Direction = 'OUT' | 'IN';

export interface PoisonMatch {
  dust: Transfer;
  edge: EdgeLike;
  /** Real counterparty as displayed in the target's history (muxed if it was muxed). */
  imitates: string;
  match: LookalikeMatch;
  variant: Variant;
  direction: Direction;
  delaySec: number;
  memoCopied: boolean;
}

export interface DetectOptions {
  dustMax: number;
  strongWindowSec: number;
  suffixWindowSec: number;
}

export const display = (base: string, muxed: string | null): string => muxed ?? base;

/** Dust: a tiny transfer to someone else. Poisoners send 0.0001 to 0.001 XLM (D3, D4, census). */
export function isDust(t: DecodedTransfer, dustMax: number): boolean {
  return t.kind !== 'create_account' && t.from !== t.to && Number(t.amount) > 0 && Number(t.amount) <= dustMax;
}

/** A real counterparty edge worth remembering: non-dust and not a self-transfer (arbitrage loops). */
export function isEdge(t: DecodedTransfer, dustMax: number): boolean {
  return t.from !== t.to && Number(t.amount) > dustMax;
}

/**
 * Suffix lookups that find candidate real counterparties for a dust transfer. Keys use base addresses:
 * event streams only carry the dust sender's base, and a muxed counterparty is matched on its base too.
 */
export function candidateKeys(dust: Transfer): { target: string; suf: string } {
  return { target: dust.to, suf: suffixKey(dust.from) };
}

function edgeMemo(e: EdgeLike): DecodedMemo | null {
  return e.memoType && e.memo ? ({ type: e.memoType, value: e.memo } as DecodedMemo) : null;
}

function score(m: PoisonMatch): number {
  // STRONG beats SUFFIX, a copied memo beats none, then the closest preceding payment wins.
  return (m.match.tier === 'STRONG' ? 2e9 : 0) + (m.memoCopied ? 1e9 : 0) - m.delaySec;
}

/**
 * Match one dust transfer X -> T against T's real counterparties R (edges T -> R or R -> T)
 * that happened shortly before. X must be a STRONG or SUFFIX lookalike of R.
 */
export function matchDust(dust: Transfer, edges: Iterable<EdgeLike>, opts: DetectOptions): PoisonMatch | null {
  const x = display(dust.from, dust.fromMuxed);
  const target = dust.to;
  let best: PoisonMatch | null = null;

  for (const e of edges) {
    let direction: Direction;
    let rBase: string;
    let imitates: string;
    if (e.from === target) {
      direction = 'OUT';
      rBase = e.to;
      imitates = display(e.to, e.toMuxed);
    } else if (e.to === target) {
      direction = 'IN';
      rBase = e.from;
      imitates = display(e.from, e.fromMuxed);
    } else continue;
    if (rBase === dust.from || rBase === target) continue;

    const delaySec = Math.round((dust.ts.getTime() - e.ts.getTime()) / 1000);
    if (delaySec < 0) continue;
    // Event streams give the dust sender as a base G, so a muxed counterparty is also compared on its base.
    const viaDisplay = compareAddresses(x, imitates);
    const viaBase = imitates !== rBase ? compareAddresses(x, rBase) : null;
    const match = viaDisplay ?? viaBase;
    if (!match) continue;
    if (delaySec > (match.tier === 'STRONG' ? opts.strongWindowSec : opts.suffixWindowSec)) continue;

    const memoCopied = memosEqual(dust.memo, edgeMemo(e));
    const muxed = match.muxed || (!viaDisplay && viaBase !== null);
    const variant: Variant = muxed ? 'MUXED' : memoCopied ? 'MEMO_COPY' : 'LOOKALIKE';
    const candidate: PoisonMatch = { dust, edge: e, imitates, match: { ...match, muxed }, variant, direction, delaySec, memoCopied };
    if (!best || score(candidate) > score(best)) best = candidate;
  }
  return best;
}
