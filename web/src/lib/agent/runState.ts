import { STEPS } from './steps'
import type { StepId } from './steps'
import type { Roles, RunEvent, StepUpdate } from './runner.client'

export type RowStatus =
  | 'pending'
  | 'running'
  | 'done'
  | 'refused'
  | 'failed'
  | 'skipped'

export interface Row {
  status: RowStatus
  step?: StepUpdate
}

export interface RunState {
  phase: 'idle' | 'running' | 'done' | 'failed' | 'cancelled'
  rows: Record<StepId, Row>
  roles?: Roles
  wallet?: { wallet: string; ruleId: number; policies: Array<string> }
  summary?: {
    feesStroops: string
    txs: number
    seconds: number
    wallet: string
  }
  error?: {
    stepId: StepId
    code: string
    message: string
    hash?: string
  }
  /** Fees and transaction count when a run stopped early. */
  spent?: { feesStroops: string; txs: number }
}

export type RunAction =
  | RunEvent
  | { type: 'start' }
  | { type: 'cancel' }
  | { type: 'reset' }

const blankRows = (): Record<StepId, Row> =>
  Object.fromEntries(STEPS.map((s) => [s.id, { status: 'pending' }])) as Record<
    StepId,
    Row
  >

export const initialRunState = (): RunState => ({
  phase: 'idle',
  rows: blankRows(),
})

/** Marks everything that has not finished as skipped, optionally keeping `keep` as is. */
function skipRest(
  rows: Record<StepId, Row>,
  keep?: StepId,
): Record<StepId, Row> {
  const out = { ...rows }
  for (const s of STEPS) {
    const r = out[s.id]
    if (s.id !== keep && (r.status === 'pending' || r.status === 'running'))
      out[s.id] = { ...r, status: 'skipped' }
  }
  return out
}

/** After Cancel, a transaction already sent still settles; keep its result so the link is true. */
function lateEvent(s: RunState, a: RunAction): RunState {
  if (a.type === 'step') {
    const { id, status, tx } = a.step
    if (!tx || (status !== 'done' && status !== 'failed')) return s
    return {
      ...s,
      rows: {
        ...s.rows,
        [id]: { status, step: { ...s.rows[id].step, ...a.step } },
      },
    }
  }
  if (a.type === 'error' && a.hash && a.code !== 'ABORTED') {
    return {
      ...s,
      rows: {
        ...s.rows,
        [a.stepId]: { ...s.rows[a.stepId], status: 'failed' },
      },
      error: {
        stepId: a.stepId,
        code: a.code,
        message: a.message,
        hash: a.hash,
      },
      spent: a.spent,
    }
  }
  return s
}

export function runReducer(s: RunState, a: RunAction): RunState {
  if (a.type === 'start')
    return s.phase === 'running'
      ? s
      : { ...initialRunState(), phase: 'running' }
  if (a.type === 'reset') return initialRunState()
  if (s.phase === 'cancelled') return lateEvent(s, a)
  if (s.phase !== 'running') return s

  switch (a.type) {
    case 'cancel':
      return { ...s, phase: 'cancelled', rows: skipRest(s.rows) }
    case 'roles':
      return { ...s, roles: a.roles }
    case 'wallet':
      return {
        ...s,
        wallet: { wallet: a.wallet, ruleId: a.ruleId, policies: a.policies },
      }
    case 'step': {
      const { id, status } = a.step
      return {
        ...s,
        rows: {
          ...s.rows,
          [id]: { status, step: { ...s.rows[id].step, ...a.step } },
        },
      }
    }
    case 'done':
      return { ...s, phase: 'done', summary: a.summary }
    case 'error': {
      if (a.code === 'ABORTED')
        return { ...s, phase: 'cancelled', rows: skipRest(s.rows) }
      const rows = skipRest({
        ...s.rows,
        [a.stepId]: { ...s.rows[a.stepId], status: 'failed' },
      })
      return {
        ...s,
        phase: 'failed',
        rows,
        error: {
          stepId: a.stepId,
          code: a.code,
          message: a.message,
          hash: a.hash,
        },
        spent: a.spent,
      }
    }
  }
}
