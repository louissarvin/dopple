import {
  Account,
  Address,
  Keypair,
  Operation,
  TransactionBuilder,
  encodeMuxedAccountToAddress,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import { parseAddress } from '@doppel/check';
import {
  OZ_ACCOUNT_WASM_HASH,
  POLICY_CONTRACT_ID,
  RELAY_MAX_RESOURCE_FEE,
  TESTNET_PASSPHRASE,
  TESTNET_RPC_URL,
} from '../config/main-config.ts';
import { testnetRpc } from '../lib/stellar/registry.ts';
import { httpOption } from '../lib/stellar/rpc.ts';
import type { ChannelsParams } from '../lib/stellar/channels.ts';

/** A request the relay refuses; `status` is the HTTP code, `code` a stable machine code for the wallet UI. */
export class RelayRejection extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown
  ) {
    super(message);
    this.name = 'RelayRejection';
  }
}

export interface RelayRequest {
  mode: 'func' | 'xdr';
  func: xdr.HostFunction;
  auth: xdr.SorobanAuthorizationEntry[];
  /** Resource fee declared in a signed envelope (xdr mode only). */
  declaredResourceFee: number | null;
  /** Transaction and operation source accounts of a signed envelope (xdr mode only). */
  sources: string[];
  params: ChannelsParams;
}

export type RelayKind = 'deploy' | 'transfer' | 'add_policy' | 'execute';

const MAX_AUTH = 8;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;

function decode<T>(what: string, parse: () => T): T {
  try {
    return parse();
  } catch {
    throw new RelayRejection(400, 'INVALID_XDR', `${what} is not valid XDR`);
  }
}

// js-xdr v5 (SDK 17): unions expose `.type` and their arm as a property.
type Union = { type: string; [arm: string]: unknown };

/** Parse SAK's body: `{func, auth}` (transfers, shared-deployer deploys) or `{xdr}` (custom-deployer deploys). */
export function parseRelayBody(body: unknown): RelayRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new RelayRejection(400, 'INVALID_BODY', 'Expected a JSON object');
  const b = body as Record<string, unknown>;
  const keys = Object.keys(b);

  if (keys.length === 1 && typeof b.xdr === 'string') {
    if (!B64.test(b.xdr)) throw new RelayRejection(400, 'INVALID_XDR', 'xdr must be base64');
    const env = decode('xdr', () => xdr.TransactionEnvelope.fromXDR(b.xdr as string, 'base64')) as unknown as Union;
    if (env.type !== 'envelopeTypeTx') throw new RelayRejection(400, 'UNSUPPORTED_ENVELOPE', 'Only a signed v1 transaction can be relayed');
    const tx = (env.v1 as { tx: { sourceAccount: unknown; operations: { sourceAccount: unknown; body: Union }[]; ext: Union } }).tx;
    if (tx.operations.length !== 1 || tx.operations[0]!.body.type !== 'invokeHostFunction') {
      throw new RelayRejection(400, 'UNSUPPORTED_TX', 'Exactly one invokeHostFunction operation is allowed');
    }
    const op = tx.operations[0]!;
    const ihf = op.body.invokeHostFunctionOp as { hostFunction: xdr.HostFunction; auth: xdr.SorobanAuthorizationEntry[] };
    const sorobanData = (tx.ext as { sorobanData?: { resourceFee: bigint } }).sorobanData;
    const sources = [muxedBase(tx.sourceAccount), ...(op.sourceAccount ? [muxedBase(op.sourceAccount)] : [])];
    return {
      mode: 'xdr',
      func: ihf.hostFunction,
      auth: ihf.auth,
      declaredResourceFee: sorobanData ? Number(sorobanData.resourceFee) : null,
      sources,
      params: { xdr: b.xdr },
    };
  }

  if (keys.length === 2 && typeof b.func === 'string' && Array.isArray(b.auth)) {
    if (!B64.test(b.func)) throw new RelayRejection(400, 'INVALID_XDR', 'func must be base64');
    if (b.auth.length > MAX_AUTH) throw new RelayRejection(400, 'TOO_MANY_AUTH', `At most ${MAX_AUTH} auth entries`);
    if (!b.auth.every((a): a is string => typeof a === 'string' && B64.test(a))) {
      throw new RelayRejection(400, 'INVALID_XDR', 'auth must be base64 strings');
    }
    const authB64 = b.auth;
    const func = decode('func', () => xdr.HostFunction.fromXDR(b.func as string, 'base64'));
    const auth = authB64.map((a, i) => decode(`auth[${i}]`, () => xdr.SorobanAuthorizationEntry.fromXDR(a, 'base64')));
    return { mode: 'func', func, auth, declaredResourceFee: null, sources: [], params: { func: b.func, auth: authB64 } };
  }

  throw new RelayRejection(400, 'INVALID_BODY', 'Expected {func, auth} or {xdr}');
}

