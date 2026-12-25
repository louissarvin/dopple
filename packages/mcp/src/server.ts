import { TESTNET_REGISTRY, parseAddress, type MemoInput, type Verdict } from '@doppel/check';
import {
  TESTNET_RPC,
  createAssessor,
  decodeTransfers,
  horizonHistory,
  simulateView,
  type Assessment,
  type CheckOptions,
  type HistoryProvider,
  type Transfer,
} from '@doppel/swk/core';
import { McpServer } from '@modelcontextprotocol/server';
import { Networks } from '@stellar/stellar-sdk';
import * as z from 'zod/v4';

export const VERSION = '0.1.0';

/** Stated in every result: a check that cannot run is an error, never GO (as `stellar doppel check`, exit 1). */
export const FAIL_POLICY =
  'Fails closed: if Horizon, the Doppel API or the registry RPC cannot be reached, the result is an error with checked=false, never GO. Do not pay on an error.';

const PASSPHRASE = { mainnet: Networks.PUBLIC, testnet: Networks.TESTNET } as const;
type NetworkName = keyof typeof PASSPHRASE;

export interface DoppelMcpOptions {
  /** Defaults to process.env. Read: DOPPEL_API_URL (or DOPPEL_API), DOPPEL_HORIZON_URL, DOPPEL_RPC_URL, DOPPEL_REGISTRY. */
  env?: Record<string, string | undefined>;
  /** Replaces Horizon history (tests). Ignored when a Doppel API is configured. */
  history?: HistoryProvider;
}

const address = (what: string) =>
  z
    .string()
    .trim()
    .refine((s) => parseAddress(s) !== null, `${what} must be a valid Stellar G, M, C or W address`)
    .describe(`${what} (G, M, C or W strkey)`);

const network = z.enum(['mainnet', 'testnet']).describe('Stellar network the payment is on');

const reasonSchema = z.object({ code: z.string(), severity: z.enum(['GO', 'WARN', 'BLOCK']), message: z.string() });

const recipientSchema = z.object({
  to: z.string(),
  from: z.string(),
  kind: z.string(),
  op: z.number(),
  verdict: z.enum(['GO', 'WARN', 'BLOCK']),
  matched: z.string().nullable().describe('Past counterparty the recipient imitates, if any'),
  reasons: z.array(reasonSchema),
});

const checkOutput = z.object({
  checked: z.boolean().describe('False when the check could not run; treat as do-not-pay'),
  verdict: z.enum(['GO', 'WARN', 'BLOCK']).nullable(),
  summary: z.string(),
  network: z.enum(['mainnet', 'testnet']),
  source: z.enum(['doppel-api', 'horizon-history', 'registry-only']),
  registry: z.string().nullable().describe('Registry consulted locally, or null (the Doppel API consults it server-side)'),
  recipients: z.array(recipientSchema),
  error: z.string().nullable(),
  failPolicy: z.string(),
});
type CheckOutput = z.infer<typeof checkOutput>;
type Reason = z.infer<typeof reasonSchema>;

const registryOutput = z.object({
  checked: z.boolean(),
  address: z.string(),
  base: z.string().nullable().describe('Base account or contract the listing is keyed by'),
  listed: z.boolean().nullable(),
  threat: z
    .object({ expires: z.number(), first_seen: z.number(), last_seen: z.number(), variant: z.number() })
    .nullable()
    .describe('Ledger numbers of the listing, when listed'),
  registry: z.string(),
  rpcUrl: z.string(),
  summary: z.string(),
  error: z.string().nullable(),
  failPolicy: z.string(),
});
type RegistryOutput = z.infer<typeof registryOutput>;

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

function apiUrl(env: DoppelMcpOptions['env'] = {}): string | undefined {
  return env.DOPPEL_API_URL || env.DOPPEL_API || undefined;
}

/** The CLI's option set (packages/cli checkOptions): API if configured, else Horizon history; registry on testnet. */
function checkOptions(o: DoppelMcpOptions): CheckOptions {
  const env = o.env ?? {};
  const api = apiUrl(env);
  const rpcUrl = env.DOPPEL_RPC_URL;
  const contractId = env.DOPPEL_REGISTRY;
  return {
    ...(api ? { api } : { history: o.history ?? horizonHistory(env.DOPPEL_HORIZON_URL ? { url: env.DOPPEL_HORIZON_URL } : {}) }),
    registry: { ...(rpcUrl ? { rpcUrl } : {}), ...(contractId ? { contractId } : {}) },
    failOpen: false,
  };
}

