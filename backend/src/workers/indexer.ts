import cron from 'node-cron';
import { prismaQuery } from '../lib/prisma.ts';
import { logger } from '../lib/logger.ts';
import { rpc, isEventsCursor, type EventsPage, type StellarRpc } from '../lib/stellar/rpc.ts';
import { ingestEvents, trimPartialOp } from '../services/ingest.ts';
import { readMaxLoopStall } from '../lib/loopLag.ts';
import {
  STRONG_WINDOW_SEC,
  SUFFIX_WINDOW_SEC,
  BACKFILL_SAFETY_LEDGERS,
  EVENTS_PAGE_LIMIT,
  INDEXER_MAX_PAGES_PER_RUN,
  INDEXER_START_LAG,
} from '../config/main-config.ts';
import { BACKFILL_CURSOR } from './backfill.ts';
import { isStopping } from './lifecycle.ts';
import { liveIsLagging, recordLive, persistLive } from './liveLag.ts';
import { RecentEdges } from '../services/recentEdges.ts';

export const LIVE_CURSOR = 'live';
const log = logger.child({ worker: 'indexer' });

let isRunning = false;
let lastLatest: number | null = null;
/** The tail's own last hour of edges: matching covered dust needs no DB probes. */
const recent = new RecentEdges(Math.max(STRONG_WINDOW_SEC, SUFFIX_WINDOW_SEC) * 1000);

/** Rewind only when the cursor is really behind RPC retention; an "out of range" from a lagging provider is retried. */
export function retentionAction(cursorLedger: number, oldestLedger: number): 'rewind' | 'retry' {
  return cursorLedger < oldestLedger ? 'rewind' : 'retry';
}

interface State {
  ledger: number;
  cursor: string | null;
}

/** The RPC calls the tail needs; injectable so the batch runner and tests can drive it. */
export type TailSource = Pick<StellarRpc, 'getHealth' | 'getTransferEvents' | 'currentHost'>;

/** One tail run: `caughtUp` when the last page was short (at the tip); `failed` when the run threw. */
export interface TailResult {
  pages: number;
  events: number;
  ledger: number | null;
  latest: number | null;
  caughtUp: boolean;
  failed: boolean;
}

/** First live ledger: a little behind the tip so the matcher has recent payments to compare against. */
async function ensureCursor(source: TailSource): Promise<State> {
  const existing = await prismaQuery.indexerCursor.findUnique({ where: { id: LIVE_CURSOR } });
  // Cursors from the earlier getTransactions indexer are not valid getEvents cursors: resume by ledger.
  if (existing) return { ledger: existing.ledger, cursor: isEventsCursor(existing.cursor) ? existing.cursor : null };
  const health = await source.getHealth();
  const ledger = Math.max(health.oldestLedger, health.latestLedger - INDEXER_START_LAG);
  // The backfill walks down from exactly where the live tail starts, so the two never leave a gap.
  await prismaQuery.$transaction([
    prismaQuery.indexerCursor.create({ data: { id: LIVE_CURSOR, ledger, cursor: null } }),
    prismaQuery.indexerCursor.upsert({
      where: { id: BACKFILL_CURSOR },
      create: { id: BACKFILL_CURSOR, ledger, floor: health.oldestLedger + BACKFILL_SAFETY_LEDGERS },
      update: {},
    }),
  ]);
  log.info({ ledger, latest: health.latestLedger }, 'live cursor initialised');
  return { ledger, cursor: null };
}

function fetchPage(source: TailSource, state: State): Promise<EventsPage> {
  const p = source.getTransferEvents(state.cursor ? { cursor: state.cursor } : { startLedger: state.ledger }, EVENTS_PAGE_LIMIT);
  p.catch(() => undefined); // an abandoned prefetch must not surface as an unhandled rejection
  return p;
}

