import { Asset, StrKey, encodeMuxedAccountToAddress, extractBaseAddress, scValToNative, xdr } from '@stellar/stellar-sdk';
import { type ClaimT, fromStroops, parseToid, toStroops } from './claims.ts';
import { type LedgerView, resultHash } from './ledger.ts';

export interface OpTransfer {
  index: number;
  type: string;
  from: string;
  to: string;
  toMuxed: string | null;
  asset: string;
  amount: bigint | null;
  resultOk: boolean;
  resultCode: string;
}

export interface EventTransfer {
  contract: string;
  from: string;
  to: string;
  asset: string;
  amount: bigint;
  toMuxedId: string | null;
}

export type CheckName =
  | 'ledgerHeaderHash'
  | 'txSetHash'
  | 'resultSetHash'
  | 'txInLedger'
  | 'envelopeHash'
  | 'txSuccess'
  | 'operation'
  | 'opSuccess'
  | 'source'
  | 'destination'
  | 'asset'
  | 'amount'
  | 'events'
  | 'closeTime'
  | 'toid';

export interface Verification {
  verified: boolean;
  checks: Partial<Record<CheckName, boolean>>;
  failures: string[];
  /** 'confirmed' when a CAP-67 transfer event matched, 'absent' when the meta carries none. */
  amountSource: 'cap67-event' | 'operation' | null;
  observed: {
    applyOrder: number | null;
    feeBump: boolean | null;
    txSource: string | null;
    txResult: string | null;
    op: (Omit<OpTransfer, 'amount'> & { amount: string | null }) | null;
    event: (Omit<EventTransfer, 'amount'> & { amount: string }) | null;
    eventsInOp: number | null;
  };
}

const base = (m: xdr.MuxedAccount): string => extractBaseAddress(encodeMuxedAccountToAddress(m));
const muxed = (m: xdr.MuxedAccount): string | null => (m.type === 'keyTypeMuxedEd25519' ? encodeMuxedAccountToAddress(m) : null);
const accountId = (a: xdr.AccountId): string => StrKey.encodeEd25519PublicKey(Buffer.from(a.ed25519.value));

function assetName(a: xdr.Asset): string {
  const asset = Asset.fromOperation(a);
  return asset.isNative() ? 'native' : `${asset.getCode()}:${asset.getIssuer()}`;
}

function sacId(name: string, passphrase: string): string {
  if (name === 'native') return Asset.native().contractId(passphrase);
  const [code, issuer] = name.split(':');
  return new Asset(code!, issuer).contractId(passphrase);
}

/** Value-moving classic operations; anything else returns null. */
export function opTransfer(op: xdr.Operation, txSource: string, res: xdr.OperationResult | undefined, index: number): OpTransfer | null {
  const from = op.sourceAccount ? base(op.sourceAccount) : txSource;
  const tr = res?.type === 'opInner' ? res.tr : null;
  const code = tr ? `${tr.type}:${tr.value.type}` : (res?.type ?? 'missing');
  const b = op.body;
  switch (b.type) {
    case 'createAccount': {
      const ok = tr?.type === 'createAccount' && tr.createAccountResult.type === 'createAccountSuccess';
      return { index, type: b.type, from, to: accountId(b.createAccountOp.destination), toMuxed: null, asset: 'native', amount: b.createAccountOp.startingBalance, resultOk: ok, resultCode: code };
    }
    case 'payment': {
      const p = b.paymentOp;
      const ok = tr?.type === 'payment' && tr.paymentResult.type === 'paymentSuccess';
      return { index, type: b.type, from, to: base(p.destination), toMuxed: muxed(p.destination), asset: assetName(p.asset), amount: p.amount, resultOk: ok, resultCode: code };
    }
    case 'pathPaymentStrictSend': {
      const p = b.pathPaymentStrictSendOp;
      const r = tr?.type === 'pathPaymentStrictSend' ? tr.pathPaymentStrictSendResult : null;
      const ok = r?.type === 'pathPaymentStrictSendSuccess';
      return { index, type: b.type, from, to: base(p.destination), toMuxed: muxed(p.destination), asset: assetName(p.destAsset), amount: ok ? r.success.last.amount : null, resultOk: ok, resultCode: code };
    }
    case 'pathPaymentStrictReceive': {
      const p = b.pathPaymentStrictReceiveOp;
      const ok = tr?.type === 'pathPaymentStrictReceive' && tr.pathPaymentStrictReceiveResult.type === 'pathPaymentStrictReceiveSuccess';
      return { index, type: b.type, from, to: base(p.destination), toMuxed: muxed(p.destination), asset: assetName(p.destAsset), amount: p.destAmount, resultOk: ok, resultCode: code };
    }
    case 'accountMerge': {
      const r = tr?.type === 'accountMerge' ? tr.accountMergeResult : null;
      const ok = r?.type === 'accountMergeSuccess';
      return { index, type: b.type, from, to: base(b.destination), toMuxed: muxed(b.destination), asset: 'native', amount: ok ? r.sourceAccountBalance : null, resultOk: ok, resultCode: code };
    }
    default:
      return null;
  }
}

