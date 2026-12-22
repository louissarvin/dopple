import { Address, Asset, Networks, StrKey, encodeMuxedAccountToAddress, scValToNative, xdr } from '@stellar/stellar-sdk';
import { muxAddress, parseAddress } from '@doppel/check';
import type { RpcEvent, RpcTransaction } from './rpc.ts';

/** `transfer` comes from the event stream, where the operation type is not known. */
export type TransferKind = 'payment' | 'path_payment' | 'create_account' | 'sac_transfer' | 'transfer';
export type MemoKind = 'id' | 'text' | 'hash' | 'return';

export interface DecodedMemo {
  type: MemoKind;
  /** id: decimal, text: UTF-8 without NUL, hash/return: lowercase hex. */
  value: string;
}

export interface DecodedTransfer {
  /** `${txHash}:${opIndex}:${sub}`; sub is the event index for SAC transfers, else 0. */
  id: string;
  kind: TransferKind;
  /** Base G or C. */
  from: string;
  fromMuxed: string | null;
  to: string;
  toMuxed: string | null;
  /** Delivered amount in asset units, 7 decimals. */
  amount: string;
  /** `native`, `CODE:ISSUER`, or the SAC asset name from the event. */
  asset: string;
  memo: DecodedMemo | null;
  opIndex: number;
}

export interface DecodedMerge {
  id: string;
  account: string;
  into: string;
  intoMuxed: string | null;
  amount: string | null;
  opIndex: number;
}

export interface DecodedTx {
  txHash: string;
  ledger: number;
  ts: Date;
  ok: boolean;
  feeBump: boolean;
  source: string;
  memo: DecodedMemo | null;
  /** Successful value transfers only. */
  transfers: DecodedTransfer[];
  merges: DecodedMerge[];
}

const STROOPS = 10_000_000n;

/** Format an integer count of stroops (or 7-decimal token units) as a decimal string. */
export function fromStroops(v: bigint): string {
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const s = `${abs / STROOPS}.${(abs % STROOPS).toString().padStart(7, '0')}`;
  return neg ? `-${s}` : s;
}

function assetId(raw: unknown): string {
  const a = Asset.fromOperation(raw as xdr.Asset);
  return a.isNative() ? 'native' : `${a.getCode()}:${a.getIssuer()}`;
}

const muxedToAddress = (m: unknown): string => encodeMuxedAccountToAddress(m as xdr.MuxedAccount);
const accountIdToAddress = (pk: unknown): string =>
  StrKey.encodeEd25519PublicKey(Buffer.from(bytesOf((pk as { ed25519: unknown }).ed25519)));

const utf8 = new TextDecoder('utf-8', { fatal: false });

/** js-xdr v5 wraps opaque data in classes exposing `.value` or `.bytes`; accept any of them. */
function bytesOf(v: unknown): Uint8Array {
  if (v instanceof Uint8Array) return v;
  const o = v as { value?: unknown; bytes?: unknown };
  if (o?.value instanceof Uint8Array) return o.value;
  if (o?.bytes instanceof Uint8Array) return o.bytes;
  throw new TypeError('expected opaque bytes');
}

const toHex = (v: unknown): string => Buffer.from(bytesOf(v)).toString('hex');

/** Postgres text rejects NUL, and memo text is arbitrary bytes. */
function cleanText(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\u0000/g, '');
}

interface RawMemo {
  type: string;
  text?: unknown;
  id?: bigint;
  hash?: unknown;
  retHash?: unknown;
}

export function decodeMemo(memo: RawMemo): DecodedMemo | null {
  switch (memo.type) {
    case 'memoId':
      return { type: 'id', value: String(memo.id) };
    case 'memoText': {
      const text = cleanText(typeof memo.text === 'string' ? memo.text : utf8.decode(bytesOf(memo.text)));
      return text ? { type: 'text', value: text } : null;
    }
    case 'memoHash':
      return { type: 'hash', value: toHex(memo.hash) };
    case 'memoReturn':
      return { type: 'return', value: toHex(memo.retHash) };
    default:
      return null;
  }
}

/** Split an M address into base G and keep the M; G and C pass through. */
function account(addr: string): { base: string; muxed: string | null } {
  if (addr.length === 69) {
    const p = parseAddress(addr);
    if (p) return { base: p.base, muxed: p.address };
  }
  return { base: addr, muxed: null };
}

// The arm name of an op result union, e.g. `paymentResult`, holding the per-op result.
type OpInner = Record<string, { type: string; success?: unknown; [k: string]: unknown } | string>;

