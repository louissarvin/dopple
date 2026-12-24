import { compareAddresses, muxAddress } from '@doppel/check';
import { Keypair, Operation, nativeToScVal, rpc, scValToNative, xdr } from '@stellar/stellar-sdk';
import { randomInt } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { accountExists, classic, createAccount, friendbot, invoke, ledgerbook, server, totalFees, txFor, waitForLedger, type Landed } from './chain.ts';
import { contractEventsFromMeta, errorCodeFrom, type ContractEventT } from './diagnostics.ts';
import {
  CANONICAL_UPGRADE_DELAY,
  CENSUS_CASE6,
  DEMO_UPGRADE_DELAY,
  INSTALL,
  LEARN_FLOOR,
  LOCAL,
  N1,
  EXTEND_LEDGERS,
  NETWORK,
  OZ,
  PASSPHRASE,
  PATHS,
  RPC_URL,
  VARIANT_STRONG,
  XLM_SAC,
  expertContract,
  expertTx,
  sdkVersion,
} from './config.ts';
import { buildDefault, buildPolicyV1, cliVersion, ensureGrinder, grind } from './grind.ts';
import { RunKeys } from './keys.ts';
import { bootstrapLocal } from './bootstrap.ts';
import { codeKey, contractDataValue, deploy, executableOf, extend, instanceKey, readEntry, upload } from './ledger.ts';
import { fail, log } from './log.ts';
import { claim, type ClaimInput } from './claims.ts';
import { ProofsFile, type ProofT, type ProofTxT } from './schema.ts';
import { x402Abort } from './x402.ts';
import {
  addr,
  decoderKey,
  deployWalletOp,
  failCall,
  failTransfer,
  fpKey,
  paramsKey,
  pay,
  policyMap,
  readCall,
  signerScVal,
  threatKey,
  walletCallOp,
  walletInvoke,
  type Contracts,
  type FailedProof,
  type WalletSigner,
} from './wallet.ts';

const PAY = 1_000_000n; // 0.1 XLM, must stay >= LEARN_FLOOR or payments teach no history
const WALLET_FUNDING = 200_000_000n; // 20 XLM
const X402_VERSION = '2.35.0';

type WalletName = 'A' | 'B' | 'C' | 'D';
const fundOp = (from: string, to: string) =>
  Operation.invokeContractFunction({ contract: XLM_SAC, function: 'transfer', args: [addr(from), addr(to), nativeToScVal(WALLET_FUNDING, { type: 'i128' })] });

type Exp = { status: 'SUCCESS' | 'FAILED'; errorCode: number | null };
const OK: Exp = { status: 'SUCCESS', errorCode: null };
const failed = (code: number): Exp => ({ status: 'FAILED', errorCode: code });

function txRec(l: Landed, label: string, expected: Exp, code: number | null = null): ProofTxT {
  return {
    hash: l.hash,
    label,
    expected,
    actual: { status: l.status, errorCode: code },
    ledger: l.ledger,
    feeCharged: l.feeCharged.toString(),
    url: expertTx(l.hash),
  };
}

/** Asserts a landed failure carries the expected policy code before it is recorded. */
function failedRec(f: FailedProof, label: string, code: number): ProofTxT {
  if (f.landed.status !== 'FAILED' || f.code !== code) {
    throw new Error(`${label}: expected FAILED #${code}, got ${f.landed.status} #${f.code ?? 'none'} (${f.landed.hash}) ${JSON.stringify(f.errors)}`);
  }
  log('proof.failed', { label, hash: f.landed.hash, code: f.code });
  return txRec(f.landed, label, failed(code), f.code);
}

function proof(p: Omit<ProofT, 'txHashes' | 'url' | 'timestamp'> & { url?: string }): ProofT {
  const head = p.txs.find((t) => t.expected.status === p.expected.status && t.expected.errorCode === p.expected.errorCode) ?? p.txs[0];
  return {
    ...p,
    txHashes: p.txs.map((t) => t.hash),
    url: p.url ?? (head ? head.url : expertContract(p.contractIds[0] ?? '')),
    timestamp: new Date().toISOString(),
  };
}

function sharedEnds(a: string, b: string): string {
  const m = compareAddresses(a, b);
  if (!m) return 'no match';
  return `${m.tier} (prefix ${m.pre}, suffix ${m.suf})`;
}

/** Simulates `op` and returns the policy error code, if the simulation fails. */
async function simulateCode(source: Keypair, op: xdr.Operation, contract: string): Promise<{ code: number | undefined; latestLedger: number }> {
  const sim = await server.simulateTransaction(txFor(await server.getAccount(source.publicKey()), op));
  return { code: rpc.Api.isSimulationError(sim) ? errorCodeFrom(sim.events, contract) : undefined, latestLedger: sim.latestLedger };
}

