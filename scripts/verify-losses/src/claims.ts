import { StrKey } from '@stellar/stellar-sdk';
import { z } from 'zod';

const gAddress = z.string().refine((s) => StrKey.isValidEd25519PublicKey(s), 'not a G address');
const amount = z.string().regex(/^\d{1,12}(\.\d{1,7})?$/, 'decimal amount with at most 7 places');

export const Claim = z.object({
  id: z.string().min(1).max(64),
  tx: z.string().regex(/^[0-9a-f]{64}$/),
  ledger: z.number().int().min(2).max(0xffffffff),
  from: gAddress,
  to: gAddress,
  amount,
  asset: z.string().default('native'),
  /** 0-based operation index inside the tx; when absent the op is found by from/to. */
  opIndex: z.number().int().min(0).max(99).optional(),
  /** Horizon TOID operation id, checked against ledger, apply order and op index. */
  opId: z.string().regex(/^\d{1,20}$/).optional(),
  at: z.iso.datetime().optional(),
  label: z.string().optional(),
  note: z.string().optional(),
});
export type ClaimT = z.infer<typeof Claim>;

export const ClaimsFile = z.object({
  description: z.string(),
  derivedFrom: z.array(z.string()),
  claims: z.array(Claim).min(1).max(10_000),
});

const CensusOp = z.object({ tx: z.string(), op: z.string(), at: z.string(), type: z.string(), amount: amount });
const CensusLoss = z.object({ label: z.string(), sender: gAddress, lookalike: gAddress, ops: z.array(CensusOp).min(1) });
/** Only the fields the verifier needs from evidence/census/full/results.json. */
export const CensusResults = z.object({ generatedAt: z.string(), complete: z.boolean(), losses: z.array(CensusLoss) });

export interface ClaimSet {
  kind: 'claims' | 'census';
  path: string;
  claims: ClaimT[];
  note?: string;
}

/** TOID: ledger (32 bits) | tx apply order (20 bits, 1-based) | op index (12 bits, 1-based). */
export function parseToid(id: string): { ledger: number; txOrder: number; opIndex: number } {
  const v = BigInt(id);
  return { ledger: Number(v >> 32n), txOrder: Number((v >> 12n) & 0xfffffn), opIndex: Number(v & 0xfffn) - 1 };
}

export function fromCensus(json: unknown, path: string): ClaimSet {
  const r = CensusResults.parse(json);
  const claims: ClaimT[] = [];
  r.losses.forEach((l, i) =>
    l.ops.forEach((o, j) => {
      const t = parseToid(o.op);
      claims.push(
        Claim.parse({
          id: `census-${i + 1}${l.ops.length > 1 ? `.${j + 1}` : ''}`,
          tx: o.tx,
          ledger: t.ledger,
          from: l.sender,
          to: l.lookalike,
          amount: o.amount,
          opIndex: t.opIndex,
          opId: o.op,
          at: o.at,
          label: l.label,
          note: `census op type ${o.type}`,
        }),
      );
    }),
  );
  return { kind: 'census', path, claims, note: `census generatedAt ${r.generatedAt}, complete=${r.complete}` };
}

/** Accepts either a claims file or the census results.json. */
export function loadClaimSet(json: unknown, path: string): ClaimSet {
  if (json && typeof json === 'object' && 'losses' in json) return fromCensus(json, path);
  const f = ClaimsFile.parse(json);
  return { kind: 'claims', path, claims: f.claims, note: f.description };
}

/** Exact decimal to stroops (7 places). */
export function toStroops(s: string): bigint {
  const [i, f = ''] = s.split('.');
  return BigInt(i!) * 10_000_000n + BigInt(f.padEnd(7, '0'));
}

export function fromStroops(v: bigint): string {
  const neg = v < 0n;
  const a = neg ? -v : v;
  return `${neg ? '-' : ''}${a / 10_000_000n}.${(a % 10_000_000n).toString().padStart(7, '0')}`;
}
