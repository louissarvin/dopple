import { describe, expect, it } from 'vitest'
import { CONTRACTS } from './constants'
import {
  contractErrors,
  diagnosticsFromMeta,
  returnValueFromMeta,
  statusFromResult,
} from './diagnostics'
import da109ec9 from './__fixtures__/tx-da109ec9.json'
import f498ff251 from './__fixtures__/tx-498ff251.json'
import f051d1b4c from './__fixtures__/tx-051d1b4c.json'
import ffdf39b8f from './__fixtures__/tx-fdf39b8f.json'

type Fx = { result: string; meta: string }
const errors = (f: Fx) =>
  contractErrors(diagnosticsFromMeta(f.meta)).map(({ contract, code }) => ({
    contract,
    code,
  }))

describe('recorded transactions', () => {
  it('finds KnownPoisoner from the Doppel policy', () => {
    expect(errors(f051d1b4c)).toContainEqual({
      contract: CONTRACTS.policy.id,
      code: 3903,
    })
  })
  it('finds SpendingLimitExceeded from the spending limit', () => {
    expect(errors(ffdf39b8f)).toContainEqual({
      contract: CONTRACTS.spendingLimit.id,
      code: 3221,
    })
  })
  it('finds RecipientNotApproved from the allowlist', () => {
    expect(errors(f498ff251)).toContainEqual({
      contract: CONTRACTS.allowlist.id,
      code: 3930,
    })
  })
  it('reads FAILED and SUCCESS from the result', () => {
    for (const f of [f051d1b4c, ffdf39b8f, f498ff251])
      expect(statusFromResult(f.result).status).toBe('FAILED')
    expect(statusFromResult(da109ec9.result).status).toBe('SUCCESS')
    expect(statusFromResult(da109ec9.result).feeCharged > 0n).toBe(true)
  })
  it('has no contract error and a return value on the SUCCESS tx', () => {
    expect(errors(da109ec9)).toEqual([])
    expect(returnValueFromMeta(da109ec9.meta)).toBeDefined()
  })
})
