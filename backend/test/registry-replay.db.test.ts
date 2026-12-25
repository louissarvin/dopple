import { TEST_DB } from './helpers.ts';
import { afterAll, describe, expect, test } from 'bun:test';
import { prismaQuery } from '../src/lib/prisma.ts';
import { prismaReplayStore, type ReplayState } from '../src/services/registryCount.ts';

// Opt-in: TEST_DATABASE_URL=postgresql://.../doppel_test bun test (migrated with `bun run db:migrate`).
const CONTRACT = `test-replay-${Date.now()}`;
const A = 'GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI';
const B = 'GDEHTVGUPAE6LF2YCREICCI7QIF6MYOYXJELTAZZILFHZS3V3VRUGKNI';
const C = 'GAPQZLGAUN6DOCHGVGTIHW3OCCCAZHGXIRLMKH76Z7764CINF4P7LBD4';

const state = (over: Partial<ReplayState> = {}): ReplayState => ({
  cursor: '0000000000000000000-0000000001',
  lastEventId: '0000000000000000001-0000000000',
  ledger: 100,
  sawDeploy: true,
  deployLedger: 90,
  paused: false,
  gap: null,
  ...over,
});

describe.skipIf(!TEST_DB)('registry replay store against Postgres', () => {
  afterAll(async () => {
    // Test rows only, scoped to this run's contract id.
    await prismaQuery.registryListing.deleteMany({ where: { contractId: CONTRACT } });
    await prismaQuery.registryReplay.deleteMany({ where: { contractId: CONTRACT } });
    await prismaQuery.$disconnect();
  });

  test('round-trips state and listings; revokes and expired rows are not loaded as live', async () => {
    expect(await prismaReplayStore.load(CONTRACT)).toBeNull();
    await prismaReplayStore.save(CONTRACT, state(), new Map([[A, 500], [B, 500], [C, 150]]));
    await prismaReplayStore.save(CONTRACT, state({ ledger: 200, cursor: 'c2', lastEventId: 'e2' }), new Map([[B, 0]]));
    const loaded = await prismaReplayStore.load(CONTRACT);
    expect(loaded).toMatchObject({ cursor: 'c2', lastEventId: 'e2', ledger: 200, sawDeploy: true, deployLedger: 90, gap: null });
    expect([...loaded!.listings]).toEqual([[A, 500]]);
    const revoked = await prismaQuery.registryListing.findUniqueOrThrow({ where: { contractId_address: { contractId: CONTRACT, address: B } } });
    expect(revoked.expires).toBe(0);
  });

  test('persists a gap and a re-report updates the stored expiry', async () => {
    await prismaReplayStore.save(CONTRACT, state({ ledger: 300, gap: { fromLedger: 210, toLedger: 250 } }), new Map([[A, 900]]));
    const loaded = await prismaReplayStore.load(CONTRACT);
    expect(loaded?.gap).toEqual({ fromLedger: 210, toLedger: 250 });
    expect(loaded?.listings.get(A)).toBe(900);
  });
});
