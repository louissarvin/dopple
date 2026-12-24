// Proves each claimed loss from raw ledger files in the public Stellar data lake.
// Run: bun run census:verify [--census evidence/census/full/results.json] [--claims file] [--offline]
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { type ClaimSet, type ClaimT, fromStroops, loadClaimSet, toStroops } from './claims.ts';
import { DataLake, PUBNET_BASE, decompress, sha256Hex, type LakeObject } from './datalake.ts';
import { decodeBatch, openLedger, type LedgerView } from './ledger.ts';
import { verifyClaim, type Verification } from './transfer.ts';
import { renderMarkdown } from './report.ts';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../..');
const PKG = JSON.parse(readFileSync(path.join(ROOT, 'scripts/verify-losses/package.json'), 'utf8')) as { dependencies: Record<string, string> };

function log(event: string, fields: Record<string, unknown> = {}): void {
  process.stdout.write(`${JSON.stringify({ t: new Date().toISOString(), event, ...fields })}\n`);
}

export interface ResultRow extends Verification {
  id: string;
  input: string;
  label: string | null;
  tx: string;
  ledger: number;
  claim: Pick<ClaimT, 'from' | 'to' | 'amount' | 'asset' | 'at' | 'opIndex' | 'opId' | 'note'>;
  object: { url: string; key: string; sha256: string; bytes: number; coreVersion: string | null } | null;
  ledgerInfo: { hash: string; previousHash: string; closeTime: string; protocol: number } | null;
  error: string | null;
}

function writeAtomic(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, text);
  renameSync(`${file}.tmp`, file);
}

