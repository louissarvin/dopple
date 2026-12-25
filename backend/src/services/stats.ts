import { prismaQuery } from '../lib/prisma.ts';
import { currentLiveLag, type LiveLag } from '../workers/liveLag.ts';
import { REGISTRY_CONTRACT_ID, STATS_TTL_MS } from '../config/main-config.ts';
import { registryCounter, type OnChainListed } from './registryCount.ts';

/** Latest snapshot from the stats worker; the endpoint never runs the aggregates itself once one exists. */
let snapshot: { at: Date; value: Stats } | null = null;
let inflight: Promise<Stats> | null = null;
/** True where the stats worker refreshes the snapshot; otherwise (a serverless API) requests refresh it past STATS_TTL_MS. */
let workerRefreshes = false;

export function statsWorkerRunning(): void {
  workerRefreshes = true;
}

export interface Stats {
  events: { total: number; last24h: number; byVariant24h: Record<string, number>; byTier24h: Record<string, number> };
  poisoners: { total: number; active24h: number };
  targets24h: number;
  campaigns: number;
  losses: { count: number; xlm: string };
  latestEventAt: Date | null;
  /**
   * `reported`/`listed`: listings this node's attestor wrote (local DB, 0 on a fresh node).
   * `onChain`: live listings on the canonical registry from its own events, whoever wrote them; null until the first scan.
   */
  registry: { reported: number; listed: number; checkedLedger: number | null; onChain?: OnChainListed | null };
  indexer: {
    live: { ledger: number; updatedAt: Date } | null;
    backfill: { ledger: number; floor: number | null; done: boolean } | null;
    /** Planner estimate; exact counts on a large table are too slow for a public endpoint. */
    edgesEstimate: number;
    oldestEdgeAt: Date | null;
  };
}

async function compute(): Promise<Stats> {
  const since = new Date(Date.now() - 86_400_000);
  // One repeatable-read snapshot so the counters agree with each other while the indexer writes.
  const [total, last24h, byVariant, byTier, poisoners, active, targets, campaigns, losses, latest, live, backfill, est, oldest, reg] =
    await prismaQuery.$transaction([
      prismaQuery.poisonEvent.count(),
      prismaQuery.poisonEvent.count({ where: { ts: { gte: since } } }),
      prismaQuery.poisonEvent.groupBy({ by: ['variant'], where: { ts: { gte: since } }, _count: { _all: true } }),
      prismaQuery.poisonEvent.groupBy({ by: ['tier'], where: { ts: { gte: since } }, _count: { _all: true } }),
      prismaQuery.poisoner.count(),
      prismaQuery.poisoner.count({ where: { lastSeen: { gte: since } } }),
      prismaQuery.$queryRaw<{ n: number }[]>`SELECT count(DISTINCT "target")::int AS n FROM "PoisonEvent" WHERE "ts" >= ${since.toISOString()}::timestamp(3)`,
      prismaQuery.campaign.count(),
      prismaQuery.loss.aggregate({ _count: { _all: true }, _sum: { amount: true }, where: { asset: 'native' } }),
      prismaQuery.poisonEvent.findFirst({ orderBy: { ts: 'desc' }, select: { ts: true } }),
      prismaQuery.indexerCursor.findUnique({ where: { id: 'live' }, select: { ledger: true, updatedAt: true } }),
      prismaQuery.indexerCursor.findUnique({ where: { id: 'backfill' }, select: { ledger: true, floor: true, done: true } }),
      prismaQuery.$queryRaw<{ n: number }[]>`SELECT GREATEST(reltuples, 0)::bigint::int AS n FROM pg_class WHERE relname = 'PaymentEdge'`,
      prismaQuery.paymentEdge.findFirst({ orderBy: { ts: 'asc' }, select: { ts: true } }),
      prismaQuery.$queryRaw<{ reported: number; listed: number; checked: number | null }[]>`
        SELECT count(*) FILTER (WHERE p."reportRegistry" = ${REGISTRY_CONTRACT_ID})::int AS reported,
               count(*) FILTER (WHERE p."reportRegistry" = ${REGISTRY_CONTRACT_ID} AND p."suppressedAt" IS NULL
                                  AND p."expiresLedger" >= s.ledger)::int AS listed,
               max(s.ledger) AS checked
        FROM "Poisoner" p LEFT JOIN (SELECT "ledger" FROM "IndexerCursor" WHERE "id" = 'registry') s ON true`,
    ], { isolationLevel: 'RepeatableRead', timeout: 120_000, maxWait: 30_000 });
  return {
    events: {
      total,
      last24h,
      byVariant24h: Object.fromEntries(byVariant.map((v) => [v.variant, v._count._all])),
      byTier24h: Object.fromEntries(byTier.map((v) => [v.tier, v._count._all])),
    },
    poisoners: { total: poisoners, active24h: active },
    targets24h: targets[0]?.n ?? 0,
    campaigns,
    losses: { count: losses._count._all, xlm: (losses._sum.amount ?? 0).toString() },
    latestEventAt: latest?.ts ?? null,
    registry: { reported: reg[0]?.reported ?? 0, listed: reg[0]?.listed ?? 0, checkedLedger: reg[0]?.checked ?? null },
    indexer: { live, backfill, edgesEstimate: est[0]?.n ?? 0, oldestEdgeAt: oldest?.ts ?? null },
  };
}

/** Recompute the snapshot (stats worker). Concurrent callers share one computation. */
export function refreshStats(): Promise<Stats> {
  if (!inflight) {
    inflight = compute()
      .then((value) => {
        snapshot = { at: new Date(), value };
        return value;
      })
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}

/**
 * Feed counters for GET /v1/stats: the worker's snapshot, so a busy dashboard or a slow database never turns
 * into aggregate queries on the request path (doppel/07 L5). Before the first snapshot, wait for one.
 */
export async function getStats(): Promise<Stats & { computedAt: Date; live: LiveLag }> {
  if (!snapshot || (!workerRefreshes && Date.now() - snapshot.at.getTime() > STATS_TTL_MS)) await refreshStats();
  // The snapshot is up to a minute old; the live tail position is read fresh (tip minus live ledger).
  const live = await currentLiveLag();
  const value = snapshot!.value;
  // Without the stats worker, the registry count is the one the batch worker last saved.
  const onChain = workerRefreshes ? registryCounter.value : await registryCounter.savedValue(STATS_TTL_MS).catch(() => null);
  return { ...value, registry: { ...value.registry, onChain }, computedAt: snapshot!.at, live };
}
