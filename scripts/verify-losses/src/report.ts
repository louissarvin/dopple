import type { ResultRow } from './main.ts';

interface Summary {
  claims: number;
  verified: number;
  failed: number;
  xlmVerified: string;
  amountFromCap67Event: number;
}

export interface Report {
  generatedAt: string;
  tool: { script: string; stellarSdk: string | undefined; runtime: string };
  dataLake: { base: string; configUrl: string; configSha256: string };
  inputs: { kind: string; path: string; sha256: string; claims: number; note: string | null }[];
  summary: { all: Summary; byInput: Record<string, Summary> };
  results: ResultRow[];
}

const short = (a: string) => `${a.slice(0, 8)}...${a.slice(-4)}`;
const xlm = (s: string) => {
  const [i, f] = s.split('.');
  return `${BigInt(i!).toLocaleString('en-US')}.${f ?? '0000000'}`;
};

function table(rows: ResultRow[]): string[] {
  const head = [
    '| Claim | Label | Tx | Ledger (close UTC) | From | To | Op | XLM | Amount proven by | Result | Data lake object | Object sha256 |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|',
  ];
  return head.concat(
    rows.map((r) => {
      const close = r.ledgerInfo ? r.ledgerInfo.closeTime.slice(0, 19).replace('T', ' ') : '-';
      const op = r.observed.op ? `${r.observed.op.index}: ${r.observed.op.type}` : '-';
      const proof = r.amountSource === 'cap67-event' ? 'op + CAP-67 event' : r.amountSource === 'operation' ? 'op only' : '-';
      const obj = r.object ? `[${r.object.key.split('/').pop()}](${r.object.url})` : '-';
      return `| ${r.id} | ${r.label ?? '-'} | \`${r.tx}\` | ${r.ledger} (${close}) | ${short(r.claim.from)} | ${short(r.claim.to)} | ${op} | ${xlm(r.claim.amount)} | ${proof} | ${r.verified ? 'VERIFIED' : '**NOT VERIFIED**'} | ${obj} | \`${r.object?.sha256 ?? '-'}\` |`;
    }),
  );
}

export function renderMarkdown(r: Report): string {
  const failed = r.results.filter((x) => !x.verified);
  const lines = [
    '# Address-poisoning losses, proven from raw ledgers',
    '',
    `Generated ${r.generatedAt} by \`${r.tool.script}\` (@stellar/stellar-sdk ${r.tool.stellarSdk}, ${r.tool.runtime}).`,
    '',
    `Source: the public Stellar data lake at ${r.dataLake.base} (config ${r.dataLake.configUrl}, sha256 \`${r.dataLake.configSha256.slice(0, 16)}\`). No Horizon, RPC or explorer data is used. Ledger numbers, addresses and amounts in the inputs are claims; each one is checked against the ledger file.`,
    '',
    `**${r.summary.all.verified} of ${r.summary.all.claims} claims verified, ${r.summary.all.xlmVerified} XLM.** ${r.summary.all.failed ? `${r.summary.all.failed} did not verify (listed below).` : 'None failed.'}`,
    '',
    'For each claim the verifier downloads the ledger object, checks the file against its own header (ledger hash, tx set hash, result set hash), recomputes the tx hash from the envelope, then reads success, source, destination, asset and amount from the operation and its CAP-67 transfer event. Full check list and per-check results are in `verified.json`.',
    '',
    'To re-check one row: download the object URL, compare its sha256 with the table, then run `bun run census:verify` (it reuses `evidence/datalake/cache/` when the files are there).',
    '',
  ];
  for (const input of r.inputs) {
    const rows = r.results.filter((x) => x.input === input.path);
    const s = r.summary.byInput[input.path]!;
    lines.push(`## ${input.path}`, '', `${input.note ?? input.kind}. ${s.verified} of ${s.claims} verified, ${s.xlmVerified} XLM. Input sha256 \`${input.sha256.slice(0, 16)}\`.`, '', ...table(rows), '');
  }
  if (failed.length) {
    lines.push('## Not verified', '');
    for (const f of failed) lines.push(`- ${f.id} (${f.tx}): ${f.failures.join('; ')}`);
    lines.push('');
  }
  return lines.join('\n');
}
