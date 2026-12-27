import { Buffer } from 'node:buffer'
import {
  Address,
  Keypair,
  hash,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk'
import { describe, expect, it } from 'vitest'
import { CONTRACTS } from './constants'
import {
  agentPolicies,
  agentRuleArgs,
  authPayload,
  deployWalletOp,
  enforcementOrder,
  ownerPolicies,
  signerScVal,
} from './encode'

const entries = (m: xdr.ScVal | undefined): Array<xdr.ScMapEntry> => {
  if (m?.type !== 'scvMap') throw new Error('expected a map')
  return m.map ?? []
}
const keyIds = (m: xdr.ScVal): Array<string> =>
  entries(m).map((e) => String(scValToNative(e.key)))
const symbolKeys = (m: xdr.ScVal | undefined): Array<string> =>
  entries(m).map((e) => String(scValToNative(e.key)))
const vecOf = (v: xdr.ScVal | undefined): Array<xdr.ScVal> => {
  if (v?.type !== 'scvVec') throw new Error('expected a vec')
  return v.vec ?? []
}

const c = CONTRACTS

describe('policy order', () => {
  it('runs the allowlist, then threshold, Doppel and the spending limit', () => {
    const want = [
      c.allowlist.id,
      c.threshold.id,
      c.policy.id,
      c.spendingLimit.id,
    ]
    expect(
      enforcementOrder([
        c.spendingLimit.id,
        c.policy.id,
        c.threshold.id,
        c.allowlist.id,
      ]),
    ).toEqual(want)
  })

  it('writes the agent rule map in that order', () => {
    const m = agentPolicies([Keypair.random().publicKey()], 50_000_000n, 17_280)
    expect(keyIds(m)).toEqual([
      c.allowlist.id,
      c.threshold.id,
      c.policy.id,
      c.spendingLimit.id,
    ])
  })

  it('writes the owner rule map as threshold, Doppel', () => {
    expect(keyIds(ownerPolicies())).toEqual([c.threshold.id, c.policy.id])
  })

  it('keeps param map keys in symbol order', () => {
    const byContract = new Map(
      entries(agentPolicies([], 1n, 1)).map((e) => [
        String(scValToNative(e.key)),
        e.val,
      ]),
    )
    expect(symbolKeys(byContract.get(c.policy.id))).toEqual([
      'known',
      'require_all_signers',
      'strict',
      'suffix_rule',
      'use_registry',
    ])
    expect(symbolKeys(byContract.get(c.spendingLimit.id))).toEqual([
      'period_ledgers',
      'spending_limit',
    ])
    expect(symbolKeys(byContract.get(c.allowlist.id))).toEqual(['recipients'])
  })
})

describe('authPayload', () => {
  it('signs sha256 of the auth digest preimage and carries the rule ids', () => {
    const kp = Keypair.random()
    const wallet = c.policy.id
    const payload = Buffer.alloc(32, 7)
    const out = authPayload(wallet, kp, payload, [3])
    const fields = new Map(
      entries(out).map((e) => [String(scValToNative(e.key)), e.val]),
    )
    expect(scValToNative(fields.get('context_rule_ids')!)).toEqual([3])
    const signers = entries(fields.get('signers'))
    expect(signers).toHaveLength(1)
    expect(signers[0].key.toXDR('base64')).toBe(
      signerScVal(kp.rawPublicKey()).toXDR('base64'),
    )
    const sig = Buffer.from(scValToNative(signers[0].val) as Uint8Array)
    const preimage = xdr.ScVal.scvMap([
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('account'),
        val: new Address(wallet).toScVal(),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('context_rule_ids'),
        val: xdr.ScVal.scvVec([xdr.ScVal.scvU32(3)]),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('signature_payload'),
        val: xdr.ScVal.scvBytes(payload),
      }),
    ])
    expect(kp.verify(hash(Buffer.from(preimage.toXDR())), sig)).toBe(true)
  })
})

describe('operations', () => {
  it('deploys the OZ account wasm with the given salt', () => {
    const salt = new Uint8Array(32).fill(9)
    const op = deployWalletOp(
      Keypair.random().publicKey(),
      Keypair.random(),
      salt,
    )
    const body = xdr.Operation.fromXDR(op.toXDR()).body
    if (body.type !== 'invokeHostFunction')
      throw new Error('expected invokeHostFunction')
    const fn = body.invokeHostFunctionOp.hostFunction
    if (fn.type !== 'hostFunctionTypeCreateContractV2')
      throw new Error('expected createContractV2')
    const { executable, contractIdPreimage } = fn.createContractV2
    if (executable.type !== 'contractExecutableWasm')
      throw new Error('expected wasm')
    if (contractIdPreimage.type !== 'contractIdPreimageFromAddress')
      throw new Error('expected from address')
    expect(Buffer.from(executable.wasmHash.value).toString('hex')).toBe(
      c.ozAccountWasm,
    )
    expect(
      Buffer.from(contractIdPreimage.fromAddress.salt.value).toString('hex'),
    ).toBe('09'.repeat(32))
  })

  it('builds the agent rule for the XLM SAC with one signer', () => {
    const args = agentRuleArgs(Keypair.random(), [], 1n, 1)
    expect(args).toHaveLength(5)
    expect(String(scValToNative(vecOf(args[0])[0]))).toBe('CallContract')
    expect(vecOf(args[3])).toHaveLength(1)
  })
})
