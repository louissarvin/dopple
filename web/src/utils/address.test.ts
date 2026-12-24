import { describe, expect, it } from 'vitest'
import { sharedEdges, shortAddress, splitAddress } from './address'

const real = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'
const fake = 'GBBDQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQFLA5'

describe('splitAddress', () => {
  it('splits head, middle and tail', () => {
    expect(splitAddress(real)).toEqual({
      head: 'GBBD',
      middle: real.slice(4, -4),
      tail: 'FLA5',
    })
  })
  it('keeps short input whole', () => {
    expect(splitAddress('GABC')).toEqual({ head: 'GABC', middle: '', tail: '' })
  })
})

describe('shortAddress', () => {
  it('abbreviates with an ellipsis', () => {
    expect(shortAddress(real)).toBe('GBBD\u2026FLA5')
  })
})

describe('sharedEdges', () => {
  it('counts shared prefix and suffix', () => {
    expect(sharedEdges(real, fake)).toEqual({ pre: 4, suf: 4 })
  })
  it('never double counts identical strings', () => {
    expect(sharedEdges('ABCD', 'ABCD')).toEqual({ pre: 4, suf: 0 })
  })
})
