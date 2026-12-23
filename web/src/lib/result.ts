export type ApiErrorCode =
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'RATE_LIMITED'
  | 'UNAVAILABLE'
  | 'TIMEOUT'
  | 'BAD_RESPONSE'
  | 'INTERNAL'

export interface ApiError {
  code: ApiErrorCode
  /** Safe to show to users. */
  message: string
  /** Field level issues for INVALID_INPUT, when the backend reports them. */
  issues?: Array<{ path: string; message: string }>
}

export type ApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: ApiError }

/** Thrown by the data hooks so TanStack Query surfaces `error.code`. */
export class DoppelApiError extends Error {
  readonly code: ApiErrorCode
  readonly issues?: ApiError['issues']
  constructor(error: ApiError) {
    super(error.message)
    this.name = 'DoppelApiError'
    this.code = error.code
    this.issues = error.issues
  }
}

export function unwrap<T>(r: ApiResult<T>): T {
  if (r.ok) return r.data
  throw new DoppelApiError(r.error)
}

/** Message of a wallet-kit style error object ({ code, message }). Real Error instances (TypeError "Failed to fetch") never surface. */
export function messageOf(err: unknown, fallback: string): string {
  if (err instanceof Error) return fallback
  if (typeof err === 'object' && err !== null && 'message' in err && typeof err.message === 'string') return err.message
  return fallback
}

/** Safe text for any caught value: typed API errors keep their message, everything else is generic. */
export function friendlyMessage(err: unknown): string {
  return err instanceof DoppelApiError ? err.message : 'Something went wrong. Try again in a moment.'
}

/** Awaits a server function and unwraps it; a failed transport (offline, server down) becomes UNAVAILABLE. */
export async function run<T>(call: Promise<ApiResult<T>>): Promise<T> {
  let r: ApiResult<T>
  try {
    r = await call
  } catch {
    throw new DoppelApiError({
      code: 'UNAVAILABLE',
      message:
        'Could not reach the Doppel server. Check your connection and try again.',
    })
  }
  return unwrap(r)
}
