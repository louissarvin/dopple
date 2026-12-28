import type { FastifyInstance, FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { prismaQuery } from '../lib/prisma.ts';
import { handleNotFoundError, handleServerError } from '../utils/errorHandler.ts';
import { ok, explorerAccount, explorerTx } from '../utils/reply.ts';
import { parseOr400, zBaseAddress, zEventCursor, zLimit, zTxHash } from '../utils/validation.ts';
import { getStats } from '../services/stats.ts';
import { REGISTRY_STATE } from '../services/attestation.ts';
import { REGISTRY_CONTRACT_ID } from '../config/main-config.ts';

const eventsQuery = z.strictObject({
  variant: z.enum(['LOOKALIKE', 'MEMO_COPY', 'MUXED']).optional(),
  tier: z.enum(['STRONG', 'SUFFIX']).optional(),
  poisoner: zBaseAddress.optional(),
  target: zBaseAddress.optional(),
  limit: zLimit,
  cursor: zEventCursor.optional(),
});

const poisonersQuery = z.strictObject({
  campaign: zBaseAddress.optional(),
  limit: zLimit,
  cursor: zBaseAddress.optional(),
});

const campaignsQuery = z.strictObject({ limit: zLimit, cursor: zBaseAddress.optional() });
const addressParams = z.strictObject({ address: zBaseAddress });
const idParams = z.strictObject({ id: zBaseAddress });
const txParams = z.strictObject({ tx: zTxHash });

const eventSelect = {
  id: true,
  txHash: true,
  realTxHash: true,
  poisoner: true,
  poisonerMuxed: true,
  target: true,
  imitates: true,
  variant: true,
  tier: true,
  pre: true,
  suf: true,
  direction: true,
  amount: true,
  asset: true,
  memoType: true,
  memo: true,
  delaySec: true,
  ledger: true,
  ts: true,
} as const;

/** Candidate edge ids of a transaction: operations 0 to 15, events 0 to 23 per operation (path payment hops). */
function edgeIdsOf(tx: string): string[] {
  const ids: string[] = [];
  for (let op = 0; op < 16; op++) for (let ev = 0; ev < 24; ev++) ids.push(`${tx}:${op}:${ev}`);
  return ids;
}

function page<T>(rows: T[], limit: number, key: (r: T) => string): { items: T[]; nextCursor: string | null } {
  const items = rows.slice(0, limit);
  return { items, nextCursor: rows.length > limit ? key(items[items.length - 1]!) : null };
}

/** Public read-only feed under /v1. Every list is cursor-paginated and capped at 100 items. */
export const feedRoutes: FastifyPluginCallback = (app: FastifyInstance, _opts, done) => {
  app.get('/stats', async (_request: FastifyRequest, reply: FastifyReply) => {
    try {
      return ok(reply, await getStats());
    } catch (err) {
      return handleServerError(reply, err as Error);
    }
  });

  app.get('/events', async (request: FastifyRequest, reply: FastifyReply) => {
    const q = parseOr400(eventsQuery, request.query, reply);
    if (!q) return reply;
    try {
      const rows = await prismaQuery.poisonEvent.findMany({
        where: { variant: q.variant, tier: q.tier, poisoner: q.poisoner, target: q.target },
        orderBy: [{ ts: 'desc' }, { id: 'desc' }],
        take: q.limit + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
        select: eventSelect,
      });
      return ok(reply, page(rows, q.limit, (r) => r.id));
    } catch (err) {
      return handleServerError(reply, err as Error);
    }
  });

  app.get('/poisoners', async (request: FastifyRequest, reply: FastifyReply) => {
    const q = parseOr400(poisonersQuery, request.query, reply);
    if (!q) return reply;
    try {
      const rows = await prismaQuery.poisoner.findMany({
        where: { campaignId: q.campaign },
        orderBy: [{ lastSeen: 'desc' }, { address: 'desc' }],
        take: q.limit + 1,
        ...(q.cursor ? { cursor: { address: q.cursor }, skip: 1 } : {}),
        select: { address: true, funder: true, funderSource: true, mergedInto: true, campaignId: true, hits: true, firstSeen: true, lastSeen: true },
      });
      return ok(reply, page(rows, q.limit, (r) => r.address));
    } catch (err) {
      return handleServerError(reply, err as Error);
    }
  });

  app.get('/poisoners/:address', async (request: FastifyRequest, reply: FastifyReply) => {
    const p = parseOr400(addressParams, request.params, reply);
    if (!p) return reply;
    try {
      const poisoner = await prismaQuery.poisoner.findUnique({
        where: { address: p.address },
        select: {
          address: true,
          funder: true,
          funderSource: true,
          mergedInto: true,
          campaignId: true,
          hits: true,
          firstSeen: true,
          lastSeen: true,
          reportedAt: true,
          reportTxHash: true,
          expiresLedger: true,
          reportVariant: true,
          reportRegistry: true,
          holdReason: true,
          vettedAt: true,
          suppressedAt: true,
          suppressedReason: true,
          events: { orderBy: { ts: 'desc' }, take: 50, select: eventSelect },
          losses: { orderBy: { ts: 'desc' }, take: 50 },
        },
      });
      if (!poisoner) return handleNotFoundError(reply, 'Poisoner');
      const [directory, registryState] = await Promise.all([
        prismaQuery.directoryEntry.findUnique({ where: { address: p.address } }),
        prismaQuery.indexerCursor.findUnique({ where: { id: REGISTRY_STATE }, select: { ledger: true } }),
      ]);
      const { reportedAt, reportTxHash, expiresLedger, reportVariant, reportRegistry, holdReason, vettedAt, suppressedAt, suppressedReason, ...rest } =
        poisoner;
      // Reports to a superseded registry and suppressed addresses never count as listed.
      const current = reportRegistry === REGISTRY_CONTRACT_ID;
      const reported = !suppressedAt && current && expiresLedger !== null && !!registryState && expiresLedger >= registryState.ledger;
      // A node without its own attestor still replays the canonical registry; same rule as the on-chain count.
      const replayed = reported || suppressedAt ? null : await prismaQuery.registryListing.findUnique({
        where: { contractId_address: { contractId: REGISTRY_CONTRACT_ID, address: p.address } },
        select: { expires: true, replay: { select: { ledger: true, paused: true } } },
      });
      const onChain = !!replayed && !replayed.replay.paused && replayed.expires >= replayed.replay.ledger;
      const listed = reported || onChain;
      const status = suppressedAt ? 'suppressed' : listed ? 'listed' : holdReason ? 'held' : vettedAt ? 'pending' : 'vetting';
      return ok(reply, {
        ...rest,
        // `listed` compares the stored expiry with the last testnet ledger the attestor saw; no RPC on this path.
        registry: {
          status,
          listed,
          holdReason,
          suppressed: suppressedAt ? { at: suppressedAt, reason: suppressedReason } : null,
          txHash: current ? reportTxHash : null,
          expiresLedger: current && reported ? expiresLedger : onChain ? replayed!.expires : current ? expiresLedger : null,
          variant: current ? reportVariant : null,
          reportedAt: current ? reportedAt : null,
          contract: REGISTRY_CONTRACT_ID,
          checkedLedger: registryState?.ledger ?? null,
          explorer: current && reportTxHash ? `https://stellar.expert/explorer/testnet/tx/${reportTxHash}` : null,
        },
        explorer: explorerAccount(poisoner.address),
        directory: directory?.found ? { name: directory.name, tags: directory.tags } : null,
      });
    } catch (err) {
      return handleServerError(reply, err as Error);
    }
  });

  app.get('/campaigns', async (request: FastifyRequest, reply: FastifyReply) => {
    const q = parseOr400(campaignsQuery, request.query, reply);
    if (!q) return reply;
    try {
      const rows = await prismaQuery.campaign.findMany({
        orderBy: [{ lastSeen: 'desc' }, { id: 'desc' }],
        take: q.limit + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
        omit: { createdAt: true, updatedAt: true, enrichedAt: true },
      });
      const tags = await prismaQuery.directoryEntry.findMany({
        where: { address: { in: rows.map((r) => r.id) }, found: true },
        select: { address: true, name: true, tags: true },
      });
      const byId = new Map(tags.map((t) => [t.address, { name: t.name, tags: t.tags }]));
      const withDir = rows.map((r) => ({ ...r, directory: byId.get(r.id) ?? null }));
      return ok(reply, page(withDir, q.limit, (r) => r.id));
    } catch (err) {
      return handleServerError(reply, err as Error);
    }
  });

  app.get('/campaigns/:id', async (request: FastifyRequest, reply: FastifyReply) => {
    const p = parseOr400(idParams, request.params, reply);
    if (!p) return reply;
    try {
      const campaign = await prismaQuery.campaign.findUnique({
        where: { id: p.id },
        omit: { createdAt: true, updatedAt: true, enrichedAt: true },
      });
      if (!campaign) return handleNotFoundError(reply, 'Campaign');
      const [poisoners, events, losses, directory, children] = await Promise.all([
        prismaQuery.poisoner.findMany({
          where: { campaignId: p.id },
          orderBy: { lastSeen: 'desc' },
          take: 100,
          select: { address: true, hits: true, firstSeen: true, lastSeen: true, mergedInto: true },
        }),
        prismaQuery.poisonEvent.findMany({
          where: { p: { campaignId: p.id } },
          orderBy: { ts: 'desc' },
          take: 50,
          select: eventSelect,
        }),
        prismaQuery.loss.findMany({ where: { p: { campaignId: p.id } }, orderBy: { ts: 'desc' }, take: 50 }),
        prismaQuery.directoryEntry.findUnique({ where: { address: p.id } }),
        prismaQuery.campaign.findMany({ where: { parent: p.id }, select: { id: true, poisoners: true, events: true } }),
      ]);
      return ok(reply, {
        ...campaign,
        explorer: explorerAccount(campaign.id),
        directory: directory?.found ? { name: directory.name, tags: directory.tags } : null,
        children,
        poisoners,
        events,
        losses,
      });
    } catch (err) {
      return handleServerError(reply, err as Error);
    }
  });

  app.get('/evidence/:tx', async (request: FastifyRequest, reply: FastifyReply) => {
    const p = parseOr400(txParams, request.params, reply);
    if (!p) return reply;
    try {
      const [events, losses, edges] = await Promise.all([
        prismaQuery.poisonEvent.findMany({
          where: { OR: [{ txHash: p.tx }, { realTxHash: p.tx }] },
          orderBy: { ts: 'asc' },
          take: 100,
          select: eventSelect,
        }),
        prismaQuery.loss.findMany({ where: { txHash: p.tx }, take: 100 }),
        // Primary-key probes of the deterministic edge ids (txHash:op:event); no txHash index on the hot table.
        prismaQuery.paymentEdge.findMany({
          where: { id: { in: edgeIdsOf(p.tx) } },
          take: 100,
          omit: { fromSuf: true, toSuf: true, createdAt: true },
        }),
      ]);
      if (!events.length && !losses.length && !edges.length) return handleNotFoundError(reply, 'Evidence');
      const hashes = [...new Set([p.tx, ...events.flatMap((e) => [e.txHash, e.realTxHash])])];
      return ok(reply, {
        tx: p.tx,
        events,
        losses,
        transfers: edges,
        explorer: Object.fromEntries(hashes.map((h) => [h, explorerTx(h)])),
      });
    } catch (err) {
      return handleServerError(reply, err as Error);
    }
  });

  done();
};
