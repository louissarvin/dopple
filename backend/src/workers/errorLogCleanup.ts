import cron from 'node-cron';
import { prismaQuery } from '../lib/prisma.ts';
import { logger } from '../lib/logger.ts';
import { ERROR_LOG_MAX_RECORDS, ERROR_LOG_CLEANUP_INTERVAL } from '../config/main-config.ts';

const log = logger.child({ worker: 'errorLogCleanup' });

let isRunning = false;

export const cleanupErrorLogs = async (): Promise<void> => {
  if (isRunning) return;
  isRunning = true;
  try {
    const count = await prismaQuery.errorLog.count();
    if (count > ERROR_LOG_MAX_RECORDS) {
      const oldest = await prismaQuery.errorLog.findMany({
        orderBy: { createdAt: 'asc' },
        take: count - ERROR_LOG_MAX_RECORDS,
        select: { id: true },
      });
      const { count: deleted } = await prismaQuery.errorLog.deleteMany({ where: { id: { in: oldest.map((r) => r.id) } } });
      log.info({ deleted, kept: ERROR_LOG_MAX_RECORDS }, 'error logs capped');
    }
  } catch (error) {
    log.error({ err: error }, 'error log cleanup failed');
  } finally {
    isRunning = false;
  }
};

export const startErrorLogCleanupWorker = (): void => {
  cron.schedule(ERROR_LOG_CLEANUP_INTERVAL, cleanupErrorLogs, { name: 'errorLogCleanup' });
  void cleanupErrorLogs();
};