function opResultArm(result: unknown, index: number): { type: string; [k: string]: unknown } | null {
  const results = (result as { results?: { type: string; tr?: OpInner }[] }).results;
  const r = results?.[index];
  if (!r || r.type !== 'opInner' || !r.tr) return null;
  const key = Object.keys(r.tr).find((k) => k !== 'type');
  const arm = key ? r.tr[key] : undefined;
  return arm && typeof arm === 'object' ? arm : null;
}

interface SacTransfer {
  from: string;
  to: string;
  toMuxed: string | null;
  amount: bigint;
  asset: string;
  memo: DecodedMemo | null;
}

const sacIds = new Map<string, string | null>();

/**
 * The SAC contract id for a SEP-11 asset string ("native" or "CODE:ISSUER"), or null if malformed.
 * Any contract can emit a look-alike ["transfer", from, to, "native"] event, so the emitter must be the
 * deterministic SAC of the asset it names, or fake edges and fake dust could be injected into the feed.
 */
export function sacContractId(asset: string, passphrase: string = Networks.PUBLIC): string | null {
  const key = `${passphrase}|${asset}`;
  if (sacIds.has(key)) return sacIds.get(key)!;
  let id: string | null = null;
  try {
    if (asset === 'native') id = Asset.native().contractId(passphrase);
    else {
      const [code, issuer, extra] = asset.split(':');
      if (code && issuer && extra === undefined) id = new Asset(code, issuer).contractId(passphrase);
    }
  } catch {
    id = null;
  }
  if (sacIds.size > 50_000) sacIds.clear();
  sacIds.set(key, id);
  return id;
}

/** Strkeys a transfer can involve as a payer or payee; pool (L) and claimable balance (B) sides are skipped. */
const isAccountOrContract = (a: string): boolean => a[0] === 'G' || a[0] === 'C';

// Topics repeat heavily (one name, few assets, spam pairs), and XDR plus strkey decoding dominate indexer CPU.
const TOPIC_CACHE_MAX = 50_000;
const topicVals = new Map<string, xdr.ScVal>();
const addressStrings = new WeakMap<xdr.ScVal, string>();
const nativeVals = new WeakMap<xdr.ScVal, unknown>();

/** Decoded topic ScVal, shared between events; callers must treat it as read-only. */
function topicScVal(b64: string): xdr.ScVal {
  let v = topicVals.get(b64);
  if (!v) {
    v = xdr.ScVal.fromXDR(b64, 'base64');
    if (topicVals.size >= TOPIC_CACHE_MAX) topicVals.clear();
    topicVals.set(b64, v);
  }
  return v;
}

function addressString(v: xdr.ScVal): string {
  let a = addressStrings.get(v);
  if (a === undefined) {
    a = Address.fromScVal(v).toString();
    addressStrings.set(v, a);
  }
  return a;
}

function nativeTopic(v: xdr.ScVal): unknown {
  if (nativeVals.has(v)) return nativeVals.get(v);
  const n = scValToNative(v) as unknown;
  nativeVals.set(v, n);
  return n;
}

/**
 * SAC `transfer`: topics [Symbol transfer, Address from, Address to, String asset]; data is an i128, or
 * a map {amount, to_muxed_id} (CAP-67). to_muxed_id is a string for MEMO_TEXT, bytes for MEMO_HASH/RETURN
 * (indistinguishable, reported as hash), and a u64 for either MEMO_ID or a muxed destination. Those two
 * look identical for a G recipient, so `u64ToG` says which to assume. Custom SEP-41 tokens have three
 * topics and unknown decimals, so they are skipped.
 */
export function decodeTransferScVals(
  contractId: string,
  topics: xdr.ScVal[],
  data: xdr.ScVal,
  u64ToG: 'memo' | 'muxed',
  passphrase: string = Networks.PUBLIC
): SacTransfer | null {
  if (topics.length !== 4) return null;
  const [name, fromV, toV, assetV] = topics as [xdr.ScVal, xdr.ScVal, xdr.ScVal, xdr.ScVal];
  if (nativeTopic(name) !== 'transfer') return null;
  const asset = nativeTopic(assetV);
  if (typeof asset !== 'string' || sacContractId(asset, passphrase) !== contractId) return null;

  const from = addressString(fromV);
  const to = addressString(toV);
  if (!isAccountOrContract(from) || !isAccountOrContract(to)) return null;
  const value = scValToNative(data) as unknown;
  let amount: bigint;
  let toMuxed: string | null = null;
  let memo: DecodedMemo | null = null;
  if (typeof value === 'bigint') {
    amount = value;
  } else if (value && typeof value === 'object' && 'amount' in value) {
    const d = value as { amount: unknown; to_muxed_id?: unknown };
    if (typeof d.amount !== 'bigint') return null;
    amount = d.amount;
    const mid = d.to_muxed_id;
    if (typeof mid === 'bigint' || typeof mid === 'number') {
      if (to[0] === 'G' && u64ToG === 'memo') memo = { type: 'id', value: BigInt(mid).toString() };
      else toMuxed = muxAddress(to, BigInt(mid));
    } else if (typeof mid === 'string') {
      const text = cleanText(mid);
      memo = text ? { type: 'text', value: text } : null;
    } else if (mid instanceof Uint8Array) {
      memo = { type: 'hash', value: toHex(mid) };
    }
  } else {
    return null;
  }
  return { from, to, toMuxed, amount, asset, memo };
}

