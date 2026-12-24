import { describe, expect, it } from 'vitest'
import { DoppelApiError, friendlyMessage, messageOf, run } from './result'

describe('run', () => {
  it('turns a rejected server function into UNAVAILABLE without the browser text', async () => {
    const err = await run(Promise.reject(new TypeError('Failed to fetch'))).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(DoppelApiError)
    expect((err as DoppelApiError).code).toBe('UNAVAILABLE')
    expect((err as DoppelApiError).message).not.toContain('Failed to fetch')
  })

  it('unwraps ok results and throws typed errors', async () => {
    expect(await run(Promise.resolve({ ok: true as const, data: 3 }))).toBe(3)
    const err = await run(Promise.resolve({ ok: false as const, error: { code: 'TIMEOUT' as const, message: 'slow' } })).catch((e: unknown) => e)
    expect((err as DoppelApiError).code).toBe('TIMEOUT')
  })
})

describe('message helpers', () => {
  it('never surfaces Error instances, keeps kit style objects', () => {
    expect(messageOf(new TypeError('Failed to fetch'), 'fallback')).toBe('fallback')
    expect(messageOf({ code: -1, message: 'The user closed the modal.' }, 'fallback')).toBe('The user closed the modal.')
    expect(friendlyMessage(new TypeError('Failed to fetch'))).not.toContain('fetch')
    expect(friendlyMessage(new DoppelApiError({ code: 'NOT_FOUND', message: 'Not found.' }))).toBe('Not found.')
  })
})
