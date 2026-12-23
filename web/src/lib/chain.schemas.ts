import { z } from 'zod'

const iso = z.string()

export const threatInfoSchema = z.object({
  address: z.string(),
  /** Null when not listed (never listed, expired, or the registry is paused). */
  threat: z
    .object({
      expiresLedger: z.number(),
      firstSeenLedger: z.number(),
      lastSeenLedger: z.number(),
      variant: z.number(),
      variantLabels: z.array(z.string()),
      /** Approximate, from ledger numbers. */
      expiresAt: iso,
      firstSeenAt: iso,
      lastSeenAt: iso,
    })
    .nullable(),
  ledger: z.number(),
  readAt: iso,
})
export type ThreatInfo = z.infer<typeof threatInfoSchema>

export const reportSchema = z.object({
  txHash: z.string(),
  ledger: z.number(),
  closedAt: iso,
  addresses: z.number(),
  variant: z.number(),
  variantLabels: z.array(z.string()),
  expiresLedger: z.number(),
})
export type Report = z.infer<typeof reportSchema>

export const reportFeedSchema = z.object({
  reports: z.array(reportSchema),
  latestLedger: z.number(),
  /** Ledgers scanned, about 5 seconds each. */
  windowLedgers: z.number(),
  readAt: iso,
})
export type ReportFeed = z.infer<typeof reportFeedSchema>

export const doppelParamsSchema = z.object({
  require_all_signers: z.boolean(),
  suffix_rule: z.boolean(),
  use_registry: z.boolean(),
  strict: z.boolean(),
})

export const policyStorySchema = z.object({
  policy: z.object({
    id: z.string(),
    upgradeDelay: z.number(),
    registry: z.string(),
    /** A wallet that installed the policy, found from `installed` events. Null if none in the RPC window. */
    sample: z
      .object({
        account: z.string(),
        ruleId: z.number(),
        params: doppelParamsSchema.nullable(),
      })
      .nullable(),
  }),
  registry: z.object({
    id: z.string(),
    isPaused: z.boolean(),
    attestor: z.string(),
    delay: z.number(),
  }),
  ledger: z.number(),
  readAt: iso,
})
export type PolicyStory = z.infer<typeof policyStorySchema>
