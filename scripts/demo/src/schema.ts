import { StrKey, Networks } from '@stellar/stellar-sdk';
import { z } from 'zod';

const hash64 = z.string().regex(/^[0-9a-f]{64}$/, 'expected 64 hex chars');
const contractId = z.string().refine((s) => StrKey.isValidContract(s), 'expected a C address');
const account = z.string().refine((s) => StrKey.isValidEd25519PublicKey(s) || StrKey.isValidMed25519PublicKey(s), 'expected a G or M address');
const stroops = z.string().regex(/^\d+$/);

export const Expected = z.object({
  status: z.enum(['SUCCESS', 'FAILED']),
  /** Doppel policy error code in the diagnostic events, or null when none is expected. */
  errorCode: z.number().int().min(3901).max(3918).nullable(),
});

export const ProofTx = z
  .object({
    hash: hash64,
    label: z.string().min(1),
    expected: Expected,
    actual: Expected,
    ledger: z.number().int().positive(),
    feeCharged: stroops,
    url: z.url(),
  })
  .refine((t) => t.url.endsWith(t.hash), 'url must point at the hash')
  .refine((t) => t.expected.status === t.actual.status && t.expected.errorCode === t.actual.errorCode, 'actual differs from expected');

export const LedgerEntryProof = z.object({
  contract: contractId,
  keyXdr: z.string().min(1),
  durability: z.enum(['temporary', 'persistent']),
  liveUntilLedgerSeq: z.number().int().positive(),
  lastModifiedLedgerSeq: z.number().int().positive(),
  observedAtLedger: z.number().int().positive(),
  value: z.record(z.string(), z.union([z.number(), z.string()])),
});

/** A contract event read back from a proof tx's meta. */
export const EventProof = z.object({
  txHash: hash64,
  contract: contractId,
  name: z.string().min(1),
  data: z.record(z.string(), z.unknown()),
});

export const PROOF_COUNT = 10;

export const Proof = z
  .object({
    id: z.number().int().min(1).max(PROOF_COUNT),
    title: z.string().min(1),
    claim: z.string().min(1),
    txHashes: z.array(hash64),
    txs: z.array(ProofTx),
    expected: Expected,
    contractIds: z.array(contractId).min(1),
    wasmHash: hash64,
    url: z.url(),
    timestamp: z.iso.datetime(),
    notes: z.array(z.string()).default([]),
    offchain: z.record(z.string(), z.unknown()).optional(),
    ledgerEntry: LedgerEntryProof.optional(),
    events: z.array(EventProof).optional(),
  })
  .refine((p) => p.events === undefined || p.events.every((ev) => p.txHashes.includes(ev.txHash)), 'events must come from the proof txs')
  .refine((p) => p.txHashes.length === p.txs.length && p.txs.every((t, i) => t.hash === p.txHashes[i]), 'txHashes must list txs in order');

const common = z.object({
  network: z.enum(['testnet', 'local']),
  passphrase: z.enum([Networks.TESTNET, Networks.STANDALONE]),
  rpcUrl: z.url(),
  generatedAt: z.iso.datetime(),
  runSeconds: z.number().nonnegative(),
  totalFeesStroops: stroops,
  versions: z.object({ stellarCli: z.string().min(1), stellarSdk: z.literal('17.5.0'), bun: z.string().min(1), x402: z.string().min(1) }),
  contracts: z.object({
    registry: z.object({ id: contractId, wasmHash: hash64, delay: z.number().int().nonnegative() }),
    policy: z.object({ id: contractId, v1WasmHash: hash64, v2WasmHash: hash64, upgradeDelay: z.number().int().nonnegative() }),
    ozAccountWasm: hash64,
    verifier: contractId,
    threshold: contractId,
    thresholdWasm: hash64,
    xlmSac: contractId,
  }),
  roles: z.object({ payer: account, admin: account, attestor: account }),
  addresses: z.record(z.string(), z.object({ address: account, label: z.string().min(1) })),
  setupTxs: z.array(z.object({ hash: hash64, label: z.string().min(1) })),
});

const ordered = (f: { proofs: { id: number }[] }) => f.proofs.every((p, i) => p.id === i + 1);
const paired = (f: { network: string; passphrase: string }) => (f.network === 'testnet') === (f.passphrase === Networks.TESTNET);

/** 3: N7 build (require_all_signers = false, 10 proofs, wallets E and F). Written by the current demo. */
export const ProofsFile = common
  .extend({
    version: z.literal(3),
    wallets: z.object({ A: contractId, B: contractId, C: contractId, D: contractId, E: contractId, F: contractId }),
    installParams: z.object({
      require_all_signers: z.boolean(),
      suffix_rule: z.boolean(),
      use_registry: z.boolean(),
      strictWallets: z.array(z.string()),
      requireAllSignersWallets: z.array(z.string()),
    }),
    proofs: z.array(Proof).length(PROOF_COUNT),
  })
  .refine(ordered, 'proofs must be ids 1..10 in order')
  .refine(paired, 'passphrase must match the network');

/** 2: audited 579bc7dc run (9 proofs). Kept so archived evidence still verifies. */
export const ProofsFileV2 = common
  .extend({
    version: z.literal(2),
    wallets: z.object({ A: contractId, B: contractId, C: contractId, D: contractId }),
    proofs: z.array(Proof).length(9),
  })
  .refine(ordered, 'proofs must be ids 1..9 in order')
  .refine(paired, 'passphrase must match the network');

/** Any proofs file `verify` can check. */
export const AnyProofsFile = z.union([ProofsFile, ProofsFileV2]);

export type ProofsFileT = z.infer<typeof AnyProofsFile>;
export type ProofT = z.input<typeof Proof>;
export type ProofTxT = z.infer<typeof ProofTx>;
