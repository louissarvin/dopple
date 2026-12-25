import { StrKey } from '@stellar/stellar-sdk';
import { join } from 'node:path';
import { z } from 'zod';
import { ROOT } from '../config.ts';

export const X402_PAID_PROOFS_PATH = join(ROOT, 'proofs', 'x402-paid-api.json');

const hash64 = z.string().regex(/^[0-9a-f]{64}$/, 'expected 64 hex chars');
const account = z.string().refine((s) => StrKey.isValidEd25519PublicKey(s), 'expected a G address');
const contractId = z.string().refine((s) => StrKey.isValidContract(s), 'expected a C address');
const anyAddress = z.string().refine((s) => StrKey.isValidEd25519PublicKey(s) || StrKey.isValidContract(s), 'expected a G or C address');

/** proofs/x402-paid-api.json: one paid POST /v1/paid/check, settled on testnet by the facilitator. */
export const X402PaidFile = z.object({
  version: z.literal(1),
  network: z.literal('stellar:testnet'),
  createdAt: z.string().datetime(),
  facilitator: z.string().url(),
  endpoint: z.string().min(1),
  /** What the unpaid request was told to pay (PAYMENT-REQUIRED, accepts[0]). */
  requirement: z.object({
    scheme: z.literal('exact'),
    network: z.literal('stellar:testnet'),
    payTo: anyAddress,
    asset: contractId,
    amount: z.string().regex(/^\d+$/),
    maxTimeoutSeconds: z.number().int().positive(),
  }),
  payer: account,
  /** The doppelX402 hook's verdict on Doppel's own payTo, before the payer signed. */
  hook: z.object({ payTo: anyAddress, verdict: z.enum(['GO', 'WARN', 'BLOCK']), reasons: z.array(z.string()) }),
  /** The paid response: the check Doppel sold. */
  check: z.object({
    sender: anyAddress.or(z.string().startsWith('M')),
    destination: anyAddress.or(z.string().startsWith('M')),
    verdict: z.enum(['GO', 'WARN', 'BLOCK']),
    reasons: z.array(z.string()),
  }),
  settlement: z.object({
    hash: hash64,
    ledger: z.number().int().positive(),
    /** The account that submitted and paid fees (the facilitator sponsors them). */
    feeSource: account,
    /** Stroops moved; equals requirement.amount for the native SAC. */
    amount: z.string().regex(/^\d+$/),
  }),
});
export type X402PaidFileT = z.infer<typeof X402PaidFile>;
