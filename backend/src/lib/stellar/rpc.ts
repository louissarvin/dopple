import { RPC_URLS, RPC_TIMEOUT_MS } from '../../config/main-config.ts';
import { logger, safeHost } from '../logger.ts';
import { sleep } from '../../utils/miscUtils.ts';

/** Raw `getTransactions` item with base64 XDR (stellar-rpc v30). */
export interface RpcTransaction {
  status: 'SUCCESS' | 'FAILED';
  txHash: string;
  applicationOrder: number;
  feeBump: boolean;
  envelopeXdr: string;
  resultXdr: string;
  resultMetaXdr?: string;
  events?: { transactionEventsXdr?: string[]; contractEventsXdr?: string[][] };
  ledger: number;
  createdAt: number;
}

export interface TransactionsPage {
  transactions: RpcTransaction[];
  latestLedger: number;
  oldestLedger: number;
  cursor: string;
}

/** Raw `getEvents` item with base64 XDR. `id` is a 19-char TOID, a hyphen, and a 10-digit event index. */
export interface RpcEvent {
  type: string;
  ledger: number;
  ledgerClosedAt: string;
  contractId: string;
  id: string;
  operationIndex: number;
  transactionIndex: number;
  txHash: string;
  topic: string[];
  value: string;
}

export interface EventsPage {
  events: RpcEvent[];
  latestLedger: number;
  oldestLedger?: number;
  cursor: string;
}

export interface Health {
  status: string;
  latestLedger: number;
  oldestLedger: number;
  ledgerRetentionWindow: number;
}

/** RPC caps getTransactions pages at 200 (measured; the SDK typedoc's 10000 is wrong). */
export const MAX_PAGE = 200;
/** getEvents accepts 1 to 10000 per page. */
export const MAX_EVENTS_PAGE = 10_000;

/** base64 ScVal of Symbol("transfer"). */
const TRANSFER_TOPIC = 'AAAADwAAAAh0cmFuc2Zlcg==';

/** getEvents cursors look like `0284042821692817407-4294967295`; getTransactions cursors are bare TOIDs. */
export const isEventsCursor = (c: string | null | undefined): c is string => !!c && /^\d{19}-\d{10}$/.test(c);

/** SDK option for a configured URL: the SDK refuses http:// unless told, so allow it only for http:// URLs. */
export const httpOption = (url: string): { allowHttp: boolean } => ({ allowHttp: new URL(url).protocol === 'http:' });

export class RpcError extends Error {
  constructor(
    message: string,
    readonly code: number | null,
    readonly retryable: boolean
  ) {
    super(message);
    this.name = 'RpcError';
  }
}

interface Provider {
  url: string;
  host: string;
  cooldownUntil: number;
  failures: number;
}

/** JSON-RPC client that rotates across providers and backs off on 429, 5xx and network errors. */
export interface RpcOptions {
  urls?: string[];
  timeoutMs?: number;
  maxAttempts?: number;
  /**
   * Stay on one provider and fail over only after `failoverAfter` consecutive failures. Cursors are
   * provider-specific in practice (a lagging provider rejects a cursor another one issued), so the live
   * tail must not rotate on every call.
   */
  sticky?: boolean;
  failoverAfter?: number;
  /** Sleep through a provider cooldown (workers) or fail fast instead (request paths). */
  waitForCooldown?: boolean;
}

/** JSON-RPC client that rotates across providers (or sticks to one) and backs off on 429, 5xx and network errors. */
export class StellarRpc {
  private readonly providers: Provider[];
  private next = 0;
  private primary = 0;
  private readonly timeoutMs: number;
  private readonly maxAttempts: number;
  private readonly sticky: boolean;
  private readonly failoverAfter: number;
  private readonly waitForCooldown: boolean;

  constructor(opts: RpcOptions = {}) {
    const urls = opts.urls ?? RPC_URLS;
    if (!urls.length) throw new Error('At least one RPC URL is required');
    this.providers = urls.map((url) => ({ url, host: safeHost(url), cooldownUntil: 0, failures: 0 }));
    this.timeoutMs = opts.timeoutMs ?? RPC_TIMEOUT_MS;
    this.maxAttempts = opts.maxAttempts ?? 6;
    this.sticky = opts.sticky ?? false;
    this.failoverAfter = opts.failoverAfter ?? 3;
    this.waitForCooldown = opts.waitForCooldown ?? true;
  }

  private pick(): Provider {
    if (this.sticky) return this.providers[this.primary]!;
    const now = Date.now();
    for (let i = 0; i < this.providers.length; i++) {
      const p = this.providers[(this.next + i) % this.providers.length]!;
      if (p.cooldownUntil <= now) {
        this.next = (this.next + i + 1) % this.providers.length;
        return p;
      }
    }
    // Everyone is cooling down: take the one that recovers first.
    return this.providers.reduce((a, b) => (a.cooldownUntil <= b.cooldownUntil ? a : b));
  }

