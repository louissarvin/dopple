import { LIVE_LAG_PAUSE_LEDGERS, ROLE } from '../config/main-config.ts';
import { prismaQuery } from '../lib/prisma.ts';

/** Cursor row holding the provider tip, so an `api` process can report the lag of the `worker` process. */
export const LIVE_TIP_CURSOR = 'live-tip';
const DB_LAG_TTL_MS = 2000;

/** In-process view of the live tail (single instance), written by the indexer after every page. */
const state = { tip: null as number | null, ledger: null as number | null, at: 0, paused: false };

export function recordLive(tip: number, ledger: number): void {
  state.tip = tip;
  state.ledger = ledger;
  state.at = Date.now();
}

export type LiveLag = ReturnType<typeof liveLag>;

/** Persist the tip after a page; the live ledger itself is committed with the page in the `live` cursor. */
export async function persistLive(tip: number): Promise<void> {
  await prismaQuery.indexerCursor.upsert({
    where: { id: LIVE_TIP_CURSOR },
    create: { id: LIVE_TIP_CURSOR, ledger: tip },
    update: { ledger: tip },
  });
}

let dbLag: { at: number; value: Promise<LiveLag> } | null = null;

/** The live tail position: in memory where the indexer runs, from the cursor rows in an `api` process. */
export function currentLiveLag(): Promise<LiveLag> {
  if (ROLE !== 'api') return Promise.resolve(liveLag());
  const now = Date.now();
  if (dbLag && now - dbLag.at < DB_LAG_TTL_MS) return dbLag.value;
  const value = prismaQuery.indexerCursor
    .findMany({ where: { id: { in: ['live', LIVE_TIP_CURSOR] } }, select: { id: true, ledger: true, updatedAt: true } })
    .then((rows) => {
      const live = rows.find((r) => r.id === 'live');
      const tip = rows.find((r) => r.id === LIVE_TIP_CURSOR);
      return {
        tip: tip?.ledger ?? null,
        ledger: live?.ledger ?? null,
        lagLedgers: tip && live ? Math.max(0, tip.ledger - live.ledger) : null,
        secondsSinceUpdate: tip ? Math.round((Date.now() - tip.updatedAt.getTime()) / 1000) : null,
      };
    });
  dbLag = { at: now, value };
  value.catch(() => {
    if (dbLag?.value === value) dbLag = null;
  });
  return value;
}

export function liveLag(): { tip: number | null; ledger: number | null; lagLedgers: number | null; secondsSinceUpdate: number | null } {
  return {
    tip: state.tip,
    ledger: state.ledger,
    lagLedgers: state.tip !== null && state.ledger !== null ? Math.max(0, state.tip - state.ledger) : null,
    secondsSinceUpdate: state.at ? Math.round((Date.now() - state.at) / 1000) : null,
  };
}

/**
 * True while background work should yield to the live tail: lag above LIVE_LAG_PAUSE_LEDGERS, until it falls
 * below half of that (hysteresis, so backfill does not flap on and off at the threshold).
 */
export function liveIsLagging(lag: number | null = liveLag().lagLedgers): boolean {
  if (lag === null) return false;
  if (state.paused) state.paused = lag > LIVE_LAG_PAUSE_LEDGERS / 2;
  else state.paused = lag > LIVE_LAG_PAUSE_LEDGERS;
  return state.paused;
}
