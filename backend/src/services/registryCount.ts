import { Address, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { REGISTRY_CONTRACT_ID } from '../config/main-config.ts';
import { logger } from '../lib/logger.ts';
import { Prisma, prismaQuery } from '../lib/prisma.ts';
import { isPaused, testnetRpc } from '../lib/stellar/registry.ts';
import type { StellarRpc } from '../lib/stellar/rpc.ts';

/** Raw getEvents item (base64 XDR). */
export interface RegistryEvent {
  id: string;
  ledger: number;
  topic: string[];
  value: string;
}

/** Ledgers whose events were never applied, inclusive. */
export interface LedgerGap {
  fromLedger: number;
  toLedger: number;
}

export interface OnChainListed {
  /** Addresses `is_listed` would return true for at `ledger` (0 while paused). */
  listed: number;
  /** True when the replay applied every event since the contract's deployment (its `configured` event). */
  exact: boolean;
  /** Why `exact` is false: the first scan started after the deployment, or events were lost to RPC retention. */
  reason: 'deploy_outside_retention' | 'retention_gap' | null;
  gap: LedgerGap | null;
  paused: boolean;
  ledger: number;
  updatedAt: Date;
}

export interface ReplayState {
  cursor: string;
  lastEventId: string;
  ledger: number;
  sawDeploy: boolean;
  deployLedger: number | null;
  paused: boolean;
  gap: LedgerGap | null;
}

export interface SavedReplay extends ReplayState {
  /** Listings live at `ledger`, keyed by strkey. */
  listings: Map<string, number>;
  updatedAt: Date;
}

/** Durable replay state; `save` writes a page's listing changes (0 = revoked) and the position they lead to atomically. */
export interface ReplayStore {
  load(contractId: string): Promise<SavedReplay | null>;
  save(contractId: string, state: ReplayState, changes: Map<string, number>): Promise<void>;
  /** The last saved count with one query, for a process that serves it without replaying. */
  summary?(contractId: string): Promise<OnChainListed | null>;
}

export const prismaReplayStore: ReplayStore = {
  async load(contractId) {
    const row = await prismaQuery.registryReplay.findUnique({ where: { contractId } });
    if (!row) return null;
    const rows = await prismaQuery.registryListing.findMany({
      where: { contractId, expires: { gte: row.ledger } },
      select: { address: true, expires: true },
    });
    return {
      cursor: row.cursor,
      lastEventId: row.lastEventId,
      ledger: row.ledger,
      sawDeploy: row.sawDeploy,
      deployLedger: row.deployLedger,
      paused: row.paused,
      gap: row.gapFrom !== null && row.gapTo !== null ? { fromLedger: row.gapFrom, toLedger: row.gapTo } : null,
      listings: new Map(rows.map((r) => [r.address, r.expires])),
      updatedAt: row.updatedAt,
    };
  },

  async summary(contractId) {
    const row = await prismaQuery.registryReplay.findUnique({ where: { contractId } });
    if (!row) return null;
    const gap = row.gapFrom !== null && row.gapTo !== null ? { fromLedger: row.gapFrom, toLedger: row.gapTo } : null;
    // Same rule as RegistryListingTracker.live: listed while ledger <= expires (revoked rows store 0).
    const listed = row.paused ? 0 : await prismaQuery.registryListing.count({ where: { contractId, expires: { gte: row.ledger } } });
    const exact = row.sawDeploy && !gap;
    return {
      listed,
      exact,
      reason: exact ? null : gap ? 'retention_gap' : 'deploy_outside_retention',
      gap,
      paused: row.paused,
      ledger: row.ledger,
      updatedAt: row.updatedAt,
    };
  },

  async save(contractId, s, changes) {
    const data = {
      cursor: s.cursor,
      lastEventId: s.lastEventId,
      ledger: s.ledger,
      sawDeploy: s.sawDeploy,
      deployLedger: s.deployLedger,
      paused: s.paused,
      gapFrom: s.gap?.fromLedger ?? null,
      gapTo: s.gap?.toLedger ?? null,
    };
    // The replay row first: listings reference it.
    const ops: Prisma.PrismaPromise<unknown>[] = [
      prismaQuery.registryReplay.upsert({ where: { contractId }, create: { contractId, ...data }, update: data }),
    ];
    if (changes.size) {
      const addrs = [...changes.keys()].sort();
      const expires = addrs.map((a) => changes.get(a)!);
      const now = new Date().toISOString();
      ops.push(prismaQuery.$executeRaw`
        INSERT INTO "RegistryListing" ("contractId", "address", "expires", "createdAt", "updatedAt")
        SELECT ${contractId}, u.address, u.expires, ${now}::timestamp(3), ${now}::timestamp(3)
        FROM unnest(${addrs}::text[], ${expires}::int[]) AS u(address, expires)
        ON CONFLICT ("contractId", "address") DO UPDATE SET "expires" = EXCLUDED."expires", "updatedAt" = EXCLUDED."updatedAt"`);
    }
    // Prisma's default 2 s maxWait for a pooled connection fails under load; a page is safe to wait for.
    await prismaQuery.$transaction(ops, { maxWait: 30_000, timeout: 60_000 });
  },
};

const PAGE = 10_000;
// This runs in the API process: yield between slices so a big first scan never stalls requests.
const APPLY_SLICE = 500;
const sym = (s: string): string => nativeToScVal(s, { type: 'symbol' }).toXDR('base64');
const REPORTED = sym('reported');
const REVOKED = sym('revoked');
const CONFIGURED = sym('configured');
// getEvents scans a bounded ledger range per call, so a full retention window takes about a dozen pages.
const MAX_PAGES_PER_REFRESH = 40;
const OUT_OF_RANGE = /range|must be between/i;
// Retention advances a ledger every ~5 s, so a scan started exactly at oldestLedger fails once retries back off.
const START_MARGIN_LEDGERS = 30;

const topicAddress = (topic: string): string => Address.fromScVal(xdr.ScVal.fromXDR(topic, 'base64')).toString();

/**
 * Replays the registry's own events (`reported`, `revoked`, `configured`) into the live listing set,
 * mirroring the contract: `reported` carries the stored expiry, `revoked` removes, expiry is `seq <= expires`.
 */
export class RegistryListingTracker {
  private readonly expires = new Map<string, number>();
  private changes = new Map<string, number>();
  lastId = '';
  sawDeploy = false;
  deployLedger: number | null = null;

  restore(saved: Pick<SavedReplay, 'listings' | 'lastEventId' | 'sawDeploy' | 'deployLedger'>): void {
    this.reset();
    for (const [a, e] of saved.listings) this.expires.set(a, e);
    this.lastId = saved.lastEventId;
    this.sawDeploy = saved.sawDeploy;
    this.deployLedger = saved.deployLedger;
  }

  async apply(events: RegistryEvent[]): Promise<void> {
    for (const [i, ev] of events.entries()) {
      if (i > 0 && i % APPLY_SLICE === 0) await new Promise((resolve) => setImmediate(resolve));
      // Ids are ordered; a resumed scan may repeat the boundary event.
      if (ev.id <= this.lastId) continue;
      this.lastId = ev.id;
      const name = ev.topic[0];
      if (name === CONFIGURED) {
        this.sawDeploy = true;
        this.deployLedger = ev.ledger;
      } else if (name === REVOKED && ev.topic.length === 2) {
        const a = topicAddress(ev.topic[1]!);
        this.expires.delete(a);
        this.changes.set(a, 0);
      } else if (name === REPORTED && ev.topic.length === 2) {
        const data = scValToNative(xdr.ScVal.fromXDR(ev.value, 'base64')) as { expires?: unknown };
        if (typeof data?.expires === 'number' || typeof data?.expires === 'bigint') {
          const a = topicAddress(ev.topic[1]!);
          this.expires.set(a, Number(data.expires));
          this.changes.set(a, Number(data.expires));
        }
      }
    }
  }

  /** Listing changes since the last call, for the store. */
  takeChanges(): Map<string, number> {
    const out = this.changes;
    this.changes = new Map();
    return out;
  }

  /** Listings still live at `ledger`; expired ones are dropped so the map stays bounded. */
  live(ledger: number): number {
    let n = 0;
    for (const [addr, exp] of this.expires) {
      if (ledger <= exp) n++;
      else this.expires.delete(addr);
    }
    return n;
  }

  reset(): void {
    this.expires.clear();
    this.changes.clear();
    this.lastId = '';
    this.sawDeploy = false;
    this.deployLedger = null;
  }
}

interface EventsResult {
  events: RegistryEvent[];
  cursor: string;
  latestLedger: number;
  oldestLedger: number;
}

const cursorLedger = (cursor: string): number => Number(BigInt(cursor.split('-')[0] ?? '0') >> 32n);

const mergeGap = (gap: LedgerGap | null, fromLedger: number, toLedger: number): LedgerGap =>
  gap ? { fromLedger: Math.min(gap.fromLedger, fromLedger), toLedger: Math.max(gap.toLedger, toLedger) } : { fromLedger, toLedger };

/**
 * Incremental on-chain listed count for /v1/stats. State is persisted per page, so a restart resumes from the
 * stored cursor instead of rescanning RPC retention (about 7 days, shorter than a 30-day listing).
 */
export class RegistryCounter {
  private readonly tracker = new RegistryListingTracker();
  private cursor: string | null = null;
  private ledger = 0;
  private paused = false;
  private gap: LedgerGap | null = null;
  private latest: OnChainListed | null = null;
  private loading: Promise<void> | null = null;

  constructor(
    private readonly rpc: Pick<StellarRpc, 'call' | 'getHealth'> = testnetRpc,
    private readonly contractId: string = REGISTRY_CONTRACT_ID,
    private readonly readPaused: () => Promise<boolean> = isPaused,
    private readonly store: ReplayStore = prismaReplayStore
  ) {}

  get value(): OnChainListed | null {
    return this.latest;
  }

  private stored: { at: number; value: Promise<OnChainListed | null> } | null = null;

  /** The count a separate worker last saved, cached for `ttlMs`; null when nothing is saved yet. */
  savedValue(ttlMs = 60_000): Promise<OnChainListed | null> {
    const now = Date.now();
    if (this.stored && now - this.stored.at < ttlMs) return this.stored.value;
    const value = this.store.summary ? this.store.summary(this.contractId) : Promise.resolve(null);
    this.stored = { at: now, value };
    value.catch(() => {
      if (this.stored?.value === value) this.stored = null;
    });
    return value;
  }

  /** Loads the persisted replay once (retried after a failure) and serves its last count right away. */
  load(): Promise<void> {
    this.loading ??= this.restore().catch((err: unknown) => {
      this.loading = null;
      throw err;
    });
    return this.loading;
  }

  private async restore(): Promise<void> {
    const saved = await this.store.load(this.contractId);
    if (!saved) return;
    this.tracker.restore(saved);
    this.cursor = saved.cursor;
    this.ledger = saved.ledger;
    this.paused = saved.paused;
    this.gap = saved.gap;
    this.latest = this.snapshot(saved.updatedAt);
    logger.info({ contractId: this.contractId, ledger: saved.ledger, listed: this.latest.listed }, 'registry replay loaded');
  }

  private snapshot(updatedAt: Date): OnChainListed {
    const exact = this.tracker.sawDeploy && !this.gap;
    return {
      listed: this.paused ? 0 : this.tracker.live(this.ledger),
      exact,
      reason: exact ? null : this.gap ? 'retention_gap' : 'deploy_outside_retention',
      gap: this.gap,
      paused: this.paused,
      ledger: this.ledger,
      updatedAt,
    };
  }

  private recordGap(fromLedger: number, toLedger: number): void {
    this.gap = mergeGap(this.gap, fromLedger, toLedger);
    logger.warn({ contractId: this.contractId, gap: this.gap }, 'registry events lost to RPC retention; on-chain count is no longer exact');
  }

  private async persist(): Promise<void> {
    try {
      await this.store.save(
        this.contractId,
        {
          cursor: this.cursor!,
          lastEventId: this.tracker.lastId,
          ledger: this.ledger,
          sawDeploy: this.tracker.sawDeploy,
          deployLedger: this.tracker.deployLedger,
          paused: this.paused,
          gap: this.gap,
        },
        this.tracker.takeChanges()
      );
    } catch (err) {
      // Memory is now ahead of the database: drop it and reload from the last saved page next run.
      this.loading = null;
      this.tracker.reset();
      this.cursor = null;
      this.gap = null;
      throw err;
    }
  }

  async refresh(): Promise<OnChainListed> {
    await this.load();
    const filters = [{ type: 'contract', contractIds: [this.contractId] }];
    const fromCursor = (cursor: string) => ({ filters, pagination: { cursor, limit: PAGE }, xdrFormat: 'base64' });
    const fromLedger = (startLedger: number) => ({ startLedger, filters, pagination: { limit: PAGE }, xdrFormat: 'base64' });
    // Read before paging so every saved page carries it.
    this.paused = await this.readPaused();
    let resumeFrom = this.cursor;
    const retainedFrom = async () => (await this.rpc.getHealth()).oldestLedger + START_MARGIN_LEDGERS;
    let params: Record<string, unknown> = resumeFrom ? fromCursor(resumeFrom) : fromLedger(await retainedFrom());
    for (let page = 0; page < MAX_PAGES_PER_REFRESH; page++) {
      let res: EventsResult;
      try {
        res = await this.rpc.call<EventsResult>('getEvents', params);
      } catch (err) {
        if (!resumeFrom || !OUT_OF_RANGE.test((err as Error).message)) throw err;
        const start = await retainedFrom();
        const at = cursorLedger(resumeFrom);
        // A lagging provider also says "out of range": only a cursor really behind retention lost events.
        if (at >= start - START_MARGIN_LEDGERS) throw err;
        // Conservative: ledger `at` itself may be only partly scanned.
        this.recordGap(at, start - 1);
        resumeFrom = null;
        params = fromLedger(start);
        continue;
      }
      // A node that silently starts at its oldest ledger instead of failing the stale cursor.
      if (resumeFrom && cursorLedger(resumeFrom) < res.oldestLedger) this.recordGap(cursorLedger(resumeFrom), res.oldestLedger - 1);
      await this.tracker.apply(res.events);
      this.cursor = res.cursor;
      this.ledger = res.latestLedger;
      await this.persist();
      if (res.events.length < PAGE && cursorLedger(res.cursor) >= res.latestLedger - 1) break;
      resumeFrom = res.cursor;
      params = fromCursor(res.cursor);
    }
    this.latest = this.snapshot(new Date());
    return this.latest;
  }
}

export const registryCounter = new RegistryCounter();
