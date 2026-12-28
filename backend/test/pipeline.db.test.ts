import { TEST_DB, eventsFixture, fixture } from './helpers.ts';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { prismaQuery } from '../src/lib/prisma.ts';
import { ingestEvents, ingestTransactions } from '../src/services/ingest.ts';
import { attributeOne, campaignFor, recordLosses, refreshCampaigns } from '../src/services/attribution.ts';
import { seedExclusions } from '../src/services/vetting.ts';
import { runCheck } from '../src/services/check.ts';
import { REGISTRY_STATE, isReportable, recordReport, selectCandidates } from '../src/services/attestation.ts';
import { REGISTRY_CONTRACT_ID } from '../src/config/main-config.ts';
import { buildApp } from '../src/app.ts';
import type { FastifyInstance } from 'fastify';

// Opt-in: TEST_DATABASE_URL=postgresql://.../doppel_test bun test (migrated with `bun run db:migrate`).
const VICTIM = 'GAQF7FF7I6O7KT47XJTINYTXLFKLOH4G7OSVNUXVYHNWV5Y4N5GRLBOP';
const LOOKALIKE = 'GBTOV32BBCH3W4TQR3JJ7FMITLT77XB73QMN5UFZXEIVR3CAU4IZX5NT';
const TWIN = 'GBCUHRFJRYFVM3PB5OLPWKRUPYY7LMW3X7GDNVWA3RCGOMGXLHBPX5NT';
const GBC7NM = 'GBC7NMD7UZBEEV2ONYQ73X3J6PBOCE57W574F5GIRFM7XX4L6BVGQQLU';
const D3_DUST = '070184d49fb386d4e696a7ca932eef78827e4365151002246fe9ceb8bde83e77';

