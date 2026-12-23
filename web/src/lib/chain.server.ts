import { Networks, xdr } from '@stellar/stellar-sdk'
import { parseAddress } from '@doppel/check'
import { registryLookup } from '@doppel/swk/core'
import { z } from 'zod'
import { deployments } from './deployments'
import { addressArg, collectEvents, decode, getClock, view } from './rpc.server'
import { LEDGER_SECONDS, ledgerToDate } from './ledger'
import { variantLabels } from './variants'
import { doppelParamsSchema, policyStorySchema } from './chain.schemas'
import type { LedgerClock } from './ledger'
import type {
  PolicyStory,
  Report,
  ReportFeed,
  ThreatInfo,
} from './chain.schemas'

/** Free `is_listed` simulation against the testnet registry. Fresh lookup per call: listings expire. */
export function isListedOnChain(address: string): Promise<boolean> {
  const p = registryLookup()(address, Networks.TESTNET)
  if (!p) return Promise.reject(new Error('no registry for network'))
  return p
}

const threatSchema = z.object({
  expires: z.number(),
  first_seen: z.number(),
  last_seen: z.number(),
  variant: z.number(),
})

/** Registry `threat(addr)`: the live listing with ledger numbers turned into approximate dates. */
export async function readThreat(address: string): Promise<ThreatInfo> {
  const base = parseAddress(address)?.base
  if (!base) throw new Error('not a Stellar address')
  const [raw, clock] = await Promise.all([
    view(deployments.registry.id, 'threat', [addressArg(base)]),
    getClock(),
  ])
  const t = raw === null || raw === undefined ? null : threatSchema.parse(raw)
  const at = (l: number) => ledgerToDate(l, clock).toISOString()
  return {
    address: base,
    threat: t && {
      expiresLedger: t.expires,
      firstSeenLedger: t.first_seen,
      lastSeenLedger: t.last_seen,
      variant: t.variant,
      variantLabels: variantLabels(t.variant),
      expiresAt: at(t.expires),
      firstSeenAt: at(t.first_seen),
      lastSeenAt: at(t.last_seen),
    },
    ledger: clock.ledger,
    readAt: new Date().toISOString(),
  }
}

const FEED_WINDOW = 3000
const FEED_LIMIT = 12
const reportedValue = z.object({ expires: z.number(), variant: z.number() })

/** Recent `reported` events grouped by transaction: one report call lists up to 50 addresses. */
export async function readReports(): Promise<ReportFeed> {
  const clock = await getClock()
  const start = Math.max(clock.oldestLedger, clock.ledger - FEED_WINDOW)
  const events = await collectEvents(deployments.registry.id, start, 'reported')
  const byTx = new Map<string, Report>()
  for (const e of events) {
    if (!e.value) continue
    const v = reportedValue.parse(decode(e.value))
    const hit = byTx.get(e.txHash)
    if (hit) {
      hit.addresses += 1
      continue
    }
    byTx.set(e.txHash, {
      txHash: e.txHash,
      ledger: e.ledger,
      closedAt: e.ledgerClosedAt,
      addresses: 1,
      variant: v.variant,
      variantLabels: variantLabels(v.variant),
      expiresLedger: v.expires,
    })
  }
  const reports = [...byTx.values()]
    .sort((a, b) => b.ledger - a.ledger)
    .slice(0, FEED_LIMIT)
  return {
    reports,
    latestLedger: clock.ledger,
    windowLedgers: clock.ledger - start,
    readAt: new Date().toISOString(),
  }
}

const installedValue = z.object({ rule_id: z.number() })
const strkey = z.string().regex(/^C[A-Z2-7]{55}$/)
let sampleCache: { account: string; ruleId: number } | null = null

/** First wallet that installed the policy, found once from `installed` events and kept. */
async function findSample(clock: LedgerClock & { oldestLedger: number }) {
  if (sampleCache) return sampleCache
  const deployedSecs = Date.parse(deployments.deployedAt) / 1000
  const back =
    Math.ceil((clock.closeTime - deployedSecs) / LEDGER_SECONDS) + 500
  const start = Math.max(clock.oldestLedger, clock.ledger - back)
  const events = await collectEvents(deployments.policy.id, start, 'installed')
  for (const e of events) {
    const account = strkey.safeParse(decode(e.topic[1] ?? ''))
    const value = e.value ? installedValue.safeParse(decode(e.value)) : null
    if (account.success && value?.success) {
      sampleCache = { account: account.data, ruleId: value.data.rule_id }
      return sampleCache
    }
  }
  return null
}

/** Live reads of the policy and the registry's admin surface. */
export async function readPolicyStory(): Promise<PolicyStory> {
  const clock = await getClock()
  const policyId = deployments.policy.id
  const registryId = deployments.registry.id
  const [upgradeDelay, registry, isPaused, attestor, delay, sample] =
    await Promise.all([
      view(policyId, 'upgrade_delay'),
      view(policyId, 'registry'),
      view(registryId, 'is_paused'),
      view(registryId, 'attestor'),
      view(registryId, 'delay'),
      findSample(clock).catch(() => null),
    ])
  let params: z.infer<typeof doppelParamsSchema> | null = null
  if (sample) {
    const raw = await view(policyId, 'params', [
      addressArg(sample.account),
      xdr.ScVal.scvU32(sample.ruleId),
    ])
    const parsed = doppelParamsSchema.safeParse(raw)
    params = parsed.success ? parsed.data : null
  }
  return policyStorySchema.parse({
    policy: {
      id: policyId,
      upgradeDelay,
      registry,
      sample: sample && { ...sample, params },
    },
    registry: { id: registryId, isPaused, attestor, delay },
    ledger: clock.ledger,
    readAt: new Date().toISOString(),
  })
}
