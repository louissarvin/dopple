import cron from 'node-cron';
import { logger } from '../lib/logger.ts';
import { attestorKeypair, extend, instanceKey, liveUntil } from '../lib/stellar/registry.ts';
import { POLICY_CONTRACT_ID, REGISTRY_CONTRACT_ID } from '../config/main-config.ts';

const log = logger.child({ worker: 'keepalive' });

/** The contracts extend themselves only below 7 days left (INSTANCE_THRESHOLD), so calling earlier is a no-op. */
const EXTEND_BELOW_LEDGERS = 7 * 17_280;
const CONTRACTS = [
  { name: 'registry', id: REGISTRY_CONTRACT_ID },
  { name: 'policy', id: POLICY_CONTRACT_ID },
];

let isRunning = false;

/**
 * Hourly: read each contract's instance TTL and call its own `extend` when it is under the threshold.
 * `extend` bumps instance and code together (verified: equal liveUntil). Nothing else is ever written.
 */
const keepalive = async (): Promise<void> => {
  if (isRunning) return;
  isRunning = true;
  try {
    const keys = CONTRACTS.map((c) => instanceKey(c.id));
    const { latestLedger, live } = await liveUntil(keys);
    for (const [i, c] of CONTRACTS.entries()) {
      const until = live.get(keys[i]!);
      const left = until === undefined ? null : until - latestLedger;
      if (left !== null && left >= EXTEND_BELOW_LEDGERS) {
        log.debug({ contract: c.name, liveUntil: until, daysLeft: +(left / 17_280).toFixed(1) }, 'ttl healthy');
        continue;
      }
      try {
        const tx = await extend(c.id);
        log.info({ contract: c.name, tx, liveUntilBefore: until }, 'extended');
      } catch (err) {
        // An archived instance (left === null) needs a restore first; surface it loudly.
        log.error({ contract: c.name, liveUntil: until, err: (err as Error).message }, 'extend failed');
      }
    }
  } catch (error) {
    log.error({ err: (error as Error).message }, 'keepalive run failed'); // SDK errors can carry request details
  } finally {
    isRunning = false;
  }
};

export const startKeepaliveWorker = (): void => {
  if (!attestorKeypair()) {
    log.warn('ATTESTOR_SECRET not set; keepalive disabled (it needs a fee payer)');
    return;
  }
  log.info('scheduled hourly');
  cron.schedule('41 * * * *', keepalive, { name: 'keepalive' });
  void keepalive();
};
