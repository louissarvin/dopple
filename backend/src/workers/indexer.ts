import cron from 'node-cron';
import { prismaQuery } from '../lib/prisma.ts';
import { logger } from '../lib/logger.ts';
import { rpc, isEventsCursor, type EventsPage } from '../lib/stellar/rpc.ts';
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

/** First live ledger: a little behind the tip so the matcher has recent payments to compare against. */
async function ensureCursor(): Promise<State> {
  const existing = await prismaQuery.indexerCursor.findUnique({ where: { id: LIVE_CURSOR } });
  // Cursors from the earlier getTransactions indexer are not valid getEvents cursors: resume by ledger.
  if (existing) return { ledger: existing.ledger, cursor: isEventsCursor(existing.cursor) ? existing.cursor : null };
  const health = await rpc.getHealth();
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

function fetchPage(state: State): Promise<EventsPage> {
  const p = rpc.getTransferEvents(state.cursor ? { cursor: state.cursor } : { startLedger: state.ledger }, EVENTS_PAGE_LIMIT);
  p.catch(() => undefined); // an abandoned prefetch must not surface as an unhandled rejection
  return p;
}

const tailChain = async (): Promise<void> => {
  if (isRunning) {
    log.debug('previous run still active, skipping');
    return;
  }
  isRunning = true;
  try {
    let state = await ensureCursor();
    let events = 0;
    let pages = 0;
    let next = fetchPage(state);
    for (; pages < INDEXER_MAX_PAGES_PER_RUN && !isStopping(); pages++) {
      let page: EventsPage;
      const waitStart = performance.now();
      try {
        page = await next;
      } catch (err) {
        if (!/must be between|out of range/i.test((err as Error).message)) throw err;
        const health = await rpc.getHealth();
        if (retentionAction(state.ledger, health.oldestLedger) === 'retry') {
          // Ahead of a lagging provider, not behind retention: wait for it rather than re-ingesting 7 days.
          log.warn({ ledger: state.ledger, provider: rpc.currentHost(), latest: health.latestLedger }, 'cursor ahead of provider, retrying later');
          break;
        }
        log.error({ from: state.ledger, to: health.oldestLedger }, 'live cursor fell out of RPC retention, gap recorded');
        state = { ledger: health.oldestLedger, cursor: null };
        recent.reset(); // the window no longer continues from what is in memory
        next = fetchPage(state);
        continue;
      }
      if (lastLatest !== null && page.latestLedger < lastLatest) {
        log.warn({ latest: page.latestLedger, previous: lastLatest, provider: rpc.currentHost() }, 'provider latestLedger went backwards');
      }
      lastLatest = page.latestLedger;
      const full = page.events.length === EVENTS_PAGE_LIMIT;
      const { kept, cursor } = full ? trimPartialOp(page.events) : { kept: page.events, cursor: null };
      const after: State = { ledger: kept.at(-1)?.ledger ?? state.ledger, cursor: cursor ?? (page.cursor || state.cursor) };
      // Fetch the next page while this one is written; RPC and Postgres latency overlap.
      if (full) next = fetchPage(after);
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
      if (!full) break;
    }
    log.debug({ pages, events, ledger: state.ledger }, 'tail run finished');
  } catch (error) {
    log.error({ err: error }, 'tail run failed');
  } finally {
    isRunning = false;
  }
};

export const startIndexerWorker = (): void => {
  log.info('scheduled every 5 s');
  cron.schedule('*/5 * * * * *', tailChain, { name: 'indexer' });
  void tailChain();
};
