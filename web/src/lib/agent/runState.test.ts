import { describe, expect, it } from 'vitest'
import { initialRunState, runReducer } from './runState'
import type { RunState } from './runState'

const start = () => runReducer(initialRunState(), { type: 'start' })

describe('runReducer', () => {
  it('starts with every row pending', () => {
    const s = initialRunState()
    expect(s.phase).toBe('idle')
    expect(Object.values(s.rows).every((r) => r.status === 'pending')).toBe(
      true,
    )
  })

  it('tracks steps through to done', () => {
    let s: RunState = start()
    s = runReducer(s, {
      type: 'step',
      step: { id: 'preflight', status: 'running' },
    })
    expect(s.rows.preflight.status).toBe('running')
    s = runReducer(s, {
      type: 'step',
      step: { id: 'preflight', status: 'done' },
    })
    expect(s.rows.preflight.status).toBe('done')
    s = runReducer(s, {
      type: 'done',
      summary: { feesStroops: '1', txs: 7, seconds: 50, wallet: 'C' },
    })
    expect(s.phase).toBe('done')
    expect(s.summary?.txs).toBe(7)
  })

  it('keeps refusal data when a row is refused', () => {
    let s: RunState = start()
    const refusal = {
      contract: 'C',
      code: 3903,
      name: 'KnownPoisoner',
      simulated: true as const,
      recordedTx: 'h',
    }
    s = runReducer(s, {
      type: 'step',
      step: { id: 'payPoisoner', status: 'running' },
    })
    s = runReducer(s, {
      type: 'step',
      step: { id: 'payPoisoner', status: 'refused', refusal },
    })
    expect(s.rows.payPoisoner.step?.refusal?.code).toBe(3903)
  })

  it('fails the row and skips the later ones on error', () => {
    let s: RunState = start()
    s = runReducer(s, {
      type: 'step',
      step: { id: 'preflight', status: 'done' },
    })
    s = runReducer(s, { type: 'step', step: { id: 'fund', status: 'running' } })
    s = runReducer(s, {
      type: 'error',
      stepId: 'fund',
      code: 'FRIENDBOT_DOWN',
      message: 'x',
    })
    expect(s.phase).toBe('failed')
    expect(s.rows.preflight.status).toBe('done')
    expect(s.rows.fund.status).toBe('failed')
    expect(s.rows.payNewcomer.status).toBe('skipped')
  })

  it('cancels and ignores late events', () => {
    let s: RunState = start()
    s = runReducer(s, {
      type: 'step',
      step: { id: 'preflight', status: 'done' },
    })
    s = runReducer(s, { type: 'cancel' })
    expect(s.phase).toBe('cancelled')
    s = runReducer(s, { type: 'step', step: { id: 'fund', status: 'done' } })
    expect(s.rows.fund.status).toBe('skipped')
  })

  it('treats ABORTED as a cancel', () => {
    let s: RunState = start()
    s = runReducer(s, {
      type: 'error',
      stepId: 'fund',
      code: 'ABORTED',
      message: 'stopped',
    })
    expect(s.phase).toBe('cancelled')
  })

  it('ignores a second start while running', () => {
    let s: RunState = start()
    s = runReducer(s, {
      type: 'step',
      step: { id: 'preflight', status: 'done' },
    })
    expect(runReducer(s, { type: 'start' })).toBe(s)
  })

  it('starts fresh after a finished run', () => {
    let s: RunState = start()
    s = runReducer(s, {
      type: 'error',
      stepId: 'fund',
      code: 'FRIENDBOT_DOWN',
      message: 'x',
    })
    s = runReducer(s, { type: 'start' })
    expect(s.phase).toBe('running')
    expect(s.rows.preflight.status).toBe('pending')
  })

  it('keeps the result of a transaction that settles after Cancel', () => {
    let s: RunState = start()
    s = runReducer(s, {
      type: 'step',
      step: { id: 'payMerchant', status: 'running' },
    })
    s = runReducer(s, { type: 'cancel' })
    expect(s.rows.payMerchant.status).toBe('skipped')
    const tx = { hash: 'h', url: 'https://x', feeCharged: '1' }
    s = runReducer(s, {
      type: 'step',
      step: { id: 'payMerchant', status: 'done', tx },
    })
    expect(s.phase).toBe('cancelled')
    expect(s.rows.payMerchant.status).toBe('done')
    expect(s.rows.payMerchant.step?.tx?.hash).toBe('h')
    s = runReducer(s, { type: 'step', step: { id: 'fund', status: 'done' } })
    expect(s.rows.fund.status).toBe('skipped')
  })

  it('records the hash of a failed transaction, also after Cancel', () => {
    let s: RunState = start()
    s = runReducer(s, {
      type: 'error',
      stepId: 'rule',
      code: 'TX_FAILED',
      message: 'x',
      hash: 'abc',
      spent: { feesStroops: '5', txs: 2 },
    })
    expect(s.error?.hash).toBe('abc')
    expect(s.spent?.txs).toBe(2)
    let c: RunState = start()
    c = runReducer(c, { type: 'cancel' })
    c = runReducer(c, {
      type: 'error',
      stepId: 'rule',
      code: 'TX_FAILED',
      message: 'x',
      hash: 'abc',
    })
    expect(c.phase).toBe('cancelled')
    expect(c.rows.rule.status).toBe('failed')
    expect(c.error?.hash).toBe('abc')
  })
})
