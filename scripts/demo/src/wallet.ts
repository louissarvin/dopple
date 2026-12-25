import {
  Account,
  Address,
  Keypair,
  Operation,
  StrKey,
  TransactionBuilder,
  authorizeEntry,
  hash,
  nativeToScVal,
  rpc,
  xdr,
} from '@stellar/stellar-sdk';
import { randomBytes } from 'node:crypto';
import { INSTALL, OZ, PASSPHRASE, XLM_SAC } from './config.ts';
import { server, submit, txFor, type Landed } from './chain.ts';
import { contractErrors, errorCodeFrom, footprintMisses } from './diagnostics.ts';
import { planFootprint, sorobanData } from './footprint.ts';

const sym = (s: string) => xdr.ScVal.scvSymbol(s);
const entry = (k: string, v: xdr.ScVal) => new xdr.ScMapEntry({ key: sym(k), val: v });
export const addr = (a: string): xdr.ScVal => new Address(a).toScVal();

export interface Contracts {
  policy: string;
  registry: string;
}

/** OZ `Signer::External(verifier, key_data)`. */
export const signerScVal = (pub: Uint8Array): xdr.ScVal =>
  xdr.ScVal.scvVec([sym('External'), addr(OZ.verifier), xdr.ScVal.scvBytes(pub)]);

export interface DoppelOpts {
  strict: boolean;
  /** Overrides INSTALL.requireAllSigners for one wallet. */
  requireAllSigners?: boolean;
}

/** `DoppelParams` as a map; keys must be in symbol order: known, require_all_signers, strict, suffix_rule, use_registry. */
export const doppelParams = (o: DoppelOpts): xdr.ScVal =>
  xdr.ScVal.scvMap([
    entry('known', xdr.ScVal.scvVoid()),
    entry('require_all_signers', xdr.ScVal.scvBool(o.requireAllSigners ?? INSTALL.requireAllSigners)),
    entry('strict', xdr.ScVal.scvBool(o.strict)),
    entry('suffix_rule', xdr.ScVal.scvBool(INSTALL.suffixRule)),
    entry('use_registry', xdr.ScVal.scvBool(INSTALL.useRegistry)),
  ]);

export const thresholdParams = (n: number): xdr.ScVal => xdr.ScVal.scvMap([entry('threshold', xdr.ScVal.scvU32(n))]);

/** `[threshold(1), Doppel]` as `Map<Address, Val>`, sorted by address bytes or the host rejects it. Doppel alone fails #3910. */
export function policyMap(policy: string, o: DoppelOpts = { strict: false }): xdr.ScVal {
  const items: [string, xdr.ScVal][] = [
    [OZ.threshold, thresholdParams(1)],
    [policy, doppelParams(o)],
  ];
  items.sort(([a], [b]) => Buffer.compare(StrKey.decodeContract(a), StrKey.decodeContract(b)));
  return xdr.ScVal.scvMap(items.map(([k, v]) => new xdr.ScMapEntry({ key: addr(k), val: v })));
}

/** OZ v0.8 wallet with one External Ed25519 signer per key on rule 0 and [threshold(1), Doppel]. */
export function deployWalletOp(deployer: string, signers: Keypair | Keypair[], policy: string, o: DoppelOpts = { strict: false }): xdr.Operation {
  const keys = Array.isArray(signers) ? signers : [signers];
  return Operation.createCustomContract({
    address: new Address(deployer),
    wasmHash: Buffer.from(OZ.accountWasm, 'hex'),
    salt: randomBytes(32),
    constructorArgs: [xdr.ScVal.scvVec(keys.map((k) => signerScVal(k.rawPublicKey()))), policyMap(policy, o)],
  });
}

/** OZ v0.8 `AuthPayload` for one External signer: signs sha256(XDR(AuthDigestPreimage)). */
/** `kps` may hold several rule signers; map keys are sorted by public key (same verifier prefix). */
export function authPayload(wallet: string, kps: Keypair | Keypair[], signaturePayload: Buffer, ruleIds: number[]): xdr.ScVal {
  const ids = xdr.ScVal.scvVec(ruleIds.map((i) => xdr.ScVal.scvU32(i)));
  const preimage = xdr.ScVal.scvMap([
    entry('account', addr(wallet)),
    entry('context_rule_ids', ids),
    entry('signature_payload', xdr.ScVal.scvBytes(signaturePayload)),
  ]);
  const digest = hash(Buffer.from(preimage.toXdr()));
  const keys = (Array.isArray(kps) ? [...kps] : [kps]).sort((a, b) => Buffer.compare(a.rawPublicKey(), b.rawPublicKey()));
  const signers = keys.map((k) => new xdr.ScMapEntry({ key: signerScVal(k.rawPublicKey()), val: xdr.ScVal.scvBytes(k.sign(digest)) }));
  return xdr.ScVal.scvMap([entry('context_rule_ids', ids), entry('signers', xdr.ScVal.scvMap(signers))]);
}

function credsOf(c: xdr.SorobanCredentials): xdr.SorobanAddressCredentials | undefined {
  if (c.type === 'sorobanCredentialsAddress') return c.address;
  if (c.type === 'sorobanCredentialsAddressV2') return c.addressV2;
  return undefined;
}

