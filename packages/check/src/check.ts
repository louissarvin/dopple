import { counterfeitAsset, parseAsset } from './asset.ts';
import { bestMatch, type RankedMatch } from './match.ts';
import { normalizeMemo, type MemoInput } from './memo.ts';
import { parseAddress } from './strkey.ts';

export type Verdict = 'GO' | 'WARN' | 'BLOCK';

export type ReasonCode =
  | 'INVALID_ADDRESS'
  | 'SELF'
  | 'KNOWN_COUNTERPARTY'
  | 'KNOWN_POISONER'
  | 'DETECTED_UNCONFIRMED'
  | 'DIRECTORY_FLAG'
  | 'LOOKALIKE'
  | 'SUFFIX_LOOKALIKE'
  | 'MUXED_LOOKALIKE'
  | 'DUSTED_SENDER'
  | 'DESTINATION_MISSING'
  | 'MEMO_COPY'
  | 'INVALID_ASSET'
  | 'COUNTERFEIT_ASSET';

export interface Reason {
  code: ReasonCode;
  severity: Verdict;
  message: string;
}

export interface CheckInput {
  sender: string;
  destination: string;
  memo?: MemoInput;
  /** SEP-11 asset the payment delivers (`native` or `CODE:ISSUER`). Omitted: no asset check. */
  asset?: string;
}

export interface CheckSignals {
  /** Addresses the sender has paid or been paid by (G, C, M or W). Only suffix matches can matter. */
  history: Iterable<string>;
  /** Destination is a confirmed poisoner: it passes the same gate that publishes to the on-chain registry. */
  listed?: boolean;
  /** Destination was detected in the feed but is not confirmed (single weak signal, still vetting, or held). */
  detected?: boolean;
  /** Destination sent dust to the sender. */
  dustedSender?: boolean;
  /** False when the destination account does not exist on chain; undefined when unknown. */
  destinationExists?: boolean;
  /** Stellar Expert directory tags for the destination. */
  directoryTags?: readonly string[];
  /** Memos carried by dust from the destination to the sender that copied one of the sender's real memos. */
  copiedMemos?: readonly MemoInput[];
  /** The asset's issuer is a listed poisoner or tagged hostile in the directory. */
  assetIssuerFlagged?: boolean;
}

export interface CheckResult {
  verdict: Verdict;
  reasons: Reason[];
  /** The past counterparty the destination imitates, if any. */
  match: RankedMatch | null;
}

/** Stellar Expert directory tags that mark an address as hostile. */
export const FLAG_TAGS: readonly string[] = ['malicious', 'unsafe'];

const SEVERITY: Record<Verdict, number> = { GO: 0, WARN: 1, BLOCK: 2 };

function short(a: string): string {
  return `${a.slice(0, 4)}...${a.slice(-4)}`;
}

function finish(reasons: Reason[], match: RankedMatch | null): CheckResult {
  const verdict = reasons.reduce<Verdict>((v, r) => (SEVERITY[r.severity] > SEVERITY[v] ? r.severity : v), 'GO');
  return { verdict, reasons, match };
}

/**
 * Off-chain recipient check (build spec section 1):
 * STRONG lookalike of a past counterparty: BLOCK. SUFFIX lookalike: BLOCK with a second signal
 * (destination dusted the sender, is in the feed or directory, or does not exist), otherwise WARN.
 * Dust from the destination that copied the sender's memo: WARN. Listed poisoner: BLOCK.
 */