/** Transfer from a raw ContractEvent XDR of a Soroban call, where a u64 to_muxed_id is a real muxed id. */
export function decodeSacTransfer(eventXdr: string, passphrase: string = Networks.PUBLIC): SacTransfer | null {
  const ev = xdr.ContractEvent.fromXDR(eventXdr, 'base64') as unknown as {
    contractId?: unknown;
    body: { v0?: { topics: xdr.ScVal[]; data: xdr.ScVal } };
  };
  if (!ev.contractId || !ev.body.v0) return null;
  const contractId = StrKey.encodeContract(Buffer.from(bytesOf(ev.contractId)));
  return decodeTransferScVals(contractId, ev.body.v0.topics, ev.body.v0.data, 'muxed', passphrase);
}

export interface EventTransfer extends DecodedTransfer {
  ledger: number;
  ts: Date;
  txHash: string;
}

/**
 * One getEvents item as a transfer, or null when it is not an authentic SAC transfer between accounts
 * or contracts. The id matches the transaction path (`txHash:op:eventIndex`). A u64 to_muxed_id for a G
 * recipient is read as MEMO_ID: memo-id deposits vastly outnumber muxed M payments, and SEP-29 treats
 * them as the same routing information.
 */
export function decodeTransferEvent(ev: RpcEvent, passphrase: string = Networks.PUBLIC): EventTransfer | null {
  if (ev.type !== 'contract') return null;
  const s = decodeTransferScVals(
    ev.contractId,
    ev.topic.map(topicScVal),
    xdr.ScVal.fromXDR(ev.value, 'base64'),
    'memo',
    passphrase
  );
  if (!s) return null;
  const eventIndex = Number(ev.id.split('-')[1] ?? 0);
  return {
    id: `${ev.txHash}:${ev.operationIndex}:${eventIndex}`,
    kind: 'transfer',
    from: s.from,
    fromMuxed: null, // CAP-67 events carry the base account of a muxed source
    to: s.to,
    toMuxed: s.toMuxed,
    amount: fromStroops(s.amount),
    asset: s.asset,
    memo: s.memo,
    opIndex: ev.operationIndex,
    ledger: ev.ledger,
    ts: new Date(ev.ledgerClosedAt),
    txHash: ev.txHash,
  };
}

// Raw XDR shapes used below (js-xdr v5: union arms are properties named after the arm).
interface RawOp {
  sourceAccount: unknown | null;
  body: {
    type: string;
    paymentOp?: { destination: unknown; asset: unknown; amount: bigint };
    pathPaymentStrictSendOp?: { destination: unknown; destAsset: unknown; destMin: bigint };
    pathPaymentStrictReceiveOp?: { destination: unknown; destAsset: unknown; destAmount: bigint };
    createAccountOp?: { destination: unknown; startingBalance: bigint };
    destination?: unknown; // accountMerge
  };
}
interface RawTx {
  sourceAccount: unknown;
  memo: RawMemo;
  operations: RawOp[];
}

const WANTED = new Set(['payment', 'pathPaymentStrictSend', 'pathPaymentStrictReceive', 'createAccount', 'accountMerge']);

function innerTx(env: unknown): { tx: RawTx; feeBump: boolean } {
  const e = env as {
    type: string;
    v0?: { tx: RawTx };
    v1?: { tx: RawTx };
    feeBump?: { tx: { innerTx: { v1: { tx: RawTx } } } };
  };
  if (e.type === 'envelopeTypeTxFeeBump') return { tx: e.feeBump!.tx.innerTx.v1.tx, feeBump: true };
  if (e.type === 'envelopeTypeTxV0') {
    // V0 envelopes carry a bare ed25519 key as the source.
    const v0 = e.v0!.tx as unknown as RawTx & { sourceAccountEd25519: unknown };
    return { tx: { ...v0, sourceAccount: xdr.MuxedAccount.keyTypeEd25519(v0.sourceAccountEd25519 as never) }, feeBump: false };
  }
  return { tx: e.v1!.tx, feeBump: false };
}