/** The SDK builds the V1 or V2 (CAP-71) preimage from the credential type and hands us its hash. */
async function signWalletEntries(entries: xdr.SorobanAuthorizationEntry[], wallet: string, kp: Keypair | Keypair[], ruleIds: number[]) {
  const { latestLedger: sequence } = await server.getHealth();
  return Promise.all(
    entries.map((e) =>
      e.credentials.type === 'sorobanCredentialsSourceAccount'
        ? e
        : authorizeEntry(e, async (_pre, payload) => ({ signatureScVal: authPayload(wallet, kp, Buffer.from(payload), ruleIds) }), sequence + 100, PASSPHRASE),
    ),
  );
}

export function transferOp(wallet: string, dest: string, amount: bigint, auth?: xdr.SorobanAuthorizationEntry[]): xdr.Operation {
  return Operation.invokeContractFunction({
    contract: XLM_SAC,
    function: 'transfer',
    args: [addr(wallet), addr(dest), nativeToScVal(amount, { type: 'i128' })],
    ...(auth ? { auth } : {}),
  });
}

/** Any call made by the wallet itself (`add_context_rule`, ...). */
export function walletCallOp(wallet: string, fn: string, args: xdr.ScVal[], auth?: xdr.SorobanAuthorizationEntry[]): xdr.Operation {
  return Operation.invokeContractFunction({ contract: wallet, function: fn, args, ...(auth ? { auth } : {}) });
}

export interface WalletSigner {
  wallet: string;
  /** One key, or several rule signers signing together. */
  key: Keypair | Keypair[];
  ruleId: number;
}

export async function recordAndSign(payer: Keypair, w: WalletSigner, op: xdr.Operation) {
  const src = await server.getAccount(payer.publicKey());
  const sim = await server.simulateTransaction(txFor(src, op));
  if (rpc.Api.isSimulationError(sim)) throw new Error(`record sim: ${sim.error.split('\n')[0]}`);
  const auth = await signWalletEntries(sim.result?.auth ?? [], w.wallet, w.key, [w.ruleId]);
  return { sim, auth };
}

/**
 * Wallet-authorized call through the normal path: record sim, sign, enforce re-sim, assemble.
 * `build(auth)` must return the same op with `auth` attached.
 */
export async function walletInvoke(payer: Keypair, w: WalletSigner, build: (auth?: xdr.SorobanAuthorizationEntry[]) => xdr.Operation, label: string): Promise<Landed> {
  const { auth } = await recordAndSign(payer, w, build());
  const src = await server.getAccount(payer.publicKey());
  const tx = txFor(src, build(auth));
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(`${label}: enforce sim rejected ${JSON.stringify(contractErrors(sim.events))}`);
  }
  const landed = await submit(rpc.assembleTransaction(tx, sim).build(), [payer], label);
  if (landed.status !== 'SUCCESS') throw new Error(`${label}: ${landed.status} ${landed.hash}`);
  return landed;
}

/** Dry run: signs and enforce-simulates a wallet call without submitting. Returns the policy code if refused. */
export async function enforceSim(payer: Keypair, c: Contracts, w: WalletSigner, build: (auth?: xdr.SorobanAuthorizationEntry[]) => xdr.Operation) {
  const { auth } = await recordAndSign(payer, w, build());
  const sim = await server.simulateTransaction(txFor(await server.getAccount(payer.publicKey()), build(auth)));
  return rpc.Api.isSimulationError(sim) ? { ok: false, code: errorCodeFrom(sim.events, c.policy) } : { ok: true, code: undefined };
}

export const pay = (payer: Keypair, w: WalletSigner, dest: string, amount: bigint, label: string) =>
  walletInvoke(payer, w, (auth) => transferOp(w.wallet, dest, amount, auth), label);

export function baseOf(dest: string): string {
  return dest.startsWith('M') ? StrKey.encodeEd25519PublicKey(StrKey.decodeMed25519PublicKey(dest).subarray(0, 32)) : dest;
}

function dataKey(contract: string, key: xdr.ScVal, durability: xdr.ContractDataDurability): xdr.LedgerKey {
  return xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract: new Address(contract).toScAddress(), key, durability }));
}

/** Doppel `Fp`/`Suf` prints of a strkey: first 4 + last 4 ASCII, kind char code, last 4 ASCII. */
export function prints(k: string) {
  return { fp: Buffer.from(k.slice(0, 4) + k.slice(-4), 'ascii'), kind: k.charCodeAt(0), suf: Buffer.from(k.slice(-4), 'ascii') };
}

export const fpKey = (c: Contracts, wallet: string, strkey: string): xdr.LedgerKey =>
  dataKey(c.policy, xdr.ScVal.scvVec([sym('Fp'), addr(wallet), xdr.ScVal.scvBytes(prints(strkey).fp)]), xdr.ContractDataDurability.persistent);

export const threatKey = (c: Contracts, base: string): xdr.LedgerKey =>
  dataKey(c.registry, xdr.ScVal.scvVec([sym('Threat'), addr(base)]), xdr.ContractDataDurability.temporary);

