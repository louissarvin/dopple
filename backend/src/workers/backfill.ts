import cron from 'node-cron';
import { prismaQuery } from '../lib/prisma.ts';
import { logger } from '../lib/logger.ts';
import { rpc, isEventsCursor, type EventsPage } from '../lib/stellar/rpc.ts';
import { ingestEvents, trimPartialOp } from '../services/ingest.ts';
import {
  BACKFILL_CONCURRENCY,
  BACKFILL_SAFETY_LEDGERS,
  BACKFILL_SEGMENT_LEDGERS,
  EVENTS_PAGE_LIMIT,
  STRONG_WINDOW_SEC,
  SUFFIX_WINDOW_SEC,
} from '../config/main-config.ts';
import { isStopping } from './lifecycle.ts';
import { liveIsLagging } from './liveLag.ts';

export const BACKFILL_CURSOR = 'backfill';
const SEGMENT_PREFIX = 'backfill:';
const log = logger.child({ worker: 'backfill' });

/**
 * Each segment also ingests the detection window before its start, so dust near a segment edge still
 * sees the payment it imitates even though older segments are walked later. Ledgers close every ~5 s.
 */
const OVERLAP_LEDGERS = Math.ceil(Math.max(STRONG_WINDOW_SEC, SUFFIX_WINDOW_SEC) / 5);

let isRunning = false;

const segmentId = (start: number, end: number): string => `${SEGMENT_PREFIX}${start}-${end}`;

function parseSegment(id: string): { start: number; end: number } | null {
  const m = /^backfill:(\d+)-(\d+)$/.exec(id);
  return m ? { start: Number(m[1]), end: Number(m[2]) } : null;
}

/** Ingest ledgers [start - overlap, end) forward, resumable through its own cursor row. */
async function runSegment(start: number, end: number, oldest: number): Promise<boolean> {
  const id = segmentId(start, end);
  let row =
    (await prismaQuery.indexerCursor.findUnique({ where: { id } })) ??
    (await prismaQuery.indexerCursor.create({
      data: { id, ledger: Math.max(oldest, start - OVERLAP_LEDGERS), cursor: null, floor: start },
    }));
  let events = 0;
  // endLedger bounds the first request; continuation cursors cannot carry it, so later pages are filtered.
  const fetch = (r: { ledger: number; cursor: string | null }): Promise<EventsPage> => {
    const p = rpc.getTransferEvents(
      isEventsCursor(r.cursor) ? { cursor: r.cursor } : { startLedger: r.ledger, endLedger: end },
      EVENTS_PAGE_LIMIT
    );
    p.catch(() => undefined); // an abandoned prefetch must not surface as an unhandled rejection
    return p;
  };
  let next = row.done ? null : fetch(row);
  while (!row.done && next) {
    // Yield to the live tail: resume this segment from its cursor on a later run.
    if (isStopping() || liveIsLagging()) return false;
    const page = await next;
    const inRange = page.events.filter((e) => e.ledger < end);
    const finished = inRange.length < page.events.length || page.events.length < EVENTS_PAGE_LIMIT;
    const { kept, cursor } = finished ? { kept: inRange, cursor: null } : trimPartialOp(inRange);
    const after = { ledger: kept.at(-1)?.ledger ?? row.ledger, cursor: cursor ?? page.cursor };
    next = finished ? null : fetch(after);
    const stats = await ingestEvents(kept, { id, ...after });
    events += stats.events;
    row = finished
      ? await prismaQuery.indexerCursor.update({ where: { id }, data: { done: true } })
      : { ...row, ...after };
  }
  log.info({ start, end, events }, 'segment done');
  return true;
}

async function runAll(segments: { start: number; end: number }[], oldest: number): Promise<boolean> {
  const results = await Promise.allSettled(segments.map((s) => runSegment(s.start, s.end, oldest)));
  let ok = true;
  for (const [i, r] of results.entries()) {
    if (r.status === 'rejected') {
      ok = false;
      log.error({ segment: segments[i], err: r.reason }, 'segment failed, will resume');
    } else if (!r.value) ok = false;
  }
  return ok;
}

/** Walk the RPC retention window (7 days) backwards once, newest segments first. */
const backfill = async (): Promise<void> => {
  if (isRunning) return;
  isRunning = true;
  try {
    const main = await prismaQuery.indexerCursor.findUnique({ where: { id: BACKFILL_CURSOR } });
    if (!main || main.done) return;
    if (liveIsLagging()) {
      log.debug('live tail is behind; backfill paused');
      return;
    }

    let health = await rpc.getHealth();
    const leftovers = (
      await prismaQuery.indexerCursor.findMany({ where: { id: { startsWith: SEGMENT_PREFIX }, done: false } })
    )
      .map((r) => parseSegment(r.id))
      .filter((s): s is { start: number; end: number } => s !== null);
    if (leftovers.length && !(await runAll(leftovers, health.oldestLedger))) return;

    let upper = Math.min(main.ledger, ...leftovers.map((s) => s.start));
    while (!isStopping()) {
      health = await rpc.getHealth();
      const floor = Math.max(main.floor ?? 0, health.oldestLedger + BACKFILL_SAFETY_LEDGERS);
      if (upper <= floor) {
        await prismaQuery.indexerCursor.update({ where: { id: BACKFILL_CURSOR }, data: { ledger: upper, done: true } });
        await prismaQuery.indexerCursor.deleteMany({ where: { id: { startsWith: SEGMENT_PREFIX }, done: true } });
        log.info({ floor }, 'backfill complete');
        return;
      }
      const segments: { start: number; end: number }[] = [];
      for (let i = 0, end = upper; i < BACKFILL_CONCURRENCY && end > floor; i++) {
        const start = Math.max(floor, end - BACKFILL_SEGMENT_LEDGERS);
        segments.push({ start, end });
        end = start;
      }
      log.info({ segments, floor, remaining: upper - floor }, 'backfilling');
      if (!(await runAll(segments, health.oldestLedger))) return;
      upper = Math.min(...segments.map((s) => s.start));
      await prismaQuery.$transaction([
        prismaQuery.indexerCursor.update({ where: { id: BACKFILL_CURSOR }, data: { ledger: upper } }),
        // Finished segment rows have served their purpose; the main row now records progress.
        prismaQuery.indexerCursor.deleteMany({ where: { id: { startsWith: SEGMENT_PREFIX }, done: true } }),
      ]);
    }
  } catch (error) {
    log.error({ err: error }, 'backfill run failed');
  } finally {
    isRunning = false;
  }
};

export const startBackfillWorker = (): void => {
  log.info({ segment: BACKFILL_SEGMENT_LEDGERS, concurrency: BACKFILL_CONCURRENCY }, 'scheduled every minute');
  cron.schedule('* * * * *', backfill, { name: 'backfill' });
  void backfill();
};
