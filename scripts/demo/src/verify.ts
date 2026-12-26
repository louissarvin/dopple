import { xdr, scValToNative } from '@stellar/stellar-sdk';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { server } from './chain.ts';
import { EXPERT_API, HORIZON_URL, LOCAL, OZ, PATHS, ROOT } from './config.ts';
import { contractEventsFromMeta, diagnosticsFromMeta, errorCodeFrom, statusFromResult, type TxStatus } from './diagnostics.ts';
import { executableOf } from './ledger.ts';
import { fail, log } from './log.ts';
import { AnyProofsFile, type ProofsFileT } from './schema.ts';

interface Observed {
  status: TxStatus;
  errorCode: number | null;
  source: 'rpc' | 'stellar.expert' | 'horizon';
  note?: string;
  /** Base64 TransactionMeta, when the source keeps it (RPC, stellar.expert). */
  meta?: string;
}

/** RPC first (7-day window); then stellar.expert (status + stored diagnostics); then Horizon (status only). */
export async function observe(hash: string, policy: string): Promise<Observed> {
  const raw = await server._getTransaction(hash);
  if (raw.status !== 'NOT_FOUND' && raw.resultXdr) {
    const code = errorCodeFrom(raw.diagnosticEventsXdr, policy);
    return { status: statusFromResult(raw.resultXdr).status, errorCode: code ?? null, source: 'rpc', meta: raw.resultMetaXdr };
  }
  if (LOCAL) throw new Error(`${hash}: not found on the local RPC`);
  const note = `outside the RPC window (oldest ledger ${raw.oldestLedger})`;
  const ex = await fetch(`${EXPERT_API}/tx/${hash}`);
  if (ex.ok) {
    const body = (await ex.json()) as { result?: string; meta?: string };
    if (body.result) {
      const code = body.meta ? errorCodeFrom(diagnosticsFromMeta(body.meta), policy) : undefined;
      return { status: statusFromResult(body.result).status, errorCode: code ?? null, source: 'stellar.expert', note, meta: body.meta };
    }
  }
  const hz = await fetch(`${HORIZON_URL}/transactions/${hash}`);
  if (!hz.ok) throw new Error(`${hash}: not on RPC, stellar.expert (${ex.status}) or Horizon (${hz.status})`);
  const body = (await hz.json()) as { successful: boolean };
  return { status: body.successful ? 'SUCCESS' : 'FAILED', errorCode: null, source: 'horizon', note: `${note}; Horizon gives status only, error code not checked` };
}

interface UpgradeProof {
  policy: string;
  from: { wasmSha256: string };
  to: { wasmSha256: string };
  txs: { execute: { hash: string; event: { name: string; wasm_hash: string } } | null };
}

/**
 * Wasm hashes the policy may run in place of the one a proof recorded: the recorded hash, plus the target of an
 * executed upgrade from it (proofs/policy-upgrade.json), once its execute tx is confirmed on chain with that event.
 */
export async function acceptedPolicyWasms(policy: string, recorded: string, mismatches: string[], fallbacks: string[]): Promise<string[]> {
  if (LOCAL) return [recorded];
  const u = JSON.parse(readFileSync(join(ROOT, 'proofs/policy-upgrade.json'), 'utf8')) as UpgradeProof;
  const ex = u.txs.execute;
  if (u.policy !== policy || u.from.wasmSha256 !== recorded || !ex) return [recorded];
  const o = await observe(ex.hash, policy);
  if (o.status !== 'SUCCESS') {
    mismatches.push(`policy upgrade ${ex.hash}: expected SUCCESS, observed ${o.status} via ${o.source}`);
    return [recorded];
  }
  if (o.meta) {
    const found = contractEventsFromMeta(o.meta).find((e) => e.contract === policy && e.name === ex.event.name);
    const got = (found?.data as { wasm_hash?: string } | undefined)?.wasm_hash;
    if (got !== u.to.wasmSha256) {
      mismatches.push(`policy upgrade ${ex.hash}: upgraded event wasm_hash ${got}, expected ${u.to.wasmSha256}`);
      return [recorded];
    }
  } else {
    fallbacks.push(`${ex.hash}: ${o.source}, ${o.note}; upgrade event not checked`);
  }
  log('verify.policyUpgrade', { tx: ex.hash, from: recorded, to: u.to.wasmSha256, source: o.source });
  return [recorded, u.to.wasmSha256];
}