/** CAP-67 `transfer` events of one operation, keeping only those emitted by the asset's real SAC. */
export function transferEvents(events: xdr.ContractEvent[], passphrase: string, asset: string): { all: number; matched: EventTransfer[] } {
  const want = sacId(asset, passphrase);
  const matched: EventTransfer[] = [];
  for (const ev of events) {
    if (ev.body.type !== 'v0' || !ev.contractId) continue;
    const topics = ev.body.v0.topics.map((t) => scValToNative(t) as unknown);
    if (topics.length !== 4 || topics[0] !== 'transfer') continue;
    const contract = StrKey.encodeContract(Buffer.from(ev.contractId.value));
    // Any contract can emit a "transfer" topic; only the SAC's own events count.
    if (contract !== want) continue;
    const data = scValToNative(ev.body.v0.data) as unknown;
    let value: bigint;
    let toMuxedId: string | null = null;
    if (typeof data === 'bigint') value = data;
    else if (data && typeof data === 'object' && typeof (data as { amount?: unknown }).amount === 'bigint') {
      value = (data as { amount: bigint }).amount;
      const id = (data as { to_muxed_id?: unknown }).to_muxed_id;
      if (id !== undefined && id !== null) toMuxedId = id instanceof Uint8Array ? Buffer.from(id).toString('hex') : String(id);
    } else continue;
    matched.push({ contract, from: String(topics[1]), to: String(topics[2]), asset: String(topics[3]), amount: value, toMuxedId });
  }
  return { all: events.length, matched };
}

function txParts(env: xdr.TransactionEnvelope): { feeBump: boolean; source: string; ops: xdr.Operation[] } {
  switch (env.type) {
    case 'envelopeTypeTx':
      return { feeBump: false, source: base(env.v1.tx.sourceAccount), ops: env.v1.tx.operations };
    case 'envelopeTypeTxFeeBump': {
      const inner = env.feeBump.tx.innerTx.v1.tx;
      return { feeBump: true, source: base(inner.sourceAccount), ops: inner.operations };
    }
    case 'envelopeTypeTxV0':
      return { feeBump: false, source: StrKey.encodeEd25519PublicKey(Buffer.from(env.v0.tx.sourceAccountEd25519.value)), ops: env.v0.tx.operations };
  }
}

function txOutcome(r: xdr.TransactionResult): { ok: boolean; code: string; ops: xdr.OperationResult[] } {
  const res = r.result;
  if (res.type === 'txSuccess' || res.type === 'txFailed') return { ok: res.type === 'txSuccess', code: res.type, ops: res.results };
  if (res.type === 'txFeeBumpInnerSuccess' || res.type === 'txFeeBumpInnerFailed') {
    const inner = res.innerResultPair.result.result;
    const ops = inner.type === 'txSuccess' || inner.type === 'txFailed' ? inner.results : [];
    return { ok: res.type === 'txFeeBumpInnerSuccess' && inner.type === 'txSuccess', code: `${res.type}/${inner.type}`, ops };
  }
  return { ok: false, code: res.type, ops: [] };
}

const showOp = (o: OpTransfer) => ({ ...o, amount: o.amount === null ? null : fromStroops(o.amount) });