export function checkRecipient(input: CheckInput, signals: CheckSignals): CheckResult {
  const reasons: Reason[] = [];
  const dest = parseAddress(input.destination);
  const sender = parseAddress(input.sender);
  if (!dest || !sender) {
    reasons.push({
      code: 'INVALID_ADDRESS',
      severity: 'BLOCK',
      message: !dest ? 'Destination is not a valid Stellar address' : 'Sender is not a valid Stellar address',
    });
    return finish(reasons, null);
  }
  if (dest.base === sender.base) {
    reasons.push({ code: 'SELF', severity: 'GO', message: 'Destination is the sender itself' });
    return finish(reasons, null);
  }

  const flagged = (signals.directoryTags ?? []).filter((t) => FLAG_TAGS.includes(t));
  if (signals.listed) {
    reasons.push({ code: 'KNOWN_POISONER', severity: 'BLOCK', message: 'Destination is a confirmed address poisoner' });
  } else if (signals.detected) {
    reasons.push({
      code: 'DETECTED_UNCONFIRMED',
      severity: 'WARN',
      message: 'Destination was seen sending lookalike dust but is not confirmed as a poisoner',
    });
  }
  if (flagged.length) {
    reasons.push({
      code: 'DIRECTORY_FLAG',
      severity: 'BLOCK',
      message: `Stellar Expert directory tags the destination as ${flagged.join(', ')}`,
    });
  }

  const known = new Set<string>();
  for (const h of signals.history) {
    const p = parseAddress(h);
    if (!p) continue;
    known.add(p.address);
    known.add(p.base);
  }

  let match: RankedMatch | null = null;
  // A past payment to a detected or confirmed poisoner is usually the loss itself, not proof of a real counterparty.
  if (!signals.listed && !signals.detected && (known.has(dest.address) || known.has(dest.base))) {
    reasons.push({ code: 'KNOWN_COUNTERPARTY', severity: 'GO', message: 'Sender has transacted with this address before' });
  } else {
    match = bestMatch(dest.address, known);
    if (dest.base !== dest.address) {
      const viaBase = bestMatch(dest.base, known);
      if (viaBase && (!match || (viaBase.tier === 'STRONG' && match.tier !== 'STRONG'))) match = { ...viaBase, muxed: true };
    }
  }

  if (match) {
    const what = `${short(dest.address)} imitates past counterparty ${short(match.address)} (first ${match.pre}, last ${match.suf} chars match)`;
    const exists = signals.destinationExists;
    const second = Boolean(signals.dustedSender || signals.listed || flagged.length || exists === false);
    if (match.tier === 'STRONG') {
      reasons.push({ code: 'LOOKALIKE', severity: 'BLOCK', message: what });
    } else {
      reasons.push({ code: 'SUFFIX_LOOKALIKE', severity: second ? 'BLOCK' : 'WARN', message: what });
    }
    if (match.muxed) {
      reasons.push({
        code: 'MUXED_LOOKALIKE',
        severity: match.tier === 'STRONG' || second ? 'BLOCK' : 'WARN',
        message: 'Muxed destination resolves to a different account than the counterparty it resembles',
      });
    }
    if (signals.dustedSender) {
      reasons.push({ code: 'DUSTED_SENDER', severity: 'WARN', message: 'Destination sent dust to the sender' });
    }
    if (exists === false) {
      reasons.push({
        code: 'DESTINATION_MISSING',
        severity: 'WARN',
        message: 'Destination account does not exist; poisoners collect create_account sends and merge them away',
      });
    }
  }

  const copied = (signals.copiedMemos ?? []).map(normalizeMemo).filter((m): m is string => m !== null);
  if (copied.length) {
    const memo = normalizeMemo(input.memo);
    reasons.push({
      code: 'MEMO_COPY',
      severity: 'WARN',
      message:
        memo && copied.includes(memo)
          ? 'Destination sent the sender dust carrying this exact memo'
          : "Destination sent the sender dust that copied one of the sender's memos",
    });
  }

  if (input.asset !== undefined) {
    const asset = parseAsset(input.asset);
    const fake = asset ? counterfeitAsset(asset) : null;
    if (!asset) {
      reasons.push({ code: 'INVALID_ASSET', severity: 'BLOCK', message: 'Asset is not native or a valid CODE:ISSUER' });
    } else if (fake) {
      const look = fake.issuerLookalike;
      const why = look
        ? `, and its issuer imitates the real issuer (first ${look.pre}, last ${look.suf} chars match)`
        : signals.assetIssuerFlagged
          ? ', and its issuer is flagged'
          : '';
      reasons.push({
        code: 'COUNTERFEIT_ASSET',
        severity: look || signals.assetIssuerFlagged ? 'BLOCK' : 'WARN',
        message: `Asset ${fake.imitates.code} is not issued by ${short(fake.imitates.issuer)}, the issuer its stellar.toml names${why}`,
      });
    }
  }

  return finish(reasons, match);
}
