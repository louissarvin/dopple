import './helpers.ts';
import { describe, expect, test } from 'bun:test';
import { Address, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { createRegistryLookup, registryListed, simulateIsListed } from '../src/services/registryListing.ts';
import {
  RegistryCounter,
  RegistryListingTracker,
  type RegistryEvent,
  type ReplayState,
  type ReplayStore,
  type SavedReplay,
} from '../src/services/registryCount.ts';
import { REGISTRY_CONTRACT_ID } from '../src/config/main-config.ts';

const POISONER = 'GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI';
const REAL = 'GDEHTVGUPAE6LF2YCREICCI7QIF6MYOYXJELTAZZILFHZS3V3VRUGKNI';
const OTHER = 'GAPQZLGAUN6DOCHGVGTIHW3OCCCAZHGXIRLMKH76Z7764CINF4P7LBD4';

const b64 = (v: xdr.ScVal): string => v.toXDR('base64');
const sym = (s: string): string => b64(nativeToScVal(s, { type: 'symbol' }));
const addr = (a: string): string => b64(new Address(a).toScVal());
const u32 = (n: number): xdr.ScVal => xdr.ScVal.scvU32(n);
const reportedValue = (expires: number): string =>
  b64(
    xdr.ScVal.scvMap([
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('expires'), val: u32(expires) }),
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('variant'), val: u32(1) }),
    ])
  );
interface InvokeArgs {
  contractAddress: xdr.ScAddress;
  functionName: string | Uint8Array;
  args: xdr.ScVal[];
}

const VOID = b64(xdr.ScVal.scvVoid());

let seq = 0;
const ev = (topic: string[], value = VOID): RegistryEvent => {
  seq++;
  return { id: `${String(seq).padStart(19, '0')}-0000000000`, ledger: seq, topic, value };
};
const reported = (a: string, expires: number) => ev([sym('reported'), addr(a)], reportedValue(expires));
const revoked = (a: string) => ev([sym('revoked'), addr(a)]);
const configured = () => ev([sym('configured')]);

describe('is_listed via simulateTransaction', () => {
  const rpcReturning = (result: unknown, seen: Record<string, unknown>[] = []) => ({
    call: async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
      seen.push({ method, ...params });
      return result as T;
    },
  });

  test('builds an is_listed call on the registry and reads the boolean result', async () => {
    const seen: Record<string, unknown>[] = [];
    expect(await simulateIsListed(POISONER, rpcReturning({ results: [{ xdr: b64(xdr.ScVal.scvBool(true)) }] }, seen))).toBe(true);
    expect(await simulateIsListed(REAL, rpcReturning({ results: [{ xdr: b64(xdr.ScVal.scvBool(false)) }] }))).toBe(false);
    expect(seen[0]!.method).toBe('simulateTransaction');
    // Raw XDR (js-xdr v5: union arms and struct fields are properties), independent of the SDK's wrappers.
    const env = xdr.TransactionEnvelope.fromXDR(seen[0]!.transaction as string, 'base64') as unknown as {
      v1: { tx: { operations: { body: { invokeHostFunctionOp: { hostFunction: { invokeContract: InvokeArgs } } } }[] } };
    };
    const invoke = env.v1.tx.operations[0]!.body.invokeHostFunctionOp.hostFunction.invokeContract;
    expect(Address.fromScAddress(invoke.contractAddress).toString()).toBe(REGISTRY_CONTRACT_ID);
    expect(invoke.functionName.toString()).toBe('is_listed');
    expect(Address.fromScVal(invoke.args[0]!).toString()).toBe(POISONER);
  });

  test('a simulation error or a non-boolean result throws (the caller fails open)', async () => {
    expect(simulateIsListed(POISONER, rpcReturning({ error: 'HostError' }))).rejects.toThrow('is_listed simulation failed');
    expect(simulateIsListed(POISONER, rpcReturning({ results: [{ xdr: b64(u32(1)) }] }))).rejects.toThrow('non-boolean');
  });
});

