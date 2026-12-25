import { HORIZON_URL } from '../../config/main-config.ts';
import { logger } from '../logger.ts';
import { sleep } from '../../utils/miscUtils.ts';

// Horizon is "nearing end-of-life"; it is used only for funder lookups older than our RPC window.

interface HorizonOp {
  type: string;
  created_at: string;
  transaction_hash: string;
  source_account: string;
  funder?: string;
  account?: string;
  into?: string;
}

interface Page {
  _embedded: { records: HorizonOp[] };
  _links: { next: { href: string } };
}

async function getJson<T>(url: string): Promise<T | null> {
  for (let attempt = 0; ; attempt++) {
    let res: Response | null = null;
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(15_000), headers: { accept: 'application/json' } });
    } catch (err) {
      if (attempt >= 3) throw err;
    }
    if (res) {
      if (res.ok) return (await res.json()) as T;
      if (res.status === 404) return null;
      if ((res.status !== 429 && res.status < 500) || attempt >= 3) throw new Error(`Horizon HTTP ${res.status}`);
    }
    await sleep(1000 * 2 ** attempt);
  }
}

export interface Lifecycle {
  /** Account that ran create_account for the lifecycle active at `at`. */
  funder: string | null;
  createdAt: string | null;
  /** Where the account merged its balance after `at`. */
  mergedInto: string | null;
}

/**
 * Find who created `account` for the lifecycle that was live at `at`, and where it merged afterwards.
 * Poisoner vanity addresses are recreated many times, so we walk the account's operations newest first.
 */
export async function lookupLifecycle(account: string, at: Date, maxPages = 5): Promise<Lifecycle> {
  const out: Lifecycle = { funder: null, createdAt: null, mergedInto: null };
  let url: string | null = `${HORIZON_URL}/accounts/${account}/operations?order=desc&limit=200`;
  const atIso = at.toISOString();
  for (let i = 0; i < maxPages && url; i++) {
    const page: Page | null = await getJson<Page>(url);
    if (!page) return out;
    const records = page._embedded.records;
    for (const op of records) {
      if (op.type === 'account_merge' && op.source_account === account && op.created_at >= atIso && op.into) {
        out.mergedInto = op.into; // newest-first, so the last one seen is the first merge after `at`
      }
      if (op.type === 'create_account' && op.account === account && op.created_at <= atIso && op.funder) {
        out.funder = op.funder;
        out.createdAt = op.created_at;
        return out;
      }
    }
    if (records.length < 200) break;
    url = page._links.next.href;
  }
  if (!out.funder) logger.debug({ account }, 'no create_account found within horizon page budget');
  return out;
}

/** The account that created `account` the first time (links funder families, e.g. GDNHPX seeded GCWB3). */
export async function lookupCreator(account: string): Promise<string | null> {
  const page = await getJson<Page>(`${HORIZON_URL}/accounts/${account}/operations?order=asc&limit=1`);
  const op = page?._embedded.records[0];
  return op?.type === 'create_account' && op.account === account ? (op.funder ?? null) : null;
}

/** Request-path variant of lookupCreator: one attempt, short timeout. Throws on failure; null when there is no creator. */
export async function fetchCreatorOnce(account: string, timeoutMs: number): Promise<string | null> {
  const res = await fetch(`${HORIZON_URL}/accounts/${account}/operations?order=asc&limit=1`, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { accept: 'application/json' },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Horizon HTTP ${res.status}`);
  const op = ((await res.json()) as Page)._embedded?.records?.[0];
  return op?.type === 'create_account' && op.account === account ? (op.funder ?? null) : null;
}