/** Base G of a MuxedAccount (plain or M). */
function muxedBase(m: unknown): string {
  const a = encodeMuxedAccountToAddress(m as xdr.MuxedAccount);
  return parseAddress(a)?.base ?? a;
}

const hex = (h: unknown): string => Buffer.from((h as { value?: Uint8Array }).value ?? (h as Uint8Array)).toString('hex');

export type Executable = { kind: 'wasm'; hash: string } | { kind: 'sac' };

/** Executable of a contract instance ledger entry (`LedgerEntryData` XDR), or null for non-instance data. */
export function executableOf(entryDataXdr: string): Executable | null {
  const data = xdr.LedgerEntryData.fromXDR(entryDataXdr, 'base64') as unknown as Union;
  if (data.type !== 'contractData') return null;
  const val = (data.contractData as { val: Union }).val;
  if (val.type !== 'scvContractInstance') return null;
  const exec = (val.instance as { executable: Union }).executable;
  if (exec.type === 'contractExecutableWasm') return { kind: 'wasm', hash: hex(exec.wasmHash) };
  if (exec.type === 'contractExecutableStellarAsset') return { kind: 'sac' };
  return null;
}

const execCache = new Map<string, { exec: Executable | null; at: number }>();
const EXEC_TTL_MS = 10 * 60_000;

/** Executable of a testnet contract via getLedgerEntries on its instance, cached for 10 minutes. */
export async function executableOnChain(contract: string): Promise<Executable | null> {
  const hit = execCache.get(contract);
  if (hit && Date.now() - hit.at < EXEC_TTL_MS) return hit.exec;
  const key = xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contract).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent,
    })
  ).toXDR('base64');
  const res = await testnetRpc.getLedgerEntries([key]);
  const entry = res.entries?.[0];
  const exec = entry ? executableOf(entry.xdr) : null;
  if (execCache.size > 10_000) execCache.clear();
  execCache.set(contract, { exec, at: Date.now() });
  return exec;
}

export interface AllowlistDeps {
  executable: (contract: string) => Promise<Executable | null>;
  accountWasm: string;
  policyId: string;
  /** Accounts that must never be authorized or used as a source (our own keys). */
  forbidden: ReadonlySet<string>;
}

export const defaultDeps = (forbidden: ReadonlySet<string>): AllowlistDeps => ({
  executable: executableOnChain,
  accountWasm: OZ_ACCOUNT_WASM_HASH,
  policyId: POLICY_CONTRACT_ID,
  forbidden,
});

const addressOf = (v: xdr.ScVal | undefined): string | null => {
  if (!v || (v as unknown as Union).type !== 'scvAddress') return null;
  return Address.fromScVal(v).toString();
};
const symbolOf = (v: xdr.ScVal | undefined): string | null =>
  v && (v as unknown as Union).type === 'scvSymbol' ? String(scValToNative(v)) : null;

const reject = (code: string, message: string): never => {
  throw new RelayRejection(403, code, message);
};

/**
 * Allowlist (build spec section 4, doppel/07 M8): deploy of the OZ account wasm; a Stellar Asset Contract
 * `transfer` from an OZ wallet carrying only that wallet's auth for this call; and on an OZ wallet itself,
 * `add_policy` of the Doppel policy or `execute` of a SAC transfer or of the Doppel policy's
 * `allow`/`revoke_allow` (policy admin calls must go through `execute`, direct calls re-enter).
 */
