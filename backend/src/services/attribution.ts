import { Prisma, prismaQuery } from '../lib/prisma.ts';
import { logger } from '../lib/logger.ts';
import { lookupCreator, lookupLifecycle } from '../lib/stellar/horizon.ts';
import { decodeTransaction, type DecodedTx } from '../lib/stellar/decode.ts';
import { lookupRpc, type RpcTransaction } from '../lib/stellar/rpc.ts';
import { getDirectory } from '../lib/stellar/directory.ts';
import { LOSS_MIN_XLM } from '../config/main-config.ts';
import { FLAG_TAGS } from '@doppel/check';

export interface Attribution {
  funder: string | null;
  funderSource: 'create_account' | 'account_merge' | 'horizon' | null;
  mergedInto: string | null;
  /** Creation time of the lifecycle that first dusted; unknown when only a merge was found. */
  accountCreatedAt: Date | null;
}

/** Decode one transaction from RPC (7-day window); null when it is outside the window or failed. */
async function fetchDecoded(txHash: string): Promise<DecodedTx | null> {
  const t = await lookupRpc.getTransaction(txHash);
  if (t.status !== 'SUCCESS' || !t.envelopeXdr || !t.resultXdr) return null;
  return decodeTransaction({ ...(t as RpcTransaction), txHash });
}

/** Confirm with getTransaction that the latest inbound edge before `at` was the account's create_account. */
async function confirmOrigin(address: string, at: Date): Promise<{ funder: string; ts: Date } | null> {
  const edge = await prismaQuery.paymentEdge.findFirst({
    where: { to: address, ts: { lte: at } },
    orderBy: { ts: 'desc' },
    select: { txHash: true },
  });
  if (!edge) return null;
  const d = await fetchDecoded(edge.txHash);
  const c = d?.transfers.find((t) => t.kind === 'create_account' && t.to === address);
  if (!d || !c) return null;
  await prismaQuery.accountOrigin.createMany({
    data: [{ id: c.id, account: address, funder: c.from, startingBalance: c.amount, ledger: d.ledger, ts: d.ts, txHash: d.txHash }],
    skipDuplicates: true,
  });
  return { funder: c.from, ts: d.ts };
}

/** Confirm with getTransaction that the first outbound edge after `at` was the account's merge. */
async function confirmMerge(address: string, at: Date): Promise<string | null> {
  const edge = await prismaQuery.paymentEdge.findFirst({
    where: { from: address, ts: { gte: at } },
    orderBy: { ts: 'asc' },
    select: { txHash: true },
  });
  if (!edge) return null;
  const d = await fetchDecoded(edge.txHash);
  const m = d?.merges.find((x) => x.account === address);
  if (!d || !m) return null;
  await prismaQuery.accountMerge.createMany({
    data: [{ id: m.id, account: address, into: m.into, amount: m.amount, ledger: d.ledger, ts: d.ts, txHash: d.txHash }],
    skipDuplicates: true,
  });
  return m.into;
}

/**
 * Funder of a lookalike for the lifecycle in which it first dusted: the latest create_account at or
 * before that dust (a victim's later create_account must not count), else the account it merged into.
 * The event stream does not say which transfer was a create_account or a merge, so candidates are
 * confirmed with getTransaction, with Horizon as the fallback for lifecycles older than the RPC window.
 */
export async function attributeOne(address: string, firstSeen: Date): Promise<Attribution> {
  const [origin, merge] = await Promise.all([
    prismaQuery.accountOrigin.findFirst({
      where: { account: address, ts: { lte: firstSeen } },
      orderBy: { ts: 'desc' },
      select: { funder: true, ts: true },
    }),
    prismaQuery.accountMerge.findFirst({
      where: { account: address, ts: { gte: firstSeen } },
      orderBy: { ts: 'asc' },
      select: { into: true },
    }),
  ]);
  const created = origin ?? (await confirmOrigin(address, firstSeen));
  const mergedInto = merge?.into ?? (await confirmMerge(address, firstSeen));
  if (created) return { funder: created.funder, funderSource: 'create_account', mergedInto, accountCreatedAt: created.ts };

  const life = await lookupLifecycle(address, firstSeen);
  if (life.funder) {
    return {
      funder: life.funder,
      funderSource: 'horizon',
      mergedInto: mergedInto ?? life.mergedInto,
      accountCreatedAt: life.createdAt ? new Date(life.createdAt) : null,
    };
  }
  const into = mergedInto ?? life.mergedInto;
  return { funder: into, funderSource: into ? 'account_merge' : null, mergedInto: into, accountCreatedAt: null };
}

/** Run `fn` over `items` with at most `limit` in flight (RPC latency dominates attribution). */
async function pool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]!);
  });
  await Promise.all(lanes);
}

