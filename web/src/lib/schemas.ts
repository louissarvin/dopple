import { z } from 'zod'

// Mirrors backend/src/routes/feedRoutes.ts and services/{check,stats}.ts. Dates stay ISO strings, amounts decimal strings.

const iso = z.string()
const nstr = z.string().nullable()

export const eventSchema = z.object({
  id: z.string(),
  txHash: z.string(),
  realTxHash: z.string(),
  poisoner: z.string(),
  poisonerMuxed: nstr,
  target: z.string(),
  imitates: z.string(),
  variant: z.string(),
  tier: z.string(),
  pre: z.number(),
  suf: z.number(),
  direction: z.string(),
  amount: z.string(),
  asset: z.string(),
  memoType: nstr,
  memo: nstr,
  delaySec: z.number(),
  ledger: z.number(),
  ts: iso,
})
export type PoisonEvent = z.infer<typeof eventSchema>

export const lossSchema = z.object({
  id: z.string(),
  poisoner: z.string(),
  victim: z.string(),
  kind: z.string(),
  amount: z.string(),
  asset: z.string(),
  dusted: z.boolean(),
  txHash: z.string(),
  ledger: z.number(),
  ts: iso,
})
export type Loss = z.infer<typeof lossSchema>

export const directorySchema = z
  .object({ name: nstr, tags: z.array(z.string()) })
  .nullable()

export const poisonerItemSchema = z.object({
  address: z.string(),
  funder: nstr,
  funderSource: nstr,
  mergedInto: nstr,
  campaignId: nstr,
  hits: z.number(),
  firstSeen: iso,
  lastSeen: iso,
})
export type PoisonerItem = z.infer<typeof poisonerItemSchema>

export const poisonerDetailSchema = poisonerItemSchema.extend({
  registry: z.object({
    status: z.enum(['suppressed', 'listed', 'held', 'pending', 'vetting']),
    listed: z.boolean(),
    holdReason: nstr,
    suppressed: z.object({ at: iso, reason: nstr }).nullable(),
    txHash: nstr,
    expiresLedger: z.number().nullable(),
    variant: z.number().nullable(),
    reportedAt: iso.nullable(),
    contract: z.string(),
    checkedLedger: z.number().nullable(),
    explorer: nstr,
  }),
  explorer: z.string(),
  directory: directorySchema,
  events: z.array(eventSchema),
  losses: z.array(lossSchema),
})
export type PoisonerDetail = z.infer<typeof poisonerDetailSchema>

export const campaignItemSchema = z.object({
  id: z.string(),
  poisoners: z.number(),
  events: z.number(),
  targets: z.number(),
  losses: z.number(),
  lossXlm: z.string(),
  parent: nstr,
  firstSeen: iso,
  lastSeen: iso,
  directory: directorySchema,
})
export type CampaignItem = z.infer<typeof campaignItemSchema>

export const campaignDetailSchema = campaignItemSchema.extend({
  explorer: z.string(),
  children: z.array(
    z.object({ id: z.string(), poisoners: z.number(), events: z.number() }),
  ),
  poisoners: z.array(
    z.object({
      address: z.string(),
      hits: z.number(),
      firstSeen: iso,
      lastSeen: iso,
      mergedInto: nstr,
    }),
  ),
  events: z.array(eventSchema),
  losses: z.array(lossSchema),
})
export type CampaignDetail = z.infer<typeof campaignDetailSchema>

export const transferSchema = z.object({
  id: z.string(),
  kind: z.string(),
  from: z.string(),
  fromMuxed: nstr,
  to: z.string(),
  toMuxed: nstr,
  amount: z.string(),
  asset: z.string(),
  memoType: nstr,
  memo: nstr,
  ledger: z.number(),
  ts: iso,
  txHash: z.string(),
})

export const evidenceSchema = z.object({
  tx: z.string(),
  events: z.array(eventSchema),
  losses: z.array(lossSchema),
  transfers: z.array(transferSchema),
  explorer: z.record(z.string(), z.string()),
})
export type Evidence = z.infer<typeof evidenceSchema>

export const statsSchema = z.object({
  events: z.object({
    total: z.number(),
    last24h: z.number(),
    byVariant24h: z.record(z.string(), z.number()),
    byTier24h: z.record(z.string(), z.number()),
  }),
  poisoners: z.object({ total: z.number(), active24h: z.number() }),
  targets24h: z.number(),
  campaigns: z.number(),
  losses: z.object({ count: z.number(), xlm: z.string() }),
  latestEventAt: iso.nullable(),
  registry: z.object({
    /** This node's own attestor writes: 0 on a fresh node. */
    reported: z.number(),
    listed: z.number(),
    checkedLedger: z.number().nullable(),
    /** Live listings on the canonical testnet registry, counted from its events. Null until the first scan or while RPC is down. */
    onChain: z
      .object({
        listed: z.number(),
        /** False when the registry's deployment is outside RPC retention, so the count may be low. */
        exact: z.boolean(),
        paused: z.boolean(),
        ledger: z.number(),
        updatedAt: iso,
      })
      .nullish(),
  }),
  indexer: z.object({
    live: z.object({ ledger: z.number(), updatedAt: iso }).nullable(),
    backfill: z
      .object({
        ledger: z.number(),
        floor: z.number().nullable(),
        done: z.boolean(),
      })
      .nullable(),
    edgesEstimate: z.number(),
    oldestEdgeAt: iso.nullable(),
  }),
  computedAt: iso,
  live: z.object({
    tip: z.number().nullable(),
    ledger: z.number().nullable(),
    lagLedgers: z.number().nullable(),
    secondsSinceUpdate: z.number().nullable(),
  }),
})
export type Stats = z.infer<typeof statsSchema>

export const healthSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  database: z.literal('up'),
  indexer: z.object({
    tip: z.number().nullable(),
    ledger: z.number().nullable(),
    lagLedgers: z.number().nullable(),
    secondsSinceUpdate: z.number().nullable(),
  }),
})
export type Health = z.infer<typeof healthSchema>

export const verdictSchema = z.enum(['GO', 'WARN', 'BLOCK'])
export type Verdict = z.infer<typeof verdictSchema>

export const checkResponseSchema = z.object({
  verdict: verdictSchema,
  reasons: z.array(
    z.object({
      code: z.string(),
      severity: verdictSchema,
      message: z.string(),
    }),
  ),
  match: z
    .object({
      tier: z.enum(['STRONG', 'SUFFIX']),
      pre: z.number(),
      suf: z.number(),
      muxed: z.boolean(),
      address: z.string(),
    })
    .nullable(),
  signals: z.object({
    listed: z.boolean(),
    detected: z.boolean(),
    dustedSender: z.boolean(),
    destinationExists: z.boolean().nullable(),
    directory: directorySchema,
    copiedMemos: z.number(),
    /** 'registry' when the canonical on-chain registry lists the destination. */
    listedSource: z.enum(['registry', 'local']).nullish(),
    /** `checked: false` means the registry could not be asked and the verdict used local data only. */
    registry: z
      .object({ contract: z.string(), checked: z.boolean(), listed: z.boolean().nullable() })
      .nullish(),
  }),
  evidence: z.array(
    z.object({
      txHash: z.string(),
      realTxHash: z.string(),
      ts: iso,
      variant: z.string(),
      tier: z.string(),
    }),
  ),
  historySince: iso.nullable(),
})
export type CheckResponse = z.infer<typeof checkResponseSchema>

export const pageSchema = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), nextCursor: z.string().nullable() })
export interface Page<T> {
  items: Array<T>
  nextCursor: string | null
}
