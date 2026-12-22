import cron from 'node-cron';
import { prismaQuery } from '../lib/prisma.ts';
import { logger } from '../lib/logger.ts';
import { attestorKeypair, isPaused, MAX_BATCH, nativeBalance, onChainAttestor, report, testnetRpc } from '../lib/stellar/registry.ts';
import {
  REGISTRY_STATE,
  breakerTrip,
  countDue,
  planReports,
  recordReport,
  selectCandidates,
  type PlannedCall,
} from '../services/attestation.ts';
import {
  ATTESTOR_BREAKER_BACKLOG_FACTOR,
  ATTESTOR_BREAKER_NON_CENSUS,
  ATTESTOR_MAX_CALLS_PER_RUN,
  ATTESTOR_MIN_BALANCE_XLM,
  REPORT_LIFETIME_LEDGERS,
  REPORT_RENEW_LEDGERS,
} from '../config/main-config.ts';
import { sleep } from '../utils/miscUtils.ts';
import { isStopping } from './lifecycle.ts';

const log = logger.child({ worker: 'attestor' });
const CALL_GAP_MS = 1500;

let isRunning = false;
/** Due backlog samples for the circuit breaker, kept for one hour. */
const dueHistory: { at: number; due: number }[] = [];

/** Report with retry and exponential backoff; a batch that keeps failing is left for the next run. */
async function reportWithRetry(call: PlannedCall, attempts = 3) {
  for (let i = 1; ; i++) {
    try {
      return await report(call.addrs, REPORT_LIFETIME_LEDGERS, call.variant);
    } catch (err) {
      if (i >= attempts) throw err;
      log.warn({ attempt: i, size: call.addrs.length, err: (err as Error).message }, 'report failed, retrying');
      await sleep(2000 * 2 ** (i - 1));
    }
  }
}

const attest = async (): Promise<void> => {
  if (isRunning) return;
  isRunning = true;
  try {
    const kp = attestorKeypair()!;
    // Checked every run: after a propose/apply rotation the old key's reports would only be rejected.
    const onChain = await onChainAttestor();
    if (onChain !== kp.publicKey()) {
      log.error({ configured: kp.publicKey(), onChain }, 'ATTESTOR_SECRET is not the registry attestor; not reporting');
      return;
    }
    const balance = await nativeBalance(kp.publicKey());
    if (balance === null || balance < ATTESTOR_MIN_BALANCE_XLM) {
      log.error({ balance, min: ATTESTOR_MIN_BALANCE_XLM }, 'attestor balance too low; not reporting');
      return;
    }

    const { latestLedger } = await testnetRpc.getHealth();
    await prismaQuery.indexerCursor.upsert({
      where: { id: REGISTRY_STATE },
      create: { id: REGISTRY_STATE, ledger: latestLedger },
      update: { ledger: latestLedger },
    });

    if (await isPaused()) {
      log.warn('registry is paused by the admin; not reporting');
      return;
    }

    const due = await countDue(latestLedger, REPORT_RENEW_LEDGERS);
    const candidates = await selectCandidates(latestLedger, REPORT_RENEW_LEDGERS, ATTESTOR_MAX_CALLS_PER_RUN * MAX_BATCH * 2);
    const plan = planReports(candidates, MAX_BATCH, ATTESTOR_MAX_CALLS_PER_RUN);
    const hourAgo = Date.now() - 3600_000;
    while (dueHistory.length && dueHistory[0]!.at < hourAgo) dueHistory.shift();
    const trip = breakerTrip({
      plan,
      candidates,
      due,
      history: dueHistory.map((h) => h.due),
      maxNonCensus: ATTESTOR_BREAKER_NON_CENSUS,
      backlogFactor: ATTESTOR_BREAKER_BACKLOG_FACTOR,
    });
    dueHistory.push({ at: Date.now(), due });
    if (trip) {
      log.error({ reason: trip, due, planned: plan.reduce((n, c) => n + c.addrs.length, 0) }, 'circuit breaker tripped; run skipped');
      return;
    }
    let listed = 0;
    for (const call of plan) {
      if (isStopping()) break;
      try {
        const res = await reportWithRetry(call);
        await recordReport(call, res, REPORT_LIFETIME_LEDGERS);
        listed += call.addrs.length;
        log.info({ tx: res.txHash, ledger: res.ledger, size: call.addrs.length, variant: call.variant }, 'reported to registry');
      } catch (err) {
        log.error({ size: call.addrs.length, variant: call.variant, err: (err as Error).message }, 'report batch failed');
      }
      await sleep(CALL_GAP_MS); // keep testnet fees and RPC rate limits sane
    }
    if (plan.length) log.info({ listed, calls: plan.length, dueBefore: due, balance }, 'attestor run');
  } catch (error) {
    log.error({ err: (error as Error).message }, 'attestor run failed'); // SDK errors can carry request details
  } finally {
    isRunning = false;
  }
};

export const startAttestorWorker = (): void => {
  if (!attestorKeypair()) {
    log.warn('ATTESTOR_SECRET not set; attestor disabled');
    return;
  }
  log.info({ maxCallsPerRun: ATTESTOR_MAX_CALLS_PER_RUN, lifetime: REPORT_LIFETIME_LEDGERS }, 'scheduled every 2 minutes');
  cron.schedule('*/2 * * * *', attest, { name: 'attestor' });
  void attest();
};
