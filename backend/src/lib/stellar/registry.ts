import { Address, Keypair, StrKey, contract, scValToNative, xdr, type rpc as RpcNs } from '@stellar/stellar-sdk';
import {
  ATTESTOR_SECRET,
  POLICY_CONTRACT_ID,
  REGISTRY_CONTRACT_ID,
  TESTNET_PASSPHRASE,
  TESTNET_RPC_URL,
} from '../../config/main-config.ts';
import { StellarRpc, httpOption } from './rpc.ts';

/** Registry `report` limit (contracts/doppel-registry MAX_BATCH). */
export const MAX_BATCH = 50;

/** Testnet RPC for registry reads and TTL checks, separate from the mainnet providers. */
export const testnetRpc = new StellarRpc({ urls: [TESTNET_RPC_URL] });

export interface Threat {
  expires: number;
  first_seen: number;
  last_seen: number;
  variant: number;
}

type Tx<T> = Promise<contract.AssembledTransaction<T>>;

/** Typed view of contracts/doppel-registry/src/lib.rs, resolved against the on-chain spec by Client.from. */
interface RegistryContract {
  report(args: { addrs: string[]; lifetime: number; variant: number }, opts?: contract.MethodOptions): Tx<unknown>;
  is_listed(args: { addr: string }): Tx<boolean>;
  threat(args: { addr: string }): Tx<Threat | undefined | null>;
  attestor(): Tx<string>;
  is_paused(): Tx<boolean>;
  revoke_batch(args: { addrs: string[] }, opts?: contract.MethodOptions): Tx<number>;
  extend(opts?: contract.MethodOptions): Tx<null>;
}

interface Extendable {
  extend(opts?: contract.MethodOptions): Tx<null>;
}

const CALL_OPTS: contract.MethodOptions = { fee: '1000', timeoutInSeconds: 60 };

let signer: Keypair | null = null;

/** The attestor keypair from ATTESTOR_SECRET, or null when unset. The secret never leaves this module. */
export function attestorKeypair(): Keypair | null {
  if (signer) return signer;
  if (!ATTESTOR_SECRET) return null;
  if (!StrKey.isValidEd25519SecretSeed(ATTESTOR_SECRET)) throw new Error('ATTESTOR_SECRET is not a valid secret seed');
  signer = Keypair.fromSecret(ATTESTOR_SECRET);
  return signer;
}

const clients = new Map<string, Promise<unknown>>();

function client<T>(contractId: string, signed: boolean): Promise<contract.Client & T> {
  const key = `${contractId}|${signed}`;
  let c = clients.get(key) as Promise<contract.Client & T> | undefined;
  if (!c) {
    const kp = signed ? attestorKeypair() : null;
    if (signed && !kp) throw new Error('ATTESTOR_SECRET is required for registry writes');
    c = contract.Client.from<T>({
      contractId,
      networkPassphrase: TESTNET_PASSPHRASE,
      rpcUrl: TESTNET_RPC_URL,
      ...httpOption(TESTNET_RPC_URL),
      ...(kp ? { publicKey: kp.publicKey(), ...contract.basicNodeSigner(kp, TESTNET_PASSPHRASE) } : {}),
    });
    c.catch(() => clients.delete(key)); // retry spec loading next time
    clients.set(key, c);
  }
  return c;
}

let writeLock: Promise<unknown> = Promise.resolve();

/** Serialize writes: the attestor and keepalive share one account, so parallel sends would race on its sequence. */
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const run = writeLock.then(fn, fn);
  writeLock = run.catch(() => undefined);
  return run;
}

export interface ReportResult {
  txHash: string;
  ledger: number;
  /** Expiry ledger per address, from the Reported events. */
  expires: Map<string, number>;
}

/** Reported events: topics [Symbol "reported", Address addr], data {expires, variant}. */
export function parseReportedEvents(events: xdr.ContractEvent[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const ev of events) {
    const body = (ev as unknown as { body: { v0?: { topics: xdr.ScVal[]; data: xdr.ScVal } } }).body.v0;
    if (!body || body.topics.length !== 2 || scValToNative(body.topics[0]!) !== 'reported') continue;
    const addr = Address.fromScVal(body.topics[1]!).toString();
    const data = scValToNative(body.data) as { expires?: unknown };
    if (typeof data?.expires === 'number' || typeof data?.expires === 'bigint') out.set(addr, Number(data.expires));
  }
  return out;
}

