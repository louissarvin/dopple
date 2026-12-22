import { suffixKey } from '@doppel/check';
import { Prisma, prismaQuery } from '../lib/prisma.ts';
import { logger } from '../lib/logger.ts';
import { decodeTransaction, decodeTransferEvent, type DecodedMerge } from '../lib/stellar/decode.ts';
import type { RpcEvent, RpcTransaction } from '../lib/stellar/rpc.ts';
import { DUST_MAX, STRONG_WINDOW_SEC, SUFFIX_WINDOW_SEC } from '../config/main-config.ts';
import {
  candidateKeys,
  isDust,
  isEdge,
  matchDust,
  type DetectOptions,
  type EdgeLike,
  type PoisonMatch,
  type Transfer,
} from './detect.ts';
import { edgeKey, type RecentEdges } from './recentEdges.ts';

export const DETECT_OPTIONS: DetectOptions = {
  dustMax: DUST_MAX,
  strongWindowSec: STRONG_WINDOW_SEC,
  suffixWindowSec: SUFFIX_WINDOW_SEC,
};

export interface CursorUpdate {
  id: string;
  ledger: number;
  cursor: string | null;
}

export interface IngestStats {
  /** Transactions or events in the page. */
  items: number;
  decodeErrors: number;
  edges: number;
  dust: number;
  origins: number;
  merges: number;
  events: number;
  /** Candidate lookup and matching vs the write transaction, in ms. */
  matchMs: number;
  writeMs: number;
  /** Dust matched from the in-memory window instead of DB probes. */
  dustFromMemory: number;
  /** Repeated edges skipped by dedupeEdges. */
  edgesDeduped: number;
}

export interface Split {
  edges: Transfer[];
  dust: Transfer[];
  merges: (DecodedMerge & { ledger: number; ts: Date; txHash: string })[];
  decodeErrors: number;
}

/**
 * Split a getEvents page into real edges and dust.
 * - Path payments emit hop pairs with makers or pools, all touching the sender, then the delivery
 *   sender -> destination (verified on mainnet). Only the delivery is an edge, so makers are not
 *   counterparties; self-loop arbitrage yields none.
 * - Dust must be the only event of its operation (pool sides included): poisoners send plain payments.
 * Merges and create_account are not distinguishable here; attribution confirms them with getTransaction.
 */
export function splitEvents(events: RpcEvent[], opts: DetectOptions = DETECT_OPTIONS): Split {
  const out: Split = { edges: [], dust: [], merges: [], decodeErrors: 0 };
  return groupOps(events.map((ev) => decodeOne(ev, out)), events, out, opts);
}

/** Events decoded between event loop yields: a whole page decoded at once stalled HTTP for seconds. */
const DECODE_SLICE = 50;

/** splitEvents for the workers: same result, but yields to the event loop every DECODE_SLICE events. */
export async function splitEventsYielding(events: RpcEvent[], opts: DetectOptions = DETECT_OPTIONS): Promise<Split> {
  const out: Split = { edges: [], dust: [], merges: [], decodeErrors: 0 };
  const decoded: (Transfer | null)[] = [];
  for (let i = 0; i < events.length; i++) {
    if (i > 0 && i % DECODE_SLICE === 0) await yieldToLoop();
    decoded.push(decodeOne(events[i]!, out));
  }
  return groupOps(decoded, events, out, opts);
}

export const yieldToLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

function decodeOne(ev: RpcEvent, out: Split): Transfer | null {
  try {
    return decodeTransferEvent(ev);
  } catch (err) {
    out.decodeErrors++;
    logger.warn({ eventId: ev.id, txHash: ev.txHash, err: (err as Error).message }, 'event decode failed');
    return null;
  }
}