export async function checkAllowlist(req: RelayRequest, deps: AllowlistDeps): Promise<RelayKind> {
  checkAuth(req, deps);
  const fn = req.func as unknown as Union;

  if (fn.type === 'hostFunctionTypeCreateContractV2') {
    const args = fn.createContractV2 as { executable: Union; contractIdPreimage: Union };
    if (args.executable.type !== 'contractExecutableWasm' || hex(args.executable.wasmHash) !== deps.accountWasm) {
      reject('WASM_NOT_ALLOWED', 'Only the OZ smart account wasm can be deployed');
    }
    if (args.contractIdPreimage.type !== 'contractIdPreimageFromAddress') reject('NOT_ALLOWED', 'Unsupported deploy preimage');
    return 'deploy';
  }
  if (fn.type !== 'hostFunctionTypeInvokeContract') reject('NOT_ALLOWED', 'Only wallet deploys and wallet calls are relayed');

  const call = fn.invokeContract as { contractAddress: xdr.ScAddress; functionName: unknown; args: xdr.ScVal[] };
  const contract = Address.fromScAddress(call.contractAddress).toString();
  const name = String(call.functionName);
  const isWallet = async (c: string | null) => {
    if (c === null || c[0] !== 'C') return false;
    const e = await deps.executable(c);
    return e?.kind === 'wasm' && e.hash === deps.accountWasm;
  };
  const isSac = async (c: string | null) => c !== null && c[0] === 'C' && (await deps.executable(c))?.kind === 'sac';

  if (name === 'transfer' && call.args.length === 3) {
    // Only Stellar Asset Contracts: any other contract exposing transfer(a, b, c) would run on our budget.
    if (!(await isSac(contract))) reject('NOT_A_TOKEN', 'Only Stellar Asset Contract transfers are relayed');
    const from = addressOf(call.args[0]);
    if (!(await isWallet(from))) reject('NOT_A_WALLET', 'Transfers are relayed only from OZ smart accounts');
    requireSingleAuthFor(req, from!, fn);
    return 'transfer';
  }
  if ((name === 'add_policy' || name === 'execute') && call.args.length === 3 && (await isWallet(contract))) {
    if (name === 'add_policy') {
      if (addressOf(call.args[1]) === deps.policyId) return 'add_policy';
      reject('POLICY_NOT_ALLOWED', 'Only the Doppel policy can be installed through the relay');
    }
    const target = addressOf(call.args[0]);
    const targetFn = symbolOf(call.args[1]);
    if (targetFn === 'transfer') {
      if (await isSac(target)) return 'execute';
      reject('NOT_A_TOKEN', 'execute is relayed only for Stellar Asset Contract transfers');
    }
    if (target === deps.policyId && (targetFn === 'allow' || targetFn === 'revoke_allow')) return 'execute';
    reject('EXECUTE_NOT_ALLOWED', 'execute is relayed only for token transfers and Doppel allow/revoke_allow');
  }
  return reject('NOT_ALLOWED', `${name} on ${contract} is not relayed`);
}

/**
 * A relayed transfer must carry exactly one auth entry: an address credential of the paying wallet whose
 * root invocation is this very call. Anything else is either unauthorized or piggybacking.
 */
function requireSingleAuthFor(req: RelayRequest, wallet: string, fn: Union): void {
  if (req.auth.length !== 1) reject('AUTH_MISMATCH', 'A transfer needs exactly one auth entry, from the paying wallet');
  const entry = req.auth[0] as unknown as { credentials: Union; rootInvocation: { function: Union } };
  const arm = Object.entries(entry.credentials).find(([k]) => k !== 'type')?.[1] as { address?: xdr.ScAddress } | undefined;
  if (!arm?.address || Address.fromScAddress(arm.address).toString() !== wallet) {
    reject('AUTH_MISMATCH', 'The auth entry must be signed by the paying wallet');
  }
  const root = entry.rootInvocation.function;
  const args = root.type === 'sorobanAuthorizedFunctionTypeContractFn' ? (root.contractFn as { toXDR(f: 'base64'): string }) : null;
  const call = fn.invokeContract as { toXDR(f: 'base64'): string };
  if (!args || args.toXDR('base64') !== call.toXDR('base64')) {
    reject('AUTH_MISMATCH', 'The auth entry must authorize this exact transfer');
  }
}

/**
 * The relay's channel account becomes the tx source in func mode, so a source-account credential would sign
 * as the relayer: refuse it. Never relay anything that authorizes, or is sourced from, one of our own keys.
 */