/** List `addrs` (at most MAX_BATCH) for `lifetime` ledgers with `variant` flags. Signs with the attestor. */
export function report(addrs: string[], lifetime: number, variant: number): Promise<ReportResult> {
  if (addrs.length === 0 || addrs.length > MAX_BATCH) throw new RangeError(`report takes 1 to ${MAX_BATCH} addresses`);
  return serialized(async () => {
    const reg = await client<RegistryContract>(REGISTRY_CONTRACT_ID, true);
    const tx = await reg.report({ addrs, lifetime, variant }, CALL_OPTS);
    const sent = await tx.signAndSend();
    const res = sent.getTransactionResponse;
    const hash = sent.sendTransactionResponse?.hash;
    if (!hash || !res || res.status !== 'SUCCESS') throw new Error(`report not confirmed: ${res?.status ?? 'no response'}`);
    const ok = res as RpcNs.Api.GetSuccessfulTransactionResponse;
    const flat = (ok.events?.contractEventsXdr ?? []).flat();
    return { txHash: hash, ledger: ok.ledger, expires: parseReportedEvents(flat) };
  });
}

/** Registry admin (for the admin script to refuse a wrong key before signing). */
export async function onChainAdmin(): Promise<string> {
  const reg = await contract.Client.from<{ admin(): Tx<string> }>({
    contractId: REGISTRY_CONTRACT_ID,
    networkPassphrase: TESTNET_PASSPHRASE,
    rpcUrl: TESTNET_RPC_URL,
    ...httpOption(TESTNET_RPC_URL),
  });
  return (await reg.admin()).result;
}

/**
 * Delist up to MAX_BATCH addresses with `revoke_batch`, signed by the admin key (never the attestor's).
 * Used only by scripts/registry-admin.ts; the server never holds the admin key.
 */
export async function revokeBatch(addrs: string[], admin: Keypair): Promise<{ txHash: string; removed: number }> {
  if (addrs.length === 0 || addrs.length > MAX_BATCH) throw new RangeError(`revoke_batch takes 1 to ${MAX_BATCH} addresses`);
  const reg = await contract.Client.from<RegistryContract>({
    contractId: REGISTRY_CONTRACT_ID,
    networkPassphrase: TESTNET_PASSPHRASE,
    rpcUrl: TESTNET_RPC_URL,
    ...httpOption(TESTNET_RPC_URL),
    publicKey: admin.publicKey(),
    ...contract.basicNodeSigner(admin, TESTNET_PASSPHRASE),
  });
  const sent = await (await reg.revoke_batch({ addrs }, CALL_OPTS)).signAndSend();
  const hash = sent.sendTransactionResponse?.hash;
  if (!hash || sent.getTransactionResponse?.status !== 'SUCCESS') throw new Error('revoke_batch not confirmed');
  // Result<u32, Error> comes back wrapped (Ok with unwrap()/value) by the spec-based client.
  const r = sent.result as unknown as number | { unwrap?: () => unknown; value?: unknown };
  const removed = typeof r === 'number' ? r : Number(typeof r?.unwrap === 'function' ? r.unwrap() : r?.value);
  return { txHash: hash, removed };
}

/** Admin-only registry functions used by scripts/registry-admin.ts (new ABI: delayed attestor rotation). */
export type AdminMethod = 'pause' | 'unpause' | 'propose_attestor' | 'apply_attestor' | 'cancel_attestor';

/** Call an admin function signed by the admin key. Returns the tx hash. Never used by the server. */
export async function adminCall(method: AdminMethod, args: Record<string, unknown>, admin: Keypair): Promise<string> {
  const reg = await contract.Client.from<Record<AdminMethod, (a?: Record<string, unknown>, o?: contract.MethodOptions) => Tx<unknown>>>({
    contractId: REGISTRY_CONTRACT_ID,
    networkPassphrase: TESTNET_PASSPHRASE,
    rpcUrl: TESTNET_RPC_URL,
    ...httpOption(TESTNET_RPC_URL),
    publicKey: admin.publicKey(),
    ...contract.basicNodeSigner(admin, TESTNET_PASSPHRASE),
  });
  const fn = reg[method];
  const tx = Object.keys(args).length ? await fn(args, CALL_OPTS) : await (fn as (o?: contract.MethodOptions) => Tx<unknown>)(CALL_OPTS);
  const sent = await tx.signAndSend();
  const hash = sent.sendTransactionResponse?.hash;
  if (!hash || sent.getTransactionResponse?.status !== 'SUCCESS') throw new Error(`${method} not confirmed`);
  return hash;
}

