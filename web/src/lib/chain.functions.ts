import { createServerFn } from '@tanstack/react-start'
import { listedInputSchema } from './inputs'
import { callApi } from './api.server'
import {
  isListedOnChain,
  readPolicyStory,
  readReports,
  readThreat,
} from './chain.server'
import { deployments } from './deployments'
import { pageSchema, poisonerItemSchema } from './schemas'
import type { ReportFeed } from './chain.schemas'
import type { ApiResult } from './result'
import { env } from '@/env'

export interface ListedResult {
  address: string
  listed: boolean
  registry: string
  network: 'testnet'
}

const chainFail = (code: 'UNAVAILABLE' | 'TIMEOUT'): ApiResult<never> => ({
  ok: false,
  error: {
    code,
    message:
      code === 'TIMEOUT'
        ? 'The Stellar RPC took too long to answer.'
        : 'The Stellar testnet RPC is not reachable right now.',
  },
})

/** Registry `is_listed` for any G, M, C or W address (muxed resolves to its base). */
export const getIsListedFn = createServerFn({ method: 'GET' })
  .inputValidator(listedInputSchema)
  .handler(async ({ data }): Promise<ApiResult<ListedResult>> => {
    try {
      const listed = await isListedOnChain(data.address)
      return {
        ok: true,
        data: {
          address: data.address,
          listed,
          registry: deployments.registry.id,
          network: 'testnet',
        },
      }
    } catch (err) {
      return chainFail(
        err instanceof Error &&
          (err.name === 'TimeoutError' || err.name === 'AbortError')
          ? 'TIMEOUT'
          : 'UNAVAILABLE',
      )
    }
  })

export interface ProtectTargets {
  /** Currently listed on the testnet registry, confirmed on chain just now. Null when none was found. */
  poisoner: string | null
  /** Funded testnet account that passes every check. */
  safe: string
  registry: string
}

const CANDIDATES = 12
const TTL_MS = 60_000
let cached: { at: number; value: ProtectTargets } | null = null

/** Newest poisoners from the feed, first one the registry confirms as listed. */
export const getProtectTargetsFn = createServerFn({ method: 'GET' }).handler(
  async (): Promise<ApiResult<ProtectTargets>> => {
    if (cached && Date.now() - cached.at < TTL_MS)
      return { ok: true, data: cached.value }
    const feed = await callApi({
      baseUrl: env.DOPPEL_API_URL,
      path: '/v1/poisoners',
      schema: pageSchema(poisonerItemSchema),
      query: { limit: CANDIDATES },
    })
    if (!feed.ok) return feed
    let poisoner: string | null = null
    try {
      const flags = await Promise.all(
        feed.data.items.map((p) => isListedOnChain(p.address)),
      )
      poisoner = feed.data.items.find((_, i) => flags[i])?.address ?? null
    } catch {
      return chainFail('UNAVAILABLE')
    }
    const value = {
      poisoner,
      safe: deployments.safeRecipient,
      registry: deployments.registry.id,
    }
    cached = { at: Date.now(), value }
    return { ok: true, data: value }
  },
)

const timedOut = (err: unknown) =>
  err instanceof Error &&
  (err.name === 'TimeoutError' || err.name === 'AbortError')

async function chainRead<T>(read: () => Promise<T>): Promise<ApiResult<T>> {
  try {
    return { ok: true, data: await read() }
  } catch (err) {
    return chainFail(timedOut(err) ? 'TIMEOUT' : 'UNAVAILABLE')
  }
}

/** Registry `threat(addr)`: listing expiry, first and last seen, variant. */
export const getThreatFn = createServerFn({ method: 'GET' })
  .inputValidator(listedInputSchema)
  .handler(({ data }) => chainRead(() => readThreat(data.address)))

let reportsCache: { at: number; value: ReportFeed } | null = null

/** Recent registry `reported` events from Stellar RPC, cached briefly so polling stays cheap. */
export const getReportsFn = createServerFn({ method: 'GET' }).handler(
  async (): Promise<ApiResult<ReportFeed>> => {
    if (reportsCache && Date.now() - reportsCache.at < 15_000)
      return { ok: true, data: reportsCache.value }
    const r = await chainRead(readReports)
    if (r.ok) reportsCache = { at: Date.now(), value: r.data }
    return r
  },
)

/** Live reads of policy and registry settings for /protect. */
export const getPolicyStoryFn = createServerFn({ method: 'GET' }).handler(() =>
  chainRead(readPolicyStory),
)