/**
 * Decode one RPC transaction into successful transfers and merges. Reads raw XDR instead of building
 * SDK Transaction objects: a mainnet page is mostly offers and spam, and the friendly layer costs ~4x more CPU.
 * Failed transactions decode to none.
 */
export function decodeTransaction(t: RpcTransaction): DecodedTx {
  const env = xdr.TransactionEnvelope.fromXDR(t.envelopeXdr, 'base64');
  const { tx, feeBump } = innerTx(env);
  const out: DecodedTx = {
    txHash: t.txHash,
    ledger: t.ledger,
    ts: new Date(t.createdAt * 1000),
    ok: false,
    feeBump,
    source: muxedToAddress(tx.sourceAccount),
    memo: decodeMemo(tx.memo),
    transfers: [],
    merges: [],
  };

  const relevant = tx.operations.some(
    (op, i) => WANTED.has(op.body.type) || (op.body.type === 'invokeHostFunction' && (t.events?.contractEventsXdr?.[i]?.length ?? 0) > 0)
  );
  if (t.status !== 'SUCCESS' || !relevant) {
    out.ok = t.status === 'SUCCESS';
    return out;
  }

  const res = xdr.TransactionResult.fromXDR(t.resultXdr, 'base64') as unknown as {
    result: { type: string; innerResultPair?: { result: { result: unknown } } };
  };
  const outer = res.result;
  const inner = (outer.type.startsWith('txFeeBump') ? outer.innerResultPair!.result.result : outer) as { type: string };
  out.ok = inner.type === 'txSuccess';
  if (!out.ok) return out;

  const memo = out.memo;
  tx.operations.forEach((op, i) => {
    const src = account(op.sourceAccount ? muxedToAddress(op.sourceAccount) : out.source);
    const id = `${t.txHash}:${i}:0`;
    const b = op.body;
    const base = { id, from: src.base, fromMuxed: src.muxed, memo, opIndex: i };
    switch (b.type) {
      case 'payment': {
        const p = b.paymentOp!;
        const dst = account(muxedToAddress(p.destination));
        out.transfers.push({ ...base, kind: 'payment', to: dst.base, toMuxed: dst.muxed, amount: fromStroops(p.amount), asset: assetId(p.asset) });
        break;
      }
      case 'pathPaymentStrictSend':
      case 'pathPaymentStrictReceive': {
        const p = (b.pathPaymentStrictSendOp ?? b.pathPaymentStrictReceiveOp)!;
        const dst = account(muxedToAddress(p.destination));
        // Delivered amount lives in the success arm; envelope destMin/destAmount are only bounds.
        const last = (opResultArm(inner, i)?.success as { last?: { amount: bigint } } | undefined)?.last;
        const bound = 'destAmount' in p ? p.destAmount : (p as { destMin: bigint }).destMin;
        const delivered = last && typeof last.amount === 'bigint' ? last.amount : bound;
        out.transfers.push({ ...base, kind: 'path_payment', to: dst.base, toMuxed: dst.muxed, amount: fromStroops(delivered), asset: assetId(p.destAsset) });
        break;
      }
      case 'createAccount': {
        const c = b.createAccountOp!;
        out.transfers.push({
          ...base,
          kind: 'create_account',
          to: accountIdToAddress(c.destination),
          toMuxed: null,
          amount: fromStroops(c.startingBalance),
          asset: 'native',
        });
        break;
      }
      case 'accountMerge': {
        const dst = account(muxedToAddress(b.destination));
        const bal = opResultArm(inner, i)?.sourceAccountBalance;
        out.merges.push({
          id,
          account: src.base,
          into: dst.base,
          intoMuxed: dst.muxed,
          amount: typeof bal === 'bigint' ? fromStroops(bal) : null,
          opIndex: i,
        });
        break;
      }
      case 'invokeHostFunction': {
        // Classic ops also emit transfer events since CAP-67; only Soroban calls are read from events.
        (t.events?.contractEventsXdr?.[i] ?? []).forEach((e, j) => {
          const sac = decodeSacTransfer(e);
          if (!sac) return;
          const from = account(sac.from);
          out.transfers.push({
            id: `${t.txHash}:${i}:${j}`,
            kind: 'sac_transfer',
            from: from.base,
            fromMuxed: from.muxed,
            to: account(sac.to).base,
            toMuxed: sac.toMuxed,
            amount: fromStroops(sac.amount),
            asset: sac.asset,
            memo: sac.memo ?? memo,
            opIndex: i,
          });
        });
        break;
      }
      default:
        break;
    }
  });
  return out;
}
