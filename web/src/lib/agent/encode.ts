// The npm package, not the Node builtin: Vite externalizes `node:buffer` in the browser.
// eslint-disable-next-line node/prefer-node-protocol
import { Buffer } from 'buffer'
import {
  Address,
  Operation,
  StrKey,
  hash,
  nativeToScVal,
  xdr,
} from '@stellar/stellar-sdk'
import { CONTRACTS } from './constants'
import type { Keypair } from '@stellar/stellar-sdk'

const sym = (s: string) => xdr.ScVal.scvSymbol(s)
const entry = (k: string, v: xdr.ScVal) =>
  new xdr.ScMapEntry({ key: sym(k), val: v })

export const addr = (a: string): xdr.ScVal => new Address(a).toScVal()

/** OZ `Signer::External(verifier, key_data)`. */
export const signerScVal = (pub: Uint8Array): xdr.ScVal =>
  xdr.ScVal.scvVec([
    sym('External'),
    addr(CONTRACTS.ed25519Verifier.id),
    xdr.ScVal.scvBytes(Buffer.from(pub)),
  ])

/** `DoppelParams`; keys in symbol order: known, require_all_signers, strict, suffix_rule, use_registry. */
export const doppelParams = (): xdr.ScVal =>
  xdr.ScVal.scvMap([
    entry('known', xdr.ScVal.scvVoid()),
    entry('require_all_signers', xdr.ScVal.scvBool(false)),
    entry('strict', xdr.ScVal.scvBool(false)),
    entry('suffix_rule', xdr.ScVal.scvBool(true)),
    entry('use_registry', xdr.ScVal.scvBool(true)),
  ])

export const thresholdParams = (n: number): xdr.ScVal =>
  xdr.ScVal.scvMap([entry('threshold', xdr.ScVal.scvU32(n))])

export const spendingLimitParams = (limit: bigint, period: number): xdr.ScVal =>
  xdr.ScVal.scvMap([
    entry('period_ledgers', xdr.ScVal.scvU32(period)),
    entry('spending_limit', nativeToScVal(limit, { type: 'i128' })),
  ])

export const allowlistParams = (recipients: Array<string>): xdr.ScVal =>
  xdr.ScVal.scvMap([
    entry('recipients', xdr.ScVal.scvVec(recipients.map(addr))),
  ])

const cmp = (a: Uint8Array, b: Uint8Array): number => {
  for (let i = 0; i < Math.min(a.length, b.length); i++)
    if (a[i] !== b[i]) return (a[i] ?? 0) - (b[i] ?? 0)
  return a.length - b.length
}

/** Contract ids ordered by their raw bytes: the order of a Soroban `Map` key and so of policy enforcement. */
export function sortByAddressBytes<T>(
  items: Array<[string, T]>,
): Array<[string, T]> {
  return [...items].sort(([a], [b]) =>
    cmp(StrKey.decodeContract(a), StrKey.decodeContract(b)),
  )
}

export function policyMapScVal(items: Array<[string, xdr.ScVal]>): xdr.ScVal {
  return xdr.ScVal.scvMap(
    sortByAddressBytes(items).map(
      ([k, v]) => new xdr.ScMapEntry({ key: addr(k), val: v }),
    ),
  )
}

export const ownerPolicies = (): xdr.ScVal =>
  policyMapScVal([
    [CONTRACTS.threshold.id, thresholdParams(1)],
    [CONTRACTS.policy.id, doppelParams()],
  ])

export const agentPolicies = (
  recipients: Array<string>,
  limit: bigint,
  period: number,
): xdr.ScVal =>
  policyMapScVal([
    [CONTRACTS.allowlist.id, allowlistParams(recipients)],
    [CONTRACTS.threshold.id, thresholdParams(1)],
    [CONTRACTS.policy.id, doppelParams()],
    [CONTRACTS.spendingLimit.id, spendingLimitParams(limit, period)],
  ])

/** The order OZ runs a rule's policies in. */
export const enforcementOrder = (ids: Array<string>): Array<string> =>
  sortByAddressBytes(ids.map((i) => [i, 0] as [string, number])).map(([i]) => i)

export function deployWalletOp(
  deployer: string,
  owner: Keypair,
  salt: Uint8Array,
): xdr.Operation {
  return Operation.createCustomContract({
    address: new Address(deployer),
    wasmHash: Buffer.from(CONTRACTS.ozAccountWasm, 'hex'),
    salt: Buffer.from(salt),
    constructorArgs: [
      xdr.ScVal.scvVec([signerScVal(owner.rawPublicKey())]),
      ownerPolicies(),
    ],
  })
}

type Auth = Array<xdr.SorobanAuthorizationEntry> | undefined

export const walletCallOp = (
  wallet: string,
  fn: string,
  args: Array<xdr.ScVal>,
  auth?: Auth,
): xdr.Operation =>
  Operation.invokeContractFunction({
    contract: wallet,
    function: fn,
    args,
    ...(auth ? { auth } : {}),
  })

export const transferOp = (
  wallet: string,
  dest: string,
  amount: bigint,
  auth?: Auth,
): xdr.Operation =>
  Operation.invokeContractFunction({
    contract: CONTRACTS.xlmSac,
    function: 'transfer',
    args: [addr(wallet), addr(dest), nativeToScVal(amount, { type: 'i128' })],
    ...(auth ? { auth } : {}),
  })

export const addRecipientOp = (
  wallet: string,
  rule: number,
  recipient: string,
  auth?: Auth,
): xdr.Operation =>
  Operation.invokeContractFunction({
    contract: CONTRACTS.allowlist.id,
    function: 'add_recipient',
    args: [addr(wallet), xdr.ScVal.scvU32(rule), addr(recipient)],
    ...(auth ? { auth } : {}),
  })

/** Arguments of `add_context_rule` for the agent: CallContract(XLM SAC), one Ed25519 signer, the four policies. */
export const agentRuleArgs = (
  agent: Keypair,
  recipients: Array<string>,
  limit: bigint,
  period: number,
): Array<xdr.ScVal> => [
  xdr.ScVal.scvVec([sym('CallContract'), addr(CONTRACTS.xlmSac)]),
  xdr.ScVal.scvString('agent'),
  xdr.ScVal.scvVoid(),
  xdr.ScVal.scvVec([signerScVal(agent.rawPublicKey())]),
  agentPolicies(recipients, limit, period),
]

/** OZ v0.8 `AuthPayload` for one External signer: signs sha256(XDR(AuthDigestPreimage)). */
export function authPayload(
  wallet: string,
  kp: Keypair,
  signaturePayload: Uint8Array,
  ruleIds: Array<number>,
): xdr.ScVal {
  const ids = xdr.ScVal.scvVec(ruleIds.map((i) => xdr.ScVal.scvU32(i)))
  const preimage = xdr.ScVal.scvMap([
    entry('account', addr(wallet)),
    entry('context_rule_ids', ids),
    entry(
      'signature_payload',
      xdr.ScVal.scvBytes(Buffer.from(signaturePayload)),
    ),
  ])
  const digest = hash(Buffer.from(preimage.toXdr()))
  const signer = new xdr.ScMapEntry({
    key: signerScVal(kp.rawPublicKey()),
    val: xdr.ScVal.scvBytes(kp.sign(digest)),
  })
  return xdr.ScVal.scvMap([
    entry('context_rule_ids', ids),
    entry('signers', xdr.ScVal.scvMap([signer])),
  ])
}
