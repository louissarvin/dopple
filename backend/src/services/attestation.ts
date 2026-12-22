import { Prisma, prismaQuery } from '../lib/prisma.ts';
import {
  REGISTRY_CONTRACT_ID,
  REPORT_MANY_SENDERS,
  REPORT_MAX_ACCOUNT_AGE_DAYS,
  REPORT_MIN_CAMPAIGN_SIZE,
  REPORT_MIN_TARGETS,
  REPORT_SETTLE_MINUTES,
} from '../config/main-config.ts';

/** IndexerCursor row holding the latest testnet ledger the attestor saw (used to show `listed`). */
export const REGISTRY_STATE = 'registry';

/**
 * Registry `variant` bit flags. The contract stores the u32 without interpreting it, so the detector
 * defines it: a poisoner seen with several patterns carries all of their bits.
 */
export const VARIANT = { STRONG: 1, SUFFIX: 2, MUXED: 4, MEMO_COPY: 8 } as const;

/**
 * Funders from the victim census (research/05, evidence/census/full), all verified on Horizon. Family chains:
 * GDNHPX -> GCWB3; GBC7NM -> GAVNQY -> GDBIAH4O -> GBEUNV. Their lookalikes go first, and the funders
 * themselves are never reported.
 */
export const CENSUS_FUNDERS: readonly string[] = [
  'GDNHPXSFIZQMJJFBAFWUWG3442AHGI3WEWUYRYXIGMJRHDUQOPHTKLDC',
  'GCWB3T4MQEGXN6SYLRS35IRQSBA7P5GKYVGXNAJQXM6WIRVIIY6SXDJL',
  'GBC7NMD7UZBEEV2ONYQ73X3J6PBOCE57W574F5GIRFM7XX4L6BVGQQLU',
  'GAVNQYX4KL5W5URJ3TAVOK7CNZY2NCALRRAW2FAEJ3YIUEBFVMRHG5EK',
  // 66 lookalikes at 1.01 XLM on 2026-12-09, then seeded GBEUNV with 490 XLM.
  'GDBIAH4OY5CPMJPONYEDYF4HWEMRYFWFGSLPCDPHH6L7EDWRCNEETLBO',
  'GBEUNVZPMNT4VI3KKIWE3IEFEJU2WRNBIW5VM3EHMQN7WC6QPVIWRPWV',
];

export interface EventFlags {
  strong: boolean;
  suffix: boolean;
  muxed: boolean;
  memoCopy: boolean;
}

export function variantFlags(f: EventFlags): number {
  return (
    (f.strong ? VARIANT.STRONG : 0) |
    (f.suffix ? VARIANT.SUFFIX : 0) |
    (f.muxed ? VARIANT.MUXED : 0) |
    (f.memoCopy ? VARIANT.MEMO_COPY : 0)
  );
}

export interface ReportState {
  reportedAt: Date | null;
  expiresLedger: number | null;
  reportRegistry: string | null;
  lastSeen: Date;
}

/**
 * Report if never listed on the current registry, or if re-seen since the last report and the listing is
 * close to expiring. A report to a superseded registry counts as never listed.
 */
export function needsReport(p: ReportState, currentLedger: number, renewLedgers: number, registry: string): boolean {
  if (!p.reportedAt || p.expiresLedger === null || p.reportRegistry !== registry) return true;
  return p.lastSeen > p.reportedAt && p.expiresLedger < currentLedger + renewLedgers;
}

export interface Candidate {
  address: string;
  variant: number;
  /** Lookalike of a census funder's campaign (the circuit breaker counts the others). */
  census: boolean;
}

export interface PlannedCall {
  variant: number;
  addrs: string[];
}

/**
 * Pack candidates (already in priority order) into at most `maxCalls` report calls of up to `maxBatch`
 * addresses. One call carries one variant, so candidates are bucketed by variant; full buckets ship first,
 * then partial ones in the order they were opened, which keeps the highest-priority addresses in.
 */
export function planReports(candidates: Candidate[], maxBatch: number, maxCalls: number): PlannedCall[] {
  const full: PlannedCall[] = [];
  const open = new Map<number, PlannedCall>();
  const seen = new Set<string>();
  for (const c of candidates) {
    if (full.length >= maxCalls) break;
    if (seen.has(c.address)) continue;
    seen.add(c.address);
    let call = open.get(c.variant);
    if (!call) open.set(c.variant, (call = { variant: c.variant, addrs: [] }));
    call.addrs.push(c.address);
    if (call.addrs.length === maxBatch) {
      full.push(call);
      open.delete(c.variant);
    }
  }
  return [...full, ...open.values()].slice(0, maxCalls);
}