export interface RegistryStatus {
  contract: string;
  admin: string;
  attestor: string;
  paused: boolean;
  delay: number | null;
  pendingAttestor: { addr: string; eta: number } | null;
}

/** Read-only registry status for the admin script; `delay`/`pendingAttestor` are null on pre-rotation builds. */
export async function registryStatus(): Promise<RegistryStatus> {
  const reg = await contract.Client.from<{
    admin(): Tx<string>;
    attestor(): Tx<string>;
    is_paused(): Tx<boolean>;
    delay?(): Tx<number>;
    pending_attestor?(): Tx<{ addr: string; eta: number } | undefined>;
  }>({
    contractId: REGISTRY_CONTRACT_ID,
    networkPassphrase: TESTNET_PASSPHRASE,
    rpcUrl: TESTNET_RPC_URL,
    ...httpOption(TESTNET_RPC_URL),
  });
  return {
    contract: REGISTRY_CONTRACT_ID,
    admin: (await reg.admin()).result,
    attestor: (await reg.attestor()).result,
    paused: (await reg.is_paused()).result,
    delay: reg.delay ? (await reg.delay()).result : null,
    pendingAttestor: reg.pending_attestor ? ((await reg.pending_attestor()).result ?? null) : null,
  };
}

export async function isListed(addr: string): Promise<boolean> {
  const reg = await client<RegistryContract>(REGISTRY_CONTRACT_ID, false);
  return (await reg.is_listed({ addr })).result;
}

export async function threat(addr: string): Promise<Threat | null> {
  const reg = await client<RegistryContract>(REGISTRY_CONTRACT_ID, false);
  return (await reg.threat({ addr })).result ?? null;
}

/** The admin's emergency switch: while paused nothing counts as listed, so reporting would be wasted. */
export async function isPaused(): Promise<boolean> {
  const reg = await client<RegistryContract>(REGISTRY_CONTRACT_ID, false);
  return (await reg.is_paused()).result;
}

/** The on-chain attestor, to refuse running with a key the registry would reject. */
export async function onChainAttestor(): Promise<string> {
  const reg = await client<RegistryContract>(REGISTRY_CONTRACT_ID, false);
  return (await reg.attestor()).result;
}

/**
 * Call the contract's own `extend` (instance and code TTL). Simulation marks it read-only because it only
 * bumps TTLs, so it must be forced to submit. This is the only write keepalive ever makes.
 */
export function extend(contractId: string): Promise<string> {
  if (contractId !== REGISTRY_CONTRACT_ID && contractId !== POLICY_CONTRACT_ID) {
    throw new Error('keepalive only extends the registry and the policy');
  }
  return serialized(async () => {
    const c = await client<Extendable>(contractId, true);
    const sent = await (await c.extend(CALL_OPTS)).signAndSend({ force: true });
    const hash = sent.sendTransactionResponse?.hash;
    if (!hash || sent.getTransactionResponse?.status !== 'SUCCESS') throw new Error('extend not confirmed');
    return hash;
  });
}

/** Instance ledger key of a contract. */
export function instanceKey(contractId: string): string {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contractId).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent,
    })
  ).toXDR('base64');
}

/** Ledger key of an installed Wasm blob by its sha256. */
export function codeKey(wasmSha256: string): string {
  return xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(wasmSha256, 'hex') })).toXDR(
    'base64'
  );
}

/** liveUntilLedgerSeq per key (missing keys are archived or absent), plus the current testnet ledger. */
export async function liveUntil(keys: string[]): Promise<{ latestLedger: number; live: Map<string, number> }> {
  const res = (await testnetRpc.getLedgerEntries(keys)) as {
    entries: { key: string; liveUntilLedgerSeq?: number }[] | null;
    latestLedger: number;
  };
  const live = new Map<string, number>();
  for (const e of res.entries ?? []) if (e.liveUntilLedgerSeq !== undefined) live.set(e.key, e.liveUntilLedgerSeq);
  return { latestLedger: res.latestLedger, live };
}

/** Native balance of a testnet account in XLM, or null if it does not exist. */
export async function nativeBalance(account: string): Promise<number | null> {
  const key = xdr.LedgerKey.account(
    new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(account).xdrAccountId() })
  ).toXDR('base64');
  const res = await testnetRpc.getLedgerEntries([key]);
  const entry = res.entries?.[0];
  if (!entry) return null;
  const data = xdr.LedgerEntryData.fromXDR(entry.xdr, 'base64') as unknown as { account: { balance: bigint } };
  return Number(data.account.balance) / 1e7;
}
