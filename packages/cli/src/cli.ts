import { TESTNET_REGISTRY, parseAddress, type MemoInput, type Reason, type Verdict } from '@doppel/check';
import {
  DoppelCheckError,
  createAssessor,
  decodeTransfers,
  horizonHistory,
  type Assessment,
  type CheckOptions,
  type DoppelFinding,
  type Transfer,
} from '@doppel/swk/core';
import { Keypair, Networks } from '@stellar/stellar-sdk';
import {
  UsageError,
  parseCheck,
  parseCheckXdr,
  parseTransfer,
  type DoppelFlags,
  type NetworkFlags,
  type OutputMode,
} from './args.ts';

export const VERSION = '0.1.0';
export const EXIT = { GO: 0, RUNTIME: 1, USAGE: 2, WARN: 10, BLOCK: 20 } as const;

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface Deps {
  /** Runs `stellar <args>` and captures its output. */
  stellar: (args: string[]) => Promise<RunResult>;
  /** Runs `stellar <args>` with inherited stdio and returns its exit code. */
  exec: (args: string[]) => Promise<number>;
  out: (s: string) => void;
  err: (s: string) => void;
  env: Record<string, string | undefined>;
  /** Reads a file, or stdin for `-`. */
  read: (path: string) => Promise<string>;
}

/** Error envelope types, following the CLI's token family (`{"error": {"type", "message"}}`). */
export type ErrorType = 'config' | 'invalid_address' | 'network' | 'decode' | 'doppel_blocked' | 'doppel_warning' | 'internal';

class CliError extends Error {
  constructor(
    readonly type: ErrorType,
    message: string,
    readonly code: number = EXIT.RUNTIME
  ) {
    super(message);
  }
}

const NETWORKS: Record<string, string> = {
  testnet: Networks.TESTNET,
  mainnet: Networks.PUBLIC,
  public: Networks.PUBLIC,
  pubnet: Networks.PUBLIC,
};

const NETWORK_NAME: Record<string, string> = { [Networks.TESTNET]: 'testnet', [Networks.PUBLIC]: 'mainnet' };

/** Reads `stellar env` lines like `STELLAR_NETWORK=testnet # default`. */
async function stellarEnv(deps: Deps, name: string): Promise<string | undefined> {
  const r = await deps.stellar(['env']);
  if (r.code !== 0) return undefined;
  for (const line of r.stdout.split('\n')) {
    const m = line.match(/^([A-Z_]+)=(\S*)/);
    if (m && m[1] === name && m[2]) return m[2];
  }
  return undefined;
}

/** Passphrase from flags, env, a known name, or the CLI's own network config (`stellar network info`). */
export async function resolvePassphrase(n: NetworkFlags, deps: Deps): Promise<string> {
  const explicit = n.networkPassphrase ?? deps.env.STELLAR_NETWORK_PASSPHRASE;
  if (explicit) return explicit;
  const name = n.network ?? deps.env.STELLAR_NETWORK ?? (await stellarEnv(deps, 'STELLAR_NETWORK'));
  if (name && NETWORKS[name]) return NETWORKS[name]!;
  const args = ['network', 'info', '--output', 'json'];
  if (name) args.push('--network', name);
  if (n.rpcUrl) args.push('--rpc-url', n.rpcUrl);
  const r = await deps.stellar(args);
  if (r.code === 0) {
    try {
      const info = JSON.parse(r.stdout) as { passphrase?: unknown };
      if (typeof info.passphrase === 'string' && info.passphrase) return info.passphrase;
    } catch {
      // fall through to the config error
    }
  }
  throw new CliError('config', 'No network: pass --network testnet|mainnet or run `stellar network use <name>`', EXIT.USAGE);
}

/** A G/M/C address as is, an `S...` secret as its public key (never echoed), else a CLI identity or contract alias. */
export async function resolveAddress(value: string, deps: Deps, configDir?: string): Promise<string> {
  if (parseAddress(value)) return value;
  if (/^S[A-Z2-7]{55}$/.test(value)) {
    try {
      return Keypair.fromSecret(value).publicKey();
    } catch {
      throw new CliError('invalid_address', 'Invalid secret key', EXIT.USAGE);
    }
  }
  const cfg = configDir ? ['--config-dir', configDir] : [];
  const key = await deps.stellar(['keys', 'address', value, ...cfg]);
  const g = key.stdout.trim();
  if (key.code === 0 && parseAddress(g)) return g;
  const alias = await deps.stellar(['contract', 'alias', 'show', value, ...cfg]);
  const c = alias.stdout.trim();
  if (alias.code === 0 && parseAddress(c)) return c;
  throw new CliError('config', `Cannot resolve "${value}": not an address, identity (stellar keys address) or contract alias`, EXIT.USAGE);
}

