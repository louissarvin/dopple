import { Operation, hash, nativeToScVal, rpc, scValToNative, xdr } from '@stellar/stellar-sdk';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { classic, createAccount, friendbot, invoke, ledgerbook, server, totalFees, txFor } from '../chain.ts';
import { EXTEND_LEDGERS, LOCAL, OZ, PASSPHRASE, RPC_URL, XLM_SAC, sdkVersion } from '../config.ts';
import { contractErrors } from '../diagnostics.ts';
import { cliVersion } from '../grind.ts';
import { RunKeys } from '../keys.ts';
import { codeKey, deploy, executableOf, extend, instanceKey, upload } from '../ledger.ts';
import { fail, log } from '../log.ts';
import {
  addr,
  deployWalletOp,
  failTransfer,
  pay,
  readCall,
  recordAndSign,
  signerScVal,
  walletCallOp,
  walletInvoke,
  type Contracts,
  type WalletSigner,
} from '../wallet.ts';
import { ALLOWLIST, ALLOWLIST_PROOFS_PATH, DAILY_BUDGET, DOPPEL, PERIOD_LEDGERS, SPENDING_LIMIT, WALLET_FUNDING } from './config.ts';
import { AgentAllowlistFile } from './schema.ts';
import { OK, agentPolicies, entry, failedRec, simulateRefusal, sym, txRec, xlm } from './shared.ts';

const PAY = 10_000_000n;
/** Below Doppel's 0.1 XLM learning floor, so the hand-built footprint of the refused tx needs no history writes. */
const SMALL = 500_000n;

/** `AllowlistParams { recipients }`. */
const allowlistParams = (recipients: string[]): xdr.ScVal => xdr.ScVal.scvMap([entry('recipients', xdr.ScVal.scvVec(recipients.map(addr)))]);

const editOp = (allowlist: string, wallet: string, rule: number, recipient: string, auth?: xdr.SorobanAuthorizationEntry[]) =>
  Operation.invokeContractFunction({ contract: allowlist, function: 'add_recipient', args: [addr(wallet), xdr.ScVal.scvU32(rule), addr(recipient)], ...(auth ? { auth } : {}) });

