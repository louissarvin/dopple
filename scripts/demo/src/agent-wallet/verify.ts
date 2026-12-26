import { scValToNative, xdr } from '@stellar/stellar-sdk';
import { readFileSync } from 'node:fs';
import { executableOf } from '../ledger.ts';
import { fail, log } from '../log.ts';
import { acceptedPolicyWasms, observe } from '../verify.ts';
import { addr, readCall } from '../wallet.ts';
import { ALLOWLIST_PROOFS_PATH, PROOFS_PATH } from './config.ts';
import { AgentAllowlistFile, AgentWalletFile, type AgentAllowlistFileT } from './schema.ts';

/** Keyless check of proofs/agent-wallet.json against testnet: tx outcomes, contract code, live rule state. */
async function main(): Promise<void> {
  const path = process.argv[2] ?? PROOFS_PATH;
  const file = AgentWalletFile.parse(JSON.parse(readFileSync(path, 'utf8')));
  const mismatches: string[] = [];
  const fallbacks: string[] = [];

  for (const p of file.proofs) {
    for (const t of p.txs) {
      // Only the contract the record names is searched for an error; a SUCCESS must show none from it.
      const contract = t.expected.error?.contract ?? file.contracts.doppelPolicy.id;
      const o = await observe(t.hash, contract);
      const wantCode = t.expected.error?.code ?? null;
      const ok = o.status === t.expected.status && (o.source === 'horizon' || o.errorCode === wantCode);
      if (o.note) fallbacks.push(`${t.hash}: ${o.source}, ${o.note}`);
      log('agentWallet.verify.tx', { proof: p.id, hash: t.hash, label: t.label, expected: t.expected, observed: { status: o.status, contract, errorCode: o.errorCode, source: o.source }, ok });
      if (!ok) mismatches.push(`proof ${p.id} ${t.hash}: expected ${t.expected.status} #${wantCode}, observed ${o.status} #${o.errorCode} via ${o.source}`);
    }
  }

  const c = file.contracts;
  const policyWasms = await acceptedPolicyWasms(c.doppelPolicy.id, c.doppelPolicy.wasmHash, mismatches, fallbacks);
  for (const [name, id, wants] of [
    ['agent wallet', file.wallet, [c.ozAccountWasm]],
    ['OZ spending-limit policy', c.spendingLimit.id, [c.spendingLimit.wasmHash]],
    ['OZ threshold policy', c.threshold, [c.thresholdWasm]],
    ['Doppel policy', c.doppelPolicy.id, policyWasms],
    ['Doppel registry', c.registry.id, [c.registry.wasmHash]],
  ] as const) {
    const x = await executableOf(id);
    if (!wants.includes(x.wasmHash)) mismatches.push(`${name} runs ${x.wasmHash}, expected ${wants.join(' or ')}`);
    if (x.liveUntilLedgerSeq < x.latestLedger) mismatches.push(`${name} instance archived (liveUntil ${x.liveUntilLedgerSeq})`);
    log('agentWallet.verify.contract', { name, id, wasmHash: x.wasmHash, ledgersLeft: x.liveUntilLedgerSeq - x.latestLedger });
  }

  // The agent rule as the wallet stores it now: scope, signer count and all three policies.
  const a = file.rules.agent;
  const source = file.roles.feePayer;
  const rule = scValToNative(await readCall(source, file.wallet, 'get_context_rule', [xdr.ScVal.scvU32(a.id)])) as {
    context_type: unknown[];
    signers: unknown[];
    policies: string[];
  };
  const scope = JSON.stringify(rule.context_type);
  if (scope !== JSON.stringify(['CallContract', a.context.CallContract])) mismatches.push(`agent rule scope is ${scope}`);
  if (rule.signers.length !== 1) mismatches.push(`agent rule has ${rule.signers.length} signers`);
  for (const id of [c.threshold, c.spendingLimit.id, c.doppelPolicy.id]) {
    if (!rule.policies.includes(id)) mismatches.push(`agent rule is missing policy ${id}`);
  }
  const limit = scValToNative(await readCall(source, c.spendingLimit.id, 'get_spending_limit_data', [xdr.ScVal.scvU32(a.id), addr(file.wallet)])) as {
    spending_limit: bigint;
    period_ledgers: number;
  };
  if (String(limit.spending_limit) !== a.dailyBudgetStroops || limit.period_ledgers !== a.periodLedgers) {
    mismatches.push(`spending limit is ${limit.spending_limit} per ${limit.period_ledgers}, recorded ${a.dailyBudgetStroops} per ${a.periodLedgers}`);
  }
  log('agentWallet.verify.rule', { wallet: file.wallet, rule: a.id, scope: rule.context_type, policies: rule.policies, spendingLimit: limit.spending_limit, periodLedgers: limit.period_ledgers });

  const txs = file.proofs.reduce((n, p) => n + p.txs.length, 0);
  log('agentWallet.verify.done', { txs, mismatches, fallbacks });
  if (mismatches.length) fail('agentWallet.verify.mismatch', new Error(`${mismatches.length} mismatch(es): ${mismatches.join('; ')}`));
}