function groupOps(decoded: (Transfer | null)[], events: RpcEvent[], out: Split, opts: DetectOptions): Split {
  const ops = new Map<string, { raw: number; transfers: Transfer[] }>();
  for (const [i, ev] of events.entries()) {
    const key = `${ev.txHash}:${ev.operationIndex}`;
    let op = ops.get(key);
    if (!op) ops.set(key, (op = { raw: 0, transfers: [] }));
    op.raw++;
    const t = decoded[i];
    if (t) op.transfers.push(t);
  }
  for (const { raw, transfers } of ops.values()) {
    const last = transfers.at(-1);
    if (!last) continue;
    if (raw === 1) {
      if (isDust(last, opts.dustMax)) out.dust.push(last);
      else if (isEdge(last, opts.dustMax)) out.edges.push(last);
      continue;
    }
    // A path payment's events all touch its source. Self-loop arbitrage has no delivery event at all.
    const source = [last.from, last.to].find((a) => transfers.every((t) => t.from === a || t.to === a));
    const kept = source === undefined ? transfers : last.from === source ? [last] : [];
    for (const t of kept) if (isEdge(t, opts.dustMax)) out.edges.push(t);
  }
  return out;
}

/**
 * A full getEvents page can end partway through one operation's events (a path payment's hops without
 * its delivery, or a lone trailing fragment that would look like dust). Drop that last operation and resume
 * from the id of the last event kept: an event id is a valid getEvents cursor (verified on mainnet).
 */
export function trimPartialOp(events: RpcEvent[]): { kept: RpcEvent[]; cursor: string | null } {
  const last = events.at(-1);
  if (!last) return { kept: events, cursor: null };
  let i = events.length;
  while (i > 0 && events[i - 1]!.txHash === last.txHash && events[i - 1]!.operationIndex === last.operationIndex) i--;
  if (i === 0) return { kept: events, cursor: null }; // one giant operation: nothing safe to cut
  return { kept: events.slice(0, i), cursor: events[i - 1]!.id };
}

/** Decode transactions (getTransaction lookups, recorded fixtures) into edges, dust and merges. */
export function splitPage(txs: RpcTransaction[], opts: DetectOptions = DETECT_OPTIONS): Split {
  const out: Split = { edges: [], dust: [], merges: [], decodeErrors: 0 };
  for (const t of txs) {
    try {
      const d = decodeTransaction(t);
      if (!d.ok) continue;
      for (const tr of d.transfers) {
        const full: Transfer = { ...tr, ledger: d.ledger, ts: d.ts, txHash: d.txHash };
        if (isDust(tr, opts.dustMax)) out.dust.push(full);
        else if (isEdge(tr, opts.dustMax)) out.edges.push(full);
      }
      for (const m of d.merges) out.merges.push({ ...m, ledger: d.ledger, ts: d.ts, txHash: d.txHash });
    } catch (err) {
      out.decodeErrors++;
      logger.warn({ txHash: t.txHash, ledger: t.ledger, err: (err as Error).message }, 'transaction decode failed');
    }
  }
  return out;
}

/**
 * Bulk insert edges with one statement of column arrays. Hot path: Prisma's createMany compiles a
 * per-row query on the main thread, which starved the event loop at ~160 edges a page. Still fully parameterized.
 * `ts` is a UTC ISO string cast to timestamp, matching how Prisma stores DateTime, independent of session time zone.
 */
