/// <reference types="node" />
// Live gate for the /agents runner: the exact browser module, run under Bun against testnet.
// Spends friendbot testnet XLM only. Run with `bun run test:agents`.
import { describe, expect, test } from 'bun:test'
import { scValToNative, xdr } from '@stellar/stellar-sdk'
import { createChain } from '../src/lib/agent/chain.client'
import {
  AGENT_NET,
  CONTRACTS,
  LISTED_POISONER,
  READ_SOURCE,
} from '../src/lib/agent/constants'
import { addr, enforcementOrder } from '../src/lib/agent/encode'
import { runAgentDemo } from '../src/lib/agent/runner.client'
import { PLAN, STEPS } from '../src/lib/agent/steps'
import type { RunEvent, StepUpdate } from '../src/lib/agent/runner.client'

const ctl = new AbortController()
const chain = createChain({
  ...AGENT_NET,
  readSource: READ_SOURCE,
  signal: ctl.signal,
})

describe('agent runner on testnet', () => {
  test('runs the five cases on one rule', async () => {
    const events: Array<RunEvent> = []
    const t0 = Date.now()
    await runAgentDemo({
      signal: ctl.signal,
      onEvent: (e) => {
        events.push(e)
        if (e.type === 'step') {
          const s = e.step
          const code = s.refusal ? ` refused #${s.refusal.code}` : ''
          console.log(
            `[agents] +${Math.round((Date.now() - t0) / 1000)}s ${s.id} ${s.status}${code} ${s.tx?.hash ?? ''} fee=${s.tx?.feeCharged ?? ''}`,
          )
        } else if (e.type === 'error')
          console.log(`[agents] ERROR ${e.stepId} ${e.code}: ${e.message}`)
      },
    })
    const seconds = Math.round((Date.now() - t0) / 1000)

    const err = events.find((e) => e.type === 'error')
    expect(err === undefined).toBe(true)

    const last = new Map<string, StepUpdate>()
    for (const e of events)
      if (e.type === 'step' && e.step.status !== 'running')
        last.set(e.step.id, e.step)
    for (const def of STEPS) {
      const got = last.get(def.id)
      expect(got !== undefined).toBe(true)
      if (def.expect.kind === 'refuse') {
        expect(got?.status).toBe('refused')
        expect(got?.refusal?.code).toBe(def.expect.code)
        expect(got?.refusal?.contract).toBe(def.expect.contract)
      } else expect(got?.status).toBe('done')
    }

    const fees = [...last.values()].flatMap((s) =>
      s.tx ? [BigInt(s.tx.feeCharged)] : [],
    )
    const total = fees.reduce((a, b) => a + b, 0n)
    const max = fees.reduce((a, b) => (a > b ? a : b), 0n)
    console.log(`[agents] fees per tx (stroops): ${fees.join(', ')}`)
    console.log(
      `[agents] total fees ${total} stroops, max single ${max} stroops, ${seconds}s, ${fees.length} txs`,
    )

    const walletEv = events.find((e) => e.type === 'wallet')
    if (walletEv?.type !== 'wallet') throw new Error('no wallet event')
    const { wallet, ruleId } = walletEv
    const roles = events.find((e) => e.type === 'roles')
    if (roles?.type !== 'roles') throw new Error('no roles event')

    // Independent read-back from chain state.
    const rule = scValToNative(
      await chain.readCall(wallet, 'get_context_rule', [
        xdr.ScVal.scvU32(ruleId),
      ]),
    ) as { policies: Array<string> }
    const expectedOrder = enforcementOrder([
      CONTRACTS.allowlist.id,
      CONTRACTS.threshold.id,
      CONTRACTS.policy.id,
      CONTRACTS.spendingLimit.id,
    ])
    expect(rule.policies.join()).toBe(expectedOrder.join())
    expect(expectedOrder[0]).toBe(CONTRACTS.allowlist.id)

    const list = scValToNative(
      await chain.readCall(CONTRACTS.allowlist.id, 'recipients', [
        addr(wallet),
        xdr.ScVal.scvU32(ruleId),
      ]),
    ) as Array<string>
    expect(list.includes(roles.roles.newcomer)).toBe(true)
    expect(list.includes(roles.roles.merchant)).toBe(true)
    expect(list.includes(LISTED_POISONER)).toBe(true)
    expect(list.includes(roles.roles.stranger)).toBe(false)

    const data = scValToNative(
      await chain.readCall(
        CONTRACTS.spendingLimit.id,
        'get_spending_limit_data',
        [xdr.ScVal.scvU32(ruleId), addr(wallet)],
      ),
    ) as { cached_total_spent: bigint | number | string }
    console.log(
      `[agents] spending limit data ${JSON.stringify(data, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))}`,
    )
    expect(String(data.cached_total_spent)).toBe(
      (PLAN.pay.merchant + PLAN.pay.newcomer).toString(),
    )
  }, 300_000)
})