/**
 * The campaign a lookalike belongs to. Never from a merge alone: poisoners cash out into exchange deposit
 * accounts, which must not be labelled operators. Never an address on the never-report list or with a
 * Stellar Expert directory entry that is not hostile.
 */
export async function campaignFor(a: Attribution): Promise<string | null> {
  if (!a.funder || a.funderSource === 'account_merge') return null;
  return (await isServiceAddress(a.funder)) ? null : a.funder;
}

/** On the never-report list, or in the Stellar Expert directory with non-hostile tags. */
async function isServiceAddress(address: string): Promise<boolean> {
  const [excluded, dir] = await Promise.all([
    prismaQuery.reportExclusion.findUnique({ where: { address }, select: { address: true } }),
    prismaQuery.directoryEntry.findUnique({ where: { address }, select: { found: true, tags: true } }),
  ]);
  return Boolean(excluded) || Boolean(dir?.found && !dir.tags.some((t) => FLAG_TAGS.includes(t)));
}

/** Attribute poisoners that have not been attributed yet. RPC or Horizon failures leave the row for the next run. */
export async function attributePending(batch = 120, concurrency = 4): Promise<number> {
  const pending = await prismaQuery.poisoner.findMany({
    // Also rows attributed before accountCreatedAt existed; a merge-only result has no creation time and
    // drops out of this set, so the catch-up terminates.
    where: {
      suppressedAt: null,
      OR: [{ attributedAt: null }, { accountCreatedAt: null, funderSource: { in: ['create_account', 'horizon'] } }],
    },
    orderBy: { lastSeen: 'desc' },
    take: batch,
    select: { address: true, firstSeen: true },
  });
  let done = 0;
  await pool(pending, concurrency, async (p) => {
    try {
      const a = await attributeOne(p.address, p.firstSeen);
      const campaignId = await campaignFor(a);
      if (campaignId) {
        // Atomic, unlike Prisma upsert: parallel lanes often attribute to the same funder.
        const seen = p.firstSeen.toISOString();
        await prismaQuery.$executeRaw`
          INSERT INTO "Campaign" ("id", "firstSeen", "lastSeen", "updatedAt")
          VALUES (${campaignId}, ${seen}::timestamp(3), ${seen}::timestamp(3), now())
          ON CONFLICT ("id") DO NOTHING`;
      }
      await prismaQuery.poisoner.update({
        where: { address: p.address },
        data: { ...a, campaignId, attributedAt: new Date() },
      });
      done++;
    } catch (err) {
      logger.warn({ poisoner: p.address, err: (err as Error).message }, 'attribution failed, will retry');
    }
  });
  return done;
}

const LOSS_SWEEP = 'loss-sweep';
/** In-flight page transactions stamp createdAt at their start, so each sweep re-reads a margin. */
const SWEEP_OVERLAP_MS = 5 * 60_000;

/**
 * Losses: value sent to a detected poisoner by anyone but its operator (funder, campaign, other poisoners),
 * at or after its first dust. Native sends below LOSS_MIN_XLM are ignored, like the census.
 * Incremental: edges inserted since the last sweep, plus all edges of poisoners attributed since then
 * (backfill can store an edge before the dust that makes its recipient a poisoner). Idempotent.
 * The LIMIT in the lateral keeps it a per-poisoner index probe instead of a full edge scan.
 */
export async function recordLosses(): Promise<number> {
  const startedAt = new Date();
  const prev = await prismaQuery.indexerCursor.findUnique({ where: { id: LOSS_SWEEP }, select: { cursor: true } });
  const since = new Date(prev?.cursor ? Date.parse(prev.cursor) - SWEEP_OVERLAP_MS : 0).toISOString();
  const minXlm = new Prisma.Decimal(LOSS_MIN_XLM);

  const inserted = await prismaQuery.$executeRaw`
    WITH candidates AS (
      SELECT e.*, p."address" AS poisoner, p."funder", p."firstSeen"
      FROM "PaymentEdge" e
      JOIN "Poisoner" p ON p."address" = e."to"
      WHERE e."createdAt" >= ${since}::timestamp(3) AND p."attributedAt" IS NOT NULL
      UNION
      SELECT e.*, p."address", p."funder", p."firstSeen"
      FROM "Poisoner" p
      CROSS JOIN LATERAL (
        SELECT x.* FROM "PaymentEdge" x
        WHERE x."to" = p."address" AND x."ts" >= p."firstSeen"
        ORDER BY x."ts" LIMIT 1000
      ) e
      WHERE p."attributedAt" >= ${since}::timestamp(3)
    )
    INSERT INTO "Loss" ("id", "poisoner", "victim", "kind", "amount", "asset", "dusted", "txHash", "ledger", "ts")
    SELECT c."id", c.poisoner, c."from", c."kind", c."amount", c."asset",
           EXISTS (SELECT 1 FROM "PoisonEvent" pe
                   WHERE pe."poisoner" = c.poisoner AND pe."target" = c."from" AND pe."ts" <= c."ts"),
           c."txHash", c."ledger", c."ts"
    FROM candidates c
    WHERE c."ts" >= c."firstSeen"
      AND c."from" IS DISTINCT FROM c."funder"
      AND NOT EXISTS (SELECT 1 FROM "Campaign" k WHERE k."id" = c."from")
      AND NOT EXISTS (SELECT 1 FROM "Poisoner" q WHERE q."address" = c."from")
      AND (c."asset" <> 'native' OR c."amount" >= ${minXlm})
    ON CONFLICT ("id") DO NOTHING`;

  await prismaQuery.indexerCursor.upsert({
    where: { id: LOSS_SWEEP },
    create: { id: LOSS_SWEEP, ledger: 0, cursor: startedAt.toISOString() },
    update: { cursor: startedAt.toISOString() },
  });
  return inserted;
}

