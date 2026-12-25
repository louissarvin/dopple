import { ATTESTOR_SECRET } from '../config/main-config.ts';
import { logger } from '../lib/logger.ts';
import { registryCounter } from '../services/registryCount.ts';
import { runCleanup } from './cleanup.ts';
import { runEnrichment } from './detector.ts';
import { cleanupErrorLogs } from './errorLogCleanup.ts';
import { runTail, type TailResult } from './indexer.ts';

const log = logger.child({ worker: 'once' });

export interface OnceSteps {
  tail: () => Promise<TailResult>;
  enrich: () => Promise<boolean>;
  registry: () => Promise<unknown>;
  cleanup: () => Promise<boolean>;
  errorLogs: () => Promise<void>;
}

export interface OnceReport {
  ok: boolean;
  passes: number;
  ledger: number | null;
  latest: number | null;
  caughtUp: boolean;
  /** Steps that failed; any entry other than `registry` makes the run fail. */
  failed: string[];
}

const defaultSteps: OnceSteps = {
  tail: () => runTail(),
  enrich: runEnrichment,
  registry: () => registryCounter.refresh(),
  cleanup: () => runCleanup(),
  errorLogs: cleanupErrorLogs,
};

/**
 * One bounded batch of the worker for a scheduled job (no long-lived process): tail from the saved cursor
 * until caught up or out of time, then enrich, replay the registry count and prune. The attestor and the
 * keepalive never run here, so a batch job never signs anything on chain.
 */
export async function runWorkerOnce(budgetMs: number, steps: OnceSteps = defaultSteps, now: () => number = Date.now): Promise<OnceReport> {
  if (ATTESTOR_SECRET) log.warn('ATTESTOR_SECRET is set but ignored: the batch worker never reports on chain');
  const deadline = now() + budgetMs;
  const report: OnceReport = { ok: true, passes: 0, ledger: null, latest: null, caughtUp: false, failed: [] };

  // Each pass commits its pages, so stopping at the deadline loses nothing; the next run resumes from the cursor.
  while (now() < deadline) {
    const r = await steps.tail();
    report.passes++;
    if (r.failed) {
      report.failed.push('tail');
      break;
    }
    const moved = r.ledger !== null && r.ledger !== report.ledger;
    report.ledger = r.ledger ?? report.ledger;
    report.latest = r.latest ?? report.latest;
    if (r.caughtUp) {
      report.caughtUp = true;
      break;
    }
    // No progress and not at the tip: the provider is behind us; try again next run.
    if (!moved) break;
  }

  if (!(await steps.enrich())) report.failed.push('enrich');
  try {
    await steps.registry();
  } catch (err) {
    // Testnet RPC is a separate dependency; the API keeps serving the last saved count.
    log.warn({ err: (err as Error).message }, 'registry count refresh failed');
    report.failed.push('registry');
  }
  if (!(await steps.cleanup())) report.failed.push('cleanup');
  await steps.errorLogs();

  report.ok = report.failed.every((f) => f === 'registry');
  log.info(report, 'batch run finished');
  return report;
}