/** Keys `check_destination` reads for `dest` before it can reject (doppel-policy lib.rs). */
export function destKeys(c: Contracts, wallet: string, dest: string): xdr.LedgerKey[] {
  const P = xdr.ContractDataDurability.persistent;
  const base = baseOf(dest);
  const keys = [dataKey(c.policy, xdr.ScVal.scvVec([sym('Allow'), addr(wallet), addr(base)]), P)];
  for (const k of dest === base ? [base] : [base, dest]) {
    const p = prints(k);
    keys.push(fpKey(c, wallet, k));
    keys.push(dataKey(c.policy, xdr.ScVal.scvVec([sym('Suf'), addr(wallet), xdr.ScVal.scvU32(p.kind), xdr.ScVal.scvBytes(p.suf)]), P));
  }
  keys.push(threatKey(c, base));
  return keys;
}

export interface FailedProof {
  landed: Landed;
  code: number | undefined;
  errors: ReturnType<typeof contractErrors>;
}

/** Policy `Params(account, rule)` key; read when a removal targets a rule other than the authorizing one. */
export const paramsKey = (c: Contracts, wallet: string, ruleId: number): xdr.LedgerKey =>
  dataKey(c.policy, xdr.ScVal.scvVec([sym('Params'), addr(wallet), xdr.ScVal.scvU32(ruleId)]), xdr.ContractDataDurability.persistent);

/** Policy `Decoder(contract, fn)` key, read for any non-built-in call before strict mode refuses it. */
export const decoderKey = (c: Contracts, contract: string, fn: string): xdr.LedgerKey =>
  dataKey(c.policy, xdr.ScVal.scvVec([sym('Decoder'), addr(contract), sym(fn)]), xdr.ContractDataDurability.persistent);

/**
 * Lands a wallet-authorized call the policy rejects as an on-chain FAILED tx (research 05
 * section 3.2): our own fee payer, no simulation of the final tx, hand-built footprint.
 * `sibling` is a destination the wallet can pay; its enforce sim supplies the __check_auth keys.
 */
export async function failCall(
  payer: Keypair,
  c: Contracts,
  w: WalletSigner,
  build: (auth?: xdr.SorobanAuthorizationEntry[]) => xdr.Operation,
  sibling: string,
  extraReadOnly: xdr.LedgerKey[],
  label: string,
  /** Signers for the sibling, when the failing signer set would itself be refused (#3901). */
  siblingSigner: WalletSigner = w,
): Promise<FailedProof> {
  const rec = await recordAndSign(payer, w, build());
  const sibRec = await recordAndSign(payer, siblingSigner, transferOp(w.wallet, sibling, 1n));
  let src = await server.getAccount(payer.publicKey());
  const sibSim = await server.simulateTransaction(txFor(src, transferOp(w.wallet, sibling, 1n, sibRec.auth)));
  if (rpc.Api.isSimulationError(sibSim)) throw new Error(`${label}: sibling enforce sim ${sibSim.error.split('\n')[0]}`);
  if (!rpc.Api.isSimulationSuccess(rec.sim)) throw new Error(`${label}: record sim has no result`);

  const siblingNonce = sibRec.auth.map((e) => credsOf(e.credentials)?.nonce).find((n) => n !== undefined);
  const plan = planFootprint({
    failing: rec.sim.transactionData.build(),
    failingMinFee: BigInt(rec.sim.minResourceFee),
    sibling: sibSim.transactionData.build(),
    siblingMinFee: BigInt(sibSim.minResourceFee),
    extraReadOnly,
    siblingNonce,
  });

  src = await server.getAccount(payer.publicKey());
  const tx = new TransactionBuilder(src, { fee: (100n + plan.resourceFee).toString(), networkPassphrase: PASSPHRASE })
    .setSorobanData(sorobanData(plan))
    .addOperation(build(rec.auth))
    .setTimeout(120)
    .build();
  const landed = await submit(tx, [payer], label);
  const misses = footprintMisses(landed.diagnosticEventsXdr);
  if (misses.length) throw new Error(`${label}: footprint miss ${landed.hash}: ${misses[0]}`);
  return { landed, code: errorCodeFrom(landed.diagnosticEventsXdr, c.policy), errors: contractErrors(landed.diagnosticEventsXdr) };
}

export const failTransfer = (payer: Keypair, c: Contracts, w: WalletSigner, dest: string, sibling: string, amount: bigint, label: string, siblingSigner: WalletSigner = w) =>
  failCall(payer, c, w, (auth) => transferOp(w.wallet, dest, amount, auth), sibling, destKeys(c, w.wallet, dest), label, siblingSigner);

/** Read-only contract call through simulation (no fee, no signature). */
export async function readCall(source: string, contract: string, fn: string, args: xdr.ScVal[]): Promise<xdr.ScVal> {
  const sim = await server.simulateTransaction(txFor(new Account(source, '0'), Operation.invokeContractFunction({ contract, function: fn, args })));
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) throw new Error(`read ${fn}: ${rpc.Api.isSimulationError(sim) ? sim.error.split('\n')[0] : 'no result'}`);
  return sim.result.retval;
}
