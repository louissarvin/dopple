import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { groupEvents } from './groupEvents'
import { eventSchema } from './schemas'

const events = z
  .array(eventSchema)
  .parse(
    (
      JSON.parse(
        readFileSync(
          new URL('./__fixtures__/poisoner.json', import.meta.url),
          'utf8',
        ),
      ) as { events: unknown }
    ).events,
  )

describe('groupEvents', () => {
  it('merges events with the same target and twin and keeps a count and range', () => {
    const [a, b] = events
    const same = [a, { ...b, target: a.target, imitates: a.imitates }]
    const [g, ...rest] = groupEvents(same)
    expect(rest).toHaveLength(0)
    expect(g.count).toBe(2)
    expect(Date.parse(g.first)).toBeLessThanOrEqual(Date.parse(g.last))
  })

  it('keeps different targets apart, newest group first', () => {
    const [a, b] = events
    const groups = groupEvents([
      { ...a, target: 'T1', ts: '2026-01-01T00:00:00Z' },
      { ...b, target: 'T2', ts: '2026-02-01T00:00:00Z' },
    ])
    expect(groups.map((g) => g.target)).toEqual(['T2', 'T1'])
  })
})
