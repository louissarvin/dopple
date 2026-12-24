import { describe, expect, it } from 'vitest'
import { formatDate, formatInt, timeAgo } from './time'

describe('timeAgo', () => {
  const now = Date.parse('2026-12-24T12:00:00Z')
  it('labels minutes', () => {
    expect(timeAgo('2026-12-24T11:55:00Z', now)).toMatch(/5 min/)
  })
  it('labels days', () => {
    expect(timeAgo('2026-12-22T12:00:00Z', now)).toMatch(/2 days/)
  })
  it('returns empty for garbage', () => {
    expect(timeAgo('nope', now)).toBe('')
  })
})

describe('formatters', () => {
  it('formats dates in UTC', () => {
    expect(formatDate('2026-08-09T00:18:37Z')).toBe('Aug 9, 2026')
  })
  it('groups thousands', () => {
    expect(formatInt(1234567)).toBe('1,234,567')
  })
})
