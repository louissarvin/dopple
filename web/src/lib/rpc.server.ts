import {
  Account,
  Address,
  Contract,
  Keypair,
  Networks,
  TransactionBuilder,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk'
import { z } from 'zod'
import { deployments } from './deployments'
import type { LedgerClock } from './ledger'

const TIMEOUT_MS = 8000

async function rpc<TSchema extends z.ZodType>(
  method: string,
  params: unknown,
  schema: TSchema,
): Promise<z.infer<TSchema>> {
  const res = await fetch(deployments.rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!res.ok) throw new Error(`rpc ${method} answered ${res.status}`)
  const body = z
    .object({
      result: schema.optional(),
      error: z.object({ message: z.string() }).optional(),
    })
    .parse(await res.json())
  if (body.error || body.result === undefined)
    throw new Error(
      `rpc ${method} failed: ${body.error?.message ?? 'no result'}`,
    )
  return body.result
}

const healthSchema = z.object({
  latestLedger: z.number(),
  latestLedgerCloseTime: z.string(),
  oldestLedger: z.number(),
})

export async function getClock(): Promise<
  LedgerClock & { oldestLedger: number }
> {
  const h = await rpc('getHealth', undefined, healthSchema)
  return {
    ledger: h.latestLedger,
    closeTime: Number(h.latestLedgerCloseTime),
    oldestLedger: h.oldestLedger,
  }
}

const simSchema = z.object({
  error: z.string().optional(),
  results: z.array(z.object({ xdr: z.string() })).optional(),
})

/** Read-only contract call through simulateTransaction; the source key is a throwaway. */
export async function view(
  contractId: string,
  method: string,
  args: Array<xdr.ScVal> = [],
): Promise<unknown> {
  const tx = new TransactionBuilder(
    new Account(Keypair.random().publicKey(), '0'),
    { fee: '100', networkPassphrase: Networks.TESTNET },
  )
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(0)
    .build()
  const sim = await rpc(
    'simulateTransaction',
    { transaction: tx.toXDR() },
    simSchema,
  )
  if (sim.error) throw new Error(`${method} simulation failed`)
  const ret = sim.results?.[0]?.xdr
  if (!ret) throw new Error(`${method} returned no value`)
  return scValToNative(xdr.ScVal.fromXDR(ret, 'base64'))
}

export const addressArg = (a: string): xdr.ScVal => new Address(a).toScVal()

const eventsSchema = z.object({
  events: z.array(
    z.object({
      ledger: z.number(),
      ledgerClosedAt: z.string(),
      txHash: z.string(),
      topic: z.array(z.string()),
      value: z.string().optional(),
    }),
  ),
  cursor: z.string(),
  latestLedger: z.number(),
})
export type RpcEvent = z.infer<typeof eventsSchema>['events'][number]

const MAX_PAGES = 12

/** Pages through getEvents from `startLedger` to the tip. A call scans a bounded range, so empty pages still advance the cursor. */
export async function collectEvents(
  contractId: string,
  startLedger: number,
  topic0?: string,
): Promise<Array<RpcEvent>> {
  const filter = {
    type: 'contract',
    contractIds: [contractId],
    ...(topic0
      ? { topics: [[xdr.ScVal.scvSymbol(topic0).toXDR('base64'), '*']] }
      : {}),
  }
  const out: Array<RpcEvent> = []
  let cursor: string | undefined
  for (let page = 0; page < MAX_PAGES; page++) {
    const r = await rpc(
      'getEvents',
      {
        filters: [filter],
        pagination: { limit: 2000, ...(cursor ? { cursor } : {}) },
        ...(cursor ? {} : { startLedger }),
      },
      eventsSchema,
    )
    out.push(...r.events)
    cursor = r.cursor
    // TOID cursor: ledger sequence is the high 32 bits.
    if (Number(BigInt(cursor.split('-')[0] ?? '0') >> 32n) >= r.latestLedger)
      break
  }
  return out
}

export const decode = (b64: string): unknown =>
  scValToNative(xdr.ScVal.fromXDR(b64, 'base64'))