async function checkEntry(p: ProofsFileT['proofs'][number], mismatches: string[]): Promise<void> {
  const e = p.ledgerEntry;
  if (!e) return;
  const key = xdr.LedgerKey.fromXdr(e.keyXdr, 'base64');
  const res = await server.getLedgerEntries(key);
  const got = res.entries[0];
  if (!got) {
    mismatches.push(`proof ${p.id}: ledger entry missing at ledger ${res.latestLedger} (recorded liveUntil ${e.liveUntilLedgerSeq})`);
    return;
  }
  const live = got.liveUntilLedgerSeq ?? 0;
  // Anyone may extend a TTL, so it can only grow; it must never be below the recorded value.
  if (live < e.liveUntilLedgerSeq) mismatches.push(`proof ${p.id}: liveUntil ${live} < recorded ${e.liveUntilLedgerSeq}`);
  if (got.val.type !== 'contractData') {
    mismatches.push(`proof ${p.id}: not a contract-data entry`);
    return;
  }
  const v = scValToNative(got.val.contractData.val) as unknown;
  const now: Record<string, string> =
    typeof v === 'object' && v !== null ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, String(x)])) : { owner: String(v) };
  for (const [k, want] of Object.entries(e.value)) {
    // last_seen moves on a re-report; every other field is fixed.
    if (k === 'last_seen') continue;
    if (now[k] !== String(want)) mismatches.push(`proof ${p.id}: entry ${k} = ${now[k]}, recorded ${want}`);
  }
  log('verify.entry', { proof: p.id, liveUntilLedgerSeq: live, latestLedger: res.latestLedger, ledgersLeft: live - res.latestLedger });
}

async function main(): Promise<void> {
  const path = process.argv[2] ?? PATHS.proofs;
  const raw = JSON.parse(readFileSync(path, 'utf8')) as { version?: unknown };
  if (raw.version !== 2 && raw.version !== 3) fail('verify.stale', `${path} has format version ${String(raw.version)}, expected 2 or 3; rerun bun run demo`);
  const file = AnyProofsFile.parse(raw);
  const policy = file.contracts.policy.id;
  const mismatches: string[] = [];
  const fallbacks: string[] = [];

  for (const p of file.proofs) {
    const metas = new Map<string, string | undefined>();
    for (const t of p.txs) {
      const o = await observe(t.hash, policy);
      metas.set(t.hash, o.meta);
      const ok = o.status === t.expected.status && (o.source === 'horizon' || o.errorCode === t.expected.errorCode);
      if (o.note) fallbacks.push(`${t.hash}: ${o.source}, ${o.note}`);
      log('verify.tx', { proof: p.id, hash: t.hash, label: t.label, expected: t.expected, observed: o, ok });
      if (!ok) mismatches.push(`proof ${p.id} ${t.hash}: expected ${t.expected.status} #${t.expected.errorCode}, observed ${o.status} #${o.errorCode} via ${o.source}`);
    }
    await checkEntry(p, mismatches);
    for (const ev of p.events ?? []) {
      const meta = metas.get(ev.txHash);
      if (!meta) {
        mismatches.push(`proof ${p.id}: no meta to check event ${ev.name} in ${ev.txHash}`);
        continue;
      }
      const found = contractEventsFromMeta(meta).find((x) => x.contract === ev.contract && x.name === ev.name);
      const ok = found !== undefined && JSON.stringify(found.data) === JSON.stringify(ev.data);
      log('verify.event', { proof: p.id, tx: ev.txHash, name: ev.name, recorded: ev.data, observed: found?.data, ok });
      if (!ok) mismatches.push(`proof ${p.id}: event ${ev.name} in ${ev.txHash} differs (${JSON.stringify(found?.data)})`);
    }
  }

  const policyWasms = await acceptedPolicyWasms(policy, file.contracts.policy.v2WasmHash, mismatches, fallbacks);
  const expected: [string, string, string | string[]][] = [
    ['policy', policy, policyWasms],
    ['registry', file.contracts.registry.id, file.contracts.registry.wasmHash],
    ['OZ threshold policy', file.contracts.threshold, file.contracts.thresholdWasm],
    ['OZ Ed25519 verifier', file.contracts.verifier, OZ.verifierWasm],
    ...Object.entries(file.wallets).map(([n, w]): [string, string, string] => [`wallet ${n}`, w, OZ.accountWasm]),
  ];
  for (const [name, id, want] of expected) {
    const x = await executableOf(id);
    const wants = typeof want === 'string' ? [want] : want;
    if (!wants.includes(x.wasmHash)) mismatches.push(`${name} runs ${x.wasmHash}, expected ${wants.join(' or ')}`);
    // An archived instance would need a restore before the proofs could be replayed.
    if (x.liveUntilLedgerSeq < x.latestLedger) mismatches.push(`${name} instance archived (liveUntil ${x.liveUntilLedgerSeq})`);
    log('verify.contract', { name, id, wasmHash: x.wasmHash, liveUntilLedgerSeq: x.liveUntilLedgerSeq, ledgersLeft: x.liveUntilLedgerSeq - x.latestLedger });
  }

  const txCount = file.proofs.reduce((n, p) => n + p.txs.length, 0);
  log('verify.done', { txs: txCount, mismatches, fallbacks });
  if (mismatches.length) fail('verify.mismatch', new Error(`${mismatches.length} mismatch(es): ${mismatches.join('; ')}`));
}

if (import.meta.main) main().catch((e) => fail('verify.failed', e));
