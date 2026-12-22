/**
 * Records real testnet `{func, auth}` payloads for the /wallet/relay allowlist tests.
 * Deploys an OZ v0.8 wallet the way Smart Account Kit's shared deployer does, installs Doppel with
 * add_policy, pays from the wallet, and captures negatives. Friendbot funds throwaway accounts; the blocked
 * case lists a random key with ATTESTOR_SECRET (root .env).
 * Usage: bun scripts/record-relay-fixtures.ts
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import '../dotenv.ts';
import { join } from 'node:path';
import {
  Address,
  Asset,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  authorizeEntry,
  hash,
  nativeToScVal,
  rpc,
  xdr,
  type Account,
} from '@stellar/stellar-sdk';

// The registry client loads app config, which requires DATABASE_URL; this script never touches the DB.
process.env.DATABASE_URL ||= 'postgresql://unused:unused@127.0.0.1:1/unused';
const registry = await import('../src/lib/stellar/registry.ts');
const { httpOption } = await import('../src/lib/stellar/rpc.ts');
const { POLICY_CONTRACT_ID, REGISTRY_CONTRACT_ID } = await import('../src/config/main-config.ts');
// The deployed registry's wasm (for the negative "other wasm" deploy) comes from the canonical deployment record.
const DEPLOYMENT = JSON.parse(readFileSync(join(import.meta.dir, '..', '..', 'deployments', 'testnet.json'), 'utf8')) as {
  contracts: { registry: { wasmSha256: string } };
};

const RPC_URL = 'https://soroban-testnet.stellar.org';
const PASSPHRASE = Networks.TESTNET;
const OUT = join(import.meta.dir, '..', 'test', 'fixtures', 'relay');
const C = {
  accountWasm: 'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1',
  registryWasm: DEPLOYMENT.contracts.registry.wasmSha256,
  verifier: 'CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4',
  threshold: 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S',
  policy: POLICY_CONTRACT_ID,
  registry: REGISTRY_CONTRACT_ID,
  xlm: Asset.native().contractId(PASSPHRASE),
};
const server = new rpc.Server(RPC_URL, httpOption(RPC_URL));

const sym = (s: string) => xdr.ScVal.scvSymbol(s);
const entry = (k: string, v: xdr.ScVal) => new xdr.ScMapEntry({ key: sym(k), val: v });
const addr = (a: string) => new Address(a).toScVal();
const b64 = (x: { toXDR(f: 'base64'): string }) => x.toXDR('base64');

// OZ Signer::External(verifier, pubkey) and AuthPayload, as in doppel/research/spikes/proofs/doppel-proofs.mjs.
const signerScVal = (pub: Uint8Array) => xdr.ScVal.scvVec([sym('External'), addr(C.verifier), xdr.ScVal.scvBytes(Buffer.from(pub))]);
function authPayload(wallet: string, kp: Keypair, payload: Buffer, ruleIds: number[]): xdr.ScVal {
  const ids = xdr.ScVal.scvVec(ruleIds.map((i) => xdr.ScVal.scvU32(i)));
  const preimage = xdr.ScVal.scvMap([
    entry('account', addr(wallet)),
    entry('context_rule_ids', ids),
    entry('signature_payload', xdr.ScVal.scvBytes(payload)),
  ]);
  const sig = kp.sign(hash(preimage.toXDR()));
  return xdr.ScVal.scvMap([
    entry('context_rule_ids', ids),
    entry('signers', xdr.ScVal.scvMap([new xdr.ScMapEntry({ key: signerScVal(kp.rawPublicKey()), val: xdr.ScVal.scvBytes(Buffer.from(sig)) })])),
  ]);
}
// DoppelParams {require_all_signers, suffix_rule, use_registry, strict, known: Option<Vec<Address>>}; map keys sorted.
// require_all_signers is false unless a wallet deliberately opts in (contract default since the N7 redeploy).
const doppelParams = () =>
  xdr.ScVal.scvMap([
    entry('known', xdr.ScVal.scvVoid()),
    entry('require_all_signers', xdr.ScVal.scvBool(false)),
    entry('strict', xdr.ScVal.scvBool(false)),
    entry('suffix_rule', xdr.ScVal.scvBool(true)),
    entry('use_registry', xdr.ScVal.scvBool(true)),
  ]);

const txFor = (src: Account, op: xdr.Operation) =>
  new TransactionBuilder(src, { fee: '100', networkPassphrase: PASSPHRASE }).addOperation(op).setTimeout(120).build();

// js-xdr v5 (SDK 17): union arms are properties.
function hostFn(op: xdr.Operation): xdr.HostFunction {
  return (op.body as unknown as { invokeHostFunctionOp: { hostFunction: xdr.HostFunction } }).invokeHostFunctionOp.hostFunction;
}

async function simulate(src: Account, op: xdr.Operation) {
  const sim = await server.simulateTransaction(txFor(src, op));
  if (rpc.Api.isSimulationError(sim)) throw new Error(`simulation failed: ${sim.error.split('\n')[0]}`);
  return sim;
}

/** Enforce-simulate the op with its signed auth, then assemble, sign with the payer and submit. */
async function submit(payer: Keypair, func: xdr.HostFunction, auth: xdr.SorobanAuthorizationEntry[]) {
  const src = await server.getAccount(payer.publicKey());
  const tx = txFor(src, Operation.invokeHostFunction({ func, auth }));
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`enforce simulation failed: ${sim.error.split('\n')[0]}`);
  const ready = rpc.assembleTransaction(tx, sim).build();
  ready.sign(payer);
  const sent = await server.sendTransaction(ready);
  if (sent.status !== 'PENDING') throw new Error(`send ${sent.status}`);
  const res = await server.pollTransaction(sent.hash, { attempts: 30 });
  if (res.status !== 'SUCCESS') throw new Error(`tx ${sent.hash} ${res.status}`);
  return { hash: sent.hash, res: res as rpc.Api.GetSuccessfulTransactionResponse, minResourceFee: sim.minResourceFee };
}