async function main(): Promise<void> {
  if (LOCAL) throw new Error('the allowlist proofs use the canonical testnet deployment; unset DOPPEL_NETWORK');
  const started = Date.now();
  const keys = new RunKeys(`agent-allowlist-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  keys.create(['payer', 'owner', 'agent', 'merchant', 'stranger', 'newcomer']);
  const payer = keys.get('payer');
  const owner = keys.get('owner');
  const agent = keys.get('agent');
  const [merchant, stranger, newcomer] = (['merchant', 'stranger', 'newcomer'] as const).map((r) => keys.get(r).publicKey()) as [string, string, string];
  log('run', { keysDir: keys.dir, publics: keys.publics() });
  const versions = { stellarCli: await cliVersion(), stellarSdk: sdkVersion(), bun: Bun.version };

  for (const [name, id, want] of [
    ['doppel policy', DOPPEL.policy, DOPPEL.policyWasm],
    ['OZ spending limit', SPENDING_LIMIT.id, SPENDING_LIMIT.wasm],
    ['OZ threshold', OZ.threshold, OZ.thresholdWasm],
  ] as const) {
    const x = await executableOf(id);
    if (x.wasmHash !== want) throw new Error(`${name} ${id} runs ${x.wasmHash}, expected ${want}`);
  }

  await friendbot(payer.publicKey());
  await classic(payer, [merchant, stranger, newcomer].map((a) => createAccount(a, '1')), 'create merchant, stranger and newcomer accounts (1 XLM each)');

  // Deploy the allowlist from the local `stellar contract build` artifact, or reuse DOPPEL_ALLOWLIST_ID.
  if (!existsSync(ALLOWLIST.wasmPath)) throw new Error(`missing ${ALLOWLIST.wasmPath}; run stellar contract build --package doppel-allowlist in contracts/`);
  const wasm = readFileSync(ALLOWLIST.wasmPath);
  const wasmHash = Buffer.from(hash(wasm));
  let allowlist = process.env.DOPPEL_ALLOWLIST_ID ?? '';
  let uploadTx: string | null = null;
  let deployTx: string | null = null;
  if (!allowlist) {
    uploadTx = (await upload(payer, ALLOWLIST.wasmPath, 'upload doppel-allowlist wasm')).landed.hash;
    const d = await deploy(payer, wasmHash, [], 'deploy doppel-allowlist (no admin, no constructor)');
    allowlist = d.id;
    deployTx = d.landed.hash;
  }
  const onChain = await executableOf(allowlist);
  if (onChain.wasmHash !== wasmHash.toString('hex')) throw new Error(`allowlist ${allowlist} runs ${onChain.wasmHash}, local build is ${wasmHash.toString('hex')}`);
  log('allowlist', { id: allowlist, wasmHash: onChain.wasmHash });

  const c: Contracts = { policy: DOPPEL.policy, registry: DOPPEL.registry };
  const deployed = await invoke(payer, deployWalletOp(payer.publicKey(), owner, DOPPEL.policy), 'deploy wallet: owner key on rule 0, [threshold(1), doppel]');
  if (!deployed.returnValue) throw new Error('wallet deploy returned no address');
  const wallet = String(scValToNative(deployed.returnValue));
  await invoke(
    payer,
    Operation.invokeContractFunction({ contract: XLM_SAC, function: 'transfer', args: [addr(payer.publicKey()), addr(wallet), nativeToScVal(WALLET_FUNDING, { type: 'i128' })] }),
    `fund wallet with ${xlm(WALLET_FUNDING)} via the native SAC`,
  );

  const ownerW: WalletSigner = { wallet, key: owner, ruleId: 0 };
  const ruleArgs = [
    xdr.ScVal.scvVec([sym('CallContract'), addr(XLM_SAC)]),
    xdr.ScVal.scvString('agent'),
    xdr.ScVal.scvVoid(),
    xdr.ScVal.scvVec([signerScVal(agent.rawPublicKey())]),
    agentPolicies([[allowlist, allowlistParams([merchant])]]),
  ];
  const ruleLabel = `owner adds agent rule: CallContract(XLM SAC), agent key, [threshold(1), doppel, spending limit ${xlm(DAILY_BUDGET)} per ${PERIOD_LEDGERS} ledgers, allowlist [merchant]]`;
  const ruleTx = await walletInvoke(payer, ownerW, (auth) => walletCallOp(wallet, 'add_context_rule', ruleArgs, auth), ruleLabel);
  const rule = ruleTx.returnValue ? (scValToNative(ruleTx.returnValue) as { id: number }) : undefined;
  if (rule?.id === undefined) throw new Error('add_context_rule returned no rule id');
  const ruleId = Number(rule.id);
  const agentW: WalletSigner = { wallet, key: agent, ruleId };
  const rule0 = scValToNative(await readCall(payer.publicKey(), wallet, 'get_context_rule', [xdr.ScVal.scvU32(0)])) as { policies: string[] };
  const ruleN = scValToNative(await readCall(payer.publicKey(), wallet, 'get_context_rule', [xdr.ScVal.scvU32(ruleId)])) as { policies: string[] };
  const extendKeys = [instanceKey(wallet), ...(deployTx ? [instanceKey(allowlist), codeKey(wasmHash)] : [])];
  await extend(payer, extendKeys, EXTEND_LEDGERS, deployTx ? 'extend TTL: wallet, allowlist instance and code' : 'extend TTL: wallet instance');

  // (d) The approved merchant is paid.
  const d = await pay(payer, agentW, merchant, PAY, `agent pays approved merchant ${xlm(PAY)}`);

  // (e) A fresh account that is neither listed nor a lookalike: only the allowlist refuses it.
  const simE = await simulateRefusal(payer, agentW, stranger, PAY, allowlist, ALLOWLIST.notApproved);
  const labelE = `agent pays an unapproved, unlisted account ${xlm(SMALL)}, force-submitted`;
  const fe = await failTransfer(payer, c, agentW, stranger, merchant, SMALL, labelE);
  const recE = failedRec(fe, labelE, allowlist, ALLOWLIST.notApproved, SMALL);

  // The agent key cannot widen its own list: its rule only matches calls to the XLM SAC.
  let agentCannotEdit: { rejected: true; message: string; errors: { contract: string; code: number }[] };
  try {
    const { auth } = await recordAndSign(payer, agentW, editOp(allowlist, wallet, ruleId, stranger));
    const sim = await server.simulateTransaction(txFor(await server.getAccount(payer.publicKey()), editOp(allowlist, wallet, ruleId, stranger, auth)));
    if (!rpc.Api.isSimulationError(sim)) throw new Error('the agent key was allowed to call add_recipient');
    agentCannotEdit = { rejected: true, message: sim.error.split('\n')[0] ?? '', errors: contractErrors(sim.events).map(({ contract, code }) => ({ contract, code })) };
  } catch (e) {
    if (e instanceof Error && e.message.includes('was allowed')) throw e;
    // A record-mode refusal is the same answer: nothing the agent signs can reach add_recipient.
    agentCannotEdit = { rejected: true, message: e instanceof Error ? e.message.split('\n')[0] ?? '' : String(e), errors: [] };
  }
  log('agent.edit.rejected', agentCannotEdit);

  // (f) The owner approves a newcomer on chain; the agent can then pay it.
  const addLabel = `owner (rule 0) calls allowlist.add_recipient(wallet, ${ruleId}, newcomer)`;
  const addTx = await walletInvoke(payer, ownerW, (auth) => editOp(allowlist, wallet, ruleId, newcomer, auth), addLabel);
  const listed = scValToNative(await readCall(payer.publicKey(), allowlist, 'recipients', [addr(wallet), xdr.ScVal.scvU32(ruleId)])) as string[];
  if (!listed.includes(newcomer) || !listed.includes(merchant)) throw new Error(`recipients after add: ${JSON.stringify(listed)}`);
  const f = await pay(payer, agentW, newcomer, PAY, `agent pays newcomer ${xlm(PAY)} after the owner approved it`);

  const proofs = [
    {
      id: 'd' as const,
      title: 'The agent pays a merchant on its on-chain allowlist',
      claim: `Signing alone under rule ${ruleId} ([threshold(1), Doppel, spending limit, allowlist]), the agent key paid ${xlm(PAY)} to the approved merchant.`,
      txs: [txRec(ruleTx, ruleLabel, OK, OK), txRec(d, `agent pays approved merchant ${xlm(PAY)}`, OK, OK, PAY)],
      notes: [`Allowlist ${allowlist} is a fresh deployment of contracts/doppel-allowlist; the rule installed it with recipients [merchant].`],
    },
    {
      id: 'e' as const,
      title: 'A payment to an unapproved address is refused by the allowlist on chain',
      claim: `A payment to a fresh account that is not listed, not a lookalike and within budget fails with RecipientNotApproved (#${ALLOWLIST.notApproved}) from ${allowlist}: ${xlm(PAY)} at simulation, ${xlm(SMALL)} on chain.`,
      txs: [recE],
      simulation: simE,
      notes: [
        'Simulation rejected it first; the tx was then submitted once with a hand-built footprint and no final simulation, so the refusal is on chain.',
        "The stranger is a fresh account, not listed and not a lookalike, and the payment fits the budget, so neither Doppel nor the spending limit has a reason to refuse it; the refusal is the allowlist's.",
        `The on-chain amount is ${xlm(SMALL)}, below Doppel's 0.1 XLM learning floor, so the hand-built footprint never needs Doppel's history writes. Policies run in contract-address order, so whether Doppel runs before the allowlist depends on the allowlist's id. The ${xlm(PAY)} simulation shows the same refusal.`,
      ],
    },
    {
      id: 'f' as const,
      title: 'Only the owner widens the list',
      claim: `The agent key signing add_recipient on its own rule is refused at simulation; the owner's rule 0 adds the newcomer on chain, and the agent then pays it ${xlm(PAY)}.`,
      txs: [txRec(addTx, addLabel, OK, OK), txRec(f, `agent pays newcomer ${xlm(PAY)} after the owner approved it`, OK, OK, PAY)],
      notes: ['The agent rule is CallContract(XLM SAC), so it never matches a call into the allowlist; see agentCannotEdit.'],
    },
  ];

  const inProofs = new Set(proofs.flatMap((p) => p.txs.map((t) => t.hash)));
  const file = AgentAllowlistFile.parse({
    version: 1,
    network: 'testnet',
    passphrase: PASSPHRASE,
    rpcUrl: RPC_URL,
    generatedAt: new Date().toISOString(),
    runSeconds: Math.round((Date.now() - started) / 1000),
    totalFeesStroops: totalFees().toString(),
    versions,
    contracts: {
      allowlist: { id: allowlist, wasmHash: wasmHash.toString('hex'), binver: ALLOWLIST.binver, uploadTx, deployTx },
      ozAccountWasm: OZ.accountWasm,
      verifier: OZ.verifier,
      threshold: OZ.threshold,
      thresholdWasm: OZ.thresholdWasm,
      spendingLimit: { id: SPENDING_LIMIT.id, wasmHash: SPENDING_LIMIT.wasm },
      doppelPolicy: { id: DOPPEL.policy, wasmHash: DOPPEL.policyWasm },
      registry: { id: DOPPEL.registry, wasmHash: DOPPEL.registryWasm },
      xlmSac: XLM_SAC,
    },
    wallet,
    rules: {
      owner: { id: 0, context: 'Default', signer: owner.publicKey(), policies: rule0.policies },
      agent: {
        id: ruleId,
        context: { CallContract: XLM_SAC },
        signer: agent.publicKey(),
        policies: ruleN.policies,
        dailyBudgetStroops: DAILY_BUDGET.toString(),
        periodLedgers: PERIOD_LEDGERS,
        recipients: [merchant],
      },
    },
    roles: { feePayer: payer.publicKey(), owner: owner.publicKey(), agent: agent.publicKey() },
    addresses: { merchant, stranger, newcomer },
    agentCannotEdit,
    setupTxs: ledgerbook.filter((t) => !inProofs.has(t.hash)).map((t) => ({ hash: t.hash, label: t.label })),
    proofs,
  });
  mkdirSync(dirname(ALLOWLIST_PROOFS_PATH), { recursive: true });
  writeFileSync(ALLOWLIST_PROOFS_PATH, `${JSON.stringify(file, null, 2)}\n`);
  log('done', { proofs: ALLOWLIST_PROOFS_PATH, allowlist, wallet, runSeconds: file.runSeconds, totalFeesStroops: file.totalFeesStroops });
}

main().catch((e) => fail('agent-allowlist.failed', e));