function errorRow(c: ClaimT, set: ClaimSet, obj: LakeObject | null, err: string): ResultRow {
  return {
    id: c.id, input: set.path, label: c.label ?? null, tx: c.tx, ledger: c.ledger,
    claim: { from: c.from, to: c.to, amount: c.amount, asset: c.asset, at: c.at, opIndex: c.opIndex, opId: c.opId, note: c.note },
    object: obj ? { url: obj.url, key: obj.key, sha256: obj.sha256, bytes: obj.bytes.length, coreVersion: obj.coreVersion } : null,
    ledgerInfo: null, error: err, verified: false, checks: {}, failures: [err], amountSource: null,
    observed: { applyOrder: null, feeBump: null, txSource: null, txResult: null, op: null, event: null, eventsInOp: null },
  };
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      claims: { type: 'string', multiple: true },
      census: { type: 'string' },
      out: { type: 'string', default: path.join(ROOT, 'evidence/datalake') },
      base: { type: 'string', default: PUBNET_BASE },
      offline: { type: 'boolean', default: false },
    },
    strict: true,
  });
  if (!/^https:\/\//.test(values.base)) throw new Error('--base must be an https URL');
  const claimPaths = values.claims ?? [path.join(ROOT, 'evidence/datalake/claims.research05.json')];
  if (values.census) claimPaths.push(values.census);

  const sets: (ClaimSet & { sha256: string })[] = claimPaths.map((p) => {
    const text = readFileSync(p, 'utf8');
    return { ...loadClaimSet(JSON.parse(text), path.relative(ROOT, path.resolve(p))), sha256: sha256Hex(new TextEncoder().encode(text)) };
  });

  const lake = new DataLake(values.base.replace(/\/+$/, ''), path.join(values.out, 'cache'), values.offline);
  const { cfg, raw: cfgRaw } = await lake.config();
  log('config', { base: lake.base, ...cfg });

  const ledgers = [...new Set(sets.flatMap((s) => s.claims.map((c) => c.ledger)))].sort((a, b) => a - b);
  const views = new Map<number, { obj: LakeObject; view: LedgerView } | { obj: LakeObject | null; error: string }>();
  for (const seq of ledgers) {
    let obj: LakeObject | null = null;
    try {
      obj = await lake.ledgerObject(seq, cfg);
      const view = openLedger(decodeBatch(decompress(obj.bytes)), seq, cfg.networkPassphrase);
      views.set(seq, { obj, view });
      log('ledger', { seq, key: obj.key, bytes: obj.bytes.length, fromCache: obj.fromCache, closeTime: view.closeTime.toISOString(), txs: view.results.length, integrity: view.integrity });
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      views.set(seq, { obj, error });
      log('ledger_error', { seq, error });
    }
  }

  const rows: ResultRow[] = [];
  for (const set of sets) {
    for (const c of set.claims) {
      const got = views.get(c.ledger)!;
      if ('error' in got) {
        rows.push(errorRow(c, set, got.obj, `ledger ${c.ledger}: ${got.error}`));
        log('not_verified', { id: c.id, tx: c.tx, ledger: c.ledger, failures: [got.error] });
        continue;
      }
      const v = verifyClaim(got.view, c, cfg.networkPassphrase);
      const { obj, view } = got;
      rows.push({
        id: c.id, input: set.path, label: c.label ?? null, tx: c.tx, ledger: c.ledger,
        claim: { from: c.from, to: c.to, amount: c.amount, asset: c.asset, at: c.at, opIndex: c.opIndex, opId: c.opId, note: c.note },
        object: { url: obj.url, key: obj.key, sha256: obj.sha256, bytes: obj.bytes.length, coreVersion: obj.coreVersion },
        ledgerInfo: { hash: view.hash, previousHash: view.previousHash, closeTime: view.closeTime.toISOString(), protocol: view.protocol },
        error: null, ...v,
      });
      log(v.verified ? 'verified' : 'not_verified', { id: c.id, tx: c.tx, ledger: c.ledger, failures: v.failures });
    }
  }

  const summarize = (rs: ResultRow[]) => ({
    claims: rs.length,
    verified: rs.filter((r) => r.verified).length,
    failed: rs.filter((r) => !r.verified).length,
    xlmVerified: fromStroops(rs.filter((r) => r.verified && r.claim.asset === 'native').reduce((s, r) => s + toStroops(r.claim.amount), 0n)),
    amountFromCap67Event: rs.filter((r) => r.amountSource === 'cap67-event').length,
  });
  const out = {
    generatedAt: new Date().toISOString(),
    tool: { script: 'scripts/verify-losses', stellarSdk: PKG.dependencies['@stellar/stellar-sdk'], runtime: `bun ${Bun.version}` },
    dataLake: { base: lake.base, configUrl: `${lake.base}/.config.json`, config: cfg, configSha256: sha256Hex(new TextEncoder().encode(cfgRaw)) },
    independence: 'Reads only the data lake objects listed here. No Horizon, RPC or explorer call is made; ledger numbers and amounts in the inputs are claims, not trusted data.',
    method: [
      'key: <0xFFFFFFFF-partitionStart hex>--<partitionStart>-<partitionEnd>/<0xFFFFFFFF-ledger hex>--<ledger>.xdr.zst from .config.json',
      'decode: zstd (node:zlib) then xdr.LedgerCloseMetaBatch',
      'ledgerHeaderHash: sha256(LedgerHeader XDR) equals the stored ledger hash',
      'txSetHash: sha256(GeneralizedTransactionSet XDR) equals header.scpValue.txSetHash',
      'resultSetHash: sha256(TransactionResultSet of txProcessing in apply order) equals header.txSetResultHash',
      'envelopeHash: sha256(networkId || envelopeType || tx) computed from the envelope equals the claimed tx hash',
      'txSuccess and opSuccess: result codes from the result pair committed in txSetResultHash',
      'source, destination, asset, amount: from the operation body (create_account starting balance, payment amount; muxed accounts reduced to the base G)',
      'events: CAP-67 transfer event of that operation, emitted by the asset SAC contract id, must carry the same from, to, asset and amount',
      'closeTime and toid (when the claim has them): ledger close time and Horizon operation id position',
    ],
    inputs: sets.map((s) => ({ kind: s.kind, path: s.path, sha256: s.sha256, claims: s.claims.length, note: s.note ?? null })),
    summary: { all: summarize(rows), byInput: Object.fromEntries(sets.map((s) => [s.path, summarize(rows.filter((r) => r.input === s.path))])) },
    results: rows,
  };

  writeAtomic(path.join(values.out, 'verified.json'), JSON.stringify(out, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 1));
  writeAtomic(path.join(values.out, 'VERIFIED.md'), renderMarkdown(out));
  log('done', { ...out.summary.all, out: path.relative(ROOT, values.out) });
  return out.summary.all.failed === 0 ? 0 : 2;
}

if (import.meta.main) {
  main().then(
    (code) => process.exit(code),
    (err: unknown) => {
      process.stderr.write(`${JSON.stringify({ t: new Date().toISOString(), event: 'fatal', error: err instanceof Error ? err.message : String(err) })}\n`);
      process.exit(1);
    },
  );
}