function checkAuth(req: RelayRequest, deps: AllowlistDeps): void {
  for (const s of req.sources) if (deps.forbidden.has(s)) reject('FORBIDDEN_SOURCE', 'This source account cannot be relayed');
  for (const e of req.auth) {
    const cred = (e as unknown as { credentials: Union }).credentials;
    if (cred.type === 'sorobanCredentialsSourceAccount') {
      if (req.mode === 'func') reject('SOURCE_CREDENTIALS', 'Source-account credentials are not accepted; sign with address credentials');
      continue;
    }
    const arm = Object.entries(cred).find(([k]) => k !== 'type')?.[1] as { address?: xdr.ScAddress } | undefined;
    if (!arm?.address) reject('UNSUPPORTED_CREDENTIALS', 'Unsupported credential type');
    if (deps.forbidden.has(Address.fromScAddress(arm!.address!).toString())) {
      reject('FORBIDDEN_SIGNER', 'Auth entries for this account are not relayed');
    }
  }
}

/** Doppel policy errors (contracts/doppel-policy), decoded for the wallet UI. */
export const DOPPEL_ERRORS: Record<number, string> = {
  3901: 'NoSigner',
  3902: 'Lookalike',
  3903: 'KnownPoisoner',
  3904: 'MuxedLookalike',
  3905: 'BadArgs',
  3906: 'UnsupportedRule',
  3907: 'SuffixLookalike',
  3908: 'NotInstalled',
  3909: 'NoPendingAdmin',
  3910: 'NeedsSignerPolicy',
  3911: 'NoPendingChange',
  3912: 'Timelocked',
  3913: 'UnknownCall',
  3914: 'TooManyKnown',
  3915: 'SignerPolicyNotApproved',
  3916: 'UseRemovePolicy',
  3917: 'ProposalExpired',
  3918: 'DelayTooShort',
  3919: 'DelayTooLong',
};

/** Contract error codes in simulation diagnostic events (`error` events carry Error(Contract, #code)). */
export function contractErrorCodes(events: (string | xdr.DiagnosticEvent)[]): number[] {
  const codes = new Set<number>();
  for (const raw of events) {
    const ev = (typeof raw === 'string' ? xdr.DiagnosticEvent.fromXDR(raw, 'base64') : raw) as unknown as {
      event: { body: { v0?: { topics: Union[] } } };
    };
    const topics = ev.event.body.v0?.topics ?? [];
    if (topics[0]?.type !== 'scvSymbol' || String(topics[0].sym) !== 'error') continue;
    const err = topics[1]?.type === 'scvError' ? (topics[1].error as Union) : null;
    if (err?.type === 'sceContract' && typeof err.contractCode === 'number') codes.add(err.contractCode);
  }
  return [...codes];
}

const simServer = new rpc.Server(TESTNET_RPC_URL, httpOption(TESTNET_RPC_URL));

/**
 * Enforce-simulate a func+auth call (the same check Channels runs) to learn its resource fee before
 * spending the Channels budget. A throwaway source is fine: simulation never loads it for auth.
 */
export async function simulatedResourceFee(func: xdr.HostFunction, auth: xdr.SorobanAuthorizationEntry[]): Promise<number> {
  const src = new Account(Keypair.random().publicKey(), '0');
  const tx = new TransactionBuilder(src, { fee: '100', networkPassphrase: TESTNET_PASSPHRASE })
    .addOperation(Operation.invokeHostFunction({ func, auth }))
    .setTimeout(60)
    .build();
  const sim = await simServer.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    const codes = contractErrorCodes(sim.events ?? []);
    const doppel = codes.map((c) => DOPPEL_ERRORS[c]).filter(Boolean);
    throw new RelayRejection(422, 'SIMULATION_FAILED', doppel.length ? `Blocked by Doppel: ${doppel.join(', ')}` : 'Simulation failed', {
      contractErrors: codes,
      doppel,
    });
  }
  return Number(sim.minResourceFee);
}

/** Resource fee cap: Channels fee-bumps on our key, so oversized calls are refused up front. */
export function checkFee(fee: number | null, cap: number = RELAY_MAX_RESOURCE_FEE): void {
  if (fee === null || !Number.isFinite(fee)) throw new RelayRejection(400, 'NO_RESOURCE_FEE', 'Missing Soroban resource fee');
  if (fee > cap) throw new RelayRejection(413, 'FEE_TOO_HIGH', `Resource fee ${fee} exceeds the relay cap of ${cap} stroops`);
}