function checkOptions(d: DoppelFlags, env: Deps['env']): CheckOptions {
  const api = d.api ?? env.DOPPEL_API;
  const horizon = d.horizon ?? env.DOPPEL_HORIZON_URL;
  const rpcUrl = d.rpcUrl ?? env.DOPPEL_RPC_URL;
  const contractId = d.registry ?? env.DOPPEL_REGISTRY;
  return {
    ...(api ? { api } : { history: horizonHistory(horizon ? { url: horizon } : {}) }),
    registry: { ...(rpcUrl ? { rpcUrl } : {}), ...(contractId ? { contractId } : {}) },
    failOpen: false,
  };
}

function registryFor(passphrase: string, d: DoppelFlags, env: Deps['env']): string | null {
  return d.registry ?? env.DOPPEL_REGISTRY ?? (passphrase === Networks.TESTNET ? TESTNET_REGISTRY : null);
}

interface RecipientJson {
  to: string;
  from: string;
  kind: string;
  op: number;
  verdict: Verdict;
  variant: string | null;
  matched: string | null;
  reasons: Reason[];
}

function report(a: Assessment, passphrase: string, registry: string | null) {
  const byKey = new Map<string, DoppelFinding>(a.findings.map((f) => [`${f.op}|${f.recipient}`, f]));
  const recipients: RecipientJson[] = a.results.map(({ transfer: t, result }) => {
    const f = byKey.get(`${t.op}|${t.destination}`);
    return {
      to: t.destination,
      from: t.sender,
      kind: t.kind,
      op: t.op,
      verdict: result.verdict,
      variant: f?.variant ?? null,
      matched: result.match?.address ?? null,
      reasons: result.reasons,
    };
  });
  return {
    verdict: a.verdict,
    network: NETWORK_NAME[passphrase] ?? null,
    network_passphrase: passphrase,
    registry,
    recipients,
  };
}

function emit(deps: Deps, mode: OutputMode, value: unknown): void {
  deps.out(mode === 'json-formatted' ? JSON.stringify(value, null, 2) + '\n' : JSON.stringify(value) + '\n');
}

function text(r: ReturnType<typeof report>): string {
  const lines = [`${r.verdict}  ${r.recipients.length} recipient(s) on ${r.network ?? r.network_passphrase}`];
  for (const x of r.recipients) {
    lines.push(`  ${x.verdict.padEnd(5)} ${x.to}${x.matched ? `  imitates ${x.matched}` : ''}`);
    for (const reason of x.reasons) lines.push(`        ${reason.code}: ${reason.message}`);
  }
  return lines.join('\n') + '\n';
}

const exitFor = (v: Verdict) => (v === 'BLOCK' ? EXIT.BLOCK : v === 'WARN' ? EXIT.WARN : EXIT.GO);

/** BLOCK outranks a failed lookup; a failed lookup outranks WARN and GO (fail closed). */
function failureOrNull(a: Assessment): DoppelCheckError | null {
  return a.verdict === 'BLOCK' ? null : a.failure;
}

async function assess(transfers: Transfer[], passphrase: string, d: DoppelFlags, deps: Deps, memo?: MemoInput) {
  const a = await createAssessor(checkOptions(d, deps.env))(transfers, { networkPassphrase: passphrase, memo });
  const failure = failureOrNull(a);
  if (failure) throw new CliError('network', `${failure.message}: ${(failure.cause as Error)?.message ?? 'unknown error'}`);
  return a;
}

async function runCheck(argv: string[], deps: Deps): Promise<{ code: number; mode: OutputMode }> {
  const args = parseCheck(argv);
  const mode = args.output;
  if (!parseAddress(args.dest) && /^[GMCW][A-Z2-7]{55,68}$/.test(args.dest)) {
    throw new CliError('invalid_address', `Invalid destination address ${args.dest}`, EXIT.USAGE);
  }
  const passphrase = await resolvePassphrase(args.network, deps);
  const fromRaw = args.from ?? deps.env.STELLAR_ACCOUNT ?? (await stellarEnv(deps, 'STELLAR_ACCOUNT'));
  if (!fromRaw) throw new CliError('config', 'No sender: pass --from <G|C|alias> or run `stellar keys use <name>`', EXIT.USAGE);
  const from = await resolveAddress(fromRaw, deps);
  const dest = await resolveAddress(args.dest, deps);
  const a = await assess([{ sender: from, destination: dest, kind: 'transfer', op: 0 }], passphrase, args.doppel, deps);
  const r = report(a, passphrase, registryFor(passphrase, args.doppel, deps.env));
  if (mode === 'text') deps.out(text(r));
  else emit(deps, mode, { check: r });
  return { code: exitFor(a.verdict), mode };
}

