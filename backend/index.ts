import './dotenv.ts';

import { APP_HOST, APP_PORT, ATTESTOR_ENABLED, BACKFILL_ENABLED, ROLE, WORKERS_ENABLED } from './src/config/main-config.ts';
import { buildApp } from './src/app.ts';
import { logger } from './src/lib/logger.ts';
import { prismaQuery } from './src/lib/prisma.ts';
import { startLoopLagMonitor } from './src/lib/loopLag.ts';
import { startIndexerWorker } from './src/workers/indexer.ts';
import { startBackfillWorker } from './src/workers/backfill.ts';
import { startDetectorWorker } from './src/workers/detector.ts';
import { startCleanupWorker } from './src/workers/cleanup.ts';
import { startErrorLogCleanupWorker } from './src/workers/errorLogCleanup.ts';
import { startAttestorWorker } from './src/workers/attestor.ts';
import { startKeepaliveWorker } from './src/workers/keepalive.ts';
import { startStatsWorker } from './src/workers/stats.ts';
import { stopWorkers } from './src/workers/lifecycle.ts';

const start = async (): Promise<void> => {
  const app = await buildApp();

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'shutting down');
    try {
      await stopWorkers();
      await app.close(); // finishes in-flight requests
      await prismaQuery.$disconnect();
      process.exit(0);
    } catch (err) {
      logger.error({ err }, 'unclean shutdown');
      process.exit(1);
    }
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('unhandledRejection', (reason) => logger.error({ err: reason }, 'unhandled rejection'));

  try {
    await prismaQuery.$queryRaw`SELECT 1`;
    await app.listen({ port: APP_PORT, host: APP_HOST });
  } catch (error) {
    logger.fatal({ err: error }, 'startup failed');
    process.exit(1);
  }

  startLoopLagMonitor();
  logger.info({ role: ROLE, workers: WORKERS_ENABLED }, 'process role');
  if (WORKERS_ENABLED && ROLE !== 'api') {
    startIndexerWorker();
    if (BACKFILL_ENABLED) startBackfillWorker();
    startDetectorWorker();
    startCleanupWorker();
    startErrorLogCleanupWorker();
    if (ATTESTOR_ENABLED) startAttestorWorker();
    startKeepaliveWorker();
  }
  // The /v1/stats snapshot lives in the process that serves it.
  if (WORKERS_ENABLED && ROLE !== 'worker') startStatsWorker();
};

void start();
