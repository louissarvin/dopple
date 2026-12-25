import { FLAG_TAGS, checkRecipient, counterfeitAsset, parseAddress, parseAsset, suffixKey, type CheckResult, type MemoInput, type Reason, type ReasonCode } from '@doppel/check';
import { prismaQuery } from '../lib/prisma.ts';
import { accountExists } from '../lib/stellar/accounts.ts';
import { getCachedDirectory, type DirectoryInfo } from '../lib/stellar/directory.ts';
import { isReportable } from './attestation.ts';
import { registryListed, type RegistryLookup } from './registryListing.ts';
import { directorySignal, UNCHECKED_DIRECTORY, type DirectorySignal } from './directorySignal.ts';
import { REGISTRY_CONTRACT_ID } from '../config/main-config.ts';

export interface CheckRequest {
  sender: string;
  destination: string;
  memo?: MemoInput;
  /** SEP-11 asset the payment delivers; validated at the route. */
  asset?: string;
}

/** Backend-only reason: the shared verdict table in @doppel/check does not know it. */
export type CheckReason = Omit<Reason, 'code'> & { code: ReasonCode | 'CREATOR_FLAGGED' };

export interface CheckResponse extends Omit<CheckResult, 'reasons'> {
  reasons: CheckReason[];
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
    /**
     * Directory verdict input: `checked` false means the destination's entry could not be read; `role` names the flagged
     * account (destination: DIRECTORY_FLAG, creator: CREATOR_FLAGGED) and `name` its label.
     */
    directoryCheck: { checked: boolean; role: 'destination' | 'creator' | null; name: string | null; creator: string | null };
    copiedMemos: number;
    /**
     * Present when the request named an asset. `imitates` is the real `CODE:ISSUER` a counterfeit copies;
     * `issuerFlagged` is null when no lookup ran (genuine asset) or the issuer could not be checked.
     */
    asset: { given: string; imitates: string | null; issuerFlagged: boolean | null } | null;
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
  directorySignal?: (addr: string, cached: DirectoryInfo | null) => Promise<DirectorySignal>;
  cachedDirectory?: (addr: string) => Promise<DirectoryInfo | null>;
}

const defaultDeps: CheckDeps = { registryListed, directorySignal };

const LOOKALIKE_CODES: ReadonlySet<string> = new Set(['LOOKALIKE', 'SUFFIX_LOOKALIKE', 'MUXED_LOOKALIKE']);
const SEVERITY = { GO: 0, WARN: 1, BLOCK: 2 } as const;

/**
 * The creator's `malicious` tag: WARN alone, BLOCK next to a lookalike. Many `malicious` entries are scam token
 * issuers rather than poisoners, so it never blocks on its own.
 */
export function withCreatorReason(
  result: CheckResult,
  creator: DirectorySignal['creatorFlagged']
): Pick<CheckResponse, 'verdict' | 'reasons'> {
  if (!creator) return { verdict: result.verdict, reasons: result.reasons };
  const lookalike = result.reasons.some((r) => LOOKALIKE_CODES.has(r.code));
  const label = creator.name ? ` ("${creator.name}")` : '';
  const reason: CheckReason = {
    code: 'CREATOR_FLAGGED',
    severity: lookalike ? 'BLOCK' : 'WARN',
    message: `Stellar Expert directory tags the account that created the destination as malicious${label}`,
  };
  const reasons = [...result.reasons, reason];
  const verdict = SEVERITY[reason.severity] > SEVERITY[result.verdict] ? reason.severity : result.verdict;
  return { verdict, reasons };
}

export async function runCheck(req: CheckRequest, deps: CheckDeps = defaultDeps): Promise<CheckResponse> {
  const sender = parseAddress(req.sender);
  const dest = parseAddress(req.destination);
  if (!sender || !dest) {
    const r = checkRecipient(req, { history: [] });
    return { ...r, signals: emptySignals(), evidence: [], historySince: null };
  }
  const s = sender.base;
  const sufs = [...new Set([suffixKey(dest.address), suffixKey(dest.base)])];

  const [similar, exact, poisoner, events, exists, dir, oldest, onChain, assetCheck] = await Promise.all([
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
    // A fresh node has no cached entry, so the signal reads the directory live when the cache misses.
    getCachedDirectory(dest.base).then((cached) => (deps.directorySignal ?? directorySignal)(dest.base, cached)),
    historyStart(),
    deps.registryListed(dest.base),
    issuerCheck(req.asset, deps),
  ]);
  const directory = dir.destination;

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
    assetIssuerFlagged: assetCheck?.issuerFlagged === true,
  });

  return {
    ...result,
    ...withCreatorReason(result, dir.creatorFlagged),
    signals: {
      listed,
      listedSource,
      registry: { contract: REGISTRY_CONTRACT_ID, checked: onChain.checked, listed: onChain.listed },
      detected,
      dustedSender: dust.length > 0,
      destinationExists: exists ?? null,
      directory: directory?.found ? { name: directory.name, tags: directory.tags } : null,
      directoryCheck: directoryCheck(dir),
      copiedMemos: copiedMemos.length,
      asset: assetCheck,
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
    directoryCheck: directoryCheck(UNCHECKED_DIRECTORY),
    copiedMemos: 0,
    asset: null,
  };
}

/**
 * For a counterfeit asset only, whether its issuer is listed on the registry or tagged hostile in the directory.
 * Genuine or uncopied assets cost no lookup.
 */
export async function issuerCheck(asset: string | undefined, deps: CheckDeps): Promise<CheckResponse['signals']['asset']> {
  if (asset === undefined) return null;
  const parsed = parseAsset(asset);
  const fake = parsed ? counterfeitAsset(parsed) : null;
  if (!parsed || parsed.native || !fake) return { given: asset, imitates: null, issuerFlagged: null };
  const imitates = `${fake.imitates.code}:${fake.imitates.issuer}`;
  const issuer = parsed.issuer;
  const [onChain, dir] = await Promise.all([
    deps.registryListed(issuer),
    (deps.cachedDirectory ?? getCachedDirectory)(issuer).then((cached) => (deps.directorySignal ?? directorySignal)(issuer, cached)),
  ]);
  const tagged = Boolean(dir.destination?.found && dir.destination.tags.some((t) => FLAG_TAGS.includes(t)));
  const checked = onChain.checked || dir.destination !== null;
  const issuerFlagged = onChain.listed === true || tagged ? true : checked ? false : null;
  return { given: asset, imitates, issuerFlagged };
}

function directoryCheck(d: DirectorySignal): CheckResponse['signals']['directoryCheck'] {
  const destFlagged = Boolean(d.destination?.found && d.destination.tags.some((t) => FLAG_TAGS.includes(t)));
  const role = destFlagged ? 'destination' : d.creatorFlagged ? 'creator' : null;
  const name = role === 'destination' ? d.destination!.name : (d.creatorFlagged?.name ?? null);
  return { checked: d.destination !== null, role, name, creator: d.creator };
}
