import { nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { REGISTRY_CONTRACT_ID } from '../config/main-config.ts';
import { logger } from '../lib/logger.ts';
import { isPaused, testnetRpc } from '../lib/stellar/registry.ts';
import type { StellarRpc } from '../lib/stellar/rpc.ts';

/** Raw getEvents item (base64 XDR). */
export interface RegistryEvent {
  id: string;
  ledger: number;
  topic: string[];
  value: string;
}

export interface OnChainListed {
  /** Addresses `is_listed` would return true for at `ledger` (0 while paused). */
  listed: number;
  /** True when the scan reached the contract's deployment (its `configured` event), so no listing predates it. */
  exact: boolean;
  paused: boolean;
  ledger: number;
  updatedAt: Date;
}

const PAGE = 10_000;
// This runs in the API process: yield between slices so a big first scan never stalls requests.
const APPLY_SLICE = 500;
const sym = (s: string): string => nativeToScVal(s, { type: 'symbol' }).toXDR('base64');
const REPORTED = sym('reported');
const REVOKED = sym('revoked');
const CONFIGURED = sym('configured');
// getEvents scans a bounded ledger range per call, so a full retention window takes about a dozen pages.
const MAX_PAGES_PER_REFRESH = 40;

/**
 * Replays the registry's own events (`reported`, `revoked`, `configured`) into the live listing set,
 * mirroring the contract: `reported` carries the stored expiry, `revoked` removes, expiry is `seq <= expires`.
 */
export class RegistryListingTracker {
  private readonly expires = new Map<string, number>();
  private lastId = '';
  sawDeploy = false;

  /** Keys are the address topic's XDR (canonical), so no strkey decoding is needed to count. */
  async apply(events: RegistryEvent[]): Promise<void> {
    for (const [i, ev] of events.entries()) {
      if (i > 0 && i % APPLY_SLICE === 0) await new Promise((resolve) => setImmediate(resolve));
      // Ids are ordered; a resumed scan may repeat the boundary event.
      if (ev.id <= this.lastId) continue;
      this.lastId = ev.id;
      const name = ev.topic[0];
      if (name === CONFIGURED) this.sawDeploy = true;
      else if (name === REVOKED && ev.topic.length === 2) this.expires.delete(ev.topic[1]!);
      else if (name === REPORTED && ev.topic.length === 2) {
        const data = scValToNative(xdr.ScVal.fromXDR(ev.value, 'base64')) as { expires?: unknown };
        if (typeof data?.expires === 'number' || typeof data?.expires === 'bigint') this.expires.set(ev.topic[1]!, Number(data.expires));
      }
    }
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
    this.lastId = '';
    this.sawDeploy = false;
  }
}

interface EventsResult {
  events: RegistryEvent[];
  cursor: string;
  latestLedger: number;
  oldestLedger: number;
}

const cursorLedger = (cursor: string): number => Number(BigInt(cursor.split('-')[0] ?? '0') >> 32n);

/** Incremental on-chain listed count for /v1/stats, from the registry's events within RPC retention. */
export class RegistryCounter {
  private readonly tracker = new RegistryListingTracker();
  private cursor: string | null = null;
  private latest: OnChainListed | null = null;

  constructor(
    private readonly rpc: Pick<StellarRpc, 'call' | 'getHealth'> = testnetRpc,
    private readonly contractId: string = REGISTRY_CONTRACT_ID,
    private readonly paused: () => Promise<boolean> = isPaused
  ) {}

  get value(): OnChainListed | null {
    return this.latest;
  }

  async refresh(): Promise<OnChainListed> {
    const filters = [{ type: 'contract', contractIds: [this.contractId] }];
    let params: Record<string, unknown>;
    if (this.cursor) params = { filters, pagination: { cursor: this.cursor, limit: PAGE }, xdrFormat: 'base64' };
    else {
      const health = await this.rpc.getHealth();
      params = { startLedger: health.oldestLedger, filters, pagination: { limit: PAGE }, xdrFormat: 'base64' };
    }
    let latestLedger = 0;
    for (let page = 0; page < MAX_PAGES_PER_REFRESH; page++) {
      let res: EventsResult;
      try {
        res = await this.rpc.call<EventsResult>('getEvents', params);
      } catch (err) {
        // A cursor older than retention: start over from the oldest retained ledger.
        if (this.cursor && /range|must be between/i.test((err as Error).message)) {
          logger.warn({ err: (err as Error).message }, 'registry event cursor out of retention, rescanning');
          this.cursor = null;
          this.tracker.reset();
          return this.refresh();
        }
        throw err;
      }
      await this.tracker.apply(res.events);
      this.cursor = res.cursor;
      latestLedger = res.latestLedger;
      if (res.events.length < PAGE && cursorLedger(res.cursor) >= res.latestLedger - 1) break;
      params = { filters, pagination: { cursor: res.cursor, limit: PAGE }, xdrFormat: 'base64' };
    }
    const paused = await this.paused();
    this.latest = {
      listed: paused ? 0 : this.tracker.live(latestLedger),
      exact: this.tracker.sawDeploy,
      paused,
      ledger: latestLedger,
      updatedAt: new Date(),
    };
    return this.latest;
  }
}

export const registryCounter = new RegistryCounter();