/** Checks one claimed loss against the raw ledger. Every check must pass. */
export function verifyClaim(view: LedgerView, claim: ClaimT, passphrase: string): Verification {
  const checks: Verification['checks'] = {
    ledgerHeaderHash: view.integrity.headerHash,
    txSetHash: view.integrity.txSetHash,
    resultSetHash: view.integrity.resultSetHash,
  };
  const failures: string[] = [];
  const v: Verification = {
    verified: false, checks, failures, amountSource: null,
    observed: { applyOrder: null, feeBump: null, txSource: null, txResult: null, op: null, event: null, eventsInOp: null },
  };
  const fail = (c: CheckName, msg: string) => {
    checks[c] = false;
    failures.push(msg);
  };
  for (const c of ['ledgerHeaderHash', 'txSetHash', 'resultSetHash'] as const) if (!checks[c]) failures.push(`${c} does not match the ledger header`);

  if (claim.at) {
    checks.closeTime = Math.abs(view.closeTime.getTime() - Date.parse(claim.at)) < 1000;
    if (!checks.closeTime) failures.push(`ledger closed ${view.closeTime.toISOString()}, claim says ${claim.at}`);
  }

  const idx = view.results.findIndex((r) => resultHash(r) === claim.tx);
  checks.txInLedger = idx >= 0;
  const env = view.envelopes.get(claim.tx);
  checks.envelopeHash = env !== undefined;
  if (idx < 0) failures.push(`no result for ${claim.tx} in ledger ${view.seq}`);
  if (!env) failures.push(`no envelope in ledger ${view.seq} hashes to ${claim.tx}`);
  if (idx < 0 || !env) return v;
  const meta = view.results[idx]!;
  v.observed.applyOrder = idx + 1;

  const tx = txParts(env);
  const out = txOutcome(meta.result.result);
  v.observed.feeBump = tx.feeBump;
  v.observed.txSource = tx.source;
  v.observed.txResult = out.code;
  checks.txSuccess = out.ok;
  if (!out.ok) failures.push(`transaction result ${out.code}`);

  const transfers = tx.ops.map((op, i) => opTransfer(op, tx.source, out.ops[i], i));
  let op: OpTransfer | null = null;
  if (claim.opIndex !== undefined) {
    op = transfers[claim.opIndex] ?? null;
    if (!op) fail('operation', `op ${claim.opIndex} is missing or does not move value`);
  } else {
    const cands = transfers.filter((t): t is OpTransfer => t !== null && t.from === claim.from && t.to === claim.to);
    if (cands.length === 1) op = cands[0]!;
    else fail('operation', cands.length ? `${cands.length} ops from ${claim.from} to ${claim.to}; set opIndex` : `no value op from ${claim.from} to ${claim.to}`);
  }
  if (!op) return v;
  checks.operation ??= true;
  v.observed.op = showOp(op);

  checks.opSuccess = op.resultOk;
  if (!op.resultOk) failures.push(`op ${op.index} result ${op.resultCode}`);
  checks.source = op.from === claim.from;
  if (!checks.source) failures.push(`op source ${op.from}, claim says ${claim.from}`);
  checks.destination = op.to === claim.to;
  if (!checks.destination) failures.push(`op destination ${op.to}, claim says ${claim.to}`);
  checks.asset = op.asset === claim.asset;
  if (!checks.asset) failures.push(`op asset ${op.asset}, claim says ${claim.asset}`);

  const want = toStroops(claim.amount);
  checks.amount = op.amount === want;
  if (!checks.amount) failures.push(`op amount ${op.amount === null ? 'unknown' : fromStroops(op.amount)}, claim says ${fromStroops(want)}`);

  const tm = meta.txApplyProcessing;
  if (tm.type === 'v4') {
    const evs = tm.v4.operations[op.index]?.events ?? [];
    const { all, matched } = transferEvents(evs, passphrase, op.asset);
    v.observed.eventsInOp = all;
    // Path payments also emit hop events; the delivery is the source-to-destination one.
    const delivery = matched.filter((e) => e.from === op.from && e.to === op.to);
    if (delivery.length === 1) {
      const e = delivery[0]!;
      v.observed.event = { ...e, amount: fromStroops(e.amount) };
      checks.events = e.amount === want && e.asset === op.asset;
      if (checks.events) v.amountSource = 'cap67-event';
      else failures.push(`CAP-67 event says ${fromStroops(e.amount)} ${e.asset}, claim says ${fromStroops(want)} ${claim.asset}`);
    } else if (delivery.length > 1) {
      fail('events', `${delivery.length} CAP-67 transfer events from ${op.from} to ${op.to} in op ${op.index}`);
    } else if (all > 0) {
      fail('events', `op ${op.index} has ${all} events but no SAC transfer from ${op.from} to ${op.to}`);
    }
  }
  if (v.amountSource === null && checks.amount && checks.events !== false) v.amountSource = 'operation';

  if (claim.opId) {
    const t = parseToid(claim.opId);
    checks.toid = t.ledger === view.seq && t.txOrder === idx + 1 && t.opIndex === op.index;
    if (!checks.toid) failures.push(`opId ${claim.opId} decodes to ledger ${t.ledger} tx ${t.txOrder} op ${t.opIndex}; found ledger ${view.seq} tx ${idx + 1} op ${op.index}`);
  }

  v.verified = failures.length === 0 && Object.values(checks).every(Boolean);
  return v;
}
