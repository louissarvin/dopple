import { parseAddress } from './strkey.ts';

export type Tier = 'STRONG' | 'SUFFIX';

export interface LookalikeMatch {
  tier: Tier;
  /** Shared leading strkey characters (the type char counts). */
  pre: number;
  /** Shared trailing strkey characters. */
  suf: number;
  /** True when the pair was compared as muxed strkeys (M or W) with different bases. */
  muxed: boolean;
}

/** Every live mainnet lookalike in the census shares at least the last 4 chars (54 of 54). */
export const MIN_SUFFIX = 4;
export const MIN_PREFIX = 4;

export function sharedPrefix(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  return i;
}

export function sharedSuffix(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a.charCodeAt(a.length - 1 - i) === b.charCodeAt(b.length - 1 - i)) i++;
  return i;
}

/** Last 4 strkey chars; the indexer keys its suffix lookups on this. */
export function suffixKey(address: string): string {
  return address.slice(-MIN_SUFFIX);
}

/**
 * Classify `candidate` against a known address.
 * STRONG: same kind, different, pre >= 4 and suf >= 4. SUFFIX: same kind, different, suf >= 4.
 * Muxed strkeys sharing a base are the same account and never match.
 */
export function compareAddresses(candidate: string, known: string): LookalikeMatch | null {
  if (candidate === known || candidate.length !== known.length || candidate[0] !== known[0]) return null;
  const suf = sharedSuffix(candidate, known);
  if (suf < MIN_SUFFIX) return null;

  const kind = candidate[0];
  const muxed = kind === 'M' || kind === 'W';
  if (muxed) {
    const a = parseAddress(candidate);
    const b = parseAddress(known);
    if (!a || !b || a.base === b.base) return null;
  }
  const pre = sharedPrefix(candidate, known);
  return { tier: pre >= MIN_PREFIX ? 'STRONG' : 'SUFFIX', pre, suf, muxed };
}

export interface RankedMatch extends LookalikeMatch {
  /** The known address the candidate imitates. */
  address: string;
}

function rank(m: LookalikeMatch): number {
  return (m.tier === 'STRONG' ? 1000 : 0) + m.pre + m.suf;
}

/** Best lookalike match of `candidate` among `known`, preferring STRONG, then the longest shared ends. */
export function bestMatch(candidate: string, known: Iterable<string>): RankedMatch | null {
  let best: RankedMatch | null = null;
  for (const k of known) {
    const m = compareAddresses(candidate, k);
    if (m && (!best || rank(m) > rank(best))) best = { ...m, address: k };
  }
  return best;
}