async function runCheckXdr(argv: string[], deps: Deps): Promise<{ code: number; mode: OutputMode }> {
  const args = parseCheckXdr(argv);
  const mode = args.output;
  const passphrase = await resolvePassphrase(args.network, deps);
  let decoded;
  try {
    decoded = decodeTransfers((await deps.read(args.source)).trim(), passphrase);
  } catch (e) {
    throw new CliError('decode', `Not a transaction envelope: ${(e as Error).message}`);
  }
  const a = await assess(decoded.transfers, passphrase, args.doppel, deps, decoded.memo);
  const r = report(a, passphrase, registryFor(passphrase, args.doppel, deps.env));
  if (mode === 'text') deps.out(text(r));
  else emit(deps, mode, { check: r });
  return { code: exitFor(a.verdict), mode };
}

async function runTransfer(argv: string[], deps: Deps): Promise<{ code: number; mode: OutputMode }> {
  const args = parseTransfer(argv);
  const mode = args.output;
  if (!args.from || !args.to) throw new CliError('config', 'stellar doppel transfer needs --from and --to, like stellar token transfer', EXIT.USAGE);
  const passphrase = await resolvePassphrase(args.network, deps);
  const from = await resolveAddress(args.from, deps, args.configDir);
  const to = await resolveAddress(args.to, deps, args.configDir);
  const a = await assess([{ sender: from, destination: to, kind: 'transfer', op: 0 }], passphrase, args.doppel, deps);
  const r = report(a, passphrase, registryFor(passphrase, args.doppel, deps.env));

  const refuse = (type: ErrorType, message: string, code: number) => {
    if (mode === 'text') deps.err(`doppel: ${message}\n` + text(r));
    else emit(deps, mode, { error: { type, message }, check: r });
    return { code, mode };
  };
  if (a.verdict === 'BLOCK') return refuse('doppel_blocked', `refused: ${to} is a likely address-poisoning recipient`, EXIT.BLOCK);
  if (a.verdict === 'WARN' && !args.doppel.confirmWarn) {
    return refuse('doppel_warning', `refused: ${to} needs review; rerun with --confirm-warn to send anyway`, EXIT.WARN);
  }
  // Stdout stays the real transfer's output so callers parse it exactly as before.
  if (mode === 'text') deps.err(`doppel: ${a.verdict} for ${to}, running stellar token transfer\n`);
  return { code: await deps.exec(['token', 'transfer', ...args.passthrough]), mode };
}

const HELP = `stellar-doppel ${VERSION}: address-poisoning check for the Stellar CLI

Usage:
  stellar doppel check <dest> [--from <G|C|alias>] [--network testnet|mainnet] [--output text|json|json-formatted]
  stellar doppel transfer <stellar token transfer args> [--confirm-warn]
  stellar doppel check-xdr <file|-> [--network testnet|mainnet] [--output json]

Exit codes: 0 GO, 10 WARN, 20 BLOCK, 1 check could not run, 2 bad invocation.
Doppel flags (also env): --doppel-api (DOPPEL_API), --doppel-horizon (DOPPEL_HORIZON_URL),
  --doppel-rpc-url (DOPPEL_RPC_URL), --doppel-registry (DOPPEL_REGISTRY).
`;

/** Runs one invocation and returns the process exit code. Never throws. */
export async function main(argv: string[], deps: Deps): Promise<number> {
  const [cmd, ...rest] = argv;
  const json = rest.some((a, i) => (a === '--output' && rest[i + 1]?.startsWith('json')) || a.startsWith('--output=json'));
  const mode: OutputMode = rest.some((a, i) => (a === '--output' && rest[i + 1] === 'json-formatted') || a === '--output=json-formatted')
    ? 'json-formatted'
    : json
      ? 'json'
      : 'text';
  try {
    switch (cmd) {
      case 'check':
        return (await runCheck(rest, deps)).code;
      case 'check-xdr':
        return (await runCheckXdr(rest, deps)).code;
      case 'transfer':
        return (await runTransfer(rest, deps)).code;
      case 'version':
      case '--version':
      case '-V':
        deps.out(`stellar-doppel ${VERSION}\n`);
        return EXIT.GO;
      case undefined:
      case 'help':
      case '--help':
      case '-h':
        deps.out(HELP);
        return cmd === undefined ? EXIT.USAGE : EXIT.GO;
      default:
        throw new UsageError(`unknown command ${cmd}; run stellar doppel --help`);
    }
  } catch (e) {
    const usage = e instanceof UsageError;
    const ce = e instanceof CliError ? e : null;
    const type: ErrorType = ce?.type ?? (usage ? 'config' : 'internal');
    const message = e instanceof Error ? e.message : String(e);
    const code = ce?.code ?? (usage ? EXIT.USAGE : EXIT.RUNTIME);
    if (mode === 'text') deps.err(`error: ${message}\n`);
    else emit(deps, mode, { error: { type, message } });
    return code;
  }
}