describe('registry lookup on the request path', () => {
  test('caches answers, fails open on errors without caching them', async () => {
    let calls = 0;
    let fail = true;
    const lookup = createRegistryLookup(
      async (a) => {
        calls++;
        if (fail) throw new Error('rpc down');
        return a === POISONER;
      },
      { enabled: true, cacheMs: 60_000, maxInFlight: 4 }
    );
    expect(await lookup(POISONER)).toEqual({ checked: false, listed: null });
    fail = false;
    expect(await lookup(POISONER)).toEqual({ checked: true, listed: true });
    expect(await lookup(POISONER)).toEqual({ checked: true, listed: true });
    expect(await lookup(REAL)).toEqual({ checked: true, listed: false });
    expect(calls).toBe(3);
  });

  test('refuses instead of queueing when the outbound budget is in use', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const lookup = createRegistryLookup(
      async () => {
        await gate;
        return true;
      },
      { enabled: true, cacheMs: 0, maxInFlight: 1 }
    );
    const first = lookup(POISONER);
    expect(await lookup(REAL)).toEqual({ checked: false, listed: null });
    release();
    expect(await first).toEqual({ checked: true, listed: true });
  });

  test('is off under NODE_ENV=test unless enabled, so tests never reach the network', async () => {
    expect(await registryListed(POISONER)).toEqual({ checked: false, listed: null });
  });
});

