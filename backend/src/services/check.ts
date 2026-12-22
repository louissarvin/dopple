import { checkRecipient, parseAddress, suffixKey, type CheckResult, type MemoInput } from '@doppel/check';
import { prismaQuery } from '../lib/prisma.ts';
import { accountExists } from '../lib/stellar/accounts.ts';
import { getCachedDirectory } from '../lib/stellar/directory.ts';
import { isReportable } from './attestation.ts';
import { registryListed, type RegistryLookup } from './registryListing.ts';
import { REGISTRY_CONTRACT_ID } from '../config/main-config.ts';

export interface CheckRequest {
  sender: string;
  destination: string;
  memo?: MemoInput;
}

export interface CheckResponse extends CheckResult {
  signals: {
    /** Confirmed: listed on the canonical on-chain registry, or passes the local gate that publishes to it. */
    listed: boolean;
    /** Where `listed` came from: the on-chain registry wins over the local gate; null when not listed. */
    listedSource: 'registry' | 'local' | null;
    /** The canonical registry's answer. `checked: false` means it could not be asked and the verdict used local data only. */
    registry: { contract: string; checked: boolean; listed: boolean | null };
    /** In the feed but not confirmed (weak signal, vetting pending, or held). */
    detected: boolean;
    dustedSender: boolean;
    destinationExists: boolean | null;
    directory: { name: string | null; tags: string[] } | null;
    copiedMemos: number;
  };
  evidence: { txHash: string; realTxHash: string; ts: Date; variant: string; tier: string }[];
  /** The history window this answer is based on; older payments are not known to Doppel. */
  historySince: Date | null;
}

const HISTORY_LIMIT = 500;

/** The oldest stored edge only moves when the hourly cleanup prunes, so one lookup a minute is enough. */
const HISTORY_START_TTL_MS = 60_000;
let historyStartCache: { at: number; value: Promise<Date | null> } | null = null;

function historyStart(): Promise<Date | null> {
  const now = Date.now();
  if (historyStartCache && now - historyStartCache.at < HISTORY_START_TTL_MS) return historyStartCache.value;
  const value = prismaQuery.paymentEdge
    .findFirst({ orderBy: { ts: 'asc' }, select: { ts: true } })
    .then((r) => r?.ts ?? null);
  historyStartCache = { at: now, value };
  // A failed lookup must not stay cached for a minute.
  value.catch(() => {
    if (historyStartCache?.value === value) historyStartCache = null;
  });
  return value;
}

/**
 * Gather signals for one sender/destination pair and run the shared verdict table.
 * History is narrowed to counterparties sharing the destination's last 4 chars: only those can match.
 */
export interface CheckDeps {
  registryListed: (addr: string) => Promise<RegistryLookup>;
}

const defaultDeps: CheckDeps = { registryListed };

export async function runCheck(req: CheckRequest, deps: CheckDeps = defaultDeps): Promise<CheckResponse> {
  const sender = parseAddress(req.sender);
  const dest = parseAddress(req.destination);
  if (!sender || !dest) {
    const r = checkRecipient(req, { history: [] });
    return { ...r, signals: emptySignals(), evidence: [], historySince: null };
  }
  const s = sender.base;
  const sufs = [...new Set([suffixKey(dest.address), suffixKey(dest.base)])];

  const [similar, exact, poisoner, events, exists, directory, oldest, onChain] = await Promise.all([
    prismaQuery.paymentEdge.findMany({
      where: {
        // Suffix keys are base addresses; muxed counterparties are few, so load them all for M vs M matches.
        OR: [
          { from: s, toSuf: { in: sufs } },
          { to: s, fromSuf: { in: sufs } },
          ...(dest.kind === 'M' || dest.kind === 'W' ? [{ from: s, toMuxed: { not: null } }] : []),
        ],
      },
      orderBy: { ts: 'desc' },
      take: HISTORY_LIMIT,
      select: { from: true, fromMuxed: true, to: true, toMuxed: true },
    }),
    prismaQuery.paymentEdge.findFirst({
      where: {
        // The suffix columns are derived from from/to; naming them makes each branch one (party, suffix) probe.
        OR: [
          { from: s, toSuf: suffixKey(dest.base), to: dest.base },
          { to: s, fromSuf: suffixKey(dest.base), from: dest.base },
        ],
      },
      select: { id: true },
    }),
    prismaQuery.poisoner.findUnique({ where: { address: dest.base }, select: { address: true, suppressedAt: true } }),
    prismaQuery.poisonEvent.findMany({
      where: { poisoner: dest.base, target: s },
      orderBy: { ts: 'desc' },
      take: 20,
      select: { txHash: true, realTxHash: true, ts: true, variant: true, tier: true, memoType: true, memo: true },
    }),
    accountExists(dest.base),
    getCachedDirectory(dest.base),
    historyStart(),
    deps.registryListed(dest.base),
  ]);

  const history: string[] = [];
  for (const e of similar) {
    if (e.from === s) history.push(e.toMuxed ?? e.to);
    else history.push(e.fromMuxed ?? e.from);
  }
  if (exact) history.push(dest.base);

  // A suppressed address was found wrong: none of its detections count against it any more.
  const active = poisoner && !poisoner.suppressedAt ? poisoner : null;
  const listedOnChain = onChain.listed === true;
  const listedLocally = active ? await isReportable(dest.base) : false;
  const listed = listedOnChain || listedLocally;
  const listedSource = listedOnChain ? 'registry' : listedLocally ? 'local' : null;
  const detected = Boolean(active) && !listed;
  const dust = active ? events : [];

  const copiedMemos = dust
    .filter((e) => e.variant === 'MEMO_COPY' && e.memoType && e.memo)
    .map((e) => ({ type: e.memoType as 'id' | 'text' | 'hash' | 'return', value: e.memo }));

  const result = checkRecipient(req, {
    history,
    listed,
    detected,
    dustedSender: dust.length > 0,
    destinationExists: exists,
    directoryTags: directory?.tags ?? [],
    copiedMemos,
  });

  return {
    ...result,
    signals: {
      listed,
      listedSource,
      registry: { contract: REGISTRY_CONTRACT_ID, checked: onChain.checked, listed: onChain.listed },
      detected,
      dustedSender: dust.length > 0,
      destinationExists: exists ?? null,
      directory: directory?.found ? { name: directory.name, tags: directory.tags } : null,
      copiedMemos: copiedMemos.length,
    },
    evidence: dust.map(({ txHash, realTxHash, ts, variant, tier }) => ({ txHash, realTxHash, ts, variant, tier })),
    historySince: oldest,
  };
}

function emptySignals(): CheckResponse['signals'] {
  return {
    listed: false,
    listedSource: null,
    registry: { contract: REGISTRY_CONTRACT_ID, checked: false, listed: null },
    detected: false,
    dustedSender: false,
    destinationExists: null,
    directory: null,
    copiedMemos: 0,
  };
}
