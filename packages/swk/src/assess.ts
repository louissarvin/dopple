import type { CheckResult, MemoInput, ReasonCode, Verdict } from '@doppel/check';
import { DoppelBlockedError, DoppelCheckError, DoppelWarningDeclinedError, type DoppelFinding } from './errors.ts';
import { registryLookup, type RegistryOptions } from './registry.ts';
import { apiChecker, horizonHistory, localChecker, type ApiOptions, type Checker, type HistoryProvider } from './sources.ts';
import { decodeTransfers, type Transfer } from './transfers.ts';

export interface CheckOptions {
  /** The user's counterparties. Defaults to Horizon payments history for public and testnet. */
  history?: HistoryProvider;
  /** Use a Doppel backend's POST /v1/check instead of a local history check. */
  api?: string | ApiOptions;
  /** Proceed anyway when the envelope cannot be decoded or a check fails. Off by default. */
  failOpen?: boolean;
  /** On-chain threat registry checked for every recipient (free `is_listed` simulation). `false` turns it off. */
  registry?: false | RegistryOptions;
  /** Parallel recipient checks per transaction. */
  concurrency?: number;
}

export interface DoppelOptions extends CheckOptions {
  /** Called once per WARN recipient; signing continues only if it resolves to `true`. Without it, WARN declines. */
  onWarn?: (warning: DoppelFinding) => boolean | Promise<boolean>;
}

export interface AssessContext {
  networkPassphrase?: string;
  memo?: MemoInput;
}

export interface Assessment {
  /** Worst verdict among the recipients that could be checked; GO when there were none. */
  verdict: Verdict;
  results: { transfer: Transfer; result: CheckResult }[];
  /** WARN and BLOCK recipients, in operation order. */
  findings: DoppelFinding[];
  /** A recipient that could not be checked. Always null with failOpen. */
  failure: DoppelCheckError | null;
}

const LISTED = {
  code: 'KNOWN_POISONER',
  severity: 'BLOCK',
  message: 'Destination is listed in the Doppel threat registry',
} as const;

/** A registry listing is BLOCK even for an address in the user's history (it may be the earlier loss). */
function applyListing(r: CheckResult): CheckResult {
  if (r.reasons.some((x) => x.code === 'KNOWN_POISONER')) return { ...r, verdict: 'BLOCK' };
  return { ...r, verdict: 'BLOCK', reasons: [LISTED, ...r.reasons.filter((x) => x.code !== 'KNOWN_COUNTERPARTY')] };
}

// Most specific first, so the error names the attack rather than a side signal.
const VARIANT_ORDER: readonly ReasonCode[] = [
  'LOOKALIKE',
  'MUXED_LOOKALIKE',
  'SUFFIX_LOOKALIKE',
  'KNOWN_POISONER',
  'DIRECTORY_FLAG',
  'INVALID_ADDRESS',
  'MEMO_COPY',
  'DUSTED_SENDER',
  'DESTINATION_MISSING',
];

function finding(t: Transfer, result: CheckResult): DoppelFinding {
  const sev = result.verdict;
  const codes = new Set(result.reasons.filter((r) => r.severity === sev).map((r) => r.code));
  const variant = VARIANT_ORDER.find((c) => codes.has(c)) ?? result.reasons[0]?.code ?? 'LOOKALIKE';
  return {
    recipient: t.destination,
    sender: t.sender,
    matched: result.match?.address ?? null,
    variant,
    kind: t.kind,
    op: t.op,
    result,
  };
}