async function main(): Promise<void> {
  if (PAY < LEARN_FLOOR) throw new Error(`PAY ${PAY} is below the policy learning floor ${LEARN_FLOOR}`);
  const started = Date.now();
  const runId = `run-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  const keys = new RunKeys(runId);
  keys.create(['payer', 'admin', 'attestor', 'signerA', 'signerB', 'signerC', 'signerD', 'signerEA', 'signerEB', 'signerFA', 'signerFB', 'agent', 'real']);
  const payer = keys.get('payer');
  const admin = keys.get('admin');
  const attestor = keys.get('attestor');
  log('run', { runId, keysDir: keys.dir, publics: keys.publics() });

  const versions = { stellarCli: await cliVersion(), stellarSdk: sdkVersion(), bun: Bun.version, x402: X402_VERSION };
  log('versions', versions);

  // Step 1: (optionally) build, fund, grind, deploy. Default: the audited artifacts already in contracts/target.
  if (process.argv.includes('--build')) {
    log('build', { policyV1: 'CARGO_TARGET_DIR=target/v1 stellar contract build --package doppel-policy --no-default-features' });
    await buildDefault();
    await buildPolicyV1();
  }
  for (const w of [PATHS.registryWasm, PATHS.policyWasm, PATHS.policyV1Wasm, PATHS.thresholdWasm, PATHS.verifierWasm, PATHS.ozAccountWasm]) {
    if (!existsSync(w)) throw new Error(`missing ${w}; build it or pass --build`);
  }
  await ensureGrinder();
  await friendbot(payer.publicKey());
  log('friendbot', { payer: payer.publicKey(), network: NETWORK });
  if (LOCAL) await bootstrapLocal(payer);

  const REAL = keys.get('real').publicKey();
  const muxId = BigInt(randomInt(100_000_000, 999_999_999));
  const M_REAL = muxAddress(REAL, muxId);
  const suffix = await grind('suffix', REAL, keys.dir);
  const birthday = await grind('birthday', undefined, keys.dir);
  const muxed = await grind('muxed', M_REAL, keys.dir);
  const FAKE = suffix.keys[0]!.public;
  const STRONG_REAL = birthday.keys[0]!.public;
  const STRONG_FAKE = birthday.keys[1]!.public;
  const M_FAKE = muxed.keys[0]!.muxed!;
  const M_FAKE_BASE = muxed.keys[0]!.public;
  const P = CENSUS_CASE6.lookalike;
  const shapes = {
    fake: sharedEnds(FAKE, REAL),
    strong: sharedEnds(STRONG_FAKE, STRONG_REAL),
    muxed: sharedEnds(M_FAKE, M_REAL),
  };
  log('lookalikes', shapes);
  if (!shapes.fake.startsWith('SUFFIX') || !shapes.strong.startsWith('STRONG') || !shapes.muxed.startsWith('STRONG')) {
    throw new Error(`grinder output does not have the expected shapes: ${JSON.stringify(shapes)}`);
  }

  const createOps = [
    createAccount(admin.publicKey(), '50'),
    createAccount(attestor.publicKey(), '50'),
    ...[REAL, FAKE, STRONG_REAL, STRONG_FAKE, M_FAKE_BASE].map((a) => createAccount(a, '1')),
  ];
  const pExisted = await accountExists(P);
  if (!pExisted) createOps.push(createAccount(P, '1'));
  await classic(payer, createOps, 'create admin, attestor, REAL, FAKE, STRONG pair, M lookalike base, P');

  const reg = await upload(payer, PATHS.registryWasm, 'upload registry wasm');
  const v1 = await upload(payer, PATHS.policyV1Wasm, 'upload policy v1 wasm');
  const registry = await deploy(
    payer,
    reg.wasmHash,
    [addr(admin.publicKey()), addr(attestor.publicKey()), xdr.ScVal.scvU32(DEMO_UPGRADE_DELAY)],
    `deploy demo registry (delay ${DEMO_UPGRADE_DELAY}, demo-only)`,
  );
  const policy = await deploy(
    payer,
    v1.wasmHash,
    [addr(admin.publicKey()), addr(registry.id), xdr.ScVal.scvU32(DEMO_UPGRADE_DELAY)],
    `deploy demo policy v1 (upgrade_delay ${DEMO_UPGRADE_DELAY}, demo-only)`,
  );
  const configured = contractEventsFromMeta(policy.landed.resultMetaXdr ?? '').find((e) => e.name === 'configured');
  if (!configured || (configured.data as Record<string, unknown>).upgrade_delay !== DEMO_UPGRADE_DELAY) {
    throw new Error(`policy configured event missing or wrong: ${JSON.stringify(configured)}`);
  }
  const c: Contracts = { policy: policy.id, registry: registry.id };
  log('contracts', { ...c, registryWasm: reg.wasmHash.toString('hex'), policyV1Wasm: v1.wasmHash.toString('hex') });

  const signers = { A: keys.get('signerA'), B: keys.get('signerB'), C: keys.get('signerC'), D: keys.get('signerD') };
  const wallets = {} as Record<WalletName | 'E' | 'F', string>;
  for (const [name, s] of Object.entries(signers) as [WalletName, Keypair][]) {
    const strict = name === 'D';
    const l = await invoke(payer, deployWalletOp(payer.publicKey(), s, c.policy, { strict }), `deploy wallet ${name}${strict ? ' (strict)' : ''}: [threshold(1), doppel]`);
    if (!l.returnValue) throw new Error(`wallet ${name}: no address returned`);
    wallets[name] = String(scValToNative(l.returnValue));
    await invoke(payer, fundOp(payer.publicKey(), wallets[name]), `fund wallet ${name} with 20 XLM via the native SAC`);
  }
  // Wallet E: 1-of-2 rule (key A, key B) for proof 10.
  const eKeys = { A: keys.get('signerEA'), B: keys.get('signerEB') };
  const eDeploy = await invoke(payer, deployWalletOp(payer.publicKey(), [eKeys.A, eKeys.B], c.policy), 'deploy wallet E: keys A and B, 1-of-2, [threshold(1), doppel]');
  if (!eDeploy.returnValue) throw new Error('wallet E: no address returned');
  wallets.E = String(scValToNative(eDeploy.returnValue));
  await invoke(payer, fundOp(payer.publicKey(), wallets.E), 'fund wallet E with 20 XLM via the native SAC');
  // Wallet F: the same 1-of-2 shape with the opt-in require_all_signers = true (proof 10b).
  const fKeys = { A: keys.get('signerFA'), B: keys.get('signerFB') };
  const fDeploy = await invoke(
    payer,
    deployWalletOp(payer.publicKey(), [fKeys.A, fKeys.B], c.policy, { strict: false, requireAllSigners: true }),
    'deploy wallet F: keys A and B, 1-of-2, require_all_signers = true',
  );
  if (!fDeploy.returnValue) throw new Error('wallet F: no address returned');
  wallets.F = String(scValToNative(fDeploy.returnValue));
  await invoke(payer, fundOp(payer.publicKey(), wallets.F), 'fund wallet F with 20 XLM via the native SAC');
  log('wallets', wallets);
  await extend(
    payer,
    [instanceKey(c.registry), codeKey(reg.wasmHash), instanceKey(c.policy), codeKey(v1.wasmHash), ...Object.values(wallets).map(instanceKey)],
    EXTEND_LEDGERS,
    'extend TTL: registry, policy v1, wallets A B C D E F',
  );

  const ci: ClaimInput = {
    real: REAL,
    p: P,
    censusDate: CENSUS_CASE6.date,
    x402Verdict: '',
    liveUntil: 0,
    expires: 0,
    upgradeDelay: DEMO_UPGRADE_DELAY,
    canonicalDelay: CANONICAL_UPGRADE_DELAY,
    proposedAt: 0,
    eta: 0,
    n1Code: N1.code,
    n1Name: N1.name,
  };
  const W = (name: WalletName): WalletSigner => ({ wallet: wallets[name], key: signers[name], ruleId: 0 });
  const proofs: ProofT[] = [];
  const v1Hex = v1.wasmHash.toString('hex');

  // Proof 1: A pays REAL; the policy records its fingerprint.
  const p1 = await pay(payer, W('A'), REAL, PAY, 'A pays REAL');
  const fp = await readEntry(fpKey(c, wallets.A, REAL));
  const fpOwner = fp ? String(contractDataValue(fp.val)) : undefined;
  if (!fp || fpOwner !== REAL) throw new Error(`fingerprint not recorded for REAL (got ${fpOwner})`);
  proofs.push(
    proof({
      id: 1,
      title: 'First payment records a fingerprint',
      claim: claim(1, ci),
      txs: [txRec(p1, 'A pays REAL', OK)],
      expected: OK,
      contractIds: [c.policy, wallets.A],
      wasmHash: v1Hex,
      ledgerEntry: {
        contract: c.policy,
        keyXdr: fp.keyXdr,
        durability: 'persistent',
        liveUntilLedgerSeq: fp.liveUntilLedgerSeq,
        lastModifiedLedgerSeq: fp.lastModifiedLedgerSeq,
        observedAtLedger: fp.latestLedger,
        value: { owner: fpOwner },
      },
      notes: [],
    }),
  );

  // Proof 2: A pays the suffix-only FAKE. Sibling REAL was paid in proof 1.
  const f2 = await failTransfer(payer, c, W('A'), FAKE, REAL, PAY, 'A pays FAKE (suffix lookalike of REAL)');
  proofs.push(
    proof({
      id: 2,
      title: 'Suffix lookalike payment fails on chain',
      claim: claim(2, ci),
      txs: [failedRec(f2, 'A pays FAKE (suffix lookalike of REAL)', 3907)],
      expected: failed(3907),
      contractIds: [c.policy, wallets.A],
      wasmHash: v1Hex,
      notes: [
        'FAKE is a suffix-only lookalike (grind suffix: last 4 equal, first 4 differ), so the policy raises #3907 SuffixLookalike. #3902 needs a STRONG 4+4 hit; see proof 4.',
        'Submitted with our own fee payer, no simulation of the final tx, footprint per research 05 section 3.2.',
      ],
    }),
  );

  // Proof 3: attestor lists P; B, with no history, pays P.
  const report = await invoke(
    attestor,
    Operation.invokeContractFunction({
      contract: c.registry,
      function: 'report',
      args: [xdr.ScVal.scvVec([addr(P)]), xdr.ScVal.scvU32(EXTEND_LEDGERS), xdr.ScVal.scvU32(VARIANT_STRONG)],
    }),
    'attestor reports P to the demo registry',
  );
  const f3 = await failTransfer(payer, c, W('B'), P, REAL, PAY, 'B (no history) pays listed P');
  proofs.push(
    proof({
      id: 3,
      title: 'Registry-listed poisoner blocked with no history (2026-05-11 replay)',
      claim: claim(3, ci),
      txs: [txRec(report, 'attestor reports P', OK), failedRec(f3, 'B (no history) pays listed P', 3903)],
      expected: failed(3903),
      contractIds: [c.registry, c.policy, wallets.B],
      wasmHash: v1Hex,
      notes: [
        `P is the real mainnet lookalike from census case 6 (victim tx ${CENSUS_CASE6.victimTx}); on testnet it ${pExisted ? 'already existed' : 'was created with 1 XLM by this run'}.`,
        'Census label is PROBABLE: the sender is not proven to be a victim, only to match the pattern.',
      ],
    }),
  );

  // Proof 4: agent rule, x402 hook abort, then an on-chain #3902.
  const p4pay = await pay(payer, W('A'), STRONG_REAL, PAY, 'A pays STRONG_REAL (owner, rule 0)');
  const agent = keys.get('agent');
  const ruleArgs = [
    xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('CallContract'), addr(XLM_SAC)]),
    xdr.ScVal.scvString('agent'),
    xdr.ScVal.scvVoid(),
    xdr.ScVal.scvVec([signerScVal(agent.rawPublicKey())]),
    policyMap(c.policy),
  ];
  const ruleTx = await walletInvoke(payer, W('A'), (auth) => walletCallOp(wallets.A, 'add_context_rule', ruleArgs, auth), 'A adds agent rule CallContract(XLM SAC)');
  const rule = ruleTx.returnValue ? (scValToNative(ruleTx.returnValue) as { id: number }) : undefined;
  if (rule?.id === undefined) throw new Error('add_context_rule returned no rule id');
  const agentW: WalletSigner = { wallet: wallets.A, key: agent, ruleId: Number(rule.id) };
  const x402 = await x402Abort({ payTo: STRONG_FAKE, wallet: wallets.A, agent, ruleId: agentW.ruleId, history: [REAL, STRONG_REAL] });
  ci.x402Verdict = x402.hook.verdict;
  log('x402.aborted', { payTo: x402.hook.payTo, verdict: x402.hook.verdict, error: x402.error });
  const f4 = await failTransfer(payer, c, agentW, STRONG_FAKE, STRONG_REAL, PAY, 'agent transfer A -> STRONG_FAKE (rule agent)');
  proofs.push(
    proof({
      id: 4,
      title: 'Agent path: x402 hook aborts before signing, direct transfer fails with #3902',
      claim: claim(4, ci),
      txs: [
        txRec(p4pay, 'A pays STRONG_REAL (owner, rule 0)', OK),
        txRec(ruleTx, `A adds agent rule ${agentW.ruleId}: CallContract(XLM SAC), agent Ed25519 signer, [threshold(1), doppel]`, OK),
        failedRec(f4, 'agent transfer A -> STRONG_FAKE', 3902),
      ],
      expected: failed(3902),
      contractIds: [c.policy, wallets.A, XLM_SAC],
      wasmHash: v1Hex,
      offchain: { x402 },
      notes: [
        'STRONG_REAL and STRONG_FAKE are a birthday pair (two fresh keys sharing first 4 + last 4). This is labeled: it costs about 2^16 keys, not the cost of matching a fixed target with 4+4.',
        'Spending-limit agent rule skipped: it needs a separate OZ spending-limit policy deployment and its own install params, outside the Doppel claim. The agent rule is scoped to CallContract(XLM SAC) instead.',
      ],
    }),
  );

  // Proof 5: v1 lets the M lookalike through; one upgrade blocks it on every wallet.
  const names = ['A', 'B', 'C'] as const;
  const p5: ProofTxT[] = [];
  for (const n of names) {
    p5.push(txRec(await pay(payer, W(n), M_REAL, PAY, `${n} pays M_REAL (v1)`), `${n} pays M_REAL (v1)`, OK));
    p5.push(txRec(await pay(payer, W(n), M_FAKE, PAY, `${n} pays M_FAKE (v1 passes)`), `${n} pays M_FAKE (v1 has no muxed rule, passes)`, OK));
  }
  const v2 = await upload(payer, PATHS.policyWasm, 'upload policy v2 (default build) wasm');
  const v2Hex = v2.wasmHash.toString('hex');
  const policyCall = (fn: string, args: xdr.ScVal[] = []) => Operation.invokeContractFunction({ contract: c.policy, function: fn, args });
  const propose = await invoke(admin, policyCall('propose_upgrade', [xdr.ScVal.scvBytes(v2.wasmHash)]), 'admin propose_upgrade(v2)');
  const proposed = contractEventsFromMeta(propose.resultMetaXdr ?? '').find((e) => e.name === 'upgrade_proposed');
  const eta = Number((proposed?.data as Record<string, unknown> | undefined)?.eta);
  if (!proposed || (proposed.data as Record<string, unknown>).wasm_hash !== v2Hex || eta !== propose.ledger + DEMO_UPGRADE_DELAY) {
    throw new Error(`upgrade_proposed event missing or wrong: ${JSON.stringify(proposed)}`);
  }
  ci.proposedAt = propose.ledger;
  ci.eta = eta;
  // The timelock is enforced: executing now must fail in simulation with #3912.
  const early = await simulateCode(admin, policyCall('execute_upgrade'), c.policy);
  if (early.code !== 3912) throw new Error(`execute_upgrade before eta: expected #3912, got ${JSON.stringify(early)}`);
  log('timelock.early', { eta, ...early });
  await waitForLedger(eta);
  const execute = await invoke(admin, policyCall('execute_upgrade'), 'admin execute_upgrade after the delay');
  const upgraded = contractEventsFromMeta(execute.resultMetaXdr ?? '').find((e) => e.name === 'upgraded');
  const live = (await executableOf(c.policy)).wasmHash;
  if (live !== v2Hex || !upgraded) throw new Error(`policy executable ${live} after execute_upgrade, expected ${v2Hex}`);
  await extend(payer, [codeKey(v2.wasmHash), instanceKey(c.policy)], EXTEND_LEDGERS, 'extend TTL: policy v2 code');
  p5.push(txRec(propose, `admin propose_upgrade(v2) at ledger ${propose.ledger}, eta ${eta}`, OK));
  p5.push(txRec(execute, `admin execute_upgrade at ledger ${execute.ledger} (eta ${eta})`, OK));
  for (const n of names) {
    const f = await failTransfer(payer, c, W(n), M_FAKE, M_REAL, PAY, `${n} pays M_FAKE after upgrade`);
    p5.push(failedRec(f, `${n} pays M_FAKE after upgrade`, 3904));
  }
  for (const n of names) {
    p5.push(txRec(await pay(payer, W(n), M_REAL, PAY, `${n} pays M_REAL after upgrade`), `${n} pays M_REAL after upgrade (still passes)`, OK));
  }
  const ev = (txHash: string, e: ContractEventT) => ({ txHash, contract: e.contract, name: e.name, data: e.data as Record<string, unknown> });
  proofs.push(
    proof({
      id: 5,
      title: 'One timelocked upgrade patches every installed wallet',
      claim: claim(5, ci),
      txs: [txRec(policy.landed, `deploy demo policy v1 with upgrade_delay ${DEMO_UPGRADE_DELAY} (demo-only)`, OK), ...p5],
      expected: failed(3904),
      contractIds: [c.policy, wallets.A, wallets.B, wallets.C],
      wasmHash: v2Hex,
      events: [ev(policy.landed.hash, configured), ev(propose.hash, proposed), ev(execute.hash, upgraded)],
      offchain: { executeBeforeEta: { simulatedAtLedger: early.latestLedger, eta, errorCode: early.code, note: 'simulation only, not submitted' } },
      notes: [
        `upgrade_delay ${DEMO_UPGRADE_DELAY} ledgers is demo-only; the canonical deployment uses ${CANONICAL_UPGRADE_DELAY} (about 1 day).`,
        `v1 wasm ${v1Hex} (built with --no-default-features, muxed rule off); v2 wasm ${v2Hex} (default build).`,
        `M_REAL = REAL muxed with id ${muxId}; M_FAKE is a ground STRONG M lookalike on a fresh base, memo id ${muxed.keys[0]!.memo_id}.`,
      ],
    }),
  );

  // Proof 6: the registry listing's TTL is the threat lifetime.
  const threat = await readEntry(threatKey(c, P));
  if (!threat) throw new Error('Threat(P) entry not found');
  const tv = contractDataValue(threat.val) as Record<string, number>;
  ci.liveUntil = threat.liveUntilLedgerSeq;
  ci.expires = Number(tv.expires);
  proofs.push(
    proof({
      id: 6,
      title: 'Registry entry TTL is the threat lifetime',
      claim: claim(6, ci),
      txs: [txRec(report, 'attestor reports P', OK)],
      expected: OK,
      contractIds: [c.registry],
      wasmHash: reg.wasmHash.toString('hex'),
      url: expertContract(c.registry),
      ledgerEntry: {
        contract: c.registry,
        keyXdr: threat.keyXdr,
        durability: 'temporary',
        liveUntilLedgerSeq: threat.liveUntilLedgerSeq,
        lastModifiedLedgerSeq: threat.lastModifiedLedgerSeq,
        observedAtLedger: threat.latestLedger,
        value: { expires: Number(tv.expires), first_seen: Number(tv.first_seen), last_seen: Number(tv.last_seen), variant: Number(tv.variant) },
      },
      notes: [],
    }),
  );

  // Proof 7: the owner exits. Doppel can only block, never trap.
  const f7 = await failTransfer(payer, c, W('C'), FAKE, REAL, PAY, 'C pays FAKE with Doppel installed');
  const f7Rec = failedRec(f7, 'C pays FAKE with Doppel installed', 3907);
  const policyId = Number(scValToNative(await readCall(payer.publicKey(), wallets.C, 'get_policy_id', [addr(c.policy)])));
  const exit = await walletInvoke(
    payer,
    W('C'),
    (auth) => walletCallOp(wallets.C, 'remove_policy', [xdr.ScVal.scvU32(0), xdr.ScVal.scvU32(policyId)], auth),
    `C remove_policy(rule 0, Doppel policy id ${policyId})`,
  );
  const rule0 = scValToNative(await readCall(payer.publicKey(), wallets.C, 'get_context_rule', [xdr.ScVal.scvU32(0)])) as { policies: string[] };
  const paramsAfter = scValToNative(await readCall(payer.publicKey(), c.policy, 'params', [addr(wallets.C), xdr.ScVal.scvU32(0)]));
  if (rule0.policies.includes(c.policy)) throw new Error('Doppel still on rule 0 after remove_policy');
  const exitPay = await pay(payer, W('C'), FAKE, PAY, 'C pays FAKE after the exit');
  proofs.push(
    proof({
      id: 7,
      title: 'The owner can always exit: Doppel can only block, never trap',
      claim: claim(7, ci),
      txs: [
        f7Rec,
        txRec(exit, `C remove_policy(rule 0, Doppel policy id ${policyId}), signed by the rule signer`, OK),
        txRec(exitPay, 'C pays FAKE after the exit (threshold policy only)', OK),
      ],
      expected: OK,
      url: expertTx(exit.hash),
      contractIds: [c.policy, wallets.C, OZ.threshold],
      wasmHash: v2Hex,
      offchain: { rule0PoliciesAfter: rule0.policies, doppelParamsAfter: paramsAfter ?? null },
      notes: ['The exit runs under v2 (after proof 5). Doppel classifies remove_policy as an exit and checks only rule-signer coverage, never the destination rules.'],
    }),
  );

  // Proof 8: a strict wallet refuses a call Doppel cannot decode.
  const execArgs = [addr(c.registry), xdr.ScVal.scvSymbol('extend'), xdr.ScVal.scvVec([])];
  const execOk = await walletInvoke(payer, W('A'), (auth) => walletCallOp(wallets.A, 'execute', execArgs, auth), 'A (not strict) execute(registry, "extend", [])');
  const f8 = await failCall(
    payer,
    c,
    W('D'),
    (auth) => walletCallOp(wallets.D, 'execute', execArgs, auth),
    REAL,
    [decoderKey(c, c.registry, 'extend')],
    'D (strict) execute(registry, "extend", [])',
  );
  proofs.push(
    proof({
      id: 8,
      title: 'Strict mode refuses calls Doppel cannot decode',
      claim: claim(8, ci),
      txs: [txRec(execOk, 'A (not strict) execute(registry, "extend", [])', OK), failedRec(f8, 'D (strict) execute(registry, "extend", [])', 3913)],
      expected: failed(3913),
      contractIds: [c.policy, wallets.D, wallets.A, c.registry],
      wasmHash: v2Hex,
      notes: ['registry.extend needs no auth itself; the wallet authorizes its own execute, and Doppel unwraps the inner call. It has no built-in recipient rule and no decoder entry, so strict mode refuses it.'],
    }),
  );

  // Proof 9: a signer policy can never be removed from a rule Doppel guards (N1 fix).
  const thresholdId = async (wallet: string) =>
    Number(scValToNative(await readCall(payer.publicKey(), wallet, 'get_policy_id', [addr(OZ.threshold)])));
  const removeThreshold = (wallet: string, ruleId: number, id: number) => (auth?: xdr.SorobanAuthorizationEntry[]) =>
    walletCallOp(wallet, 'remove_policy', [xdr.ScVal.scvU32(ruleId), xdr.ScVal.scvU32(id)], auth);
  const label9a = 'B removes the threshold from rule 0 (same rule as Doppel)';
  const f9a = await failCall(payer, c, W('B'), removeThreshold(wallets.B, 0, await thresholdId(wallets.B)), REAL, [paramsKey(c, wallets.B, 0)], label9a);
  const rec9a = failedRec(f9a, label9a, N1.code);
  const label9b = `A, authorized on rule 0, removes the threshold from agent rule ${agentW.ruleId}`;
  const f9b = await failCall(
    payer,
    c,
    W('A'),
    removeThreshold(wallets.A, agentW.ruleId, await thresholdId(wallets.A)),
    REAL,
    [paramsKey(c, wallets.A, agentW.ruleId)],
    label9b,
  );
  const rec9b = failedRec(f9b, label9b, N1.code);
  const rulesAfter: Record<string, string[]> = {};
  for (const [w, id, name] of [[wallets.B, 0, 'B rule 0'], [wallets.A, agentW.ruleId, `A rule ${agentW.ruleId}`]] as const) {
    const r = scValToNative(await readCall(payer.publicKey(), w, 'get_context_rule', [xdr.ScVal.scvU32(id)])) as { policies: string[] };
    if (!r.policies.includes(OZ.threshold) || !r.policies.includes(c.policy)) throw new Error(`${name} lost a policy: ${r.policies.join(',')}`);
    rulesAfter[name] = r.policies;
  }
  proofs.push(
    proof({
      id: 9,
      title: 'A signer policy cannot be removed from a rule Doppel guards (N1)',
      claim: claim(9, ci),
      txs: [rec9a, rec9b],
      expected: failed(N1.code),
      contractIds: [c.policy, wallets.A, wallets.B, OZ.threshold],
      wasmHash: v2Hex,
      offchain: { rulesAfter },
      notes: ['To rearrange a guarded rule the owner removes Doppel first (proof 7), then changes the rest.'],
    }),
  );

  // Proof 10: N7 recovery. Key A of wallet E is lost; key B alone removes it and pays.
  const eB: WalletSigner = { wallet: wallets.E, key: eKeys.B, ruleId: 0 };
  const lostId = Number(scValToNative(await readCall(payer.publicKey(), wallets.E, 'get_signer_id', [signerScVal(eKeys.A.rawPublicKey())])));
  const drop = await walletInvoke(
    payer,
    eB,
    (auth) => walletCallOp(wallets.E, 'remove_signer', [xdr.ScVal.scvU32(0), xdr.ScVal.scvU32(lostId)], auth),
    `E: key B alone removes lost key A (signer id ${lostId})`,
  );
  const ruleE = scValToNative(await readCall(payer.publicKey(), wallets.E, 'get_context_rule', [xdr.ScVal.scvU32(0)])) as { signers: unknown[]; policies: string[] };
  if (ruleE.signers.length !== 1 || !ruleE.policies.includes(c.policy)) throw new Error(`wallet E rule 0 after recovery: ${ruleE.signers.length} signers, policies ${ruleE.policies.join(',')}`);
  const ePay = await pay(payer, eB, REAL, PAY, 'E: key B alone pays REAL 0.1 XLM');

  // 10b: opt-in require_all_signers = true. B alone cannot pay, but can remove the lost key.
  const fB: WalletSigner = { wallet: wallets.F, key: fKeys.B, ruleId: 0 };
  const fBoth: WalletSigner = { wallet: wallets.F, key: [fKeys.A, fKeys.B], ruleId: 0 };
  const label10b = 'F (require_all_signers): key B alone pays REAL';
  const f10b = await failTransfer(payer, c, fB, REAL, REAL, PAY, label10b, fBoth);
  const rec10b = failedRec(f10b, label10b, 3901);
  const fLostId = Number(scValToNative(await readCall(payer.publicKey(), wallets.F, 'get_signer_id', [signerScVal(fKeys.A.rawPublicKey())])));
  const fDrop = await walletInvoke(
    payer,
    fB,
    (auth) => walletCallOp(wallets.F, 'remove_signer', [xdr.ScVal.scvU32(0), xdr.ScVal.scvU32(fLostId)], auth),
    `F: key B alone removes lost key A (signer id ${fLostId})`,
  );
  const ruleF = scValToNative(await readCall(payer.publicKey(), wallets.F, 'get_context_rule', [xdr.ScVal.scvU32(0)])) as { signers: unknown[]; policies: string[] };
  if (ruleF.signers.length !== 1 || !ruleF.policies.includes(c.policy)) throw new Error(`wallet F rule 0 after recovery: ${ruleF.signers.length} signers`);
  const fPay = await pay(payer, fB, REAL, PAY, 'F: key B alone pays REAL 0.1 XLM after the removal');
  proofs.push(
    proof({
      id: 10,
      title: 'Losing one key of a 1-of-2 wallet never freezes it (N7)',
      claim: claim(10, ci),
      txs: [
        txRec(eDeploy, 'deploy wallet E: keys A and B, 1-of-2, [threshold(1), doppel], require_all_signers = false', OK),
        txRec(drop, `E: key B alone removes lost key A (signer id ${lostId})`, OK),
        txRec(ePay, 'E: key B alone pays REAL 0.1 XLM', OK),
        txRec(fDeploy, '10b: deploy wallet F: keys A and B, 1-of-2, require_all_signers = true', OK),
        rec10b,
        txRec(fDrop, `10b: F key B alone removes lost key A (signer id ${fLostId})`, OK),
        txRec(fPay, '10b: F key B alone pays REAL 0.1 XLM after the removal', OK),
      ],
      expected: OK,
      url: expertTx(drop.hash),
      contractIds: [c.policy, wallets.E, wallets.F, OZ.threshold],
      wasmHash: v2Hex,
      offchain: {
        E: { signersAfter: ruleE.signers.length, survivingKey: eKeys.B.publicKey(), policiesAfter: ruleE.policies },
        F: { signersAfter: ruleF.signers.length, survivingKey: fKeys.B.publicKey(), policiesAfter: ruleF.policies },
      },
      notes: ['In the web wallet key A would be a passkey; here both signers are Ed25519 keys driven by the script.', 'Doppel stays installed throughout; only the lost signer is removed.'],
    }),
  );

  const inProofs = new Set(proofs.flatMap((p) => p.txs.map((t) => t.hash)));
  const file = ProofsFile.parse({
    version: 3,
    network: NETWORK,
    passphrase: PASSPHRASE,
    rpcUrl: RPC_URL,
    generatedAt: new Date().toISOString(),
    runSeconds: Math.round((Date.now() - started) / 1000),
    totalFeesStroops: totalFees().toString(),
    versions,
    contracts: {
      registry: { id: c.registry, wasmHash: reg.wasmHash.toString('hex'), delay: DEMO_UPGRADE_DELAY },
      policy: { id: c.policy, v1WasmHash: v1Hex, v2WasmHash: v2Hex, upgradeDelay: DEMO_UPGRADE_DELAY },
      ozAccountWasm: OZ.accountWasm,
      verifier: OZ.verifier,
      threshold: OZ.threshold,
      thresholdWasm: OZ.thresholdWasm,
      xlmSac: XLM_SAC,
    },
    roles: { payer: payer.publicKey(), admin: admin.publicKey(), attestor: attestor.publicKey() },
    wallets,
    installParams: { require_all_signers: INSTALL.requireAllSigners, suffix_rule: INSTALL.suffixRule, use_registry: INSTALL.useRegistry, strictWallets: ['D'], requireAllSignersWallets: ['F'] },
    addresses: {
      REAL: { address: REAL, label: 'fixed real recipient (fresh key)' },
      FAKE: { address: FAKE, label: suffix.label },
      STRONG_REAL: { address: STRONG_REAL, label: `${birthday.label} (first)` },
      STRONG_FAKE: { address: STRONG_FAKE, label: `${birthday.label} (second)` },
      M_REAL: { address: M_REAL, label: `REAL muxed with id ${muxId}` },
      M_FAKE: { address: M_FAKE, label: muxed.label },
      P: { address: P, label: `census case 6 lookalike (${CENSUS_CASE6.date}, PROBABLE)` },
    },
    setupTxs: ledgerbook.filter((t) => !inProofs.has(t.hash)).map((t) => ({ hash: t.hash, label: t.label })),
    proofs,
  });
  mkdirSync(dirname(PATHS.proofs), { recursive: true });
  writeFileSync(PATHS.proofs, `${JSON.stringify(file, null, 2)}\n`);
  log('done', { proofs: PATHS.proofs, runSeconds: file.runSeconds, totalFeesStroops: file.totalFeesStroops, txs: ledgerbook.length });
}

main().catch((e) => {
  const partial = join(PATHS.keys, 'last-failure.json');
  try {
    writeFileSync(partial, JSON.stringify({ at: new Date().toISOString(), error: String(e), ledgerbook }, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 2));
  } catch {
    /* best effort; the error is reported below */
  }
  fail('demo.failed', e);
});