async function signWallet(entries: xdr.SorobanAuthorizationEntry[], wallet: string, kp: Keypair) {
  const { sequence } = await server.getLatestLedger();
  return Promise.all(
    entries.map((e) =>
      (e.credentials as unknown as { type: string }).type === 'sorobanCredentialsSourceAccount'
        ? e
        : authorizeEntry(e, async (_pre, payload) => ({ signatureScVal: authPayload(wallet, kp, Buffer.from(payload), [0]) }), sequence + 100, PASSPHRASE)
    )
  );
}

function write(name: string, data: Record<string, unknown>) {
  writeFileSync(join(OUT, `${name}.json`), `${JSON.stringify(data, null, 2)}\n`);
  console.log(`${name}: ${data.note}${data.txHash ? ` (tx ${data.txHash})` : ''}`);
}

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const payer = Keypair.random(); // pays fees, like the relay's channel account would
  const deployer = Keypair.random(); // SAK's shared deployer: authorizes by signature, never pays
  const signer = Keypair.random(); // the wallet's Ed25519 key
  // The deployer must exist too: the host loads a G signer's account entry to check its thresholds.
  for (const kp of [payer, deployer]) {
    const fb = await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
    if (!fb.ok) throw new Error(`friendbot ${fb.status}`);
  }
  const src = () => server.getAccount(payer.publicKey());
  const { sequence } = await server.getLatestLedger();

  // 1. Deploy (CreateContractV2, OZ account wasm, threshold policy only). The deployer is not the tx source,
  //    so its auth is an address credential signed with its key: the {func, auth} SAK posts to relayerUrl.
  const policies = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: addr(C.threshold), val: xdr.ScVal.scvMap([entry('threshold', xdr.ScVal.scvU32(1))]) }),
  ]);
  const deployOp = Operation.createCustomContract({
    address: new Address(deployer.publicKey()),
    wasmHash: Buffer.from(C.accountWasm, 'hex'),
    salt: randomBytes(32),
    constructorArgs: [xdr.ScVal.scvVec([signerScVal(signer.rawPublicKey())]), policies],
  });
  const depSim = await simulate(await src(), deployOp);
  const depAuth = await Promise.all(depSim.result!.auth.map((e) => authorizeEntry(e, deployer, sequence + 100, PASSPHRASE)));
  const dep = await submit(payer, hostFn(deployOp), depAuth);
  const wallet = Address.fromScVal(dep.res.returnValue!).toString();
  write('deploy', {
    note: 'SAK-style shared-deployer deploy of an OZ v0.8 wallet (threshold policy)',
    func: b64(hostFn(deployOp)),
    auth: depAuth.map(b64),
    wallet,
    txHash: dep.hash,
    minResourceFee: dep.minResourceFee,
  });

  // The wallet's instance entry, so tests resolve its executable without network.
  const inst = xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(wallet).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent,
    })
  );
  const walletEntry = (await server.getLedgerEntries(inst)).entries[0]!;
  const regEntry = (
    await server.getLedgerEntries(
      xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({
          contract: new Address(C.registry).toScAddress(),
          key: xdr.ScVal.scvLedgerKeyContractInstance(),
          durability: xdr.ContractDataDurability.persistent,
        })
      )
    )
  ).entries[0]!;
  const sacEntry = (
    await server.getLedgerEntries(
      xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({
          contract: new Address(C.xlm).toScAddress(),
          key: xdr.ScVal.scvLedgerKeyContractInstance(),
          durability: xdr.ContractDataDurability.persistent,
        })
      )
    )
  ).entries[0]!;
  write('instances', {
    note: 'Instance ledger entries of the recorded wallet, the registry (not a wallet) and the native SAC',
    wallet,
    walletInstanceXdr: walletEntry.val.toXDR('base64'),
    registry: C.registry,
    registryInstanceXdr: regEntry.val.toXDR('base64'),
    sac: C.xlm,
    sacInstanceXdr: sacEntry.val.toXDR('base64'),
  });

  // 2. Negative: a classic G account paying through the native SAC (source-account credentials).
  const fundOp = Operation.invokeContractFunction({
    contract: C.xlm,
    function: 'transfer',
    args: [addr(payer.publicKey()), addr(wallet), nativeToScVal(100_0000000n, { type: 'i128' })],
  });
  const fundSim = await simulate(await src(), fundOp);
  const fund = await submit(payer, hostFn(fundOp), fundSim.result!.auth);
  write('neg_g_transfer', {
    note: 'Transfer from a G account with source-account credentials (rejected: not a wallet, source creds)',
    func: b64(hostFn(fundOp)),
    auth: fundSim.result!.auth.map(b64),
    txHash: fund.hash,
  });

  // 3. add_policy: install Doppel on the existing wallet (rule 0), signed by the wallet's key.
  const addOp = Operation.invokeContractFunction({
    contract: wallet,
    function: 'add_policy',
    args: [xdr.ScVal.scvU32(0), addr(C.policy), doppelParams()],
  });
  const addSim = await simulate(await src(), addOp);
  const addAuth = await signWallet(addSim.result!.auth, wallet, signer);
  const added = await submit(payer, hostFn(addOp), addAuth);
  write('add_policy', {
    note: 'wallet.add_policy(0, Doppel policy, DoppelParams), signed by the wallet',
    func: b64(hostFn(addOp)),
    auth: addAuth.map(b64),
    wallet,
    txHash: added.hash,
    minResourceFee: added.minResourceFee,
  });

  // 4. Transfer from the wallet through the native SAC.
  const dest = Keypair.random().publicKey();
  const payOp = Operation.invokeContractFunction({
    contract: C.xlm,
    function: 'transfer',
    args: [addr(wallet), addr(dest), nativeToScVal(5_0000000n, { type: 'i128' })],
  });
  const paySim = await simulate(await src(), payOp);
  const payAuth = await signWallet(paySim.result!.auth, wallet, signer);
  const paid = await submit(payer, hostFn(payOp), payAuth);
  write('transfer', {
    note: 'Native SAC transfer of 5 XLM from the wallet (Doppel installed), signed by the wallet',
    func: b64(hostFn(payOp)),
    auth: payAuth.map(b64),
    wallet,
    txHash: paid.hash,
    minResourceFee: paid.minResourceFee,
  });

  // 5. execute(policy, allow, [wallet, dest]): the false-positive override path.
  const allowOp = Operation.invokeContractFunction({
    contract: wallet,
    function: 'execute',
    args: [addr(C.policy), sym('allow'), xdr.ScVal.scvVec([addr(wallet), addr(Keypair.random().publicKey())])],
  });
  const allowSim = await simulate(await src(), allowOp);
  const allowAuth = await signWallet(allowSim.result!.auth, wallet, signer);
  const allowed = await submit(payer, hostFn(allowOp), allowAuth);
  write('execute_allow', {
    note: 'wallet.execute(Doppel policy, allow, [wallet, dest]), signed by the wallet',
    func: b64(hostFn(allowOp)),
    auth: allowAuth.map(b64),
    wallet,
    txHash: allowed.hash,
  });

  // 6. Blocked by Doppel: a wallet transfer to a registry-listed address. Record-mode sim and signature
  //    succeed; the enforce simulation fails with #3903 KnownPoisoner.
  // A throwaway random key listed for one day with the attestor key (as the live registry test does).
  const poisoner = Keypair.random().publicKey();
  const listedTx = (await registry.report([poisoner], 17_280, 1)).txHash;
  const badPayOp = Operation.invokeContractFunction({
    contract: C.xlm,
    function: 'transfer',
    args: [addr(wallet), addr(poisoner), nativeToScVal(1_0000000n, { type: 'i128' })],
  });
  const badPaySim = await simulate(await src(), badPayOp);
  const badPayAuth = await signWallet(badPaySim.result!.auth, wallet, signer);
  const enforce = await server.simulateTransaction(txFor(await src(), Operation.invokeHostFunction({ func: hostFn(badPayOp), auth: badPayAuth })));
  if (!rpc.Api.isSimulationError(enforce)) throw new Error('expected the policy to reject a transfer to a listed poisoner');
  write('blocked_known_poisoner', {
    note: 'Wallet transfer to a registry-listed address: enforce simulation fails with Doppel #3903',
    listedTx,
    func: b64(hostFn(badPayOp)),
    auth: badPayAuth.map(b64),
    wallet,
    simulationError: enforce.error.split('\n')[0],
    simulationEvents: (enforce.events ?? []).map((e) => e.toXDR('base64')),
  });

  // 7. Custom-deployer deploy, SAK's `{xdr}` path: the payer deploys and signs the prepared envelope itself
  //    (source-account credentials are legitimate here because the user's account is the tx source).
  const ownDeploy = Operation.createCustomContract({
    address: new Address(payer.publicKey()),
    wasmHash: Buffer.from(C.accountWasm, 'hex'),
    salt: randomBytes(32),
    constructorArgs: [xdr.ScVal.scvVec([signerScVal(signer.rawPublicKey())]), policies],
  });
  const prepared = await server.prepareTransaction(txFor(await src(), ownDeploy));
  prepared.sign(payer);
  write('xdr_deploy', {
    note: 'Signed custom-deployer deploy envelope (SAK {xdr} path), not submitted',
    xdr: prepared.toEnvelope().toXDR('base64'),
    source: payer.publicKey(),
  });

  // 8. Negative: deploying a different wasm (our registry) with the same SAK-style deployer auth. Simulated only.
  const badDeploy = Operation.createCustomContract({
    address: new Address(deployer.publicKey()),
    wasmHash: Buffer.from(C.registryWasm, 'hex'),
    salt: randomBytes(32),
    constructorArgs: [addr(payer.publicKey()), addr(payer.publicKey()), xdr.ScVal.scvU32(17_280)],
  });
  const badSim = await simulate(await src(), badDeploy);
  const badAuth = await Promise.all(badSim.result!.auth.map((e) => authorizeEntry(e, deployer, sequence + 100, PASSPHRASE)));
  write('neg_other_wasm', {
    note: 'CreateContractV2 of a non-wallet wasm (the registry), simulated only (rejected: wasm not allowed)',
    func: b64(hostFn(badDeploy)),
    auth: badAuth.map(b64),
  });

  // 9. Negative: calling an arbitrary contract function (registry.is_listed). Simulated only.
  const otherOp = Operation.invokeContractFunction({ contract: C.registry, function: 'is_listed', args: [addr(wallet)] });
  await simulate(await src(), otherOp);
  write('neg_other_call', {
    note: 'registry.is_listed, a call outside the allowlist (rejected)',
    func: b64(hostFn(otherOp)),
    auth: [],
  });

}

await main();
