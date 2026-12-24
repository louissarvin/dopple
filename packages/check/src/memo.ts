export type MemoType = 'none' | 'id' | 'text' | 'hash' | 'return';

export type MemoInput = string | { type: MemoType; value?: string | null } | null | undefined;

const U64_MAX = (1n << 64n) - 1n;

function canonicalU64(s: string): string | null {
  if (!/^\d{1,20}$/.test(s)) return null;
  const n = BigInt(s);
  return n <= U64_MAX ? n.toString() : null;
}

function hex32(value: string): string | null {
  if (/^[0-9a-fA-F]{64}$/.test(value)) return value.toLowerCase();
  if (/^[A-Za-z0-9+/]{43}=$/.test(value)) {
    const bin = atob(value);
    if (bin.length !== 32) return null;
    return [...bin].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
  }
  return null;
}

/**
 * Canonical memo for comparison. Exchanges route deposits on the digits, and poisoners copy a
 * text memo "586987697" as memo id 586987697 (mainnet tx ed9691c5...), so numeric text and id compare equal.
 * Hash and return memos keep their type prefix. A bare string is treated as text.
 */
export function normalizeMemo(memo: MemoInput): string | null {
  if (memo === null || memo === undefined) return null;
  const { type, value } = typeof memo === 'string' ? { type: 'text' as const, value: memo } : memo;
  if (value === null || value === undefined) return null;
  switch (type) {
    case 'none':
      return null;
    case 'id':
      return canonicalU64(value.trim());
    case 'text': {
      const t = value.trim();
      if (!t) return null;
      return canonicalU64(t) ?? t;
    }
    case 'hash':
    case 'return': {
      const h = hex32(value.trim());
      return h ? `${type}:${h}` : null;
    }
    default:
      return null;
  }
}

export function memosEqual(a: MemoInput, b: MemoInput): boolean {
  const x = normalizeMemo(a);
  return x !== null && x === normalizeMemo(b);
}