function insertEdges(unsorted: Transfer[]) {
  // Id order makes overlapping backfill segments take row locks in the same order (no deadlocks).
  const edges = [...unsorted].sort(byId);
  const col = <T>(f: (t: Transfer) => T): T[] => edges.map(f);
  return prismaQuery.$executeRaw`
    INSERT INTO "PaymentEdge"
      ("id", "kind", "from", "fromMuxed", "to", "toMuxed", "fromSuf", "toSuf", "amount", "asset",
       "memoType", "memo", "ledger", "ts", "txHash")
    SELECT * FROM unnest(
      ${col((t) => t.id)}::text[], ${col((t) => t.kind)}::text[], ${col((t) => t.from)}::text[],
      ${col((t) => t.fromMuxed)}::text[], ${col((t) => t.to)}::text[], ${col((t) => t.toMuxed)}::text[],
      ${col((t) => suffixKey(t.from))}::text[], ${col((t) => suffixKey(t.to))}::text[],
      ${col((t) => t.amount)}::numeric[], ${col((t) => t.asset)}::text[], ${col((t) => t.memo?.type ?? null)}::text[],
      ${col((t) => t.memo?.value ?? null)}::text[], ${col((t) => t.ledger)}::int[], ${col((t) => t.ts.toISOString())}::timestamp(3)[],
      ${col((t) => t.txHash)}::text[]
    )
    ON CONFLICT ("id") DO NOTHING`;
}

const CHUNK = 250;

