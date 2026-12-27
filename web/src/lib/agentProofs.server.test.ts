import { describe, expect, it } from 'vitest'
import agentAllowlist from '../../../proofs/agent-allowlist.json'
import agentWallet from '../../../proofs/agent-wallet.json'
import {
  judge,
  observeTx,
  proofRows,
  recheckAgentProofs,
} from './agentProofs.server'
import f051d1b4c from './agent/__fixtures__/tx-051d1b4c.json'
import f498ff251 from './agent/__fixtures__/tx-498ff251.json'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status })
const POLICY = agentWallet.contracts.doppelPolicy.id
const ALLOWLIST = agentAllowlist.contracts.allowlist.id

// RPC has already pruned the tx; stellar.expert serves the stored fixture.
const expertFetch = (fx: {
  hash: string
  result: string
  meta: string
}): typeof fetch =>
  ((url: string | URL | Request) => {
    const u = String(url)
    if (u.includes('soroban-testnet'))
      return Promise.resolve(json({ result: { status: 'NOT_FOUND' } }))
    if (u.includes('api.stellar.expert'))
      return Promise.resolve(json({ result: fx.result, meta: fx.meta }))
    return Promise.reject(new Error(`unexpected ${u}`))
  }) as typeof fetch

describe('observeTx tiers', () => {
  it('reads the error code from stellar.expert when the RPC no longer has the tx', async () => {
    const o = await observeTx(f051d1b4c.hash, POLICY, expertFetch(f051d1b4c))
    expect(o).toEqual({
      status: 'FAILED',
      code: 3903,
      source: 'stellar.expert',
    })
  })

  it('falls back to Horizon for status only', async () => {
    const f = ((url: string | URL | Request) =>
      Promise.resolve(
        String(url).includes('horizon')
          ? json({ successful: false })
          : json({}, 404),
      )) as typeof fetch
    const o = await observeTx(f498ff251.hash, ALLOWLIST, f)
    expect(o).toEqual({ status: 'FAILED', code: null, source: 'horizon' })
  })
})

describe('verdicts', () => {
  const row = proofRows().find((r) => r.hash === f051d1b4c.hash)!
  it('matches on status and code', () => {
    expect(judge(row, { status: 'FAILED', code: 3903, source: 'rpc' })).toBe(
      'match',
    )
  })
  it('flags a different code or status', () => {
    expect(judge(row, { status: 'FAILED', code: 3930, source: 'rpc' })).toBe(
      'mismatch',
    )
    expect(judge(row, { status: 'SUCCESS', code: null, source: 'rpc' })).toBe(
      'mismatch',
    )
  })
  it('never calls a Horizon result a full match for a refusal', () => {
    expect(
      judge(row, { status: 'FAILED', code: null, source: 'horizon' }),
    ).toBe('status-only')
  })
})

describe('recorded rows', () => {
  it('lists the 13 transactions of the three proof files', () => {
    const rows = proofRows()
    expect(rows).toHaveLength(13)
    expect(rows.filter((r) => r.group === 'agent-wallet')).toHaveLength(5)
    expect(rows.filter((r) => r.group === 'allowlist')).toHaveLength(7)
    expect(rows.filter((r) => r.group === 'x402')).toHaveLength(1)
    expect(new Set(rows.map((r) => r.hash)).size).toBe(13)
  })

  it('leaves rows unchecked when nothing answers', async () => {
    const down = (() =>
      Promise.reject(new Error('offline'))) as unknown as typeof fetch
    const { rows } = await recheckAgentProofs(down)
    expect(rows.every((r) => r.verdict === 'unchecked')).toBe(true)
  })
})
