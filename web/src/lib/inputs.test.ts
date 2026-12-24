import { describe, expect, it } from 'vitest'
import { muxAddress } from '@doppel/check'
import {
  checkInputSchema,
  eventsInputSchema,
  zAddress,
  zBaseAddress,
  zTxHash,
} from './inputs'

const G = 'GCPMPPLQ7SMWCMAFIGTHBCNLM2RWXXBQDY6EVKFORKLKSVHJIJKRSLFH'
const C = 'CDT4WYV32DXYSCIJGKHWXX6LCHFCCJEXWMTFPQU2W4VRNUWHTE7UCOGE'
const M = muxAddress(G, '42')

describe('address inputs', () => {
  it('accepts G, C and muxed addresses', () => {
    expect(zAddress.safeParse(G).success).toBe(true)
    expect(zAddress.safeParse(C).success).toBe(true)
    expect(zAddress.safeParse(M).success).toBe(true)
  })

  it('rejects a broken checksum, wrong length and junk', () => {
    const bad = `${G.slice(0, -1)}${G.endsWith('H') ? 'J' : 'H'}`
    expect(zAddress.safeParse(bad).success).toBe(false)
    expect(zAddress.safeParse(G.slice(1)).success).toBe(false)
    expect(zAddress.safeParse('../etc/passwd').success).toBe(false)
    expect(zAddress.safeParse('').success).toBe(false)
  })

  it('trims whitespace', () => {
    expect(zAddress.parse(`  ${G}\n`)).toBe(G)
  })

  it('base address rejects muxed', () => {
    expect(zBaseAddress.safeParse(G).success).toBe(true)
    expect(zBaseAddress.safeParse(M).success).toBe(false)
  })
})

describe('other inputs', () => {
  it('normalizes tx hashes and rejects the rest', () => {
    const h = 'A'.repeat(64)
    expect(zTxHash.parse(h)).toBe('a'.repeat(64))
    expect(zTxHash.safeParse('abc').success).toBe(false)
  })

  it('check input is strict and memo is optional', () => {
    expect(
      checkInputSchema.safeParse({ sender: G, destination: C }).success,
    ).toBe(true)
    expect(
      checkInputSchema.safeParse({
        sender: G,
        destination: C,
        memo: 'x'.repeat(65),
      }).success,
    ).toBe(false)
    expect(
      checkInputSchema.safeParse({ sender: G, destination: C, extra: 1 })
        .success,
    ).toBe(false)
  })

  it('events filters validate cursor shape and limit', () => {
    const cursor = `${'a'.repeat(64)}:0:0`
    expect(eventsInputSchema.safeParse({ cursor, limit: 20 }).success).toBe(
      true,
    )
    expect(eventsInputSchema.safeParse({ cursor: 'nope' }).success).toBe(false)
    expect(eventsInputSchema.safeParse({ limit: 101 }).success).toBe(false)
    expect(eventsInputSchema.safeParse({ variant: 'OTHER' }).success).toBe(
      false,
    )
  })
})
