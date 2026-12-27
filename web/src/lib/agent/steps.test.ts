import { describe, expect, it } from 'vitest'
import { RECORDED_REFUSALS } from './constants'
import { PLAN, STEPS, stroopsToXlm } from './steps'

const p = PLAN.pay

describe('plan arithmetic', () => {
  it('fits the budget for landed payments and the poisoner', () => {
    expect(p.merchant).toBeLessThanOrEqual(PLAN.budget)
    expect(p.poisoner).toBeLessThanOrEqual(PLAN.budget - p.merchant)
    expect(p.merchant + p.newcomer).toBeLessThanOrEqual(PLAN.budget)
    expect(p.merchant + p.stranger).toBeLessThanOrEqual(PLAN.budget)
  })
  it('goes over budget only on the over budget step', () => {
    expect(p.merchant + p.overBudget).toBeGreaterThan(PLAN.budget)
  })
  it('funds the wallet for everything that lands', () => {
    expect(PLAN.walletFunding).toBeGreaterThan(p.merchant + p.newcomer)
  })
  it('formats stroops', () => {
    expect(stroopsToXlm(5_000_000n)).toBe('0.5')
    expect(stroopsToXlm(200_000_000n)).toBe('20')
  })
})

describe('steps', () => {
  it('lists 12 steps with unique ids', () => {
    expect(STEPS).toHaveLength(12)
    expect(new Set(STEPS.map((s) => s.id)).size).toBe(12)
  })
  it('gives every refusal a recorded on-chain transaction', () => {
    const codes = STEPS.flatMap((s) =>
      s.expect.kind === 'refuse' ? [s.expect.code] : [],
    )
    expect(codes).toEqual([3903, 3221, 3930])
    for (const c of codes)
      expect(RECORDED_REFUSALS[c]).toMatch(/^[0-9a-f]{64}$/)
  })
})
