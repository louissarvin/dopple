import { checkRecipient, parseAddress, type CheckResult, type MemoInput, type Verdict } from '@doppel/check';
import { Networks } from '@stellar/stellar-sdk';

export interface HistoryContext {
  networkPassphrase?: string;
}

/** Addresses the sender has transacted with (G, M, C or W). Called with the sender's base account. */
export type HistoryProvider = (sender: string, ctx: HistoryContext) => Iterable<string> | Promise<Iterable<string>>;

export interface CheckRequest {
  sender: string;
  destination: string;
  memo: MemoInput;
  /** Threat registry answer, when one was consulted. */
  listed?: boolean;
}

export type Checker = (req: CheckRequest, ctx: HistoryContext) => Promise<CheckResult>;

/** Runs the shared verdict table locally against a history provider, one history fetch per sender. */
export function localChecker(history: HistoryProvider): () => Checker {
  return () => {
    const cache = new Map<string, Promise<string[]>>();
    return async (req, ctx) => {
      const base = parseAddress(req.sender)?.base ?? req.sender;
      let h = cache.get(base);
      if (!h) {
        h = Promise.resolve(history(base, ctx)).then((it) => [...it]);
        cache.set(base, h);
      }
      return checkRecipient(req, { history: await h, listed: req.listed });
    };
  };
}

export interface ApiOptions {
  /** Doppel backend origin; `/v1/check` is appended. */
  url: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  headers?: Record<string, string>;
}

const VERDICTS: readonly Verdict[] = ['GO', 'WARN', 'BLOCK'];

/** POST /v1/check on a Doppel backend, which adds feed, dust, directory and existence signals. */
export function apiChecker(opts: ApiOptions): () => Checker {
  const endpoint = new URL('v1/check', opts.url.endsWith('/') ? opts.url : `${opts.url}/`).toString();
  const doFetch = opts.fetch ?? fetch;
  const checker: Checker = async (req) => {
    const res = await doFetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...opts.headers },
      body: JSON.stringify({ sender: req.sender, destination: req.destination, ...(req.memo == null ? {} : { memo: req.memo }) }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
    });
    if (!res.ok) throw new Error(`Doppel API answered ${res.status}`);
    const body = (await res.json()) as { success?: unknown; data?: Partial<CheckResult> };
    const data = body?.data;
    if (body?.success !== true || !data || !VERDICTS.includes(data.verdict as Verdict) || !Array.isArray(data.reasons)) {
      throw new Error('Doppel API returned an unexpected body');
    }
    return { verdict: data.verdict as Verdict, reasons: data.reasons, match: data.match ?? null };
  };
  return () => checker;
}

export interface HorizonHistoryOptions {
  /** Horizon origin. Defaults to SDF's public or testnet Horizon, picked by network passphrase. */
  url?: string;
  /** Pages of 200 payment operations to read, newest first. */
  maxPages?: number;
  /** Incoming transfers at or below this amount are dust and never count as a counterparty. */
  dustMax?: number;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

const DEFAULT_HORIZON: Record<string, string> = {
  [Networks.PUBLIC]: 'https://horizon.stellar.org',
  [Networks.TESTNET]: 'https://horizon-testnet.stellar.org',
};

interface HorizonPayment {
  type?: string;
  from?: string;
  from_muxed?: string;
  to?: string;
  to_muxed?: string;
  amount?: string;
  funder?: string;
  account?: string;
  into?: string;
  starting_balance?: string;
  asset_balance_changes?: { type?: string; from?: string; to?: string; amount?: string }[] | null;
}

interface HorizonPage {
  _embedded?: { records?: HorizonPayment[] };
  _links?: { next?: { href?: string } };
}

/**
 * History from Horizon's `/accounts/{id}/payments`: everyone the sender paid, plus everyone who paid
 * the sender more than dust. Poisoners dust their target, so dust must never whitelist an address.
 */
export function horizonHistory(opts: HorizonHistoryOptions = {}): HistoryProvider {
  const maxPages = opts.maxPages ?? 3;
  const dustMax = opts.dustMax ?? 0.01;
  const doFetch = opts.fetch ?? fetch;

  return async (sender, ctx) => {
    // Horizon only indexes classic accounts; a contract sender has no payments history there.
    if (parseAddress(sender)?.kind !== 'G') return [];
    const origin = opts.url ?? (ctx.networkPassphrase ? DEFAULT_HORIZON[ctx.networkPassphrase] : undefined);
    if (!origin) throw new Error('No Horizon URL for this network; pass history or api to withDoppel');

    const base = new URL(origin);
    const out = new Set<string>();
    const edge = (from: string | undefined, to: string | undefined, amount: string | undefined, fromM?: string, toM?: string) => {
      if (!from || !to || from === to) return;
      if (from === sender) out.add(toM ?? to);
      else if (to === sender && !(Number(amount) <= dustMax)) out.add(fromM ?? from);
    };

    let next: string | undefined = new URL(`accounts/${sender}/payments?order=desc&limit=200`, `${base.origin}${base.pathname.replace(/\/?$/, '/')}`).toString();
    for (let page = 0; page < maxPages && next; page++) {
      const res = await doFetch(next, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000) });
      if (res.status === 404) return [];
      if (!res.ok) throw new Error(`Horizon answered ${res.status}`);
      const body = (await res.json()) as HorizonPage;
      const records = body._embedded?.records ?? [];
      for (const r of records) {
        switch (r.type) {
          case 'payment':
          case 'path_payment_strict_send':
          case 'path_payment_strict_receive':
            edge(r.from, r.to, r.amount, r.from_muxed, r.to_muxed);
            break;
          case 'create_account':
            edge(r.funder, r.account, r.starting_balance);
            break;
          case 'account_merge':
            // The record carries no amount; a merge is never dust.
            edge(r.account, r.into, undefined);
            break;
          case 'invoke_host_function':
            for (const c of r.asset_balance_changes ?? []) if (c.type === 'transfer') edge(c.from, c.to, c.amount);
            break;
        }
      }
      const href = body._links?.next?.href;
      // Follow pagination only on the same origin, and stop on a short page.
      next = records.length === 200 && href && new URL(href).origin === base.origin ? href : undefined;
    }
    return out;
  };
}