/**
 * The single reporting gate (doppel/07 H1, H2, H3), for a poisoner row aliased `p`. All must hold:
 * - not suppressed, not a funder (a Campaign id or a census funder), not on the never-report list;
 * - attributed and vetted (directory reachable and untagged, no home domain, no issuer flags);
 * - settled for REPORT_SETTLE_MINUTES after its first dust;
 * - a STRONG event, and the address was created after the payment it imitates (an old account that
 *   matches a new counterparty is the framing pattern) and at most REPORT_MAX_ACCOUNT_AGE_DAYS before firstSeen;
 * - a census campaign, a campaign of REPORT_MIN_CAMPAIGN_SIZE, or REPORT_MIN_TARGETS STRONG targets in 24 h;
 * - fewer than REPORT_MANY_SENDERS distinct non-dust senders it never dusted (a service, not a lookalike).
 * SUFFIX-only and MUXED-only addresses stay in the feed and are never published on chain.
 */
export function reportableSql(now: Date = new Date()): Prisma.Sql {
  const settledBefore = new Date(now.getTime() - REPORT_SETTLE_MINUTES * 60_000).toISOString();
  return Prisma.sql`(
    p."suppressedAt" IS NULL
    AND p."attributedAt" IS NOT NULL
    AND p."vettedAt" IS NOT NULL AND p."holdReason" IS NULL
    AND p."firstSeen" < ${settledBefore}::timestamp(3)
    AND p."accountCreatedAt" IS NOT NULL
    AND p."accountCreatedAt" >= p."firstSeen" - make_interval(days => ${REPORT_MAX_ACCOUNT_AGE_DAYS}::int)
    AND NOT EXISTS (SELECT 1 FROM "Campaign" f WHERE f."id" = p."address")
    AND p."address" NOT IN (${Prisma.join(CENSUS_FUNDERS)})
    AND NOT EXISTS (SELECT 1 FROM "ReportExclusion" x WHERE x."address" = p."address")
    AND EXISTS (
      SELECT 1 FROM "PoisonEvent" s
      WHERE s."poisoner" = p."address" AND s."tier" = 'STRONG'
        AND p."accountCreatedAt" >= s."ts" - make_interval(secs => s."delaySec")
    )
    AND (
      p."campaignId" IN (${Prisma.join(CENSUS_FUNDERS)})
      OR EXISTS (SELECT 1 FROM "Campaign" k WHERE k."id" = p."campaignId" AND k."poisoners" >= ${REPORT_MIN_CAMPAIGN_SIZE}::int)
      OR (
        SELECT count(DISTINCT t."target") FROM "PoisonEvent" t
        WHERE t."poisoner" = p."address" AND t."tier" = 'STRONG' AND t."ts" >= p."lastSeen" - interval '24 hours'
      ) >= ${REPORT_MIN_TARGETS}::int
    )
    AND (
      SELECT count(DISTINCT pe."from") FROM "PaymentEdge" pe
      WHERE pe."to" = p."address" AND pe."asset" = 'native' AND pe."amount" >= 5
        AND NOT EXISTS (SELECT 1 FROM "PoisonEvent" d WHERE d."poisoner" = p."address" AND d."target" = pe."from")
    ) < ${REPORT_MANY_SENDERS}::int
  )`;
}

/** Due on the current registry: never listed there, or re-seen and close to expiring. */
function dueSql(currentLedger: number, renewLedgers: number): Prisma.Sql {
  return Prisma.sql`(
    p."reportRegistry" IS DISTINCT FROM ${REGISTRY_CONTRACT_ID}
    OR p."reportedAt" IS NULL
    OR p."expiresLedger" IS NULL
    OR (p."lastSeen" > p."reportedAt" AND p."expiresLedger" < ${currentLedger + renewLedgers}::int)
  )`;
}

/** Whether one address passes the reporting gate (also what /v1/check calls `listed`). */
export async function isReportable(address: string): Promise<boolean> {
  const rows = await prismaQuery.$queryRaw<{ ok: boolean }[]>`
    SELECT ${reportableSql()} AS ok FROM "Poisoner" p WHERE p."address" = ${address}`;
  return rows[0]?.ok === true;
}

