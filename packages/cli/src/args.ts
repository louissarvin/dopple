/** Thrown for a malformed invocation (exit 2, like the Stellar CLI). */
export class UsageError extends Error {}

export type OutputMode = 'text' | 'json' | 'json-formatted';

/** Doppel's own flags. Prefixed so they can never collide with `stellar token transfer` flags. */
export interface DoppelFlags {
  api?: string;
  horizon?: string;
  rpcUrl?: string;
  registry?: string;
  confirmWarn: boolean;
}

/** Flags read from `stellar token transfer` args (never removed from the passthrough). */
export interface NetworkFlags {
  network?: string;
  rpcUrl?: string;
  networkPassphrase?: string;
}

const DOPPEL_VALUE: Record<string, keyof DoppelFlags> = {
  '--doppel-api': 'api',
  '--doppel-horizon': 'horizon',
  '--doppel-rpc-url': 'rpcUrl',
  '--doppel-registry': 'registry',
};

interface Token {
  name: string;
  value?: string;
  /** argv indexes this flag occupies. */
  span: number[];
}

/** Splits argv into flags (`--x v`, `--x=v`, `-n v`) and positionals, keeping argv indexes. */
function scan(argv: string[], takesValue: (name: string) => boolean): { flags: Token[]; positionals: { value: string; index: number }[] } {
  const flags: Token[] = [];
  const positionals: { value: string; index: number }[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--') {
      for (let j = i + 1; j < argv.length; j++) positionals.push({ value: argv[j]!, index: j });
      break;
    }
    if (a.startsWith('-') && a !== '-') {
      const eq = a.indexOf('=');
      if (a.startsWith('--') && eq > 0) {
        flags.push({ name: a.slice(0, eq), value: a.slice(eq + 1), span: [i] });
      } else if (takesValue(a)) {
        if (i + 1 >= argv.length) throw new UsageError(`${a} needs a value`);
        flags.push({ name: a, value: argv[i + 1], span: [i, i + 1] });
        i++;
      } else {
        flags.push({ name: a, span: [i] });
      }
    } else {
      positionals.push({ value: a, index: i });
    }
  }
  return { flags, positionals };
}

const last = (flags: Token[], ...names: string[]) => flags.filter((f) => names.includes(f.name)).at(-1)?.value;

function doppelFlags(flags: Token[]): DoppelFlags {
  const d: DoppelFlags = { confirmWarn: flags.some((f) => f.name === '--confirm-warn') };
  for (const f of flags) {
    const k = DOPPEL_VALUE[f.name];
    if (k && k !== 'confirmWarn') (d as unknown as Record<string, string | undefined>)[k] = f.value;
  }
  return d;
}

function output(flags: Token[]): OutputMode {
  const o = last(flags, '--output') ?? 'text';
  if (o !== 'text' && o !== 'json' && o !== 'json-formatted') throw new UsageError(`invalid --output ${o}: use text, json or json-formatted`);
  return o;
}

export interface CheckArgs {
  dest: string;
  from?: string;
  network: NetworkFlags;
  output: OutputMode;
  doppel: DoppelFlags;
}

const CHECK_VALUES = new Set(['--from', '--network', '-n', '--output', '--rpc-url', '--network-passphrase', ...Object.keys(DOPPEL_VALUE)]);

function known(flags: Token[], allowed: Set<string>, extra: string[] = []): void {
  for (const f of flags) if (!allowed.has(f.name) && !extra.includes(f.name)) throw new UsageError(`unknown flag ${f.name}`);
}

export function parseCheck(argv: string[]): CheckArgs {
  const { flags, positionals } = scan(argv, (n) => CHECK_VALUES.has(n));
  known(flags, CHECK_VALUES);
  if (positionals.length !== 1) throw new UsageError('usage: stellar doppel check <dest> [--from <G|C|alias>] [--network testnet|mainnet] [--output json]');
  const network = last(flags, '--network', '-n');
  if (network && network !== 'testnet' && network !== 'mainnet') throw new UsageError(`--network must be testnet or mainnet, got ${network}`);
  return {
    dest: positionals[0]!.value,
    from: last(flags, '--from'),
    network: { network, rpcUrl: last(flags, '--rpc-url'), networkPassphrase: last(flags, '--network-passphrase') },
    output: output(flags),
    doppel: doppelFlags(flags),
  };
}

export interface CheckXdrArgs {
  source: string;
  network: NetworkFlags;
  output: OutputMode;
  doppel: DoppelFlags;
}

export function parseCheckXdr(argv: string[]): CheckXdrArgs {
  const values = new Set([...CHECK_VALUES].filter((n) => n !== '--from'));
  const { flags, positionals } = scan(argv, (n) => values.has(n));
  known(flags, values);
  if (positionals.length !== 1) throw new UsageError('usage: stellar doppel check-xdr <file|-> [--network testnet|mainnet] [--output json]');
  return {
    source: positionals[0]!.value,
    network: { network: last(flags, '--network', '-n'), rpcUrl: last(flags, '--rpc-url'), networkPassphrase: last(flags, '--network-passphrase') },
    output: output(flags),
    doppel: doppelFlags(flags),
  };
}

// `stellar token transfer` flags that take a value (30.1.0 --help); anything else is a switch.
const TRANSFER_VALUES = new Set([
  '--id',
  '--from',
  '--to',
  '--amount',
  '--output',
  '--rpc-url',
  '--rpc-header',
  '--network-passphrase',
  '--network',
  '-n',
  '--filter-logs',
  '-f',
  '--config-dir',
  '--sign-with-key',
  '--hd-path',
  ...Object.keys(DOPPEL_VALUE),
]);

export interface TransferArgs {
  from?: string;
  to?: string;
  network: NetworkFlags;
  output: OutputMode;
  configDir?: string;
  doppel: DoppelFlags;
  /** The original argv minus Doppel's own flags, in order, for `stellar token transfer`. */
  passthrough: string[];
}

export function parseTransfer(argv: string[]): TransferArgs {
  const { flags } = scan(argv, (n) => TRANSFER_VALUES.has(n));
  const drop = new Set(flags.filter((f) => f.name === '--confirm-warn' || f.name in DOPPEL_VALUE).flatMap((f) => f.span));
  return {
    from: last(flags, '--from'),
    to: last(flags, '--to'),
    network: { network: last(flags, '--network', '-n'), rpcUrl: last(flags, '--rpc-url'), networkPassphrase: last(flags, '--network-passphrase') },
    output: output(flags),
    configDir: last(flags, '--config-dir'),
    doppel: doppelFlags(flags),
    passthrough: argv.filter((_, i) => !drop.has(i)),
  };
}
