import {
  Keypair,
  Operation,
  TransactionBuilder,
  rpc,
  xdr,
  type Transaction,
  type FeeBumpTransaction,
} from '@stellar/stellar-sdk';
import { FRIENDBOT_URL, PASSPHRASE, RPC_URL } from './config.ts';
import { statusFromResult, type TxStatus } from './diagnostics.ts';
import { log } from './log.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const TRANSIENT = /could not read the ledger state|captive core|ECONNRESET|ETIMEDOUT|socket hang up|status code 50[234]/i;

async function retrying<T>(method: string, f: () => Promise<T>, retryable: (m: string) => boolean): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await f();
    } catch (e) {
      if (i >= 4 || !(e instanceof Error) || !retryable(e.message)) throw e;
      log('rpc.retry', { method, attempt: i + 1, error: e.message.slice(0, 160) });
      await sleep(1500 * (i + 1));
    }
  }
}

const transient = (m: string) => TRANSIENT.test(m);

/**
 * Retries transport-level RPC failures (seen on quickstart around checkpoint publishing).
 * Simulation results are never retried. A missing account is retried briefly because the
 * local RPC has reported a just-used account as missing; a real absence still throws.
 */
class RetryingServer extends rpc.Server {
  override simulateTransaction(...a: Parameters<rpc.Server['simulateTransaction']>) {
    return retrying('simulateTransaction', () => super.simulateTransaction(...a), transient);
  }
  override getLedgerEntries(...a: Parameters<rpc.Server['getLedgerEntries']>) {
    return retrying('getLedgerEntries', () => super.getLedgerEntries(...a), transient);
  }
  override getAccount(...a: Parameters<rpc.Server['getAccount']>) {
    return retrying('getAccount', () => super.getAccount(...a), (m) => transient(m) || /not found/i.test(m));
  }
}

export const server = new RetryingServer(RPC_URL, { allowHttp: RPC_URL.startsWith('http://') });

export interface Landed {
  hash: string;
  status: TxStatus;
  ledger: number;
  createdAt: number;
  feeCharged: bigint;
  diagnosticEventsXdr: string[];
  resultMetaXdr?: string;
  returnValue?: xdr.ScVal;
}

/** Every transaction this run submitted, for fee accounting. */
export const ledgerbook: { hash: string; label: string; status: TxStatus; feeCharged: bigint }[] = [];

export function totalFees(): bigint {
  return ledgerbook.reduce((s, t) => s + t.feeCharged, 0n);
}


/** Polls the raw getTransaction until the tx leaves NOT_FOUND. */
export async function waitFor(hash: string, attempts = 40): Promise<Landed> {
  for (let i = 0; i < attempts; i++) {
    const raw = await server._getTransaction(hash);
    if (raw.status !== 'NOT_FOUND') {
      if (!raw.resultXdr || raw.ledger === undefined) throw new Error(`tx ${hash}: ${raw.status} without result`);
      const { status, feeCharged } = statusFromResult(raw.resultXdr);
      let returnValue: xdr.ScVal | undefined;
      if (raw.resultMetaXdr) {
        const m = xdr.TransactionMeta.fromXdr(raw.resultMetaXdr, 'base64');
        if (m.type === 'v4') returnValue = m.v4.sorobanMeta?.returnValue ?? undefined;
      }
      return {
        hash,
        status,
        ledger: raw.ledger,
        createdAt: Number(raw.createdAt ?? 0),
        feeCharged,
        diagnosticEventsXdr: raw.diagnosticEventsXdr ?? [],
        resultMetaXdr: raw.resultMetaXdr,
        returnValue,
      };
    }
    await sleep(1500);
  }
  throw new Error(`tx ${hash} not found after ${attempts} polls`);
}

/** Resolves once the network's latest ledger reaches `seq`. */
export async function waitForLedger(seq: number, timeoutMs = 300_000): Promise<number> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const { latestLedger } = await server.getHealth();
    if (latestLedger >= seq) return latestLedger;
    if (Date.now() > until) throw new Error(`ledger ${seq} not reached (latest ${latestLedger})`);
    await sleep(2500);
  }
}

/** Signs, sends and waits. A FAILED apply is returned, not thrown; a rejected send throws. */
export async function submit(tx: Transaction | FeeBumpTransaction, signers: Keypair[], label: string): Promise<Landed> {
  for (const s of signers) tx.sign(s);
  let sent = await server.sendTransaction(tx);
  for (let i = 0; sent.status === 'TRY_AGAIN_LATER' && i < 5; i++) {
    await sleep(3000);
    sent = await server.sendTransaction(tx);
  }
  if (sent.status === 'ERROR' || sent.status === 'TRY_AGAIN_LATER') {
    const detail = sent.errorResult ? JSON.stringify(sent.errorResult.toJSON?.() ?? sent.errorResult) : sent.status;
    throw new Error(`${label}: send ${sent.status} ${detail}`);
  }
  const landed = await waitFor(sent.hash);
  ledgerbook.push({ hash: landed.hash, label, status: landed.status, feeCharged: landed.feeCharged });
  log('tx', { label, hash: landed.hash, status: landed.status, ledger: landed.ledger, fee: landed.feeCharged });
  return landed;
}

export function txFor(source: { accountId(): string; sequenceNumber(): string; incrementSequenceNumber(): void }, op: xdr.Operation, fee = '100'): Transaction {
  return new TransactionBuilder(source, { fee, networkPassphrase: PASSPHRASE }).addOperation(op).setTimeout(120).build();
}

/** Simulates, assembles and submits one Soroban op paid by `source`. Throws unless it lands SUCCESS. */
export async function invoke(source: Keypair, op: xdr.Operation, label: string, extraSigners: Keypair[] = []): Promise<Landed> {
  const acct = await server.getAccount(source.publicKey());
  const prepared = await server.prepareTransaction(txFor(acct, op));
  const landed = await submit(prepared, [source, ...extraSigners], label);
  if (landed.status !== 'SUCCESS') throw new Error(`${label}: ${landed.status} ${landed.hash}`);
  return landed;
}

/** Classic multi-op transaction (account creation). */
export async function classic(source: Keypair, ops: xdr.Operation[], label: string): Promise<Landed> {
  const acct = await server.getAccount(source.publicKey());
  const b = new TransactionBuilder(acct, { fee: '1000', networkPassphrase: PASSPHRASE }).setTimeout(120);
  for (const op of ops) b.addOperation(op);
  const landed = await submit(b.build(), [source], label);
  if (landed.status !== 'SUCCESS') throw new Error(`${label}: ${landed.status} ${landed.hash}`);
  return landed;
}

export async function friendbot(pub: string): Promise<void> {
  for (let i = 0; ; i++) {
    const res = await fetch(`${FRIENDBOT_URL}?addr=${encodeURIComponent(pub)}`);
    if (res.ok) return;
    const body = (await res.text()).slice(0, 200);
    if (res.status < 500 || i >= 4) throw new Error(`friendbot ${res.status}: ${body}`);
    log('friendbot.retry', { status: res.status, attempt: i + 1 });
    await sleep(3000 * (i + 1));
  }
}

export async function accountExists(pub: string): Promise<boolean> {
  try {
    await server.getAccount(pub);
    return true;
  } catch (e) {
    if (e instanceof Error && /not found/i.test(e.message)) return false;
    throw e;
  }
}

export const createAccount = (destination: string, startingBalance: string): xdr.Operation =>
  Operation.createAccount({ destination, startingBalance });