describe('on-chain listed count from registry events', () => {
  test('mirrors report, re-report, revoke and expiry', async () => {
    const t = new RegistryListingTracker();
    await t.apply([configured(), reported(POISONER, 100), reported(REAL, 50), reported(OTHER, 10), revoked(REAL), reported(OTHER, 200)]);
    expect(t.sawDeploy).toBe(true);
    expect(t.live(60)).toBe(2); // POISONER (100) and OTHER re-reported to 200; REAL revoked
    expect(t.live(150)).toBe(1);
    expect(t.live(201)).toBe(0);
  });

  test('skips events already applied when a scan resumes on the boundary', async () => {
    const t = new RegistryListingTracker();
    const a = reported(POISONER, 100);
    const r = revoked(POISONER);
    await t.apply([a, r]);
    await t.apply([r, a]); // replayed, older ids: ignored
    expect(t.live(1)).toBe(0);
  });

  /** Same contract as the Prisma store: per-page atomic writes, revokes kept as 0, load returns live rows only. */
  class MemoryStore implements ReplayStore {
    state: (ReplayState & { updatedAt: Date }) | null = null;
    rows = new Map<string, number>();
    saves = 0;
    failNext = false;
    async load(): Promise<SavedReplay | null> {
      if (!this.state) return null;
      const ledger = this.state.ledger;
      return { ...this.state, listings: new Map([...this.rows].filter(([, e]) => e >= ledger)) };
    }
    async save(_id: string, state: ReplayState, changes: Map<string, number>): Promise<void> {
      if (this.failNext) {
        this.failNext = false;
        throw new Error('database unavailable');
      }
      this.saves++;
      this.state = { ...state, gap: state.gap && { ...state.gap }, updatedAt: new Date() };
      for (const [a, e] of changes) this.rows.set(a, e);
    }
  }

  type Page = { events: RegistryEvent[]; cursor: string; latestLedger: number; oldestLedger?: number };
  const fakeRpc = (pages: Page[], opts: { failCursor?: string; oldestLedger?: number } = {}) => {
    const calls: Record<string, unknown>[] = [];
    let i = 0;
    const oldest = () => opts.oldestLedger ?? 1;
    return {
      calls,
      rpc: {
        getHealth: async () => ({ status: 'healthy', latestLedger: 500, oldestLedger: oldest(), ledgerRetentionWindow: 120960 }),
        call: async <T>(_m: string, params: Record<string, unknown>): Promise<T> => {
          calls.push(params);
          const cursor = (params.pagination as { cursor?: string }).cursor;
          if (opts.failCursor && cursor === opts.failCursor)
            throw new Error(`cursor must be between the oldest ledger: ${oldest()} and the latest ledger: 500`);
          const page = pages[Math.min(i++, pages.length - 1)]!;
          return { oldestLedger: oldest(), ...page } as T;
        },
      },
    };
  };
  // Cursor TOIDs encode the ledger in the high 32 bits.
  const cursorAt = (ledger: number) => `${(BigInt(ledger) << 32n).toString().padStart(19, '0')}-4294967295`;
  const counter = (rpc: ReturnType<typeof fakeRpc>['rpc'], store: ReplayStore = new MemoryStore(), paused = false) =>
    new RegistryCounter(rpc, REGISTRY_CONTRACT_ID, async () => paused, store);
  const caughtUp = (latestLedger: number, events: RegistryEvent[] = []): Page => ({ events, cursor: cursorAt(latestLedger), latestLedger });

  test('pages until caught up, then counts live listings; paused means none', async () => {
    seq = 1000;
    const p1 = { events: [configured(), reported(POISONER, 900)], cursor: cursorAt(250), latestLedger: 500 };
    const p2 = { events: [reported(REAL, 400), reported(OTHER, 1000)], cursor: cursorAt(500), latestLedger: 500 };
    const { rpc, calls } = fakeRpc([p1, p2]);
    const v = await counter(rpc).refresh();
    expect(v).toMatchObject({ listed: 2, exact: true, reason: null, gap: null, paused: false, ledger: 500 });
    expect(calls[0]).toMatchObject({ startLedger: 31 }); // oldest plus a margin, so retention cannot pass the start
    expect(calls[1]).toMatchObject({ pagination: { cursor: cursorAt(250) } });
    expect((await counter(fakeRpc([p1, p2]).rpc, new MemoryStore(), true).refresh()).listed).toBe(0);
  });

  test('without the deployment event in retention the count is flagged inexact', async () => {
    seq = 2000;
    const { rpc } = fakeRpc([caughtUp(500, [reported(POISONER, 900)])]);
    expect(await counter(rpc).refresh()).toMatchObject({ listed: 1, exact: false, reason: 'deploy_outside_retention', gap: null });
  });

  test('persists every page; a restart serves the saved count before any RPC call, then resumes from the cursor', async () => {
    seq = 3000;
    const store = new MemoryStore();
    const first = fakeRpc([
      { events: [configured(), reported(POISONER, 900), reported(REAL, 900)], cursor: cursorAt(250), latestLedger: 500 },
      caughtUp(500, [revoked(REAL), reported(OTHER, 510)]),
    ]);
    await counter(first.rpc, store).refresh();
    expect(store.saves).toBe(2);
    expect(store.rows.get(REAL)).toBe(0); // a revoke is kept, not deleted
    expect(store.state).toMatchObject({ cursor: cursorAt(500), ledger: 500, sawDeploy: true, deployLedger: 3001, gap: null });

    const restarted = fakeRpc([caughtUp(520, [reported(REAL, 2000)])], { oldestLedger: 400 });
    const c = counter(restarted.rpc, store);
    await c.load();
    expect(restarted.calls.length).toBe(0);
    expect(c.value).toMatchObject({ listed: 2, exact: true, ledger: 500 });
    // Retention no longer reaches the deployment, but the saved replay does and there is no gap.
    expect(await c.refresh()).toMatchObject({ listed: 2, exact: true, reason: null, ledger: 520 }); // OTHER expired at 510, REAL re-listed
    expect(restarted.calls[0]).toEqual({ filters: expect.any(Array), pagination: { cursor: cursorAt(500), limit: 10_000 }, xdrFormat: 'base64' });
  });

  test('a replayed boundary event after a restart is not applied twice', async () => {
    seq = 4000;
    const store = new MemoryStore();
    const head = [configured(), reported(POISONER, 900)];
    const rev = revoked(POISONER);
    await counter(fakeRpc([caughtUp(500, [...head, rev])]).rpc, store).refresh();
    const again = counter(fakeRpc([caughtUp(510, [rev])]).rpc, store);
    expect(await again.refresh()).toMatchObject({ listed: 0, exact: true });
  });

  test('a cursor behind retention keeps the saved listings, records the lost ledgers and stays inexact across restarts', async () => {
    seq = 5000;
    const store = new MemoryStore();
    await counter(fakeRpc([caughtUp(500, [configured(), reported(POISONER, 5000)])]).rpc, store).refresh();

    const later = fakeRpc([caughtUp(3000, [reported(OTHER, 5000)])], { failCursor: cursorAt(500), oldestLedger: 2000 });
    const v = await counter(later.rpc, store).refresh();
    expect(v).toMatchObject({ listed: 2, exact: false, reason: 'retention_gap', gap: { fromLedger: 500, toLedger: 2029 } });
    expect(later.calls.at(-1)).toMatchObject({ startLedger: 2030 });
    expect(store.state?.gap).toEqual({ fromLedger: 500, toLedger: 2029 });

    const c = counter(fakeRpc([caughtUp(3010)], { oldestLedger: 2000 }).rpc, store);
    await c.load();
    expect(c.value).toMatchObject({ listed: 2, exact: false, reason: 'retention_gap' });
    expect(await c.refresh()).toMatchObject({ exact: false, gap: { fromLedger: 500, toLedger: 2029 } });
  });

  test('"out of range" from a provider whose retention still covers the cursor is retried, not a gap', async () => {
    seq = 6000;
    const store = new MemoryStore();
    await counter(fakeRpc([caughtUp(500, [configured(), reported(POISONER, 5000)])]).rpc, store).refresh();
    const lagging = fakeRpc([caughtUp(600)], { failCursor: cursorAt(500), oldestLedger: 100 });
    const c = counter(lagging.rpc, store);
    await expect(c.refresh()).rejects.toThrow('must be between');
    expect(store.state).toMatchObject({ cursor: cursorAt(500), gap: null });
  });

  test('a node that silently skips a stale cursor still records the gap', async () => {
    seq = 7000;
    const store = new MemoryStore();
    await counter(fakeRpc([caughtUp(500, [configured()])]).rpc, store).refresh();
    const silent = fakeRpc([caughtUp(3000)], { oldestLedger: 1000 });
    expect(await counter(silent.rpc, store).refresh()).toMatchObject({ exact: false, gap: { fromLedger: 500, toLedger: 999 } });
  });

  test('a failed save drops memory and resumes from the last saved page, so no change is lost', async () => {
    seq = 8000;
    const store = new MemoryStore();
    const p1 = { events: [configured(), reported(POISONER, 900)], cursor: cursorAt(250), latestLedger: 500 };
    const p2 = caughtUp(500, [reported(REAL, 900)]);
    const p3 = caughtUp(510);
    const { rpc, calls } = fakeRpc([p1, p2, p2, p3]);
    const c = counter(rpc, store);
    await c.load();
    // First page saves, second fails once.
    const save = store.save.bind(store);
    let armed = true;
    store.save = async (...args) => {
      if (armed && store.saves === 1) [store.failNext, armed] = [true, false];
      return save(...args);
    };
    await expect(c.refresh()).rejects.toThrow('database unavailable');
    expect(store.state?.cursor).toBe(cursorAt(250));
    expect(await c.refresh()).toMatchObject({ listed: 2, exact: true });
    expect(calls[2]).toMatchObject({ pagination: { cursor: cursorAt(250) } });
    expect([...store.rows.keys()].sort()).toEqual([POISONER, REAL].sort());
  });
});