/** proofs/agent-allowlist.json: tx outcomes, allowlist wasm, the live rule and its approved list. */
async function verifyAllowlist(path: string): Promise<void> {
  const file: AgentAllowlistFileT = AgentAllowlistFile.parse(JSON.parse(readFileSync(path, 'utf8')));
  const mismatches: string[] = [];
  const fallbacks: string[] = [];
  const c = file.contracts;
  const txs = [
    ...(c.allowlist.uploadTx ? [{ proof: 'setup', hash: c.allowlist.uploadTx, label: 'upload doppel-allowlist wasm', expected: { status: 'SUCCESS' as const, error: null } }] : []),
    ...(c.allowlist.deployTx ? [{ proof: 'setup', hash: c.allowlist.deployTx, label: 'deploy doppel-allowlist', expected: { status: 'SUCCESS' as const, error: null } }] : []),
    ...file.proofs.flatMap((p) => p.txs.map((t) => ({ proof: p.id, hash: t.hash, label: t.label, expected: t.expected }))),
  ];
  for (const t of txs) {
    const contract = t.expected.error?.contract ?? c.allowlist.id;
    const o = await observe(t.hash, contract);
    const wantCode = t.expected.error?.code ?? null;
    const ok = o.status === t.expected.status && (o.source === 'horizon' || o.errorCode === wantCode);
    if (o.note) fallbacks.push(`${t.hash}: ${o.source}, ${o.note}`);
    log('agentAllowlist.verify.tx', { proof: t.proof, hash: t.hash, label: t.label, expected: t.expected, observed: { status: o.status, contract, errorCode: o.errorCode, source: o.source }, ok });
    if (!ok) mismatches.push(`allowlist proof ${t.proof} ${t.hash}: expected ${t.expected.status} #${wantCode}, observed ${o.status} #${o.errorCode} via ${o.source}`);
  }

  for (const [name, id, want] of [
    ['allowlist', c.allowlist.id, c.allowlist.wasmHash],
    ['allowlist wallet', file.wallet, c.ozAccountWasm],
  ] as const) {
    const x = await executableOf(id);
    if (x.wasmHash !== want) mismatches.push(`${name} runs ${x.wasmHash}, expected ${want}`);
    if (x.liveUntilLedgerSeq < x.latestLedger) mismatches.push(`${name} instance archived (liveUntil ${x.liveUntilLedgerSeq})`);
    log('agentAllowlist.verify.contract', { name, id, wasmHash: x.wasmHash, ledgersLeft: x.liveUntilLedgerSeq - x.latestLedger });
  }

  const a = file.rules.agent;
  const source = file.roles.feePayer;
  const rule = scValToNative(await readCall(source, file.wallet, 'get_context_rule', [xdr.ScVal.scvU32(a.id)])) as { context_type: unknown[]; policies: string[] };
  if (JSON.stringify(rule.context_type) !== JSON.stringify(['CallContract', a.context.CallContract])) mismatches.push(`allowlist agent rule scope is ${JSON.stringify(rule.context_type)}`);
  for (const id of [c.threshold, c.spendingLimit.id, c.doppelPolicy.id, c.allowlist.id]) {
    if (!rule.policies.includes(id)) mismatches.push(`allowlist agent rule is missing policy ${id}`);
  }
  // The owner may approve more later, so the recorded recipients must be a subset of the live list.
  const live = scValToNative(await readCall(source, c.allowlist.id, 'recipients', [addr(file.wallet), xdr.ScVal.scvU32(a.id)])) as string[];
  for (const r of [...a.recipients, file.addresses.newcomer]) if (!live.includes(r)) mismatches.push(`${r} is no longer approved`);
  if (live.includes(file.addresses.stranger)) mismatches.push('the stranger is now approved');
  log('agentAllowlist.verify.rule', { wallet: file.wallet, rule: a.id, policies: rule.policies, recipients: live });

  log('agentAllowlist.verify.done', { txs: txs.length, mismatches, fallbacks });
  if (mismatches.length) fail('agentAllowlist.verify.mismatch', new Error(`${mismatches.length} mismatch(es): ${mismatches.join('; ')}`));
}

main()
  .then(() => verifyAllowlist(process.argv[3] ?? ALLOWLIST_PROOFS_PATH))
  .catch((e) => fail('agentWallet.verify.failed', e));
