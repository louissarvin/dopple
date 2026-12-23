/// <reference types="node" />
// Real backend and testnet helpers shared by the setup and specs. No mocks.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  Account,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk'

export const API = process.env.DOPPEL_API_URL ?? 'http://127.0.0.1:3702'
export const RPC_URL = 'https://soroban-testnet.stellar.org'

const root = fileURLToPath(new URL('../../', import.meta.url))
export const testnet = JSON.parse(
  readFileSync(`${root}deployments/testnet.json`, 'utf8'),
) as {
  contracts: { registry: { id: string }; policy: { id: string } }
  roles: { admin: string; attestor: string }
  stellarRegistry: { contracts: Record<string, { id: string; tx: string }> }
}
export const readRepoJson = <T>(rel: string): T =>
  JSON.parse(readFileSync(`${root}${rel}`, 'utf8')) as T
export const REGISTRY = testnet.contracts.registry.id
export const POLICY = testnet.contracts.policy.id

export async function api<T>(
  path: string,
  init?: RequestInit,
  timeoutMs = 60_000,
): Promise<T> {
  const res = await fetch(API + path, {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
  })
  const body = (await res.json()) as { success: boolean; data: T }
  if (!body.success) throw new Error(`${path}: ${res.status}`)
  return body.data
}

export interface CheckOut {
  verdict: 'GO' | 'WARN' | 'BLOCK'
  reasons: Array<{ code: string }>
  evidence: Array<{ txHash: string; realTxHash: string }>
}
export const check = (sender: string, destination: string, timeoutMs = 15_000) =>
  api<CheckOut>(
    '/v1/check',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sender, destination }),
    },
    timeoutMs,
  )

/** Read-only contract call simulated on testnet RPC, decoded to native. */
export async function view(contractId: string, method: string, args: Array<xdr.ScVal> = []): Promise<unknown> {
  const server = new rpc.Server(RPC_URL)
  const source = new Account(Keypair.random().publicKey(), '0')
  const tx = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(30)
    .build()
  // The public testnet RPC sheds load with "preflight queue full"; back off and retry.
  for (let attempt = 0; ; attempt++) {
    try {
      const sim = await server.simulateTransaction(tx)
      if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) throw new Error(`${method} simulation failed`)
      return scValToNative(sim.result.retval)
    } catch (err) {
      if (attempt >= 4 || !/queue full|retry later/i.test(JSON.stringify(err) + String(err))) throw err
      await new Promise((r) => setTimeout(r, 1_000 * 2 ** attempt))
    }
  }
}
export const addr = (a: string) => nativeToScVal(a, { type: 'address' })

/** The registry `reported` events emitted by one transaction, straight from RPC. */
export async function reportedEventsOf(hash: string): Promise<{ ledger: number; status: string; count: number }> {
  const server = new rpc.Server(RPC_URL)
  const tx = await server.getTransaction(hash)
  if (tx.status === rpc.Api.GetTransactionStatus.NOT_FOUND) throw new Error(`${hash} not found on RPC`)
  const res = await server.getEvents({
    startLedger: tx.ledger,
    filters: [{ type: 'contract', contractIds: [REGISTRY], topics: [[xdr.ScVal.scvSymbol('reported').toXDR('base64'), '*']] }],
    limit: 1000,
  })
  const count = res.events.filter((e) => e.txHash === hash && e.ledger === tx.ledger).length
  return { ledger: tx.ledger, status: tx.status, count }
}

/** Independent `is_listed` simulation on the testnet registry (no web code involved). */
export async function isListed(address: string): Promise<boolean> {
  const server = new rpc.Server(RPC_URL)
  const source = new Account(Keypair.random().publicKey(), '0')
  const tx = new TransactionBuilder(source, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      new Contract(REGISTRY).call(
        'is_listed',
        nativeToScVal(address, { type: 'address' }),
      ),
    )
    .setTimeout(30)
    .build()
  const sim = await server.simulateTransaction(tx)
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result)
    throw new Error(`is_listed simulation failed for ${address}`)
  return scValToNative(sim.result.retval) === true
}

export interface Fixtures {
  block: {
    sender: string
    poisoner: string
    imitates: string
    realTx: string
    dustTx: string
  }
  go: { sender: string; destination: string }
  warn: { sender: string; destination: string } | null
  campaignId: string
  poisonerDetail: string
  discoveredAt: string
}

export const FIXTURES = fileURLToPath(
  new URL('./.cache/fixtures.json', import.meta.url),
)
export const loadFixtures = (): Fixtures =>
  JSON.parse(readFileSync(FIXTURES, 'utf8')) as Fixtures

/** A sender plus a detected, not yet listed poisoner that the backend answers WARN for right now. */
export async function findWarnPair(sender: string, max = 5): Promise<{ sender: string; destination: string } | null> {
  const events = await api<{ items: Array<{ poisoner: string }> }>('/v1/events?limit=60')
  const tried = new Set<string>()
  for (const { poisoner } of events.items) {
    if (tried.size >= max * 3) break
    if (tried.has(poisoner)) continue
    tried.add(poisoner)
    const c = await check(sender, poisoner).catch(() => null)
    if (c?.verdict === 'WARN' && c.reasons.some((r) => r.code === 'DETECTED_UNCONFIRMED'))
      return { sender, destination: poisoner }
  }
  return null
}
