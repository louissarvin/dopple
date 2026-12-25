import type { z } from 'zod'
import type { ApiError, ApiErrorCode, ApiResult } from './result'

export const API_TIMEOUT_MS = 10000
// /v1/stats waits for its first snapshot on a cold backend, so it gets longer.
export const SLOW_TIMEOUT_MS = 20000

const STATUS_CODE: Partial<Record<number, ApiErrorCode>> = {
  400: 'INVALID_INPUT',
  404: 'NOT_FOUND',
  429: 'RATE_LIMITED',
}

const MESSAGES: Record<ApiErrorCode, string> = {
  INVALID_INPUT: 'The request was not valid.',
  NOT_FOUND: 'Not found.',
  RATE_LIMITED: 'Too many requests. Try again in a minute.',
  UNAVAILABLE: 'The Doppel API is not reachable right now.',
  TIMEOUT: 'The Doppel API took too long to answer.',
  BAD_RESPONSE: 'The Doppel API sent an unexpected response.',
  INTERNAL: 'Something went wrong on our side.',
}

const fail = (
  code: ApiErrorCode,
  issues?: ApiError['issues'],
): ApiResult<never> => ({
  ok: false,
  error: { code, message: MESSAGES[code], ...(issues ? { issues } : {}) },
})

interface Envelope {
  success?: unknown
  data?: unknown
  error?: { code?: unknown; details?: unknown } | null
}

function issuesOf(details: unknown): ApiError['issues'] {
  if (!Array.isArray(details)) return undefined
  const out: Array<{ path: string; message: string }> = []
  for (const d of details) {
    if (
      d &&
      typeof d === 'object' &&
      'path' in d &&
      'message' in d &&
      typeof d.path === 'string' &&
      typeof d.message === 'string'
    ) {
      out.push({ path: d.path, message: d.message })
    }
  }
  return out.length ? out : undefined
}

/** The call shape callApi needs; narrower than `typeof fetch`, which some runtimes extend (Bun adds `preconnect`). */
export type FetchFn = (input: URL, init?: RequestInit) => Promise<Response>

export interface CallOptions<TSchema extends z.ZodType> {
  baseUrl: string
  path: string
  schema: TSchema
  query?: Record<string, string | number | undefined>
  body?: unknown
  timeoutMs?: number
  fetch?: FetchFn
}

/** Calls the Doppel backend and maps every failure to a typed result. Never throws, never echoes upstream text. */
export async function callApi<TSchema extends z.ZodType>(
  o: CallOptions<TSchema>,
): Promise<ApiResult<z.infer<TSchema>>> {
  const url = new URL(o.path, o.baseUrl)
  for (const [k, v] of Object.entries(o.query ?? {}))
    if (v !== undefined) url.searchParams.set(k, String(v))

  let res: Response
  try {
    res = await (o.fetch ?? fetch)(url, {
      method: o.body === undefined ? 'GET' : 'POST',
      headers: {
        accept: 'application/json',
        ...(o.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: o.body === undefined ? undefined : JSON.stringify(o.body),
      signal: AbortSignal.timeout(o.timeoutMs ?? API_TIMEOUT_MS),
    })
  } catch (err) {
    const name = err instanceof Error ? err.name : ''
    return fail(
      name === 'TimeoutError' || name === 'AbortError'
        ? 'TIMEOUT'
        : 'UNAVAILABLE',
    )
  }

  let body: Envelope | null = null
  try {
    body = (await res.json()) as Envelope
  } catch {
    body = null
  }

  if (!res.ok) {
    const mapped = STATUS_CODE[res.status]
    if (mapped)
      return fail(
        mapped,
        mapped === 'INVALID_INPUT' ? issuesOf(body?.error?.details) : undefined,
      )
    return fail(res.status >= 500 ? 'UNAVAILABLE' : 'BAD_RESPONSE')
  }
  if (!body || body.success !== true) return fail('BAD_RESPONSE')

  const parsed = o.schema.safeParse(body.data)
  if (!parsed.success) return fail('BAD_RESPONSE')
  return { ok: true, data: parsed.data }
}
