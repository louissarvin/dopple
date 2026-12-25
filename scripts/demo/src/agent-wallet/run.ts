import { Operation, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { accountExists, classic, createAccount, friendbot, invoke, ledgerbook, totalFees } from '../chain.ts';
import { EXTEND_LEDGERS, LOCAL, OZ, PASSPHRASE, RPC_URL, XLM_SAC, sdkVersion } from '../config.ts';
import { cliVersion } from '../grind.ts';
import { RunKeys } from '../keys.ts';
import { executableOf, extend, instanceKey } from '../ledger.ts';
import { fail, log } from '../log.ts';
import { addr, deployWalletOp, failTransfer, pay, readCall, signerScVal, walletCallOp, walletInvoke, type Contracts, type WalletSigner } from '../wallet.ts';
import {
  DAILY_BUDGET,
  DOPPEL,
  KNOWN_POISONER,
  LISTED_POISONER,
  PAYMENTS,
  PERIOD_LEDGERS,
  PROOFS_PATH,
  SPENDING_LIMIT,
  WALLET_FUNDING,
} from './config.ts';
import { AgentWalletFile } from './schema.ts';
import { OK, agentPolicies, failedRec, simulateRefusal, sym, txRec, xlm } from './shared.ts';

async function main(): Promise<void> {
  if (LOCAL) throw new Error('the agent-wallet proofs use the canonical testnet deployment; unset DOPPEL_NETWORK');
  const started = Date.now();
  const keys = new RunKeys(`agent-wallet-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  keys.create(['payer', 'owner', 'agent', 'merchant']);
  const payer = keys.get('payer');
  const owner = keys.get('owner');
  const agent = keys.get('agent');
  const merchant = keys.get('merchant').publicKey();
  log('run', { keysDir: keys.dir, publics: keys.publics() });
  const versions = { stellarCli: await cliVersion(), stellarSdk: sdkVersion(), bun: Bun.version };

  // The shared contracts must run the code this proof names.
  for (const [name, id, want] of [
    ['doppel policy', DOPPEL.policy, DOPPEL.policyWasm],
    ['doppel registry', DOPPEL.registry, DOPPEL.registryWasm],
    ['OZ spending limit', SPENDING_LIMIT.id, SPENDING_LIMIT.wasm],
    ['OZ threshold', OZ.threshold, OZ.thresholdWasm],
  ] as const) {
    const x = await executableOf(id);
    if (x.wasmHash !== want) throw new Error(`${name} ${id} runs ${x.wasmHash}, expected ${want}`);
  }

  await friendbot(payer.publicKey());
  await friendbot(merchant);
  const listed = scValToNative(await readCall(payer.publicKey(), DOPPEL.registry, 'is_listed', [addr(LISTED_POISONER)]));
  if (listed !== true) throw new Error(`${LISTED_POISONER} is not listed in the canonical registry; pick a current one from /v1/poisoners`);
  // A native SAC transfer needs the destination account to exist, or the record simulation fails first.
  if (!(await accountExists(LISTED_POISONER))) await classic(payer, [createAccount(LISTED_POISONER, '1')], 'create the listed poisoner account on testnet (1 XLM)');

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
    agentPolicies(),
  ];
  const ruleLabel = `owner adds agent rule: CallContract(XLM SAC), agent Ed25519 signer, [threshold(1), spending limit ${xlm(DAILY_BUDGET)} per ${PERIOD_LEDGERS} ledgers, doppel]`;
  const ruleTx = await walletInvoke(payer, ownerW, (auth) => walletCallOp(wallet, 'add_context_rule', ruleArgs, auth), ruleLabel);
  const rule = ruleTx.returnValue ? (scValToNative(ruleTx.returnValue) as { id: number; policies: string[] }) : undefined;
  if (rule?.id === undefined) throw new Error('add_context_rule returned no rule id');
  const agentW: WalletSigner = { wallet, key: agent, ruleId: Number(rule.id) };
  const rule0 = scValToNative(await readCall(payer.publicKey(), wallet, 'get_context_rule', [xdr.ScVal.scvU32(0)])) as { policies: string[] };
  const ruleN = scValToNative(await readCall(payer.publicKey(), wallet, 'get_context_rule', [xdr.ScVal.scvU32(agentW.ruleId)])) as { policies: string[] };
  await extend(payer, [instanceKey(wallet)], EXTEND_LEDGERS, 'extend TTL: wallet instance');
  log('wallet', { wallet, agentRule: agentW.ruleId, policies: ruleN.policies });

  // (a) Two payments to the approved merchant, 4.5 of the 5 XLM budget.
  const a1 = await pay(payer, agentW, merchant, PAYMENTS.first, `agent pays merchant ${xlm(PAYMENTS.first)}`);
  const a2 = await pay(payer, agentW, merchant, PAYMENTS.second, `agent pays merchant ${xlm(PAYMENTS.second)}`);
  const spent = scValToNative(
    await readCall(payer.publicKey(), SPENDING_LIMIT.id, 'get_spending_limit_data', [xdr.ScVal.scvU32(agentW.ruleId), addr(wallet)]),
  ) as { cached_total_spent: bigint; spending_limit: bigint };
  if (spent.cached_total_spent !== PAYMENTS.first + PAYMENTS.second) throw new Error(`spending limit recorded ${spent.cached_total_spent}`);

  // (c) A listed poisoner within the remaining budget: Doppel refuses, not the budget.
  const simC = await simulateRefusal(payer, agentW, LISTED_POISONER, PAYMENTS.poisoner, DOPPEL.policy, KNOWN_POISONER);
  const labelC = `agent pays the listed poisoner ${xlm(PAYMENTS.poisoner)} (within the 0.5 XLM left), force-submitted`;
  const fc = await failTransfer(payer, c, agentW, LISTED_POISONER, merchant, PAYMENTS.poisoner, labelC);
  const recC = failedRec(fc, labelC, DOPPEL.policy, KNOWN_POISONER, PAYMENTS.poisoner);

  // (b) The approved merchant again, over the budget: the OZ spending limit refuses.
  const simB = await simulateRefusal(payer, agentW, merchant, PAYMENTS.overBudget, SPENDING_LIMIT.id, SPENDING_LIMIT.exceeded);
  const labelB = `agent pays merchant ${xlm(PAYMENTS.overBudget)} with 4.5 of 5 XLM spent, force-submitted`;
  const fb = await failTransfer(payer, c, agentW, merchant, merchant, PAYMENTS.overBudget, labelB);
  const recB = failedRec(fb, labelB, SPENDING_LIMIT.id, SPENDING_LIMIT.exceeded, PAYMENTS.overBudget);

  const proofs = [
    {
      id: 'a' as const,
      title: 'The agent key pays an approved merchant within its daily budget',
      claim: `Signing alone under rule ${agentW.ruleId}, the agent key moved ${xlm(PAYMENTS.first + PAYMENTS.second)} of its ${xlm(DAILY_BUDGET)} daily budget to the merchant in two payments; the OZ spending-limit policy recorded ${spent.cached_total_spent} stroops.`,
      txs: [
        txRec(ruleTx, ruleLabel, OK, OK),
        txRec(a1, `agent pays merchant ${xlm(PAYMENTS.first)}`, OK, OK, PAYMENTS.first),
        txRec(a2, `agent pays merchant ${xlm(PAYMENTS.second)}`, OK, OK, PAYMENTS.second),
      ],
      notes: ['The fee payer is a separate friendbot key; the agent key holds no XLM and only signs the auth entry.'],
    },
    {
      id: 'b' as const,
      title: 'A payment over the daily budget is refused by the OZ spending-limit policy',
      claim: `With 4.5 XLM spent, a ${xlm(PAYMENTS.overBudget)} payment to the same approved merchant fails with SpendingLimitExceeded (#${SPENDING_LIMIT.exceeded}) from ${SPENDING_LIMIT.id}.`,
      txs: [recB],
      simulation: simB,
      notes: ['Simulation rejected it first; the tx was then submitted once with a hand-built footprint and no final simulation, so the refusal is on chain.', 'Run after proof c.'],
    },
    {
      id: 'c' as const,
      title: 'A payment to a registry-listed poisoner is refused by Doppel',
      claim: `A ${xlm(PAYMENTS.poisoner)} payment to ${LISTED_POISONER}, which fits the remaining budget, fails with KnownPoisoner (#${KNOWN_POISONER}) from the canonical Doppel policy ${DOPPEL.policy}.`,
      txs: [recC],
      simulation: simC,
      notes: [
        'Simulation rejected it first; the tx was then submitted once with a hand-built footprint and no final simulation, so the refusal is on chain.',
        `The address is a mainnet poisoner listed in the canonical testnet registry ${DOPPEL.registry}; its testnet account exists only so the SAC transfer can be simulated.`,
      ],
    },
  ];

  const inProofs = new Set(proofs.flatMap((p) => p.txs.map((t) => t.hash)));
  const file = AgentWalletFile.parse({
    version: 1,
    network: 'testnet',
    passphrase: PASSPHRASE,
    rpcUrl: RPC_URL,
    generatedAt: new Date().toISOString(),
    runSeconds: Math.round((Date.now() - started) / 1000),
    totalFeesStroops: totalFees().toString(),
    versions,
    contracts: {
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
        id: agentW.ruleId,
        context: { CallContract: XLM_SAC },
        signer: agent.publicKey(),
        policies: ruleN.policies,
        dailyBudgetStroops: DAILY_BUDGET.toString(),
        periodLedgers: PERIOD_LEDGERS,
      },
    },
    roles: { feePayer: payer.publicKey(), owner: owner.publicKey(), agent: agent.publicKey() },
    addresses: { merchant, poisoner: LISTED_POISONER },
    setupTxs: ledgerbook.filter((t) => !inProofs.has(t.hash)).map((t) => ({ hash: t.hash, label: t.label })),
    proofs,
  });
  mkdirSync(dirname(PROOFS_PATH), { recursive: true });
  writeFileSync(PROOFS_PATH, `${JSON.stringify(file, null, 2)}\n`);
  log('done', { proofs: PROOFS_PATH, wallet, runSeconds: file.runSeconds, totalFeesStroops: file.totalFeesStroops });
}

main().catch((e) => fail('agent-wallet.failed', e));
