import { TEST_DB, eventsFixture } from './helpers.ts';
import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { prismaQuery } from '../src/lib/prisma.ts';
import { LIVE_CURSOR, runTail, type TailSource } from '../src/workers/indexer.ts';
import { BACKFILL_CURSOR } from '../src/workers/backfill.ts';
import { runCleanup } from '../src/workers/cleanup.ts';
import type { EventsPage, Health } from '../src/lib/stellar/rpc.ts';

// Opt-in: TEST_DATABASE_URL=postgresql://.../doppel_test bun test (migrated with `bun run db:migrate`).
const page = eventsFixture('events_d3');
const health: Health = { status: 'healthy', latestLedger: page.latestLedger, oldestLedger: page.oldestLedger } as Health;

type Params = { cursor?: string; startLedger?: number };

function source(respond: (p: Params) => EventsPage): TailSource & { calls: Params[] } {
  const calls: Params[] = [];
  return {
    calls,
    getHealth: async () => health,
    currentHost: () => 'fake',
    getTransferEvents: async (p: Params) => {
      calls.push(p);
      return respond(p);
    },
  } as unknown as TailSource & { calls: Params[] };
}

// Prisma queries are lazy thenables: await them so the hook really runs the delete.
const resetCursors = async (): Promise<void> => {
  await prismaQuery.indexerCursor.deleteMany({ where: { id: { in: [LIVE_CURSOR, BACKFILL_CURSOR, 'live-tip'] } } });
};

describe.skipIf(!TEST_DB)('batch worker against Postgres', () => {
  beforeEach(resetCursors);
  afterAll(async () => {
    await resetCursors();
    await prismaQuery.paymentEdge.deleteMany({ where: { id: { startsWith: 'once-test:' } } });
    await prismaQuery.$disconnect();
  });

  test('a fresh tail creates the cursor, commits the page with it and reports caught up on a short page', async () => {
    const src = source(() => page);
    const r = await runTail(src);
    expect(r).toMatchObject({ failed: false, caughtUp: true, pages: 1, ledger: 66106289, latest: page.latestLedger });
    // Fresh database: start INDEXER_START_LAG (120) ledgers behind the tip.
    expect(src.calls[0]).toEqual({ startLedger: health.latestLedger - 120 });
    const live = await prismaQuery.indexerCursor.findUnique({ where: { id: LIVE_CURSOR } });
    expect(live).toMatchObject({ ledger: 66106289, cursor: page.cursor });
  });

  test('the next run resumes from the saved cursor, not from a ledger', async () => {
    await runTail(source(() => page));
    const src = source(() => ({ ...page, events: [] }));
    const r = await runTail(src);
    expect(src.calls).toEqual([{ cursor: page.cursor }]);
    expect(r).toMatchObject({ failed: false, caughtUp: true, ledger: 66106289 });
  });

  test('a cursor behind RPC retention jumps to the oldest retained ledger and carries on', async () => {
    await prismaQuery.indexerCursor.create({ data: { id: LIVE_CURSOR, ledger: 100, cursor: null } });
    const src = source((p) => {
      if (p.startLedger !== undefined && p.startLedger < health.oldestLedger) throw new Error('startLedger must be between the oldest ledger and the latest ledger');
      return page;
    });
    const r = await runTail(src);
    expect(src.calls).toEqual([{ startLedger: 100 }, { startLedger: health.oldestLedger }]);
    expect(r).toMatchObject({ failed: false, caughtUp: true, ledger: 66106289 });
  });

  test('an RPC failure fails the run and leaves the cursor where it was', async () => {
    await prismaQuery.indexerCursor.create({ data: { id: LIVE_CURSOR, ledger: 66106000, cursor: null } });
    const r = await runTail(
      source(() => {
        throw new Error('all providers failed');
      })
    );
    expect(r.failed).toBe(true);
    expect(await prismaQuery.indexerCursor.findUnique({ where: { id: LIVE_CURSOR } })).toMatchObject({ ledger: 66106000 });
  });

  test('hour-level retention prunes payment edges older than the window and keeps newer ones', async () => {
    // Far in the past, so the cutoff never reaches the fixture edges other suites rely on.
    const now = Date.parse('2001-01-01T12:00:00Z');
    const edge = (id: string, hoursAgo: number) => ({
      id: `once-test:${id}`,
      kind: 'payment',
      from: 'GAPQZLGAUN6DOCHGVGTIHW3OCCCAZHGXIRLMKH76Z7764CINF4P7LBD4',
      to: 'GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI',
      fromSuf: 'LBD4',
      toSuf: 'GKNI',
      amount: '1',
      asset: 'native',
      ledger: 1,
      ts: new Date(now - hoursAgo * 3_600_000),
      txHash: 'once-test',
    });
    await prismaQuery.paymentEdge.createMany({ data: [edge('old', 13), edge('new', 11)] });
    expect(await runCleanup(12 * 3_600_000, now)).toBe(true);
    const left = await prismaQuery.paymentEdge.findMany({ where: { id: { startsWith: 'once-test:' } }, select: { id: true } });
    expect(left.map((e) => e.id)).toEqual(['once-test:new']);
  });
});
