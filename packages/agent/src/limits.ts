import { parseAddress } from '@doppel/check';
import { DoppelError } from '@doppel/swk/core';

/** Spending rules an agent payment must meet before Doppel checks the recipient. */
export interface PaymentLimits {
  /** Approved recipients (G, M or C), matched exactly. Any other recipient aborts with DOPPEL_MERCHANT_NOT_APPROVED. */
  merchants?: readonly string[];
  /** Largest single payment, in base units of `asset` (a SEP-41 contract id). A payment in another asset aborts. */
  cap?: { asset: string; max: bigint };
}

export type LimitCode = 'DOPPEL_MERCHANT_NOT_APPROVED' | 'DOPPEL_OVER_CAP';

/** A payment refused by the agent's own limits, before any signing. */
export class DoppelLimitError extends DoppelError {
  declare readonly code: LimitCode;
  readonly recipient: string;
  constructor(code: LimitCode, message: string, recipient: string) {
    super(code, message);
    this.recipient = recipient;
  }
}

export interface LimitedPayment {
  recipient: string;
  /** Base units, as the protocol sends it. */
  amount: string;
  /** SEP-41 contract id, when known. */
  asset: string | undefined;
}

/** Validates the limits once and returns a checker that throws DoppelLimitError. */
export function limitChecker(limits: PaymentLimits, who: string): (p: LimitedPayment) => void {
  const merchants = limits.merchants && new Set(limits.merchants);
  for (const m of merchants ?? []) if (!parseAddress(m)) throw new TypeError(`${who}: merchant ${m} is not a G, M or C address`);
  const cap = limits.cap;
  if (cap && (parseAddress(cap.asset)?.kind !== 'C' || typeof cap.max !== 'bigint' || cap.max <= 0n)) {
    throw new TypeError(`${who}: cap needs a C asset and a positive bigint max`);
  }

  return ({ recipient, amount, asset }) => {
    if (merchants && !merchants.has(recipient)) {
      throw new DoppelLimitError('DOPPEL_MERCHANT_NOT_APPROVED', `${recipient} is not an approved merchant`, recipient);
    }
    if (!cap) return;
    if (asset !== cap.asset) throw new DoppelLimitError('DOPPEL_OVER_CAP', `payment asset ${asset ?? 'unknown'} is not the capped asset ${cap.asset}`, recipient);
    // Protocol amounts are non-negative integer strings; anything else is refused rather than guessed.
    if (!/^\d+$/.test(amount)) throw new DoppelLimitError('DOPPEL_OVER_CAP', `payment amount ${amount} is not a base-unit integer`, recipient);
    if (BigInt(amount) > cap.max) throw new DoppelLimitError('DOPPEL_OVER_CAP', `payment of ${amount} exceeds the cap of ${cap.max}`, recipient);
  };
}
