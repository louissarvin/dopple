import agentAllowlist from '../../../proofs/agent-allowlist.json'
import agentWallet from '../../../proofs/agent-wallet.json'
import x402Paid from '../../../proofs/x402-paid-api.json'
import { deployments, txUrl } from './deployments'
import {
  contractErrors,
  diagnosticsFromMeta,
  statusFromResult,
} from './agent/diagnostics'
import type { xdr } from '@stellar/stellar-sdk'

const FETCH_TIMEOUT_MS = 8_000
const EXPERT_API = 'https://api.stellar.expert/explorer/testnet'

type Fetch = typeof fetch

export interface Observed {
  status: 'SUCCESS' | 'FAILED'
  code: number | null
  source: 'rpc' | 'stellar.expert' | 'horizon'
}

export interface ProofRow {
  group: 'agent-wallet' | 'allowlist' | 'x402'
  hash: string
  label: string
  url: string
  expected: {
    status: 'SUCCESS' | 'FAILED'
    code: number | null
    contract: string | null
  }
  observed: Observed | null
  verdict: 'match' | 'status-only' | 'mismatch' | 'unchecked'
  note?: string
}

const getJson = async (
  f: Fetch,
  url: string,
  init?: RequestInit,
): Promise<unknown> => {
  const res = await f(url, {
    ...init,
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`)
  return res.json()
}

const str = (v: unknown): string | undefined =>
  typeof v === 'string' ? v : undefined
const rec = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {}

const codeFrom = (
  events: ReadonlyArray<string | xdr.DiagnosticEvent>,
  contract: string | null,
): number | null =>
  contract
    ? (contractErrors(events).find((e) => e.contract === contract)?.code ??
      null)
    : null

/** RPC first (7 day window), then stellar.expert (status and stored diagnostics), then Horizon (status only). */
export async function observeTx(
  hash: string,
  contract: string | null,
  f: Fetch = fetch,
): Promise<Observed> {
  try {
    const body = rec(
      await getJson(f, deployments.rpcUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'getTransaction',
          params: { hash },
        }),
      }),
    )
    const r = rec(body.result)
    const resultXdr = str(r.resultXdr)
    if (r.status !== 'NOT_FOUND' && resultXdr) {
      const events = Array.isArray(r.diagnosticEventsXdr)
        ? r.diagnosticEventsXdr.filter(
            (e): e is string => typeof e === 'string',
          )
        : []
      const meta = str(r.resultMetaXdr)
      const diag = events.length || !meta ? events : diagnosticsFromMeta(meta)
      const status = statusFromResult(resultXdr).status
      const code = codeFrom(diag, contract)
      // A FAILED tx with no contract error from the named contract may just be missing its events; ask the next tier.
      if (!(status === 'FAILED' && contract && code === null)) {
        return { status, code, source: 'rpc' }
      }
    }
  } catch {
    // Fall through to the next tier.
  }
  try {
    const body = rec(await getJson(f, `${EXPERT_API}/tx/${hash}`))
    const result = str(body.result)
    if (result) {
      const meta = str(body.meta)
      const code =
        meta && contract
          ? (contractErrors(diagnosticsFromMeta(meta)).find(
              (e) => e.contract === contract,
            )?.code ?? null)
          : null
      const status = statusFromResult(result).status
      if (!(status === 'FAILED' && contract && code === null)) {
        return { status, code, source: 'stellar.expert' }
      }
    }
  } catch {
    // Fall through to Horizon.
  }
  const hz = rec(
    await getJson(f, `${deployments.horizonUrl}/transactions/${hash}`),
  )
  return {
    status: hz.successful === true ? 'SUCCESS' : 'FAILED',
    code: null,
    source: 'horizon',
  }
}

export interface X402Observed {
  ok: boolean
  detail: string
}

const toStroops = (amount: string): string => {
  const [whole = '0', frac = ''] = amount.split('.')
  return (
    BigInt(whole) * 10_000_000n +
    BigInt(frac.padEnd(7, '0').slice(0, 7))
  ).toString()
}

/** Horizon check from scripts/demo x402-paid: one native transfer from the payer to payTo, fee paid by the facilitator. */
export async function observeX402(f: Fetch = fetch): Promise<X402Observed> {
  const { settlement: s, requirement: r, payer } = x402Paid
  const base = deployments.horizonUrl
  const tx = rec(await getJson(f, `${base}/transactions/${s.hash}`))
  const ops = rec(await getJson(f, `${base}/transactions/${s.hash}/operations`))
  const records = rec(ops._embedded).records
  const only =
    Array.isArray(records) && records.length === 1 ? rec(records[0]) : null
  const changes =
    only && Array.isArray(only.asset_balance_changes)
      ? only.asset_balance_changes.map(rec).filter((c) => c.type === 'transfer')
      : []
  const c = changes.length === 1 ? changes[0] : undefined
  const feeSource = str(tx.fee_account) ?? str(tx.source_account)
  const problems: Array<string> = []
  if (!only || only.type !== 'invoke_host_function' || !c)
    problems.push('not a single transfer')
  if (tx.successful !== true) problems.push('not successful')
  if (c) {
    if (c.from !== payer) problems.push('wrong payer')
    if (c.to !== r.payTo) problems.push('wrong recipient')
    if (c.asset_type !== 'native') problems.push('not XLM')
    if (toStroops(String(c.amount)) !== r.amount) problems.push('wrong amount')
  }
  if (feeSource === payer || !feeSource) problems.push('payer paid the fee')
  return { ok: problems.length === 0, detail: problems.join(', ') }
}

interface RecordedTx {
  hash: string
  label: string
  expected: {
    status: 'SUCCESS' | 'FAILED'
    error: { contract: string; code: number } | null
  }
}

const fromRecord = (group: ProofRow['group'], t: RecordedTx): ProofRow => ({
  group,
  hash: t.hash,
  label: t.label,
  url: txUrl(t.hash),
  expected: {
    status: t.expected.status,
    code: t.expected.error?.code ?? null,
    contract: t.expected.error?.contract ?? null,
  },
  observed: null,
  verdict: 'unchecked',
})

const setup = (hash: string, label: string): ProofRow => ({
  group: 'allowlist',
  hash,
  label,
  url: txUrl(hash),
  expected: { status: 'SUCCESS', code: null, contract: null },
  observed: null,
  verdict: 'unchecked',
})

/** The 13 recorded transactions, in the same order the verify scripts read them. */
export function proofRows(): Array<ProofRow> {
  const wallet = agentWallet.proofs
    .flatMap((p) => p.txs as Array<RecordedTx>)
    .map((t) => fromRecord('agent-wallet', t))
  const al = agentAllowlist.contracts.allowlist
  const allowlist = [
    setup(al.uploadTx, 'Upload the doppel-allowlist wasm'),
    setup(al.deployTx, 'Deploy the doppel-allowlist contract'),
    ...agentAllowlist.proofs
      .flatMap((p) => p.txs as Array<RecordedTx>)
      .map((t) => fromRecord('allowlist', t)),
  ]
  const x: ProofRow = {
    group: 'x402',
    hash: x402Paid.settlement.hash,
    label: 'x402 paid check: the facilitator settles 0.01 XLM to Doppel',
    url: txUrl(x402Paid.settlement.hash),
    expected: { status: 'SUCCESS', code: null, contract: null },
    observed: null,
    verdict: 'unchecked',
  }
  return [...wallet, ...allowlist, x]
}

export function judge(row: ProofRow, o: Observed): ProofRow['verdict'] {
  if (o.status !== row.expected.status) return 'mismatch'
  if (o.source === 'horizon')
    return row.expected.code === null ? 'match' : 'status-only'
  return o.code === row.expected.code ? 'match' : 'mismatch'
}

async function check(row: ProofRow, f: Fetch): Promise<ProofRow> {
  try {
    if (row.group === 'x402') {
      const x = await observeX402(f)
      const observed: Observed = {
        status: x.ok ? 'SUCCESS' : 'FAILED',
        code: null,
        source: 'horizon',
      }
      return {
        ...row,
        observed,
        verdict: x.ok ? 'match' : 'mismatch',
        note: x.ok
          ? 'Horizon: one native transfer from the payer to Doppel, fee paid by the facilitator'
          : x.detail,
      }
    }
    const observed = await observeTx(row.hash, row.expected.contract, f)
    return { ...row, observed, verdict: judge(row, observed) }
  } catch {
    return row
  }
}

export async function recheckAgentProofs(
  f: Fetch = fetch,
): Promise<{ checkedAt: string; rows: Array<ProofRow> }> {
  const rows = await Promise.all(proofRows().map((r) => check(r, f)))
  return { checkedAt: new Date().toISOString(), rows }
}
