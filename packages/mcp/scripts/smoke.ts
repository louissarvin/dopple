// Spawns `doppel-mcp` over stdio, as an MCP host does, and calls each tool. Read-only.
// Usage: DOPPEL_API_URL=http://127.0.0.1:3702 bun scripts/smoke.ts <sender> <destination> [network]
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const [sender, destination, network = 'mainnet'] = process.argv.slice(2);
if (!sender || !destination) throw new Error('usage: bun scripts/smoke.ts <sender> <destination> [mainnet|testnet]');
const env = { PATH: process.env.PATH ?? '', ...(process.env.DOPPEL_API_URL ? { DOPPEL_API_URL: process.env.DOPPEL_API_URL } : {}) };

const out = (s: string) => process.stdout.write(`${s}\n`);
const client = new Client({ name: 'doppel-smoke', version: '1.0.0' });
await client.connect(new StdioClientTransport({ command: 'bun', args: [new URL('../src/main.ts', import.meta.url).pathname], env }));
const { tools } = await client.listTools();
out('tools: ' + tools.map((t) => `${t.name} (readOnlyHint=${t.annotations?.readOnlyHint})`).join(', '));
for (const [name, args] of [
  ['check_recipient', { sender, destination, network }],
  ['registry_status', { address: destination }],
] as const) {
  const r = await client.callTool({ name, arguments: args });
  out(`\n${name} ${JSON.stringify(args)}`);
  out(JSON.stringify({ isError: r.isError ?? false, structuredContent: r.structuredContent }, null, 2));
}
await client.close();
