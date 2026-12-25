import cron from 'node-cron';
import { logger } from '../lib/logger.ts';
import { refreshStats, statsWorkerRunning } from '../services/stats.ts';
import { registryCounter } from '../services/registryCount.ts';
import { currentLiveLag, liveIsLagging } from './liveLag.ts';

const log = logger.child({ worker: 'stats' });
let isRunning = false;
let lastRefresh = 0;

const refresh = async (): Promise<void> => {
  if (isRunning) return;
  // While the live tail is behind, refresh every 5 minutes instead of every minute (the aggregates cost IO).
  let lagging: boolean;
  try {
    lagging = liveIsLagging((await currentLiveLag()).lagLedgers);
  } catch {
    lagging = false;
  }
  if (lagging && Date.now() - lastRefresh < 5 * 60_000) return;
  isRunning = true;
  try {
    await refreshStats();
    lastRefresh = Date.now();
  } catch (error) {
    log.error({ err: (error as Error).message }, 'stats refresh failed; serving the previous snapshot');
  }
  // The canonical registry's listed count, independent of the local DB (a fresh node has none of it).
  try {
    await registryCounter.refresh();
  } catch (error) {
    log.warn({ err: (error as Error).message }, 'registry count refresh failed; serving the previous value');
  } finally {
    isRunning = false;
  }
};

/** Refresh the /v1/stats snapshot every minute. */
export const startStatsWorker = (): void => {
  statsWorkerRunning();
  // Serve the persisted registry count at once; the first refresh waits behind the stats aggregates.
  registryCounter.load().catch((error: unknown) => log.warn({ err: (error as Error).message }, 'registry replay load failed; will retry'));
  cron.schedule('20 * * * * *', refresh, { name: 'stats' });
  void refresh();
};