/** Losses from the event stream have kind `transfer`; learn the real op (e.g. create_account) via getTransaction. */
export async function classifyLosses(batch = 20): Promise<number> {
  const pending = await prismaQuery.loss.findMany({
    where: { kind: 'transfer' },
    orderBy: { ts: 'desc' },
    take: batch,
    select: { id: true, txHash: true, poisoner: true, victim: true },
  });
  let done = 0;
  for (const l of pending) {
    try {
      const d = await fetchDecoded(l.txHash);
      // Outside the RPC window the kind stays unknown rather than guessed.
      const op = d?.transfers.find((t) => t.to === l.poisoner && t.from === l.victim);
      await prismaQuery.loss.update({ where: { id: l.id }, data: { kind: op?.kind ?? 'unknown' } });
      done++;
    } catch (err) {
      logger.warn({ loss: l.id, err: (err as Error).message }, 'loss classification failed, will retry');
    }
  }
  return done;
}

/** Recompute campaign aggregates from poisoners, events and losses (idempotent). */
export async function refreshCampaigns(): Promise<void> {
  await prismaQuery.$executeRaw`
    UPDATE "Campaign" c SET
      "poisoners" = s.poisoners,
      "events" = s.events,
      "targets" = s.targets,
      "losses" = s.losses,
      "lossXlm" = s.loss_xlm,
      "firstSeen" = s.first_seen,
      "lastSeen" = s.last_seen,
      "updatedAt" = now()
    FROM (
      SELECT p."campaignId" AS id,
             count(DISTINCT p."address")::int AS poisoners,
             count(e."id")::int AS events,
             count(DISTINCT e."target")::int AS targets,
             min(p."firstSeen") AS first_seen,
             max(p."lastSeen") AS last_seen,
             COALESCE((SELECT count(*) FROM "Loss" l JOIN "Poisoner" lp ON lp."address" = l."poisoner"
                       WHERE lp."campaignId" = p."campaignId"), 0)::int AS losses,
             COALESCE((SELECT sum(l."amount") FROM "Loss" l JOIN "Poisoner" lp ON lp."address" = l."poisoner"
                       WHERE lp."campaignId" = p."campaignId" AND l."asset" = 'native'), 0) AS loss_xlm
      FROM "Poisoner" p
      LEFT JOIN "PoisonEvent" e ON e."poisoner" = p."address"
      WHERE p."campaignId" IS NOT NULL
      GROUP BY p."campaignId"
    ) s
    WHERE c."id" = s.id`;
}

/** Link funder families (who created each funder) and cache Stellar Expert tags for funders. */
export async function enrichCampaigns(batch = 10): Promise<void> {
  const fresh = await prismaQuery.campaign.findMany({
    where: { enrichedAt: null },
    orderBy: { lastSeen: 'desc' },
    take: batch,
    select: { id: true },
  });
  for (const c of fresh) {
    try {
      const local = await prismaQuery.accountOrigin.findFirst({
        where: { account: c.id },
        orderBy: { ts: 'asc' },
        select: { funder: true },
      });
      const creator = local?.funder ?? (await lookupCreator(c.id));
      // A family link only to another operator: a service that once funded the account is not a parent.
      const parent = creator && (await isServiceAddress(creator)) ? null : creator;
      await prismaQuery.campaign.update({ where: { id: c.id }, data: { parent, enrichedAt: new Date() } });
      await getDirectory(c.id);
    } catch (err) {
      logger.warn({ campaign: c.id, err: (err as Error).message }, 'campaign enrichment failed');
    }
  }
}
