import { z } from 'zod'
import { parseAddress } from '@doppel/check'

/** Any payable strkey (G, M, C, W) with a valid checksum. */
export const zAddress = z
  .string()
  .trim()
  .max(69)
  .refine(
    (s) => parseAddress(s) !== null,
    'Enter a valid Stellar address (G, M, C or W)',
  )

/** Base account or contract only, as stored for poisoners and campaigns. */
export const zBaseAddress = z
  .string()
  .trim()
  .max(56)
  .refine((s) => {
    const p = parseAddress(s)
    return p !== null && p.address === p.base
  }, 'Enter a valid G or C address')

export const zTxHash = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[0-9a-f]{64}$/, 'Enter a 64 character transaction hash')

export const zEventCursor = z
  .string()
  .regex(/^[0-9a-f]{64}:\d{1,5}:\d{1,5}$/, 'Invalid cursor')

export const zLimit = z.number().int().min(1).max(100)

export const zMemo = z.union([
  z.string().max(64),
  z.object({
    type: z.enum(['none', 'id', 'text', 'hash', 'return']),
    value: z.string().max(128).nullish(),
  }),
])

export const checkInputSchema = z.strictObject({
  sender: zAddress,
  destination: zAddress,
  memo: zMemo.optional(),
})
export type CheckInput = z.infer<typeof checkInputSchema>

export const eventsInputSchema = z.strictObject({
  variant: z.enum(['LOOKALIKE', 'MEMO_COPY', 'MUXED']).optional(),
  tier: z.enum(['STRONG', 'SUFFIX']).optional(),
  poisoner: zBaseAddress.optional(),
  target: zBaseAddress.optional(),
  limit: zLimit.optional(),
  cursor: zEventCursor.optional(),
})
export type EventsInput = z.infer<typeof eventsInputSchema>

export const poisonersInputSchema = z.strictObject({
  campaign: zBaseAddress.optional(),
  limit: zLimit.optional(),
  cursor: zBaseAddress.optional(),
})
export type PoisonersInput = z.infer<typeof poisonersInputSchema>

export const campaignsInputSchema = z.strictObject({
  limit: zLimit.optional(),
  cursor: zBaseAddress.optional(),
})
export type CampaignsInput = z.infer<typeof campaignsInputSchema>

export const addressInputSchema = z.strictObject({ address: zBaseAddress })
export const campaignIdInputSchema = z.strictObject({ id: zBaseAddress })
export const txInputSchema = z.strictObject({ tx: zTxHash })
export const listedInputSchema = z.strictObject({ address: zAddress })