describe.skipIf(!TEST_DB)('pipeline against Postgres (recorded census loss #8 and D3)', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    // Pages are ingested in chain order; ids are deterministic, so re-running is idempotent.
    await ingestTransactions([fixture('loss8_real'), fixture('loss8_fund'), fixture('loss8_dust'), fixture('loss8_recycle')], {
      id: 'test:loss8',
      ledger: 64069471,
      cursor: null,
    });
    await ingestTransactions([fixture('loss8_create'), fixture('loss8_merge')], { id: 'test:loss8', ledger: 64070234, cursor: null });
    await ingestTransactions([fixture('d3_real'), fixture('d3_dust')], { id: 'test:d3', ledger: 66106289, cursor: null });
    // Same page twice: must not duplicate anything.
    await ingestTransactions([fixture('d3_real'), fixture('d3_dust')], { id: 'test:d3', ledger: 66106289, cursor: null });
    // The real getEvents page of the D3 ledgers, as the production stream ingests it.
    await ingestEvents(eventsFixture('events_d3').events, { id: 'test:events', ledger: 66106289, cursor: null });
    app = await buildApp();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await prismaQuery.$disconnect();
  }, 30_000);

  test('poison events are stored once with tier, variant and the real tx', async () => {
    const ev = await prismaQuery.poisonEvent.findMany({ where: { txHash: { in: [D3_DUST, 'cb6939989329b9e48ca5ff2943ebe3f49f52db3f33adb8cbf8a1af91a6113cef'] } }, orderBy: { ts: 'asc' } });
    expect(ev.map((e) => [e.poisoner, e.tier, e.variant, e.delaySec, e.realTxHash.slice(0, 8)])).toEqual([
      [LOOKALIKE, 'SUFFIX', 'MEMO_COPY', 23, '390c25e9'],
      ['GCHJOT7PXE3B2FMVTRDKP5Y2U2FQ4K3ZH22PK5K5XVYNG63TANE4MNUC', 'STRONG', 'LOOKALIKE', 20, '09722731'],
    ]);
    const p = await prismaQuery.poisoner.findUnique({ where: { address: LOOKALIKE } });
    expect(p?.hits).toBe(1);
  });

  test('the event stream finds D3 and a second lookalike of the same payment; ids dedupe with the tx path', async () => {
    const ev = await prismaQuery.poisonEvent.findMany({
      where: { realTxHash: '09722731acc261c85daf812c548a45bdd910bd8fbc641609d44953c1708ce9ef' },
      orderBy: { ts: 'asc' },
      select: { id: true, delaySec: true, tier: true },
    });
    expect(ev).toEqual([
      { id: '2858b1bfd6d11f395f4e63174ad3a6f75c025e49beb382bf64522f5fa4e2a531:0:0', delaySec: 10, tier: 'STRONG' },
      { id: `${D3_DUST}:0:0`, delaySec: 20, tier: 'STRONG' },
    ]);
  });

  test('funder is the create_account of the dusting lifecycle, not the victim\'s later create', async () => {
    const p = await prismaQuery.poisoner.findUniqueOrThrow({ where: { address: LOOKALIKE } });
    const a = await attributeOne(LOOKALIKE, p.firstSeen);
    // Lifecycle create by GBC7NM at 08:30:10 (tx 656ebe62), 11 s before the dust.
    expect(a).toEqual({
      funder: GBC7NM,
      funderSource: 'create_account',
      mergedInto: GBC7NM,
      accountCreatedAt: new Date('2026-08-22T08:30:10.000Z'),
    });
    await prismaQuery.campaign.upsert({ where: { id: GBC7NM }, create: { id: GBC7NM, firstSeen: p.firstSeen, lastSeen: p.lastSeen }, update: {} });
    await prismaQuery.poisoner.update({ where: { address: LOOKALIKE }, data: { ...a, campaignId: GBC7NM, attributedAt: new Date() } });
  });

  test('campaigns come from create_account funders only, never a merge target or a known service (M6)', async () => {
    const base = { mergedInto: null, accountCreatedAt: null };
    expect(await campaignFor({ ...base, funder: GBC7NM, funderSource: 'create_account' })).toBe(GBC7NM);
    // Poisoners cash out into exchange deposit accounts: a merge target alone is not an operator.
    expect(await campaignFor({ ...base, funder: TWIN, funderSource: 'account_merge' })).toBeNull();
    await prismaQuery.reportExclusion.create({ data: { address: TWIN, reason: 'test service', source: 'manual' } });
    try {
      expect(await campaignFor({ ...base, funder: TWIN, funderSource: 'create_account' })).toBeNull();
    } finally {
      await prismaQuery.reportExclusion.delete({ where: { address: TWIN } });
    }
    // Coinbase Deposits as recorded from Stellar Expert (tags exchange, memo-required).
    const coinbase = 'GCVEON7LARMBNCCJCYLXO4FNFENL6R74NWCC2V6YZN5Z6L5W4GUZDMWC';
    await prismaQuery.directoryEntry.upsert({
      where: { address: coinbase },
      create: { address: coinbase, found: true, name: 'Coinbase Deposits', domain: 'coinbase.com', tags: ['exchange', 'memo-required'], fetchedAt: new Date() },
      update: {},
    });
    expect(await campaignFor({ ...base, funder: coinbase, funderSource: 'horizon' })).toBeNull();
  });

  test('the manual exclusion is seeded, so GC2XJKN5 can never become a campaign funder (census correction)', async () => {
    const gc2 = 'GC2XJKN5VZEMM35F5LRSUP5CWVDZJVM37YKR7UYYXGN3TGKZXMP5FZIB';
    await seedExclusions();
    expect(await prismaQuery.reportExclusion.findUnique({ where: { address: gc2 } })).toMatchObject({ source: 'manual' });
    expect(await campaignFor({ funder: gc2, funderSource: 'create_account', mergedInto: null, accountCreatedAt: null })).toBeNull();
  });

  test('the victim\'s 100 XLM create_account into the lookalike is recorded as a loss', async () => {
    await recordLosses();
    const loss = await prismaQuery.loss.findUnique({ where: { id: 'd5f3788bd02a0bd1e2071d1994d0d0c944a2b7378a131e8f288819dde4ee2b08:0:0' } });
    expect(loss).toMatchObject({ poisoner: LOOKALIKE, victim: VICTIM, kind: 'create_account', asset: 'native', dusted: true });
    expect(loss?.amount.toString()).toBe('100');
    // The funder's own 1.01 XLM seed is never a loss.
    expect(await prismaQuery.loss.count({ where: { victim: GBC7NM } })).toBe(0);
  });

  test('campaign aggregates', async () => {
    await refreshCampaigns();
    const c = await prismaQuery.campaign.findUniqueOrThrow({ where: { id: GBC7NM } });
    expect(c.poisoners).toBeGreaterThanOrEqual(1);
    expect(c.losses).toBeGreaterThanOrEqual(1);
    expect(Number(c.lossXlm)).toBeGreaterThanOrEqual(100);
  });

  test('recipient check: victim paying the lookalike is BLOCKed, the twin is GO', async () => {
    const bad = await runCheck({ sender: VICTIM, destination: LOOKALIKE, memo: 'T3' });
    expect(bad.verdict).toBe('BLOCK');
    expect(bad.match?.address).toBe(TWIN);
    // SUFFIX-only: in the feed but never confirmed, yet SUFFIX plus dust still blocks.
    expect(bad.signals.listed).toBe(false);
    expect(bad.signals.detected).toBe(true);
    expect(bad.signals.dustedSender).toBe(true);
    expect(bad.reasons.map((r) => r.code)).toContain('MEMO_COPY');
    expect(bad.evidence[0]?.txHash).toBe('cb6939989329b9e48ca5ff2943ebe3f49f52db3f33adb8cbf8a1af91a6113cef');
    const good = await runCheck({ sender: VICTIM, destination: TWIN });
    expect(good.verdict).toBe('GO');
  });

  test('runCheck: the canonical registry listing blocks even when the local DB does not know the address', async () => {
    // TWIN is the real counterparty (GO locally); a registry listing alone must make it KNOWN_POISONER.
    const listedOnChain = async () => ({ checked: true as const, listed: true });
    const r = await runCheck({ sender: VICTIM, destination: TWIN }, { registryListed: listedOnChain });
    expect(r.verdict).toBe('BLOCK');
    expect(r.reasons.map((x) => x.code)).toContain('KNOWN_POISONER');
    expect(r.signals).toMatchObject({ listed: true, listedSource: 'registry', registry: { checked: true, listed: true } });

    // Registry unreachable: the local answer stands and says so.
    const down = async () => ({ checked: false as const, listed: null });
    const fallback = await runCheck({ sender: VICTIM, destination: TWIN }, { registryListed: down });
    expect(fallback.verdict).toBe('GO');
    expect(fallback.signals).toMatchObject({ listed: false, listedSource: null, registry: { checked: false, listed: null } });

    // A local-gate listing is reported as local when the registry says no.
    const notListed = async () => ({ checked: true as const, listed: false });
    const bad = await runCheck({ sender: VICTIM, destination: LOOKALIKE }, { registryListed: notListed });
    expect(bad.signals.listedSource).toBe(bad.signals.listed ? 'local' : null);
  });

  test('runCheck: a counterfeit USDC is COUNTERFEIT_ASSET; genuine USDC and no asset keep the verdict', async () => {
    const notListed = async () => ({ checked: true as const, listed: false });
    const circle = 'USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
    const fake = 'USDC:GDGEWBPMPQTRAKMD4V4SOK3XZNIUGC5BYKFDKF73QSDAPPEMF72NCIP5';
    const r = await runCheck({ sender: VICTIM, destination: TWIN, asset: fake }, { registryListed: notListed });
    expect(r.verdict).toBe('WARN');
    expect(r.reasons.map((x) => x.code)).toContain('COUNTERFEIT_ASSET');
    expect(r.signals.asset).toMatchObject({ given: fake, imitates: circle });
    const genuine = await runCheck({ sender: VICTIM, destination: TWIN, asset: circle }, { registryListed: notListed });
    expect(genuine.verdict).toBe('GO');
    expect(genuine.signals.asset).toEqual({ given: circle, imitates: null, issuerFlagged: null });
    expect((await runCheck({ sender: VICTIM, destination: TWIN }, { registryListed: notListed })).signals.asset).toBeNull();
  });

  test('GET /v1/events filters by variant and paginates with a cursor', async () => {
    const first = await app.inject({ method: 'GET', url: '/v1/events?limit=1' });
    expect(first.statusCode).toBe(200);
    const body = first.json();
    expect(body.success).toBe(true);
    expect(body.data.items).toHaveLength(1);
    const memo = await app.inject({ method: 'GET', url: '/v1/events?variant=MEMO_COPY&limit=100' });
    expect(memo.json().data.items.every((e: { variant: string }) => e.variant === 'MEMO_COPY')).toBe(true);
    if (body.data.nextCursor) {
      const second = await app.inject({ method: 'GET', url: `/v1/events?limit=1&cursor=${body.data.nextCursor}` });
      expect(second.json().data.items[0].id).not.toBe(body.data.items[0].id);
    }
  });

  test('GET /v1/evidence/:tx returns the event and its real payment', async () => {
    const res = await app.inject({ method: 'GET', url: `/v1/evidence/${D3_DUST}` });
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data.events[0].realTxHash).toBe('09722731acc261c85daf812c548a45bdd910bd8fbc641609d44953c1708ce9ef');
    expect(data.explorer[D3_DUST]).toBe(`https://stellar.expert/explorer/public/tx/${D3_DUST}`);
  });

  test('GET /v1/poisoners/:address and /v1/campaigns/:id', async () => {
    const p = await app.inject({ method: 'GET', url: `/v1/poisoners/${LOOKALIKE}` });
    expect(p.json().data).toMatchObject({ address: LOOKALIKE, funder: GBC7NM, campaignId: GBC7NM });
    const c = await app.inject({ method: 'GET', url: `/v1/campaigns/${GBC7NM}` });
    expect(c.json().data.poisoners.some((x: { address: string }) => x.address === LOOKALIKE)).toBe(true);
    const missing = await app.inject({ method: 'GET', url: `/v1/poisoners/${TWIN}` });
    expect(missing.statusCode).toBe(404);
  });

  test('GET /v1/poisoners/:address: a node without its own attestor reads the replayed canonical registry', async () => {
    const LEDGER = 6_500_000;
    const get = async () => (await app.inject({ method: 'GET', url: `/v1/poisoners/${LOOKALIKE}` })).json().data.registry;
    const before = await get();
    expect(before.listed).toBe(false);
    await prismaQuery.registryReplay.upsert({
      where: { contractId: REGISTRY_CONTRACT_ID },
      create: { contractId: REGISTRY_CONTRACT_ID, cursor: 'test', lastEventId: 'test', ledger: LEDGER, sawDeploy: true },
      update: { ledger: LEDGER, paused: false },
    });
    const key = { contractId_address: { contractId: REGISTRY_CONTRACT_ID, address: LOOKALIKE } };
    try {
      await prismaQuery.registryListing.upsert({
        where: key,
        create: { contractId: REGISTRY_CONTRACT_ID, address: LOOKALIKE, expires: LEDGER + 100 },
        update: { expires: LEDGER + 100 },
      });
      expect(await get()).toMatchObject({ status: 'listed', listed: true, expiresLedger: LEDGER + 100, txHash: null });
      // Expired on chain: not listed.
      await prismaQuery.registryListing.update({ where: key, data: { expires: LEDGER - 1 } });
      expect((await get()).listed).toBe(false);
      // Paused registry: nothing counts as listed.
      await prismaQuery.registryListing.update({ where: key, data: { expires: LEDGER + 100 } });
      await prismaQuery.registryReplay.update({ where: { contractId: REGISTRY_CONTRACT_ID }, data: { paused: true } });
      expect((await get()).listed).toBe(false);
      // Suppressed locally: never listed, whatever the chain says.
      await prismaQuery.registryReplay.update({ where: { contractId: REGISTRY_CONTRACT_ID }, data: { paused: false } });
      await prismaQuery.poisoner.update({ where: { address: LOOKALIKE }, data: { suppressedAt: new Date(), suppressedReason: 'test' } });
      expect(await get()).toMatchObject({ status: 'suppressed', listed: false });
    } finally {
      await prismaQuery.poisoner.update({ where: { address: LOOKALIKE }, data: { suppressedAt: null, suppressedReason: null } });
      await prismaQuery.registryListing.deleteMany({ where: { contractId: REGISTRY_CONTRACT_ID, address: LOOKALIKE } });
      await prismaQuery.registryReplay.deleteMany({ where: { contractId: REGISTRY_CONTRACT_ID, cursor: 'test' } });
    }
  });

  describe('reporting gate (doppel/07 H1-H3)', () => {
    const D3_POISONER = 'GCHJOT7PXE3B2FMVTRDKP5Y2U2FQ4K3ZH22PK5K5XVYNG63TANE4MNUC';
    const GCWB3 = 'GCWB3T4MQEGXN6SYLRS35IRQSBA7P5GKYVGXNAJQXM6WIRVIIY6SXDJL';
    // Real attribution (Horizon): census funder GCWB3 created it at 03:13:43, 15 s after the real payment.
    const D3_CREATED = new Date('2026-12-21T03:13:43.000Z');
    const clear = {
      reportedAt: null,
      reportTxHash: null,
      expiresLedger: null,
      reportVariant: null,
      reportRegistry: null,
      suppressedAt: null,
      suppressedReason: null,
    };
    const confirmed = {
      ...clear,
      attributedAt: new Date(),
      funder: GCWB3,
      funderSource: 'horizon',
      campaignId: GCWB3,
      accountCreatedAt: D3_CREATED,
      vettedAt: new Date(),
      holdReason: null,
    };
    const selected = async (addr: string) => (await selectCandidates(6_388_500, 0, 10_000)).some((c) => c.address === addr);
    const setD3 = (data: Record<string, unknown>) => prismaQuery.poisoner.update({ where: { address: D3_POISONER }, data });

    beforeAll(async () => {
      const seen = new Date('2026-12-21T03:13:48Z');
      await prismaQuery.campaign.upsert({ where: { id: GCWB3 }, create: { id: GCWB3, firstSeen: seen, lastSeen: seen }, update: {} });
    });

    test('a vetted, attributed STRONG lookalike of a census campaign is reportable', async () => {
      await setD3(confirmed);
      expect(await isReportable(D3_POISONER)).toBe(true);
      const c = (await selectCandidates(6_388_500, 0, 10_000)).find((x) => x.address === D3_POISONER);
      expect(c).toEqual({ address: D3_POISONER, variant: 1, census: true });
    });

    const holds: [string, Record<string, unknown>][] = [
      ['unattributed', { attributedAt: null }],
      ['not vetted yet (directory unreachable means never vetted)', { vettedAt: null }],
      ['held by vetting', { holdReason: 'directory_listed' }],
      ['created before the payment it imitates (framing shape)', { accountCreatedAt: new Date('2026-12-21T03:13:00Z') }],
      ['created more than 30 days before its first dust', { accountCreatedAt: new Date('2026-10-01T00:00:00Z') }],
      ['no campaign and a single target', { campaignId: null }],
      ['suppressed', { suppressedAt: new Date(), suppressedReason: 'test' }],
    ];
    for (const [why, change] of holds) {
      test(`not reported when ${why}`, async () => {
        await setD3({ ...confirmed, ...change });
        expect(await selected(D3_POISONER)).toBe(false);
        expect(await isReportable(D3_POISONER)).toBe(false);
      });
    }

    test('not reported during the settle window after its first dust', async () => {
      const p = await prismaQuery.poisoner.findUniqueOrThrow({ where: { address: D3_POISONER } });
      await setD3({ ...confirmed, firstSeen: new Date() });
      expect(await selected(D3_POISONER)).toBe(false);
      await setD3({ firstSeen: p.firstSeen });
    });

    test('not reported when on the never-report list', async () => {
      await setD3(confirmed);
      await prismaQuery.reportExclusion.create({ data: { address: D3_POISONER, reason: 'test', source: 'manual' } });
      try {
        expect(await selected(D3_POISONER)).toBe(false);
      } finally {
        await prismaQuery.reportExclusion.delete({ where: { address: D3_POISONER } });
      }
    });

    test('a funder is never reported, even if it also dusted someone', async () => {
      await setD3(confirmed);
      const seen = new Date('2026-12-21T03:13:48Z');
      await prismaQuery.campaign.create({ data: { id: D3_POISONER, firstSeen: seen, lastSeen: seen } });
      try {
        expect(await selected(D3_POISONER)).toBe(false);
      } finally {
        await prismaQuery.campaign.delete({ where: { id: D3_POISONER } });
      }
    });

    test('a SUFFIX-only lookalike is never reported, even attributed, vetted and census (loss #8)', async () => {
      await prismaQuery.poisoner.update({
        where: { address: LOOKALIKE },
        data: { ...clear, attributedAt: new Date(), campaignId: GBC7NM, accountCreatedAt: new Date('2026-08-22T08:30:10Z'), vettedAt: new Date(), holdReason: null },
      });
      expect(await selected(LOOKALIKE)).toBe(false);
    });

    test('a report to the superseded registry does not count; one to the current registry does', async () => {
      await setD3({
        ...confirmed,
        reportedAt: new Date(),
        reportTxHash: 'f7ada9c4415007a844677fcdfd8ac5ca828a2fe1d8fc33e96dd6ac7bdd52fe9c',
        expiresLedger: 9_000_000,
        reportRegistry: 'CDKGOJW6UUQIHEGPXE3HKZD6PSOXFX3IY3HBCZKMIHNCDLXHYCQGRWXE',
      });
      expect(await selected(D3_POISONER)).toBe(true);
      // Stored hash: the recorded smoke report; expiry falls back to ledger + lifetime without a Reported event.
      await recordReport(
        { variant: 1, addrs: [D3_POISONER] },
        { txHash: 'f7ada9c4415007a844677fcdfd8ac5ca828a2fe1d8fc33e96dd6ac7bdd52fe9c', ledger: 6_388_455, expires: new Map() },
        518_400
      );
      const row = await prismaQuery.poisoner.findUniqueOrThrow({ where: { address: D3_POISONER } });
      expect(row.reportRegistry).toBe(REGISTRY_CONTRACT_ID);
      expect(row.expiresLedger).toBe(6_388_455 + 518_400); // not kept from the old registry's 9,000,000
      expect(await selected(D3_POISONER)).toBe(false);
    });

    test('the feed shows listed for a current report and suppressed after a revoke, and a revoke sticks', async () => {
      await prismaQuery.indexerCursor.upsert({
        where: { id: REGISTRY_STATE },
        create: { id: REGISTRY_STATE, ledger: 6_388_500 },
        update: { ledger: 6_388_500 },
      });
      let res = await app.inject({ method: 'GET', url: `/v1/poisoners/${D3_POISONER}` });
      expect(res.json().data.registry).toMatchObject({ status: 'listed', listed: true, contract: REGISTRY_CONTRACT_ID });

      // What scripts/registry-admin.ts revoke writes after revoke_batch succeeds.
      await setD3({ suppressedAt: new Date(), suppressedReason: 'false positive (test)', expiresLedger: null });
      res = await app.inject({ method: 'GET', url: `/v1/poisoners/${D3_POISONER}` });
      expect(res.json().data.registry).toMatchObject({ status: 'suppressed', listed: false, suppressed: { reason: 'false positive (test)' } });

      // Re-seen later: still never re-reported.
      await setD3({ lastSeen: new Date() });
      expect(await selected(D3_POISONER)).toBe(false);
      await setD3({ ...confirmed, lastSeen: new Date('2026-12-21T03:13:48Z') });
    });

    test('/v1/check: a confirmed poisoner is KNOWN_POISONER; a suppressed one contributes nothing', async () => {
      await setD3(confirmed);
      const r = await runCheck({ sender: 'GDQE7YHNL7L7M664GJXU5VVEIBTYG44O3PHWVZCZJZQ2FDFO4S2XGAFE', destination: D3_POISONER });
      expect(r.signals.listed).toBe(true);
      expect(r.reasons.map((x) => x.code)).toContain('KNOWN_POISONER');
      await setD3({ suppressedAt: new Date(), suppressedReason: 'test' });
      const s2 = await runCheck({ sender: 'GDQE7YHNL7L7M664GJXU5VVEIBTYG44O3PHWVZCZJZQ2FDFO4S2XGAFE', destination: D3_POISONER });
      expect(s2.signals).toMatchObject({ listed: false, detected: false, dustedSender: false });
      expect(s2.reasons.map((x) => x.code)).not.toContain('KNOWN_POISONER');
      await setD3(confirmed);
    });
  });

  test('GET /v1/stats and /health', async () => {
    const s = await app.inject({ method: 'GET', url: '/v1/stats' });
    expect(s.statusCode).toBe(200);
    expect(s.json().data.events.total).toBeGreaterThanOrEqual(2);
    const reg = s.json().data.registry;
    expect(reg.listed).toBeLessThanOrEqual(reg.reported);
    expect(typeof reg.reported).toBe('number');
    const h = await app.inject({ method: 'GET', url: '/health' });
    expect(h.json().data.database).toBe('up');
  });
});
