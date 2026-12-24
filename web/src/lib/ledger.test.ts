import { describe, expect, it } from 'vitest'
import { ledgerToDate } from './ledger'
import { variantLabels } from './variants'

describe('ledgerToDate', () => {
  const clock = { ledger: 1000, closeTime: 1_800_000_000 }
  it('is the close time for the same ledger', () => {
    expect(ledgerToDate(1000, clock).getTime()).toBe(1_800_000_000_000)
  })
  it('adds 5 seconds per future ledger and subtracts for past ones', () => {
    expect(ledgerToDate(1100, clock).getTime()).toBe(1_800_000_500_000)
    expect(ledgerToDate(900, clock).getTime()).toBe(1_799_999_500_000)
  })
})

describe('variantLabels', () => {
  it('names each bit the attestor sets', () => {
    expect(variantLabels(1)).toEqual([
      'Strong lookalike (first 4 and last 4 match)',
    ])
    expect(variantLabels(9)).toEqual([
      'Strong lookalike (first 4 and last 4 match)',
      'Copied memo',
    ])
  })
  it('returns nothing for unknown or zero', () => {
    expect(variantLabels(0)).toEqual([])
    expect(variantLabels(16)).toEqual([])
  })
})
