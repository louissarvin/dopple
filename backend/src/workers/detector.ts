import cron from 'node-cron';
import { logger } from '../lib/logger.ts';
import { attributePending, classifyLosses, enrichCampaigns, recordLosses, refreshCampaigns } from '../services/attribution.ts';
import { seedExclusions, vetPending } from '../services/vetting.ts';
import { liveIsLagging } from './liveLag.ts';

const log = logger.child({ worker: 'detector' });

let isRunning = false;
let lastCampaignRefresh = 0;

/**
 * Lookalike matching runs inline in the indexer (dust is never stored); this worker turns raw poison
 * events into intelligence: funder attribution, campaign clusters, losses and directory tags.
 */
/** One enrichment pass; false when it failed (the batch runner exits nonzero). */
export const runEnrichment = async (): Promise<boolean> => {
  if (isRunning) {
    log.debug('previous run still active, skipping');
    return true;
  }
  isRunning = true;
  try {
    // First, and cheap: attribution must already see manual and directory exclusions (no service as a campaign).
    await seedExclusions();
    // Everything else spends RPC and DB IO the live tail needs; it waits while the tail is behind.
    if (liveIsLagging()) return true;
    const attributed = await attributePending();
    const vet = await vetPending();
    const losses = await recordLosses();
    await classifyLosses();
    // The campaign aggregate scans every poisoner and event; every 5 minutes is plenty for the feed.
    if (Date.now() - lastCampaignRefresh > 5 * 60_000) {
      await refreshCampaigns();
      await enrichCampaigns();
      lastCampaignRefresh = Date.now();
    }
    if (attributed || losses || vet.vetted) log.info({ attributed, vetted: vet.vetted, held: vet.held, losses }, 'enrichment run');
    return true;
  } catch (error) {
    log.error({ err: error }, 'enrichment run failed');
    return false;
  } finally {
    isRunning = false;
  }
};

const enrich = async (): Promise<void> => {
  await runEnrichment();
};

export const startDetectorWorker = (): void => {
  log.info('scheduled every 30 s');
  cron.schedule('*/30 * * * * *', enrich, { name: 'detector' });
  void enrich();
};