/** Tail up to INDEXER_MAX_PAGES_PER_RUN pages from the saved cursor; every page commits with its cursor. */
export const runTail = async (source: TailSource = rpc): Promise<TailResult> => {
  const result: TailResult = { pages: 0, events: 0, ledger: null, latest: null, caughtUp: false, failed: false };
  if (isRunning) {
    log.debug('previous run still active, skipping');
    return result;
  }
  isRunning = true;
  try {
    let state = await ensureCursor(source);
    let events = 0;
    let pages = 0;
    let next = fetchPage(source, state);
    for (; pages < INDEXER_MAX_PAGES_PER_RUN && !isStopping(); pages++) {
      let page: EventsPage;
      const waitStart = performance.now();
      try {
        page = await next;
      } catch (err) {
        if (!/must be between|out of range/i.test((err as Error).message)) throw err;
        const health = await source.getHealth();
        if (retentionAction(state.ledger, health.oldestLedger) === 'retry') {
          // Ahead of a lagging provider, not behind retention: wait for it rather than re-ingesting 7 days.
          log.warn({ ledger: state.ledger, provider: source.currentHost(), latest: health.latestLedger }, 'cursor ahead of provider, retrying later');
          break;
        }
        log.error({ from: state.ledger, to: health.oldestLedger }, 'live cursor fell out of RPC retention, gap recorded');
        state = { ledger: health.oldestLedger, cursor: null };
        recent.reset(); // the window no longer continues from what is in memory
        next = fetchPage(source, state);
        continue;
      }
      if (lastLatest !== null && page.latestLedger < lastLatest) {
        log.warn({ latest: page.latestLedger, previous: lastLatest, provider: source.currentHost() }, 'provider latestLedger went backwards');
      }
      lastLatest = page.latestLedger;
      const full = page.events.length === EVENTS_PAGE_LIMIT;
      const { kept, cursor } = full ? trimPartialOp(page.events) : { kept: page.events, cursor: null };
      const after: State = { ledger: kept.at(-1)?.ledger ?? state.ledger, cursor: cursor ?? (page.cursor || state.cursor) };
      // Fetch the next page while this one is written; RPC and Postgres latency overlap.
      if (full) next = fetchPage(source, after);
      const rpcWaitMs = Math.round(performance.now() - waitStart);
      const writeStart = performance.now();
      const stats = await ingestEvents(kept, { id: LIVE_CURSOR, ...after }, undefined, recent);
      recordLive(page.latestLedger, after.ledger);
      // Only the api process reads it; a failed write must not stop the tail.
      await persistLive(page.latestLedger).catch((err: Error) => log.warn({ err: err.message }, 'live tip not persisted'));
      // Per-page split of RPC wait vs DB write, so a lag can be attributed instead of guessed.
      const timing = {
        rpcWaitMs,
        ingestMs: Math.round(performance.now() - writeStart),
        matchMs: stats.matchMs,
        writeMs: stats.writeMs,
        dust: stats.dust,
        dustFromMemory: stats.dustFromMemory,
        edgesDeduped: stats.edgesDeduped,
        events: kept.length,
        edges: stats.edges,
        ledgers: (kept.at(-1)?.ledger ?? state.ledger) - (kept[0]?.ledger ?? state.ledger),
        lag: page.latestLedger - after.ledger,
        loopMaxStallMs: readMaxLoopStall(),
      };
      if (liveIsLagging()) log.info(timing, 'tail page');
      else log.debug(timing, 'tail page');
      events += stats.events;
      state = after;
      result.latest = page.latestLedger;
      if (!full) {
        result.caughtUp = true;
        pages++;
        break;
      }
    }
    Object.assign(result, { pages, events, ledger: state.ledger });
    log.debug({ pages, events, ledger: state.ledger }, 'tail run finished');
  } catch (error) {
    result.failed = true;
    log.error({ err: error }, 'tail run failed');
  } finally {
    isRunning = false;
  }
  return result;
};

const tailChain = async (): Promise<void> => {
  await runTail();
};

export const startIndexerWorker = (): void => {
  log.info('scheduled every 5 s');
  cron.schedule('*/5 * * * * *', tailChain, { name: 'indexer' });
  void tailChain();
};
