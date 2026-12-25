import type { CheckResult, ReasonCode } from '@doppel/check';
import type { DecodedContractError } from '@doppel/check/errors';
import type { TransferKind } from './transfers.ts';

/** One recipient Doppel flagged inside a transaction. */
export interface DoppelFinding {
  /** The destination the transaction pays (G, M, C or W). */
  recipient: string;
  /** The account paying it. */
  sender: string;
  /** Past counterparty the recipient imitates, when the reason is a lookalike. */
  matched: string | null;
  /** Primary reason, for example LOOKALIKE, SUFFIX_LOOKALIKE or KNOWN_POISONER. */
  variant: ReasonCode;
  kind: TransferKind;
  /** Operation index inside the (inner) transaction. */
  op: number;
  result: CheckResult;
}

export type DoppelErrorCode =
  | 'DOPPEL_BLOCKED'
  | 'DOPPEL_WARNING_DECLINED'
  | 'DOPPEL_CHECK_FAILED'
  | 'DOPPEL_CONTRACT_ERROR'
  // Agent payment limits (@doppel/agent).
  | 'DOPPEL_MERCHANT_NOT_APPROVED'
  | 'DOPPEL_OVER_CAP';

export class DoppelError extends Error {
  readonly code: DoppelErrorCode;
  constructor(code: DoppelErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
  }
}

abstract class FindingError extends DoppelError {
  readonly recipient: string;
  readonly sender: string;
  readonly matched: string | null;
  readonly variant: ReasonCode;
  readonly finding: DoppelFinding;
  constructor(code: DoppelErrorCode, message: string, finding: DoppelFinding) {
    super(code, message);
    this.recipient = finding.recipient;
    this.sender = finding.sender;
    this.matched = finding.matched;
    this.variant = finding.variant;
    this.finding = finding;
  }
}

/** Thrown before the wallet is reached when a recipient gets a BLOCK verdict. */
export class DoppelBlockedError extends FindingError {
  declare readonly code: 'DOPPEL_BLOCKED';
  constructor(finding: DoppelFinding) {
    super('DOPPEL_BLOCKED', `Doppel blocked this transaction: ${headline(finding)}`, finding);
  }
}

/** Thrown when a WARN verdict was not confirmed by `onWarn`. */
export class DoppelWarningDeclinedError extends FindingError {
  declare readonly code: 'DOPPEL_WARNING_DECLINED';
  constructor(finding: DoppelFinding) {
    super('DOPPEL_WARNING_DECLINED', `Doppel warning not confirmed: ${headline(finding)}`, finding);
  }
}

/** Thrown when the transaction cannot be decoded or checked and `failOpen` is off. */
export class DoppelCheckError extends DoppelError {
  declare readonly code: 'DOPPEL_CHECK_FAILED';
  constructor(message: string, options?: ErrorOptions) {
    super('DOPPEL_CHECK_FAILED', message, options);
  }
}

/** The wallet failed with a Doppel contract code (policy 3901 to 3919 or registry 1 to 10), now named. */
export class DoppelContractError extends DoppelError {
  declare readonly code: 'DOPPEL_CONTRACT_ERROR';
  readonly contractCode: number;
  readonly contractErrorName: string;
  readonly contract: string | null;
  constructor(info: DecodedContractError, cause: unknown) {
    super('DOPPEL_CONTRACT_ERROR', info.message, { cause });
    this.contractCode = info.code;
    this.contractErrorName = info.name;
    this.contract = info.contract;
  }
}

function headline(f: DoppelFinding): string {
  return f.result.reasons.find((r) => r.code === f.variant)?.message ?? `${f.variant} for ${f.recipient}`;
}
