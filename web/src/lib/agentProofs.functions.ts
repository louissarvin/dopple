import { createServerFn } from '@tanstack/react-start'
import { recheckAgentProofs } from './agentProofs.server'
import type { ProofRow } from './agentProofs.server'
import type { ApiResult } from './result'

export interface AgentProofs {
  checkedAt: string
  rows: Array<ProofRow>
}

const TTL_MS = 10 * 60_000
// A failed or partial result is kept briefly so one flaky upstream does not turn every visit into 13 fetches.
const SHORT_TTL_MS = 30_000

let cached: { at: number; ttl: number; result: ApiResult<AgentProofs> } | null =
  null
let inflight: Promise<ApiResult<AgentProofs>> | null = null

async function refresh(): Promise<ApiResult<AgentProofs>> {
  const value = await recheckAgentProofs()
  const unchecked = value.rows.filter((r) => r.verdict === 'unchecked').length
  const result: ApiResult<AgentProofs> =
    unchecked === value.rows.length
      ? {
          ok: false,
          error: {
            code: 'UNAVAILABLE',
            message:
              'Stellar testnet could not be reached to re-check the recorded transactions.',
          },
        }
      : { ok: true, data: value }
  cached = { at: Date.now(), ttl: unchecked ? SHORT_TTL_MS : TTL_MS, result }
  return result
}

/** Re-reads the 13 recorded agent wallet transactions from testnet. One refresh at a time, cached for 10 minutes. */
export const getAgentProofsFn = createServerFn({ method: 'GET' }).handler(
  async (): Promise<ApiResult<AgentProofs>> => {
    if (cached && Date.now() - cached.at < cached.ttl) return cached.result
    inflight ??= refresh().finally(() => {
      inflight = null
    })
    return inflight
  },
)