async function pool<T, R>(items: T[], size: number, fn: (x: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const out: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      try {
        out[i] = { status: 'fulfilled', value: await fn(items[i]!) };
      } catch (reason) {
        out[i] = { status: 'rejected', reason };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return out;
}

const RANK: Record<Verdict, number> = { GO: 0, WARN: 1, BLOCK: 2 };

/** Runs history (or the API) and the registry for each transfer. Never throws for a single recipient. */
export function createAssessor(opts: CheckOptions = {}): (transfers: Transfer[], ctx?: AssessContext) => Promise<Assessment> {
  if (opts.history && opts.api) throw new TypeError('withDoppel: pass either history or api, not both');
  const makeChecker: () => Checker = opts.api
    ? apiChecker(typeof opts.api === 'string' ? { url: opts.api } : opts.api)
    : localChecker(opts.history ?? horizonHistory());
  const concurrency = Math.max(1, opts.concurrency ?? 4);
  // One lookup per assessor: listings are cached for its session.
  const listedLookup = opts.registry === false ? null : registryLookup(opts.registry);

  const listed = async (address: string, networkPassphrase?: string): Promise<boolean | undefined> => {
    const p = listedLookup?.(address, networkPassphrase);
    if (!p) return undefined;
    try {
      return await p;
    } catch (err) {
      if (opts.failOpen) return undefined;
      throw new DoppelCheckError('Doppel could not reach the threat registry', { cause: err });
    }
  };

  return async (transfers, ctx = {}) => {
    const check = makeChecker();
    const hctx = { networkPassphrase: ctx.networkPassphrase };
    const settled = await pool(transfers, concurrency, async (t) => {
      const isListed = await listed(t.destination, ctx.networkPassphrase);
      const r = await check({ sender: t.sender, destination: t.destination, memo: ctx.memo, listed: isListed }, hctx);
      return isListed ? applyListing(r) : r;
    });

    const out: Assessment = { verdict: 'GO', results: [], findings: [], failure: null };
    for (const [i, r] of settled.entries()) {
      const t = transfers[i]!;
      if (r.status === 'rejected') {
        if (opts.failOpen || out.failure) continue;
        out.failure = r.reason instanceof DoppelCheckError ? r.reason : new DoppelCheckError('Doppel could not check every recipient', { cause: r.reason });
        continue;
      }
      out.results.push({ transfer: t, result: r.value });
      if (r.value.verdict !== 'GO') out.findings.push(finding(t, r.value));
      if (RANK[r.value.verdict] > RANK[out.verdict]) out.verdict = r.value.verdict;
    }
    return out;
  };
}

/** Throws on BLOCK, then on a check failure, then on any WARN that `onWarn` does not confirm. */
export async function enforce(a: Assessment, onWarn?: DoppelOptions['onWarn']): Promise<void> {
  const block = a.findings.find((f) => f.result.verdict === 'BLOCK');
  if (block) throw new DoppelBlockedError(block);
  if (a.failure) throw a.failure;
  for (const w of a.findings) {
    if ((await onWarn?.(w)) !== true) throw new DoppelWarningDeclinedError(w);
  }
}

/** Resolves when every recipient in `envelope` may be signed for; throws a DoppelError otherwise. */
export function createGuard(opts: DoppelOptions = {}): (envelope: unknown, networkPassphrase?: string) => Promise<void> {
  const assess = createAssessor(opts);
  return async (envelope, networkPassphrase) => {
    let decoded;
    try {
      if (typeof envelope !== 'string') throw new TypeError('transaction XDR must be a string');
      decoded = decodeTransfers(envelope, networkPassphrase);
    } catch (err) {
      if (opts.failOpen) return;
      throw new DoppelCheckError('Doppel could not decode the transaction', { cause: err });
    }
    await enforce(await assess(decoded.transfers, { networkPassphrase, memo: decoded.memo }), opts.onWarn);
  };
}

/** Same checks for recipients known before any transaction exists (a payment request, a channel recipient). */
export function createRecipientGuard(opts: DoppelOptions = {}): (transfers: Transfer[], ctx?: AssessContext) => Promise<void> {
  const assess = createAssessor(opts);
  return async (transfers, ctx) => enforce(await assess(transfers, ctx), opts.onWarn);
}