function registryFor(net: NetworkName, env: DoppelMcpOptions['env'] = {}): string | null {
  return env.DOPPEL_REGISTRY ?? (net === 'testnet' ? TESTNET_REGISTRY : null);
}

function line(v: Verdict, to: string, reasons: Reason[], matched: string | null): string {
  const top = reasons.find((r) => r.severity === v) ?? reasons[0];
  const why = top ? `${top.code}: ${top.message}` : 'no warning signs';
  return `${v} ${to}${matched ? ` (imitates ${matched})` : ''}: ${why}`;
}

function summarize(a: Assessment): string {
  if (!a.results.length) return 'GO: the transaction pays no recipient Doppel can see';
  const worst = a.results.find((r) => r.result.verdict === a.verdict) ?? a.results[0]!;
  const more = a.results.length > 1 ? ` (${a.results.length} recipients)` : '';
  return line(worst.result.verdict, worst.transfer.destination, worst.result.reasons, worst.result.match?.address ?? null) + more;
}

function toolResult<T extends { summary: string; checked: boolean; failPolicy: string }>(out: T) {
  const text = `${out.summary}\n${out.failPolicy}`;
  return { content: [{ type: 'text' as const, text }], structuredContent: out, ...(out.checked ? {} : { isError: true }) };
}

async function assess(o: DoppelMcpOptions, net: NetworkName, transfers: Transfer[], memo?: MemoInput): Promise<CheckOutput> {
  const env = o.env ?? {};
  const base = {
    network: net,
    source: apiUrl(env) ? ('doppel-api' as const) : ('horizon-history' as const),
    registry: apiUrl(env) ? null : registryFor(net, env),
    failPolicy: FAIL_POLICY,
  };
  let a: Assessment;
  try {
    a = await createAssessor(checkOptions(o))(transfers, { networkPassphrase: PASSPHRASE[net], memo });
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    return { ...base, checked: false, verdict: null, summary: `NOT CHECKED: ${error}`, recipients: [], error };
  }
  const recipients = a.results.map(({ transfer: t, result }) => ({
    to: t.destination,
    from: t.sender,
    kind: t.kind,
    op: t.op,
    verdict: result.verdict,
    matched: result.match?.address ?? null,
    reasons: result.reasons,
  }));
  // Same precedence as the CLI: BLOCK outranks a failed lookup; a failed lookup outranks WARN and GO.
  if (a.failure && a.verdict !== 'BLOCK') {
    const cause = (a.failure.cause as Error | undefined)?.message ?? 'unknown error';
    const error = `${a.failure.message}: ${cause}`;
    return { ...base, checked: false, verdict: null, summary: `NOT CHECKED: ${error}`, recipients, error };
  }
  return { ...base, checked: true, verdict: a.verdict, summary: summarize(a), recipients, error: null };
}

/** `is_listed` (and `threat`) on the canonical testnet registry, which lists mainnet poisoners. */
async function registryStatus(o: DoppelMcpOptions, addr: string): Promise<RegistryOutput> {
  const env = o.env ?? {};
  const contractId = env.DOPPEL_REGISTRY ?? TESTNET_REGISTRY;
  const rpcUrl = env.DOPPEL_RPC_URL ?? TESTNET_RPC;
  const base = parseAddress(addr)?.base ?? null;
  const common = { address: addr, base, registry: contractId, rpcUrl, failPolicy: FAIL_POLICY };
  try {
    if (!base) throw new Error(`not a Stellar address: ${addr}`);
    const call = (method: string) => simulateView({ rpcUrl, contractId, method, args: [base], networkPassphrase: Networks.TESTNET });
    const listed = await call('is_listed');
    if (typeof listed !== 'boolean') throw new Error('is_listed returned a non-boolean');
    let threat: RegistryOutput['threat'] = null;
    if (listed) {
      const t = (await call('threat')) as Record<string, unknown> | null;
      if (t) threat = { expires: Number(t.expires), first_seen: Number(t.first_seen), last_seen: Number(t.last_seen), variant: Number(t.variant) };
    }
    const summary = listed
      ? `LISTED: ${base} is a confirmed address poisoner in the Doppel registry${threat ? ` until ledger ${threat.expires}` : ''}. Do not pay it.`
      : `NOT LISTED: ${base} is not in the Doppel registry. This alone does not make it safe; run check_recipient with the sender.`;
    return { ...common, checked: true, listed, threat, summary, error: null };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    return { ...common, checked: false, listed: null, threat: null, summary: `NOT CHECKED: Doppel could not reach the registry: ${error}`, error };
  }
}