/** Due, reportable poisoners: census funders' lookalikes first, then the most recently active. */
export async function selectCandidates(currentLedger: number, renewLedgers: number, limit: number): Promise<Candidate[]> {
  const rows = await prismaQuery.$queryRaw<
    { address: string; census: boolean; strong: boolean; suffix: boolean; muxed: boolean; memo_copy: boolean }[]
  >`
    WITH due AS (
      SELECT p."address", p."lastSeen", COALESCE(p."campaignId" IN (${Prisma.join(CENSUS_FUNDERS)}), false) AS census
      FROM "Poisoner" p
      WHERE ${dueSql(currentLedger, renewLedgers)} AND ${reportableSql()}
      ORDER BY census DESC, p."lastSeen" DESC
      LIMIT ${limit}
    )
    SELECT d."address", d.census,
           bool_or(e."tier" = 'STRONG') AS strong,
           bool_or(e."tier" = 'SUFFIX') AS suffix,
           bool_or(e."variant" = 'MUXED') AS muxed,
           bool_or(e."variant" = 'MEMO_COPY') AS memo_copy
    FROM due d
    JOIN "PoisonEvent" e ON e."poisoner" = d."address"
    GROUP BY d."address", d.census, d."lastSeen"
    ORDER BY d.census DESC, d."lastSeen" DESC`;
  return rows.map((r) => ({
    address: r.address,
    census: r.census,
    variant: variantFlags({ strong: r.strong, suffix: r.suffix, muxed: r.muxed, memoCopy: r.memo_copy }),
  }));
}

/** How many reportable poisoners are due right now (the attestor's real backlog). */
export async function countDue(currentLedger: number, renewLedgers: number): Promise<number> {
  const [row] = await prismaQuery.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM "Poisoner" p
    WHERE ${dueSql(currentLedger, renewLedgers)} AND ${reportableSql()}`;
  return row?.n ?? 0;
}

export interface BreakerInput {
  plan: PlannedCall[];
  candidates: Candidate[];
  due: number;
  /** Due counts seen in the last hour, oldest first. */
  history: number[];
  maxNonCensus: number;
  backlogFactor: number;
}

/**
 * Circuit breaker: refuse a run that would list many addresses outside census campaigns, or whose due backlog
 * suddenly jumps above `backlogFactor` times its trailing average. Either points at a detector regression or
 * a framing wave rather than poisoners, and listing is the step with the largest blast radius.
 */
export function breakerTrip(b: BreakerInput): string | null {
  const planned = new Set(b.plan.flatMap((c) => c.addrs));
  const nonCensus = b.candidates.filter((c) => planned.has(c.address) && !c.census).length;
  if (nonCensus > b.maxNonCensus) return `would list ${nonCensus} addresses outside census campaigns (max ${b.maxNonCensus})`;
  if (b.history.length >= 3) {
    const avg = b.history.reduce((a, n) => a + n, 0) / b.history.length;
    if (b.due > 100 && b.due > b.backlogFactor * Math.max(avg, 1)) {
      return `due backlog ${b.due} is over ${b.backlogFactor}x its hourly average ${Math.round(avg)}`;
    }
  }
  return null;
}

/** Persist a confirmed report: tx hash and per-address expiry (from the Reported events, else computed). */
export async function recordReport(
  call: PlannedCall,
  result: { txHash: string; ledger: number; expires: Map<string, number> },
  lifetime: number
): Promise<void> {
  const addrs = [...call.addrs].sort();
  const expires = addrs.map((a) => result.expires.get(a) ?? result.ledger + lifetime);
  await prismaQuery.$executeRaw`
    UPDATE "Poisoner" p SET
      "reportedAt" = now(),
      "reportTxHash" = ${result.txHash},
      "expiresLedger" = CASE WHEN p."reportRegistry" IS NOT DISTINCT FROM ${REGISTRY_CONTRACT_ID}
                             THEN GREATEST(COALESCE(p."expiresLedger", 0), u.expires) ELSE u.expires END,
      "reportVariant" = ${call.variant},
      "reportRegistry" = ${REGISTRY_CONTRACT_ID},
      "updatedAt" = now()
    FROM unnest(${addrs}::text[], ${expires}::int[]) AS u(address, expires)
    WHERE p."address" = u.address`;
}
