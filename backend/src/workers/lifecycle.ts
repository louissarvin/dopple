import cron from 'node-cron';
import { logger } from '../lib/logger.ts';

let stopping = false;

/** Long-running loops check this between pages so shutdown never cuts a page transaction in half. */
export const isStopping = (): boolean => stopping;

export async function stopWorkers(): Promise<void> {
  stopping = true;
  await cron.shutdown(30_000);
}

cron.setLogger({
  info: (m) => logger.debug({ component: 'node-cron' }, m),
  warn: (m) => logger.warn({ component: 'node-cron' }, m),
  error: (m, err) => logger.error({ component: 'node-cron', err }, String(m)),
  debug: (m) => logger.debug({ component: 'node-cron' }, String(m)),
});