/** Without a sender there is no history to compare against: only the registry can answer. */
async function registryOnlyCheck(o: DoppelMcpOptions, net: NetworkName, destination: string): Promise<CheckOutput> {
  const r = await registryStatus(o, destination);
  const common = { network: net, source: 'registry-only' as const, registry: r.registry, failPolicy: FAIL_POLICY };
  if (!r.checked) return { ...common, checked: false, verdict: null, summary: r.summary, recipients: [], error: r.error };
  const reasons: Reason[] = r.listed
    ? [{ code: 'KNOWN_POISONER', severity: 'BLOCK', message: 'Destination is listed in the Doppel threat registry' }]
    : [{ code: 'NO_SENDER', severity: 'WARN', message: 'No sender given, so the lookalike check did not run; call again with sender' }];
  const verdict: Verdict = r.listed ? 'BLOCK' : 'WARN';
  return {
    ...common,
    checked: true,
    verdict,
    summary: line(verdict, destination, reasons, null),
    recipients: [{ to: destination, from: '', kind: 'transfer', op: 0, verdict, matched: null, reasons }],
    error: null,
  };
}

/** One server instance with the three read-only tools. Nothing here signs or holds a key. */
export function createDoppelServer(o: DoppelMcpOptions = {}): McpServer {
  const opts = { ...o, env: o.env ?? process.env };
  const server = new McpServer(
    { name: 'doppel', version: VERSION },
    {
      instructions:
        'Call check_recipient (with the paying account as sender) before any Stellar payment, and check_transaction_xdr on a built transaction before signing it. Pay only on verdict GO. WARN needs a human. BLOCK and any error (checked=false) mean do not pay.',
    },
  );

  server.registerTool(
    'check_recipient',
    {
      title: 'Check a Stellar payment recipient',
      description:
        'Address-poisoning check before paying: compares the destination with the sender\'s payment history (lookalike first/last characters) and the Doppel threat registry. Returns GO, WARN or BLOCK with reason codes. Read-only.',
      inputSchema: z.object({
        destination: address('Destination'),
        sender: address('Paying account').optional().describe('Paying account (G, M, C or W). Without it only the registry is checked and the verdict is at best WARN'),
        network,
      }),
      outputSchema: checkOutput,
      annotations: READ_ONLY,
    },
    async ({ destination, sender, network: net }) =>
      toolResult(
        sender
          ? await assess(opts, net, [{ sender, destination, kind: 'transfer', op: 0 }])
          : await registryOnlyCheck(opts, net, destination),
      ),
  );

  server.registerTool(
    'check_transaction_xdr',
    {
      title: 'Check every recipient in a transaction',
      description:
        'Decodes a base64 transaction envelope (for example from stellar tx ... --build-only) and checks every payment, path payment, SAC transfer, approve and claimable balance recipient before it is signed. Read-only.',
      inputSchema: z.object({
        xdr: z.string().trim().min(1).max(200_000).describe('Base64 TransactionEnvelope or FeeBumpTransactionEnvelope'),
        network,
      }),
      outputSchema: checkOutput,
      annotations: READ_ONLY,
    },
    async ({ xdr, network: net }) => {
      let decoded;
      try {
        decoded = decodeTransfers(xdr, PASSPHRASE[net]);
      } catch (e) {
        const error = `Not a transaction envelope: ${e instanceof Error ? e.message : String(e)}`;
        return toolResult<CheckOutput>({
          checked: false,
          verdict: null,
          summary: `NOT CHECKED: ${error}`,
          network: net,
          source: apiUrl(opts.env) ? 'doppel-api' : 'horizon-history',
          registry: null,
          recipients: [],
          error,
          failPolicy: FAIL_POLICY,
        });
      }
      return toolResult(await assess(opts, net, decoded.transfers, decoded.memo));
    },
  );

  server.registerTool(
    'registry_status',
    {
      title: 'Doppel registry lookup',
      description:
        'Whether an address is a confirmed address poisoner in the canonical Doppel threat registry (a testnet contract that lists mainnet poisoners), with the listing ledgers. Read-only, free simulation.',
      inputSchema: z.object({ address: address('Address') }),
      outputSchema: registryOutput,
      annotations: READ_ONLY,
    },
    async ({ address: a }) => toolResult(await registryStatus(opts, a)),
  );

  return server;
}
