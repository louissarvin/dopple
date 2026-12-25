import { parseAddress } from '@doppel/check';
import {
  DoppelCheckError,
  DoppelError,
  createAssessor,
  enforce,
  type Assessment,
  type DoppelOptions,
} from '@doppel/swk/core';
import type { BeforePaymentCreationHook } from '@x402/core/client';
import { limitChecker, type PaymentLimits } from './limits.ts';

export { DoppelLimitError, type PaymentLimits } from './limits.ts';

// x402 CAIP-2 ids (@x402/stellar STELLAR_NETWORK_TO_PASSPHRASE).
const PASSPHRASE: Record<string, string> = {
  'stellar:testnet': 'Test SDF Network ; September 2015',
  'stellar:pubnet': 'Public Global Stellar Network ; September 2015',
};

export interface X402Decision {
  payTo: string;
  network: string;
  /** Null when the check itself failed. */
  assessment: Assessment | null;
  /** Why the payment was aborted, if it was. */
  error: DoppelError | null;
}

export interface DoppelX402Options extends DoppelOptions, PaymentLimits {
  /** The paying account (the x402 signer's address, G or C): its history is what a lookalike imitates. */
  payer: string;
  /** Called once per Stellar payment with the outcome, before the hook returns. */
  onDecision?: (d: X402Decision) => void;
}

/**
 * An x402 `onBeforePaymentCreation` hook that checks `payTo` with the same history and registry logic as
 * withDoppel. BLOCK, an unconfirmed WARN, or a failed check returns `{ abort: true }`, so the x402 client
 * throws before the scheme builds or signs anything. Non-Stellar requirements are left to other hooks.
 * With `merchants` or `cap`, a payTo off the list or an amount over the cap aborts first, with no lookup.
 */
export function doppelX402(opts: DoppelX402Options): BeforePaymentCreationHook {
  if (!parseAddress(opts.payer)) throw new TypeError('doppelX402: payer must be a G, M or C address');
  const assess = createAssessor(opts);
  const limit = limitChecker(opts, 'doppelX402');

  return async ({ selectedRequirements: r }) => {
    if (!r.network.startsWith('stellar:')) return;
    const decision: X402Decision = { payTo: r.payTo, network: r.network, assessment: null, error: null };
    try {
      const networkPassphrase = PASSPHRASE[r.network];
      if (!networkPassphrase) throw new Error(`unsupported Stellar network ${r.network}`);
      limit({ recipient: r.payTo, amount: r.amount, asset: r.asset });
      decision.assessment = await assess([{ sender: opts.payer, destination: r.payTo, kind: 'transfer', op: 0 }], { networkPassphrase });
      await enforce(decision.assessment, opts.onWarn);
    } catch (e) {
      const err = e instanceof DoppelError ? e : new DoppelCheckError('Doppel could not check the x402 payTo', { cause: e });
      if (err instanceof DoppelCheckError && opts.failOpen) {
        opts.onDecision?.(decision);
        return;
      }
      decision.error = err;
    }
    opts.onDecision?.(decision);
    if (decision.error) return { abort: true, reason: `doppel ${decision.error.code}: ${decision.error.message}` };
  };
}
