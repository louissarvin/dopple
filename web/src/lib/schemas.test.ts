import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  campaignDetailSchema,
  campaignItemSchema,
  checkResponseSchema,
  eventSchema,
  evidenceSchema,
  healthSchema,
  pageSchema,
  poisonerDetailSchema,
  statsSchema,
} from './schemas'

// Fixtures are real responses recorded from the running backend.
const load = (name: string): unknown =>
  JSON.parse(
    readFileSync(
      new URL(`./__fixtures__/${name}.json`, import.meta.url),
      'utf8',
    ),
  )

describe('backend response schemas', () => {
  it('stats', () =>
    expect(statsSchema.parse(load('stats')).events.total).toBeGreaterThan(0))
  it('health', () =>
    expect(healthSchema.parse(load('health')).database).toBe('up'))
  it('events page', () => {
    const p = pageSchema(eventSchema).parse(load('events'))
    expect(p.items).toHaveLength(2)
    expect(p.nextCursor).toBeTruthy()
  })
  it('campaigns page', () =>
    expect(
      pageSchema(campaignItemSchema).parse(load('campaigns')).items[0]
        ?.poisoners,
    ).toBeGreaterThan(0))
  it('poisoner detail', () =>
    expect(
      poisonerDetailSchema.parse(load('poisoner')).registry.status,
    ).toBeTruthy())
  it('campaign detail', () =>
    expect(campaignDetailSchema.parse(load('campaign')).explorer).toContain(
      'stellar.expert',
    ))
  it('evidence', () =>
    expect(
      evidenceSchema.parse(load('evidence')).events.length,
    ).toBeGreaterThan(0))
  it('check verdict', () =>
    expect(checkResponseSchema.parse(load('check')).verdict).toBe('BLOCK'))

  it('rejects a response missing a required field', () => {
    const stats = { ...(load('stats') as Record<string, unknown>) }
    delete stats.events
    expect(statsSchema.safeParse(stats).success).toBe(false)
  })
})
