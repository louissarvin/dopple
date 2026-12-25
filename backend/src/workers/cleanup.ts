import cron from 'node-cron';
import { prismaQuery } from '../lib/prisma.ts';
import { logger } from '../lib/logger.ts';
import { EDGE_RETENTION_MS } from '../config/main-config.ts';
import { isStopping } from './lifecycle.ts';

const log = logger.child({ worker: 'cleanup' });
const BATCH = 10_000;

let isRunning = false;

/**
 * Prune chain-derived caches past retention in small batches so autovacuum and the indexer keep up.
 * These rows are public ledger data re-derivable from history archives, not user data, so no soft delete.
 * Poison events, poisoners, campaigns and losses are the product and are kept.
 */
async function prune(table: 'PaymentEdge' | 'AccountOrigin' | 'AccountMerge', before: Date): Promise<number> {
  const cutoff = before.toISOString();
  let total = 0;
  for (;;) {
    if (isStopping()) return total;
    // Table names come from the literal union above, never from input.
    const n =
      table === 'PaymentEdge'
        ? await prismaQuery.$executeRaw`DELETE FROM "PaymentEdge" WHERE "id" IN (SELECT "id" FROM "PaymentEdge" WHERE "ts" < ${cutoff}::timestamp(3) LIMIT ${BATCH})`
        : table === 'AccountOrigin'
          ? await prismaQuery.$executeRaw`DELETE FROM "AccountOrigin" WHERE "id" IN (SELECT "id" FROM "AccountOrigin" WHERE "ts" < ${cutoff}::timestamp(3) LIMIT ${BATCH})`
          : await prismaQuery.$executeRaw`DELETE FROM "AccountMerge" WHERE "id" IN (SELECT "id" FROM "AccountMerge" WHERE "ts" < ${cutoff}::timestamp(3) LIMIT ${BATCH})`;
    total += n;
    if (n < BATCH) return total;
  }
}

/** One retention prune; false when it failed (the batch runner exits nonzero). */
export const runCleanup = async (retentionMs: number = EDGE_RETENTION_MS, now: number = Date.now()): Promise<boolean> => {
  if (isRunning) return true;
  isRunning = true;
  try {
    const before = new Date(now - retentionMs);
    const edges = await prune('PaymentEdge', before);
    const origins = await prune('AccountOrigin', before);
    const merges = await prune('AccountMerge', before);
    log.info({ before, edges, origins, merges }, 'retention prune');
    return true;
  } catch (error) {
    log.error({ err: error }, 'retention prune failed');
    return false;
  } finally {
    isRunning = false;
  }
};

const cleanup = async (): Promise<void> => {
  await runCleanup();
};

export const startCleanupWorker = (): void => {
  log.info({ retentionHours: EDGE_RETENTION_MS / 3_600_000 }, 'scheduled hourly');
  cron.schedule('17 * * * *', cleanup, { name: 'cleanup' });
  void cleanup();
};
