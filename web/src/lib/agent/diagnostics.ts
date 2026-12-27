// The npm package, not the Node builtin: Vite externalizes `node:buffer` in the browser.
// eslint-disable-next-line node/prefer-node-protocol
import { Buffer } from 'buffer'
import { StrKey, xdr } from '@stellar/stellar-sdk'

export interface ContractError {
  contract: string
  code: number
  message: string
}

type DiagInput = string | xdr.DiagnosticEvent

const decode = (d: DiagInput): xdr.DiagnosticEvent =>
  typeof d === 'string' ? xdr.DiagnosticEvent.fromXdr(d, 'base64') : d

const symbol = (v: xdr.ScVal | undefined): string | undefined =>
  v?.type === 'scvSymbol' ? v.sym.toString() : undefined

function firstString(v: xdr.ScVal): string | undefined {
  if (v.type === 'scvString') return v.str.toString()
  if (v.type === 'scvVec')
    for (const x of v.vec ?? [])
      if (x.type === 'scvString') return x.str.toString()
  return undefined
}

/** `Error(Contract, #n)` entries from diagnostic `error` events, in emission order. */
export function contractErrors(
  events: ReadonlyArray<DiagInput> | undefined,
): Array<ContractError> {
  const out: Array<ContractError> = []
  for (const d of events ?? []) {
    const ev = decode(d).event
    const { topics, data } = ev.body.v0
    if (symbol(topics[0]) !== 'error') continue
    const err = topics.at(1)
    if (err?.type !== 'scvError' || err.error.type !== 'sceContract') continue
    out.push({
      contract: ev.contractId
        ? StrKey.encodeContract(Buffer.from(ev.contractId.value))
        : 'host',
      code: err.error.contractCode,
      message: firstString(data) ?? '',
    })
  }
  return out
}

export type TxStatus = 'SUCCESS' | 'FAILED'

export function statusFromResult(resultXdr: string): {
  status: TxStatus
  feeCharged: bigint
} {
  const r = xdr.TransactionResult.fromXdr(resultXdr, 'base64')
  const t = r.result.type
  const ok = t === 'txSuccess' || t === 'txFeeBumpInnerSuccess'
  return { status: ok ? 'SUCCESS' : 'FAILED', feeCharged: BigInt(r.feeCharged) }
}

export function diagnosticsFromMeta(
  metaXdr: string,
): Array<xdr.DiagnosticEvent> {
  const m = xdr.TransactionMeta.fromXdr(metaXdr, 'base64')
  return m.type === 'v4' ? [...m.v4.diagnosticEvents] : []
}

export function returnValueFromMeta(metaXdr: string): xdr.ScVal | undefined {
  const m = xdr.TransactionMeta.fromXdr(metaXdr, 'base64')
  return m.type === 'v4'
    ? (m.v4.sorobanMeta?.returnValue ?? undefined)
    : undefined
}