  private penalize(p: Provider): void {
    p.failures++;
    p.cooldownUntil = Date.now() + Math.min(60_000, 1000 * 2 ** Math.min(p.failures, 6));
    if (this.sticky && p === this.providers[this.primary] && p.failures >= this.failoverAfter && this.providers.length > 1) {
      this.primary = (this.primary + 1) % this.providers.length;
      logger.warn({ from: p.host, to: this.providers[this.primary]!.host }, 'rpc failover');
    }
  }

  /** Host of the provider the next call will use (logged by the indexer). */
  currentHost(): string {
    return this.pick().host;
  }

  async call<T>(method: string, params: Record<string, unknown>): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt < this.maxAttempts; attempt++) {
      const p = this.pick();
      const wait = p.cooldownUntil - Date.now();
      if (wait > 0) {
        if (!this.waitForCooldown) throw new RpcError('All providers are cooling down', null, false);
        await sleep(wait);
      }
      try {
        const res = await fetch(p.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        if (res.status === 429 || res.status >= 500) {
          throw new RpcError(`HTTP ${res.status}`, res.status, true);
        }
        if (!res.ok) throw new RpcError(`HTTP ${res.status}`, res.status, false);
        const body = (await res.json()) as { result?: T; error?: { code: number; message: string } };
        if (body.error) {
          // -32603 internal and -32000-range server errors are provider-side; params errors are ours.
          // A range error can mean this provider lags or trims differently; another may serve it.
          const retryable =
            body.error.code === -32603 || body.error.code <= -32000 || /must be between/.test(body.error.message);
          throw new RpcError(body.error.message, body.error.code, retryable);
        }
        if (body.result === undefined) throw new RpcError('Empty RPC result', null, true);
        p.failures = 0;
        return body.result;
      } catch (err) {
        lastError = err;
        const retryable = !(err instanceof RpcError) || err.retryable;
        logger.warn(
          { provider: p.host, method, attempt, err: err instanceof Error ? err.message : String(err) },
          'rpc call failed'
        );
        if (!retryable) throw err;
        this.penalize(p);
      }
    }
    throw lastError instanceof Error ? lastError : new Error('RPC call failed');
  }

  getHealth(): Promise<Health> {
    return this.call<Health>('getHealth', {});
  }

  /** One page: pass `startLedger` for the first page, then only the returned `cursor` (never both). */
  getTransactions(from: { startLedger: number } | { cursor: string }, limit = MAX_PAGE): Promise<TransactionsPage> {
    const pageLimit = Math.max(1, Math.min(MAX_PAGE, Math.floor(limit)));
    const params =
      'cursor' in from
        ? { pagination: { cursor: from.cursor, limit: pageLimit }, xdrFormat: 'base64' }
        : { startLedger: from.startLedger, pagination: { limit: pageLimit }, xdrFormat: 'base64' };
    return this.call<TransactionsPage>('getTransactions', params);
  }

  /**
   * SAC transfer events (exactly 4 topics: transfer, from, to, asset) for every asset, classic and Soroban.
   * Classic payments, path payments, create_account and merges emit these since CAP-67 (protocol 23).
   * `endLedger` is exclusive and, like `startLedger`, cannot be combined with a cursor.
   */
  getTransferEvents(
    from: { startLedger: number; endLedger?: number } | { cursor: string },
    limit = MAX_EVENTS_PAGE
  ): Promise<EventsPage> {
    const pageLimit = Math.max(1, Math.min(MAX_EVENTS_PAGE, Math.floor(limit)));
    const filters = [{ type: 'contract', topics: [[TRANSFER_TOPIC, '*', '*', '*']] }];
    const params =
      'cursor' in from
        ? { filters, pagination: { cursor: from.cursor, limit: pageLimit }, xdrFormat: 'base64' }
        : { ...from, filters, pagination: { limit: pageLimit }, xdrFormat: 'base64' };
    return this.call<EventsPage>('getEvents', params);
  }

  /** One transaction by hash (7-day window). `status` is NOT_FOUND outside it. */
  getTransaction(hash: string): Promise<Partial<RpcTransaction> & { status: 'SUCCESS' | 'FAILED' | 'NOT_FOUND' }> {
    return this.call('getTransaction', { hash, xdrFormat: 'base64' });
  }

  getLedgerEntries(keys: string[]): Promise<{ entries: { key: string; xdr: string }[] | null; latestLedger: number }> {
    return this.call('getLedgerEntries', { keys, xdrFormat: 'base64' });
  }
}

/** Live tail and backfill: sticky, so cursors and latestLedger stay consistent with one provider. */
export const rpc = new StellarRpc({ sticky: true });
/** Worker lookups (getTransaction, account entries): rotating, fewer retries, never shared with the tail. */
export const lookupRpc = new StellarRpc({ maxAttempts: 3, timeoutMs: 10_000 });
