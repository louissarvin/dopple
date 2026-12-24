import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { reconcileWithRegistry } from './reconcile'
import { checkResponseSchema } from './schemas'

const base = checkResponseSchema.parse(JSON.parse(readFileSync(new URL('./__fixtures__/check.json', import.meta.url), 'utf8')))
const detectedWarn = {
  ...base,
  verdict: 'WARN' as const,
  reasons: [{ code: 'DETECTED_UNCONFIRMED', severity: 'WARN' as const, message: 'In the feed, not confirmed' }],
  signals: { ...base.signals, listed: false, detected: true },
}

describe('reconcileWithRegistry', () => {
  it('upgrades a detected-only WARN when the registry lists the address', () => {
    const r = reconcileWithRegistry(detectedWarn, true)
    expect(r.verdict).toBe('BLOCK')
    expect(r.signals.listed).toBe(true)
    expect(r.signals.detected).toBe(false)
    expect(r.reasons[0]?.code).toBe('KNOWN_POISONER')
    expect(r.reasons.some((x) => x.code === 'DETECTED_UNCONFIRMED')).toBe(true)
  })

  it('does not duplicate an existing known poisoner reason', () => {
    expect(reconcileWithRegistry(base, true).reasons.filter((x) => x.code === 'KNOWN_POISONER')).toHaveLength(1)
  })

  it('trusts the server registry fields even when the client read is missing', () => {
    const r = reconcileWithRegistry({ ...detectedWarn, signals: { ...detectedWarn.signals, listedSource: 'registry' } }, undefined)
    expect(r.verdict).toBe('BLOCK')
    expect(r.signals.listed).toBe(true)
  })

  it('leaves the response alone when not listed or unknown', () => {
    expect(reconcileWithRegistry(detectedWarn, false)).toBe(detectedWarn)
    expect(reconcileWithRegistry(detectedWarn, undefined)).toBe(detectedWarn)
  })
})
