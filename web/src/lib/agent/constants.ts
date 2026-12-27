import { Asset } from '@stellar/stellar-sdk'
import testnet from '../../../../deployments/testnet.json'
import agentWallet from '../../../../proofs/agent-wallet.json'
import agentAllowlist from '../../../../proofs/agent-allowlist.json'
import { deployments } from '../deployments'

export const AGENT_NET = {
  passphrase: deployments.passphrase,
  rpcUrl: deployments.rpcUrl,
  friendbotUrl: 'https://friendbot.stellar.org',
} as const

// Doppel ids and wasm hashes come from deployments/testnet.json; the OZ v0.8 set is copied from scripts/demo.
export const CONTRACTS = {
  policy: {
    id: testnet.contracts.policy.id,
    wasm: testnet.contracts.policy.sourceVerification.wasmSha256,
  },
  registry: {
    id: testnet.contracts.registry.id,
    wasm: testnet.contracts.registry.sourceVerification.wasmSha256,
  },
  allowlist: {
    id: deployments.allowlist.id,
    wasm: testnet.contracts.allowlist.sourceVerification.wasmSha256,
  },
  spendingLimit: {
    id: 'CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5',
    wasm: '9bc17db0a804d6c82231a268c43bac1413650ea92cac0022e0d0a3b66ddc8189',
  },
  threshold: {
    id: 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S',
    wasm: 'f72a11de6e2d5d2495d98fe61e04cd13544e64156a5a3be83ef8c2e403d14a94',
  },
  ed25519Verifier: {
    id: 'CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4',
    wasm: '60e8798db610bdaf3370d39ebda56ee1dc2c15ce1c3a9e28b528bfa24a06b477',
  },
  ozAccountWasm:
    'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1',
  xlmSac: Asset.native().contractId(AGENT_NET.passphrase),
} as const

export const POLICY_NAMES: Record<string, string> = {
  [testnet.contracts.allowlist.id]: 'Doppel allowlist',
  [testnet.contracts.policy.id]: 'Doppel policy',
  CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S:
    'OpenZeppelin threshold',
  CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5:
    'OpenZeppelin spending limit',
}

export const CODES = {
  knownPoisoner: 3903,
  spendingLimitExceeded: 3221,
  recipientNotApproved: 3930,
} as const

// Mainnet poisoner listed in the canonical testnet registry until about 2027-01-23.
export const LISTED_POISONER =
  'GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI'

// Funded testnet account used only as the source of read-only simulations.
export const READ_SOURCE = testnet.roles.admin

type Refusal = { status: string; error: { code: number } | null }
const recordedHash = (code: number): string => {
  const all = [...agentWallet.proofs, ...agentAllowlist.proofs].flatMap(
    (p) => p.txs as Array<{ hash: string; expected: Refusal }>,
  )
  const hit = all.find(
    (t) => t.expected.status === 'FAILED' && t.expected.error?.code === code,
  )
  if (!hit) throw new Error(`no recorded refusal for #${code}`)
  return hit.hash
}

export const RECORDED_REFUSALS: Record<number, string> = {
  [CODES.knownPoisoner]: recordedHash(CODES.knownPoisoner),
  [CODES.spendingLimitExceeded]: recordedHash(CODES.spendingLimitExceeded),
  [CODES.recipientNotApproved]: recordedHash(CODES.recipientNotApproved),
}

export const LIMITS = {
  // 2 XLM, over 20x the largest fee charged in the 2026-12-27 gate run (895,565 stroops).
  maxFeePerTxStroops: 20_000_000n,
  rpcTimeoutMs: 20_000,
  pollMs: 1_500,
  pollAttempts: 60,
}
