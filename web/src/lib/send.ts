import { z } from 'zod'
import { zAddress } from './inputs'

export interface FindingInfo {
  recipient: string
  /** Past counterparty the recipient imitates, when it is a lookalike. */
  matched: string | null
  variant: string
  reasons: Array<{
    code: string
    severity: 'GO' | 'WARN' | 'BLOCK'
    message: string
  }>
}

export type SendOutcome =
  | {
      status: 'submitted'
      hash: string
      verdict: 'GO' | 'WARN'
      explorer: string
    }
  | { status: 'blocked'; finding: FindingInfo }
  | { status: 'declined'; finding: FindingInfo }
  | { status: 'error'; message: string }

export const sendInputSchema = z.object({
  recipient: zAddress,
  amountXlm: z
    .string()
    .regex(
      /^(?!0+(\.0+)?$)\d{1,9}(\.\d{1,7})?$/,
      'Enter an amount like 1 or 0.5',
    ),
  memo: z.string().max(28).optional(),
})
export type SendInput = z.infer<typeof sendInputSchema>
