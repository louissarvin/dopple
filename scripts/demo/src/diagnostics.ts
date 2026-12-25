import { StrKey, scValToNative, xdr } from '@stellar/stellar-sdk';

export interface ContractError {
  /** C address of the contract that emitted the error event, or `host`. */
  contract: string;
  code: number;
  message: string;
}

type DiagInput = string | xdr.DiagnosticEvent;

function decode(d: DiagInput): xdr.DiagnosticEvent {
  return typeof d === 'string' ? xdr.DiagnosticEvent.fromXdr(d, 'base64') : d;
}

function symbol(v: xdr.ScVal | undefined): string | undefined {
  return v?.type === 'scvSymbol' ? v.sym.toString() : undefined;
}

/** `Error(Contract, #n)` entries from diagnostic `error` events, in emission order. */
export function contractErrors(events: readonly DiagInput[] | undefined): ContractError[] {
  const out: ContractError[] = [];
  for (const d of events ?? []) {
    const ev = decode(d).event;
    if (ev.body.type !== 'v0') continue;
    const { topics, data } = ev.body.v0;
    if (symbol(topics[0]) !== 'error') continue;
    const err = topics[1];
    if (err?.type !== 'scvError' || err.error.type !== 'sceContract') continue;
    out.push({
      contract: ev.contractId ? StrKey.encodeContract(Buffer.from(ev.contractId.value)) : 'host',
      code: err.error.contractCode,
      message: firstString(data) ?? '',
    });
  }
  return out;
}

function firstString(v: xdr.ScVal): string | undefined {
  if (v.type === 'scvString') return v.str.toString();
  if (v.type === 'scvVec') for (const x of v.vec ?? []) if (x.type === 'scvString') return x.str.toString();
  return undefined;
}

/** First contract error code raised by `contract` (the policy), if any. */
export function errorCodeFrom(events: readonly DiagInput[] | undefined, contract: string): number | undefined {
  return contractErrors(events).find((e) => e.contract === contract)?.code;
}

/** Host messages that mean the hand-built footprint missed a key, instead of a policy error. */
export function footprintMisses(events: readonly DiagInput[] | undefined): string[] {
  const out: string[] = [];
  for (const d of events ?? []) {
    const ev = decode(d).event;
    if (ev.body.type !== 'v0') continue;
    const msg = firstString(ev.body.v0.data);
    if (msg && /outside of (the )?footprint/.test(msg)) out.push(msg);
  }
  return out;
}

export type TxStatus = 'SUCCESS' | 'FAILED';

/** Status from a base64 `TransactionResult` (fee-bump aware). */
export function statusFromResult(resultXdr: string): { status: TxStatus; feeCharged: bigint } {
  const r = xdr.TransactionResult.fromXdr(resultXdr, 'base64');
  const t = r.result.type;
  const ok = t === 'txSuccess' || t === 'txFeeBumpInnerSuccess';
  return { status: ok ? 'SUCCESS' : 'FAILED', feeCharged: BigInt(r.feeCharged) };
}

/** Diagnostic events stored in a base64 `TransactionMeta` v4 (stellar.expert keeps these). */
export function diagnosticsFromMeta(metaXdr: string): xdr.DiagnosticEvent[] {
  const m = xdr.TransactionMeta.fromXdr(metaXdr, 'base64');
  return m.type === 'v4' ? [...m.v4.diagnosticEvents] : [];
}

export interface ContractEventT {
  contract: string;
  /** First topic, the event name for `#[contractevent]` structs. */
  name: string;
  topics: unknown[];
  data: unknown;
}

/** JSON-safe native value: bytes as hex, bigints as strings. */
export function jsonable(v: unknown): unknown {
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Uint8Array) return Buffer.from(v).toString('hex');
  if (Array.isArray(v)) return v.map(jsonable);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, jsonable(x)]));
  return v;
}

/** Contract events emitted by the tx's operations, from a base64 `TransactionMeta` v4. */
export function contractEventsFromMeta(metaXdr: string): ContractEventT[] {
  const m = xdr.TransactionMeta.fromXdr(metaXdr, 'base64');
  if (m.type !== 'v4') return [];
  return m.v4.operations.flatMap((op) =>
    op.events.flatMap((ev) => {
      if (ev.body.type !== 'v0' || !ev.contractId) return [];
      const { topics, data } = ev.body.v0;
      return [
        {
          contract: StrKey.encodeContract(Buffer.from(ev.contractId.value)),
          name: symbol(topics[0]) ?? '',
          topics: topics.map((t) => jsonable(scValToNative(t))),
          data: jsonable(scValToNative(data)),
        },
      ];
    }),
  );
}
