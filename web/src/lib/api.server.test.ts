import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { callApi } from './api.server'
import type { FetchFn } from './api.server'

const schema = z.object({ n: z.number() })
const reply = (status: number, body: unknown) => async () =>
  new Response(JSON.stringify(body), { status })
const call = (fetchImpl: FetchFn) =>
  callApi({
    baseUrl: 'http://api.test',
    path: '/v1/x',
    schema,
    fetch: fetchImpl,
  })

describe('callApi', () => {
  it('returns parsed data from the envelope', async () => {
    const r = await call(
      reply(200, {
        success: true,
        error: null,
        data: { n: 1, extra: 'dropped' },
      }),
    )
    expect(r).toEqual({ ok: true, data: { n: 1 } })
  })

  it('sends query params, skipping undefined', async () => {
    let seen = ''
    await callApi({
      baseUrl: 'http://api.test',
      path: '/v1/events',
      schema,
      query: { limit: 5, cursor: undefined, tier: 'STRONG' },
      fetch: async (url) => {
        seen = String(url)
        return new Response('{}')
      },
    })
    expect(seen).toBe('http://api.test/v1/events?limit=5&tier=STRONG')
  })

  it('POSTs a JSON body', async () => {
    let init: RequestInit | undefined
    await callApi({
      baseUrl: 'http://api.test',
      path: '/v1/check',
      schema,
      body: { a: 1 },
      fetch: async (_u, i) => {
        init = i
        return new Response('{}')
      },
    })
    expect(init?.method).toBe('POST')
    expect(init?.body).toBe('{"a":1}')
  })

  it('maps 404, 429 and 400 with issues', async () => {
    const nf = await call(
      reply(404, {
        success: false,
        error: { code: 'NOT_FOUND', message: 'Poisoner not found' },
      }),
    )
    expect(nf).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } })
    const rl = await call(reply(429, { error: 'slow down' }))
    expect(rl).toMatchObject({ ok: false, error: { code: 'RATE_LIMITED' } })
    const bad = await call(
      reply(400, {
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          details: [{ path: 'sender', message: 'bad' }, { nope: 1 }],
        },
      }),
    )
    expect(bad).toMatchObject({
      ok: false,
      error: {
        code: 'INVALID_INPUT',
        issues: [{ path: 'sender', message: 'bad' }],
      },
    })
  })

  it('maps 5xx to UNAVAILABLE and never echoes upstream text', async () => {
    const r = await call(
      reply(500, {
        success: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Error: at /app/secret.ts:1',
        },
      }),
    )
    expect(r).toMatchObject({ ok: false, error: { code: 'UNAVAILABLE' } })
    expect(JSON.stringify(r)).not.toContain('secret')
  })

  it('maps network failures and timeouts', async () => {
    const down = await call(async () => {
      throw new TypeError('fetch failed')
    })
    expect(down).toMatchObject({ ok: false, error: { code: 'UNAVAILABLE' } })
    const slow = await call(async () => {
      throw new DOMException('timed out', 'TimeoutError')
    })
    expect(slow).toMatchObject({ ok: false, error: { code: 'TIMEOUT' } })
  })

  it('flags non-JSON, unsuccessful and schema-mismatched bodies as BAD_RESPONSE', async () => {
    expect(
      await call(async () => new Response('<html>', { status: 200 })),
    ).toMatchObject({ error: { code: 'BAD_RESPONSE' } })
    expect(
      await call(reply(200, { success: false, data: null })),
    ).toMatchObject({ error: { code: 'BAD_RESPONSE' } })
    expect(
      await call(reply(200, { success: true, data: { n: 'x' } })),
    ).toMatchObject({ error: { code: 'BAD_RESPONSE' } })
  })
})