const byId = (a: { id: string }, b: { id: string }): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function chunks<T>(xs: T[], n = CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

/** Candidate probes per query: each is two index lookups on the suffix indexes. */
const PROBE_CHUNK = 500;

/**
 * Load stored edges that could be the real payment a dust transfer imitates (indexed suffix lookups).
 * Raw SQL over unnest arrays: a Prisma OR of hundreds of branches compiled for seconds on the main thread.
 */
async function storedCandidates(dust: Transfer[], maxWindowSec: number): Promise<EdgeLike[]> {
  const seen = new Set<string>();
  const probes: { target: string; suf: string; gte: string; lte: string }[] = [];
  for (const d of dust) {
    const { target, suf } = candidateKeys(d);
    const key = `${target}|${suf}|${d.ts.getTime()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    probes.push({ target, suf, gte: new Date(d.ts.getTime() - maxWindowSec * 1000).toISOString(), lte: d.ts.toISOString() });
  }
  const rows: EdgeLike[] = [];
  for (const part of chunks(probes, PROBE_CHUNK)) {
    rows.push(
      ...(await prismaQuery.$queryRaw<EdgeLike[]>`
        SELECT DISTINCT ON (e."id") e."id", e."from", e."fromMuxed", e."to", e."toMuxed", e."memoType", e."memo", e."ts", e."txHash"
        FROM unnest(
          ${part.map((p) => p.target)}::text[], ${part.map((p) => p.suf)}::bpchar[],
          ${part.map((p) => p.gte)}::timestamp(3)[], ${part.map((p) => p.lte)}::timestamp(3)[]
        ) AS c(target, suf, gte, lte)
        CROSS JOIN LATERAL (
          SELECT * FROM "PaymentEdge" x WHERE x."from" = c.target AND x."toSuf" = c.suf AND x."ts" BETWEEN c.gte AND c.lte
          UNION ALL
          SELECT * FROM "PaymentEdge" x WHERE x."to" = c.target AND x."fromSuf" = c.suf AND x."ts" BETWEEN c.gte AND c.lte
        ) e`)
    );
  }
  return rows;
}

function asEdge(t: Transfer): EdgeLike {
  return {
    id: t.id,
    from: t.from,
    fromMuxed: t.fromMuxed,
    to: t.to,
    toMuxed: t.toMuxed,
    memoType: t.memo?.type ?? null,
    memo: t.memo?.value ?? null,
    ts: t.ts,
    txHash: t.txHash,
  };
}

/**
 * Match every dust transfer of a page against earlier edges plus the page's own (not yet stored). With a
 * `recent` window (live tail), dust whose whole detection window is in memory needs no DB probe at all;
 * only the rest is looked up in Postgres.
 */
export async function matchPage(
  split: Split,
  opts: DetectOptions = DETECT_OPTIONS,
  recent?: RecentEdges
): Promise<{ matches: PoisonMatch[]; fromMemory: number }> {
  if (!split.dust.length) return { matches: [], fromMemory: 0 };
  const covered = recent ? split.dust.filter((d) => recent.covers(d.ts)) : [];
  const uncovered = recent ? split.dust.filter((d) => !recent.covers(d.ts)) : split.dust;
  const stored = uncovered.length ? await storedCandidates(uncovered, Math.max(opts.strongWindowSec, opts.suffixWindowSec)) : [];

  const byTarget = new Map<string, Map<string, EdgeLike>>();
  const index = (e: EdgeLike) => {
    for (const k of [e.from, e.to]) {
      let m = byTarget.get(k);
      if (!m) byTarget.set(k, (m = new Map()));
      m.set(e.id, e);
    }
  };
  for (const e of [...stored, ...split.edges.map(asEdge)]) index(e);
  if (recent) for (const d of covered) for (const e of recent.edgesOf(d.to)) index(e);

  const matches: PoisonMatch[] = [];
  for (const d of split.dust) {
    const candidates = byTarget.get(d.to);
    const m = candidates ? matchDust(d, candidates.values(), opts) : null;
    if (m) matches.push(m);
  }
  return { matches, fromMemory: covered.length };
}

function eventRow(m: PoisonMatch) {
  return {
    id: m.dust.id,
    poisoner: m.dust.from,
    poisonerMuxed: m.dust.fromMuxed,
    target: m.dust.to,
    imitates: m.imitates,
    variant: m.variant,
    tier: m.match.tier,
    pre: m.match.pre,
    suf: m.match.suf,
    direction: m.direction,
    amount: m.dust.amount,
    asset: m.dust.asset,
    memoType: m.dust.memo?.type ?? null,
    memo: m.dust.memo?.value ?? null,
    delaySec: m.delaySec,
    txHash: m.dust.txHash,
    realTxHash: m.edge.txHash,
    realEdgeId: m.edge.id,
    ledger: m.dust.ledger,
    ts: m.dust.ts,
  };
}

// The inserts below use unnest arrays like insertEdges: createMany compiled each page's rows on the main thread.

function insertOrigins(unsorted: Transfer[]) {
  const rows = [...unsorted].sort(byId);
  return prismaQuery.$executeRaw`
    INSERT INTO "AccountOrigin" ("id", "account", "funder", "startingBalance", "ledger", "ts", "txHash")
    SELECT * FROM unnest(
      ${rows.map((o) => o.id)}::text[], ${rows.map((o) => o.to)}::text[], ${rows.map((o) => o.from)}::text[],
      ${rows.map((o) => o.amount)}::numeric[], ${rows.map((o) => o.ledger)}::int[],
      ${rows.map((o) => o.ts.toISOString())}::timestamp(3)[], ${rows.map((o) => o.txHash)}::text[]
    )
    ON CONFLICT ("id") DO NOTHING`;
}

function insertMerges(unsorted: Split['merges']) {
  const rows = [...unsorted].sort(byId);
  return prismaQuery.$executeRaw`
    INSERT INTO "AccountMerge" ("id", "account", "into", "amount", "ledger", "ts", "txHash")
    SELECT * FROM unnest(
      ${rows.map((m) => m.id)}::text[], ${rows.map((m) => m.account)}::text[], ${rows.map((m) => m.into)}::text[],
      ${rows.map((m) => m.amount)}::numeric[], ${rows.map((m) => m.ledger)}::int[],
      ${rows.map((m) => m.ts.toISOString())}::timestamp(3)[], ${rows.map((m) => m.txHash)}::text[]
    )
    ON CONFLICT ("id") DO NOTHING`;
}

function insertPoisonEvents(matches: PoisonMatch[]) {
  const rows = matches.map(eventRow).sort(byId);
  const col = <T>(f: (r: (typeof rows)[number]) => T): T[] => rows.map(f);
  return prismaQuery.$executeRaw`
    INSERT INTO "PoisonEvent"
      ("id", "poisoner", "poisonerMuxed", "target", "imitates", "variant", "tier", "pre", "suf", "direction",
       "amount", "asset", "memoType", "memo", "delaySec", "txHash", "realTxHash", "realEdgeId", "ledger", "ts")
    SELECT * FROM unnest(
      ${col((r) => r.id)}::text[], ${col((r) => r.poisoner)}::text[], ${col((r) => r.poisonerMuxed)}::text[],
      ${col((r) => r.target)}::text[], ${col((r) => r.imitates)}::text[], ${col((r) => r.variant)}::text[],
      ${col((r) => r.tier)}::text[], ${col((r) => r.pre)}::int[], ${col((r) => r.suf)}::int[], ${col((r) => r.direction)}::text[],
      ${col((r) => r.amount)}::numeric[], ${col((r) => r.asset)}::text[], ${col((r) => r.memoType)}::text[],
      ${col((r) => r.memo)}::text[], ${col((r) => r.delaySec)}::int[], ${col((r) => r.txHash)}::text[],
      ${col((r) => r.realTxHash)}::text[], ${col((r) => r.realEdgeId)}::text[], ${col((r) => r.ledger)}::int[],
      ${col((r) => r.ts.toISOString())}::timestamp(3)[]
    )
    ON CONFLICT ("id") DO NOTHING`;
}

/** Insert or widen poisoner rows in one statement; sorted so concurrent pages lock rows in the same order. */
function upsertPoisoners(matches: PoisonMatch[]) {
  const byAddr = new Map<string, { first: Date; last: Date }>();
  for (const m of matches) {
    const cur = byAddr.get(m.dust.from);
    const ts = m.dust.ts;
    if (!cur) byAddr.set(m.dust.from, { first: ts, last: ts });
    else {
      if (ts < cur.first) cur.first = ts;
      if (ts > cur.last) cur.last = ts;
    }
  }
  const rows = [...byAddr].sort(([a], [b]) => (a < b ? -1 : 1));
  return prismaQuery.$executeRaw`
    INSERT INTO "Poisoner" ("address", "firstSeen", "lastSeen", "hits", "updatedAt")
    SELECT a, f, l, 0, now() FROM unnest(
      ${rows.map(([a]) => a)}::text[],
      ${rows.map(([, v]) => v.first.toISOString())}::timestamp(3)[],
      ${rows.map(([, v]) => v.last.toISOString())}::timestamp(3)[]
    ) AS t(a, f, l)
    ON CONFLICT ("address") DO UPDATE SET
      "firstSeen" = LEAST("Poisoner"."firstSeen", EXCLUDED."firstSeen"),
      "lastSeen" = GREATEST("Poisoner"."lastSeen", EXCLUDED."lastSeen"),
      "updatedAt" = now()`;
}

/** Hits are recounted from stored events, so re-ingesting a page never double counts. */
function recountHits(addresses: string[]) {
  return prismaQuery.$executeRaw`
    UPDATE "Poisoner" p SET "hits" = c.n
    FROM (SELECT "poisoner", count(*)::int AS n FROM "PoisonEvent"
          WHERE "poisoner" IN (${Prisma.join(addresses)}) GROUP BY "poisoner") c
    WHERE p."address" = c."poisoner"`;
}

/** Repeats of the same payment within this window add nothing to detection, only write cost. */
export const EDGE_DEDUPE_MS = 120_000;

/**
 * Drop edges identical (parties, muxed ids, asset, memo) to one stored less than EDGE_DEDUPE_MS earlier, in
 * this page or (live tail) in memory. One token-spam pair alone was 44% of all edges, and 62% were repeats.
 * A match's delay can then be overstated by at most EDGE_DEDUPE_MS, and only for pairs repeating that often;
 * observed poisoning delays are 0 to 105 s against windows of 600 and 3,600 s.
 */
export const transferKey = (t: Transfer): string => edgeKey({ ...t, memo: t.memo?.value ?? null });

export function dedupeEdges(edges: Transfer[], recent?: RecentEdges, withinMs: number = EDGE_DEDUPE_MS): Transfer[] {
  const last = new Map<string, number>();
  const kept: Transfer[] = [];
  for (const e of edges) {
    const key = transferKey(e);
    const t = e.ts.getTime();
    const prev = last.get(key) ?? recent?.lastSeen(key);
    if (prev !== undefined && t - prev >= 0 && t - prev < withinMs) continue;
    last.set(key, t);
    kept.push(e);
  }
  return kept;
}

/** Ingest one getEvents page (the production stream). The live tail passes its in-memory recent-edge window. */
export async function ingestEvents(events: RpcEvent[], cursor: CursorUpdate, opts: DetectOptions = DETECT_OPTIONS, recent?: RecentEdges) {
  const split = await splitEventsYielding(events, opts);
  const deduped = { ...split, edges: dedupeEdges(split.edges, recent) };
  return ingestSplit(deduped, events.length, cursor, opts, recent, events[0] ? new Date(events[0].ledgerClosedAt) : null, split.edges.length);
}

/** Ingest decoded transactions (recorded fixtures and transaction lookups). */
export function ingestTransactions(txs: RpcTransaction[], cursor: CursorUpdate, opts: DetectOptions = DETECT_OPTIONS) {
  return ingestSplit(splitPage(txs, opts), txs.length, cursor, opts);
}

/**
 * Persist one page atomically: edges, create_account origins, merges, detected poison events and the
 * cursor. Matching runs first (stored edges plus this page's), so all writes go in one batched
 * transaction without interactive round trips.
 */
async function ingestSplit(
  split: Split,
  items: number,
  cursor: CursorUpdate,
  opts: DetectOptions,
  recent?: RecentEdges,
  pageStart: Date | null = null,
  edgesBeforeDedupe: number = split.edges.length
): Promise<IngestStats> {
  const origins = split.edges.filter((e) => e.kind === 'create_account');
  const matchStart = performance.now();
  const { matches: events, fromMemory } = await matchPage(split, opts, recent);
  const matchMs = Math.round(performance.now() - matchStart);
  const writeStart = performance.now();

  const writes: Prisma.PrismaPromise<unknown>[] = chunks(split.edges, 1000).map((part) => insertEdges(part));
  if (origins.length) writes.push(insertOrigins(origins));
  if (split.merges.length) writes.push(insertMerges(split.merges));
  if (events.length) {
    writes.push(
      upsertPoisoners(events),
      insertPoisonEvents(events),
      recountHits([...new Set(events.map((m) => m.dust.from))].sort())
    );
  }
  writes.push(
    prismaQuery.indexerCursor.upsert({
      where: { id: cursor.id },
      create: { id: cursor.id, ledger: cursor.ledger, cursor: cursor.cursor },
      update: { ledger: cursor.ledger, cursor: cursor.cursor },
    })
  );
  // Prisma's 5 s default is too tight when backfill segments and the live tail write concurrently.
  await prismaQuery.$transaction(writes, { timeout: 60_000, maxWait: 15_000 });
  const writeMs = Math.round(performance.now() - writeStart);
  // Only after the commit: memory must never hold edges the database does not.
  if (recent && pageStart) recent.add(split.edges.map(asEdge), pageStart, split.edges.map(transferKey));

  for (const m of events) {
    logger.info(
      {
        tx: m.dust.txHash,
        real: m.edge.txHash,
        poisoner: m.dust.from,
        target: m.dust.to,
        imitates: m.imitates,
        tier: m.match.tier,
        variant: m.variant,
        delaySec: m.delaySec,
      },
      'poison event'
    );
  }

  return {
    items,
    decodeErrors: split.decodeErrors,
    edges: split.edges.length,
    dust: split.dust.length,
    origins: origins.length,
    merges: split.merges.length,
    events: events.length,
    matchMs,
    writeMs,
    dustFromMemory: fromMemory,
    edgesDeduped: edgesBeforeDedupe - split.edges.length,
  };
}
