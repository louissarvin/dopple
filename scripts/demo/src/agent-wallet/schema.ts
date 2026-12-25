import { Networks, StrKey } from '@stellar/stellar-sdk';
import { z } from 'zod';

const hash64 = z.string().regex(/^[0-9a-f]{64}$/, 'expected 64 hex chars');
const contractId = z.string().refine((s) => StrKey.isValidContract(s), 'expected a C address');
const account = z.string().refine((s) => StrKey.isValidEd25519PublicKey(s), 'expected a G address');
const stroops = z.string().regex(/^\d+$/);

/** A contract error: which contract raised it and its code. */
const ContractErr = z.object({ contract: contractId, code: z.number().int().positive() });

export const Outcome = z.object({
  status: z.enum(['SUCCESS', 'FAILED']),
  /** The first error the named contract raised in the diagnostic events, or null when none is expected. */
  error: ContractErr.nullable(),
});

const sameOutcome = (a: z.infer<typeof Outcome>, b: z.infer<typeof Outcome>) =>
  a.status === b.status && a.error?.contract === b.error?.contract && a.error?.code === b.error?.code;

export const AgentTx = z
  .object({
    hash: hash64,
    label: z.string().min(1),
    /** Stroops the agent tried to move, for payments. */
    amount: stroops.optional(),
    expected: Outcome,
    actual: Outcome,
    ledger: z.number().int().positive(),
    feeCharged: stroops,
    url: z.url(),
  })
  .refine((t) => t.url.endsWith(t.hash), 'url must point at the hash')
  .refine((t) => sameOutcome(t.expected, t.actual), 'actual differs from expected');

/** Enforce-mode simulation of a refused payment, before it was force-submitted. */
export const Simulation = z.object({
  rejected: z.literal(true),
  error: ContractErr,
  message: z.string(),
});

export const AgentProof = z.object({
  id: z.enum(['a', 'b', 'c']),
  title: z.string().min(1),
  claim: z.string().min(1),
  txs: z.array(AgentTx).min(1),
  simulation: Simulation.optional(),
  notes: z.array(z.string()).default([]),
});

export const AgentWalletFile = z
  .object({
    version: z.literal(1),
    network: z.literal('testnet'),
    passphrase: z.literal(Networks.TESTNET),
    rpcUrl: z.url(),
    generatedAt: z.iso.datetime(),
    runSeconds: z.number().nonnegative(),
    totalFeesStroops: stroops,
    versions: z.object({ stellarCli: z.string().min(1), stellarSdk: z.string().min(1), bun: z.string().min(1) }),
    contracts: z.object({
      ozAccountWasm: hash64,
      verifier: contractId,
      threshold: contractId,
      thresholdWasm: hash64,
      spendingLimit: z.object({ id: contractId, wasmHash: hash64 }),
      doppelPolicy: z.object({ id: contractId, wasmHash: hash64 }),
      registry: z.object({ id: contractId, wasmHash: hash64 }),
      xlmSac: contractId,
    }),
    wallet: contractId,
    rules: z.object({
      owner: z.object({ id: z.literal(0), context: z.literal('Default'), signer: account, policies: z.array(contractId) }),
      agent: z.object({
        id: z.number().int().positive(),
        context: z.object({ CallContract: contractId }),
        signer: account,
        policies: z.array(contractId),
        dailyBudgetStroops: stroops,
        periodLedgers: z.number().int().positive(),
      }),
    }),
    roles: z.object({ feePayer: account, owner: account, agent: account }),
    addresses: z.object({ merchant: account, poisoner: account }),
    setupTxs: z.array(z.object({ hash: hash64, label: z.string().min(1) })),
    proofs: z.array(AgentProof).length(3),
  })
  .refine((f) => f.proofs.map((p) => p.id).join('') === 'abc', 'proofs must be a, b, c in order');

export type AgentWalletFileT = z.infer<typeof AgentWalletFile>;
export type AgentTxT = z.infer<typeof AgentTx>;
export type OutcomeT = z.infer<typeof Outcome>;

export const AllowlistProof = AgentProof.extend({ id: z.enum(['d', 'e', 'f']) });

/** proofs/agent-allowlist.json: the on-chain merchant allowlist on a fresh agent wallet. */
export const AgentAllowlistFile = z
  .object({
    version: z.literal(1),
    network: z.literal('testnet'),
    passphrase: z.literal(Networks.TESTNET),
    rpcUrl: z.url(),
    generatedAt: z.iso.datetime(),
    runSeconds: z.number().nonnegative(),
    totalFeesStroops: stroops,
    versions: z.object({ stellarCli: z.string().min(1), stellarSdk: z.string().min(1), bun: z.string().min(1) }),
    contracts: z.object({
      allowlist: z.object({ id: contractId, wasmHash: hash64, binver: z.string().min(1), uploadTx: hash64.nullable(), deployTx: hash64.nullable() }),
      ozAccountWasm: hash64,
      verifier: contractId,
      threshold: contractId,
      thresholdWasm: hash64,
      spendingLimit: z.object({ id: contractId, wasmHash: hash64 }),
      doppelPolicy: z.object({ id: contractId, wasmHash: hash64 }),
      registry: z.object({ id: contractId, wasmHash: hash64 }),
      xlmSac: contractId,
    }),
    wallet: contractId,
    rules: z.object({
      owner: z.object({ id: z.literal(0), context: z.literal('Default'), signer: account, policies: z.array(contractId) }),
      agent: z.object({
        id: z.number().int().positive(),
        context: z.object({ CallContract: contractId }),
        signer: account,
        policies: z.array(contractId),
        dailyBudgetStroops: stroops,
        periodLedgers: z.number().int().positive(),
        /** Approved at install. */
        recipients: z.array(account),
      }),
    }),
    roles: z.object({ feePayer: account, owner: account, agent: account }),
    addresses: z.object({ merchant: account, stranger: account, newcomer: account }),
    /** The agent key signing add_recipient on its own rule, enforce-simulated and never sent. */
    agentCannotEdit: z.object({ rejected: z.literal(true), message: z.string(), errors: z.array(ContractErr) }),
    setupTxs: z.array(z.object({ hash: hash64, label: z.string().min(1) })),
    proofs: z.array(AllowlistProof).length(3),
  })
  .refine((f) => f.proofs.map((p) => p.id).join('') === 'def', 'proofs must be d, e, f in order');

export type AgentAllowlistFileT = z.infer<typeof AgentAllowlistFile>;
