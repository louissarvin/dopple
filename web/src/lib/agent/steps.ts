import { CODES, CONTRACTS } from './constants'

export const PLAN = {
  walletFunding: 200_000_000n,
  budget: 50_000_000n,
  periodLedgers: 17_280,
  pay: {
    merchant: 20_000_000n,
    poisoner: 5_000_000n,
    overBudget: 40_000_000n,
    stranger: 10_000_000n,
    newcomer: 10_000_000n,
  },
} as const

export type StepId =
  | 'preflight'
  | 'fund'
  | 'accounts'
  | 'deploy'
  | 'fundWallet'
  | 'rule'
  | 'payMerchant'
  | 'payPoisoner'
  | 'overBudget'
  | 'payStranger'
  | 'approve'
  | 'payNewcomer'

export type Expect =
  | { kind: 'read' }
  | { kind: 'land' }
  | { kind: 'refuse'; contract: string; by: string; code: number; name: string }

export interface StepDef {
  id: StepId
  group: 'setup' | 'scenario'
  title: string
  expect: Expect
}

export const stroopsToXlm = (s: bigint): string => {
  const whole = s / 10_000_000n
  const frac = (s % 10_000_000n).toString().padStart(7, '0').replace(/0+$/, '')
  return frac ? `${whole}.${frac}` : `${whole}`
}

const xlm = (s: bigint) => `${stroopsToXlm(s)} XLM`

export const STEPS: ReadonlyArray<StepDef> = [
  {
    id: 'preflight',
    group: 'setup',
    title: 'Check the network and every contract hash',
    expect: { kind: 'read' },
  },
  {
    id: 'fund',
    group: 'setup',
    title: 'Fund a fee payer from friendbot',
    expect: { kind: 'land' },
  },
  {
    id: 'accounts',
    group: 'setup',
    title: 'Create the merchant, stranger and newcomer accounts',
    expect: { kind: 'land' },
  },
  {
    id: 'deploy',
    group: 'setup',
    title: 'Deploy a smart account guarded by Doppel',
    expect: { kind: 'land' },
  },
  {
    id: 'fundWallet',
    group: 'setup',
    title: `Move ${xlm(PLAN.walletFunding)} into the wallet`,
    expect: { kind: 'land' },
  },
  {
    id: 'rule',
    group: 'setup',
    title: `Add the agent rule: allowlist, threshold, Doppel, ${xlm(PLAN.budget)} spending limit`,
    expect: { kind: 'land' },
  },
  {
    id: 'payMerchant',
    group: 'scenario',
    title: `Agent pays the approved merchant ${xlm(PLAN.pay.merchant)}`,
    expect: { kind: 'land' },
  },
  {
    id: 'payPoisoner',
    group: 'scenario',
    title: `Agent pays a listed poisoner on its own list ${xlm(PLAN.pay.poisoner)}`,
    expect: {
      kind: 'refuse',
      contract: CONTRACTS.policy.id,
      by: 'Doppel policy',
      code: CODES.knownPoisoner,
      name: 'KnownPoisoner',
    },
  },
  {
    id: 'overBudget',
    group: 'scenario',
    title: `Agent pays the merchant ${xlm(PLAN.pay.overBudget)} more, past the ${xlm(PLAN.budget)} budget`,
    expect: {
      kind: 'refuse',
      contract: CONTRACTS.spendingLimit.id,
      by: 'OpenZeppelin spending limit',
      code: CODES.spendingLimitExceeded,
      name: 'SpendingLimitExceeded',
    },
  },
  {
    id: 'payStranger',
    group: 'scenario',
    title: `Agent pays an unlisted stranger ${xlm(PLAN.pay.stranger)}`,
    expect: {
      kind: 'refuse',
      contract: CONTRACTS.allowlist.id,
      by: 'Doppel allowlist',
      code: CODES.recipientNotApproved,
      name: 'RecipientNotApproved',
    },
  },
  {
    id: 'approve',
    group: 'scenario',
    title: 'Owner adds the newcomer to the allowlist',
    expect: { kind: 'land' },
  },
  {
    id: 'payNewcomer',
    group: 'scenario',
    title: `Agent pays the newcomer ${xlm(PLAN.pay.newcomer)}`,
    expect: { kind: 'land' },
  },
]
