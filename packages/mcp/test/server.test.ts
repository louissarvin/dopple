import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { Account, Asset, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { FAIL_POLICY, createDoppelServer, type DoppelMcpOptions } from '../src/server.ts';
import { D3_FAKE, D3_REAL, DOWN, LISTED, PAYER, RPC, THREAT, history, rpcCalls } from './fixtures.ts';

/** An in-memory MCP client linked to a fresh server: the full protocol, no process, no network. */
async function connect(o: DoppelMcpOptions) {
  const server = createDoppelServer(o);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'doppel-test', version: '1.0.0' });
  await client.connect(clientSide);
  open.push(client);
  return client;
}
const open: Client[] = [];
afterAll(async () => {
  for (const c of open) await c.close();
});
beforeEach(() => {
  rpcCalls.length = 0;
});

/** Hermetic env: registry RPC is the local stand-in, no Doppel API, history injected. */
const LOCAL: DoppelMcpOptions = { env: { DOPPEL_RPC_URL: RPC }, history };

type Out = Record<string, unknown> & { checked: boolean; verdict: string | null; recipients: { reasons: { code: string }[]; matched: string | null }[] };
const call = async (c: Client, name: string, args: Record<string, unknown>) => {
  const r = await c.callTool({ name, arguments: args });
  const text = (r.content as { type: string; text: string }[]).map((b) => b.text).join('\n');
  return { isError: r.isError === true, text, out: r.structuredContent as Out };
};

describe('tools/list', () => {
  let client: Client;
  beforeAll(async () => {
    client = await connect(LOCAL);
  });

  test('three read-only tools with zod-derived schemas', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(['check_recipient', 'check_transaction_xdr', 'registry_status']);
    for (const t of tools) {
      expect(t.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
      expect(t.outputSchema?.type).toBe('object');
    }
    const check = tools.find((t) => t.name === 'check_recipient')!;
    expect(check.inputSchema.required?.sort()).toEqual(['destination', 'network']);
    expect(Object.keys(check.inputSchema.properties ?? {}).sort()).toEqual(['destination', 'network', 'sender']);
    expect(client.getInstructions()).toContain('Pay only on verdict GO');
  });
});

describe('check_recipient', () => {
  test('a STRONG lookalike of a past counterparty is BLOCK', async () => {
    const c = await connect(LOCAL);
    const r = await call(c, 'check_recipient', { destination: D3_FAKE, sender: PAYER, network: 'mainnet' });
    expect(r.isError).toBe(false);
    expect(r.out).toMatchObject({ checked: true, verdict: 'BLOCK', source: 'horizon-history', network: 'mainnet', error: null, failPolicy: FAIL_POLICY });
    expect(r.out.recipients[0]!.matched).toBe(D3_REAL);
    expect(r.out.recipients[0]!.reasons.map((x) => x.code)).toContain('LOOKALIKE');
    expect(r.text).toStartWith(`BLOCK ${D3_FAKE} (imitates ${D3_REAL}): LOOKALIKE`);
    expect(r.text).toContain('Fails closed');
  });

  test('the real counterparty is GO, and on testnet the registry is consulted', async () => {
    const c = await connect(LOCAL);
    const r = await call(c, 'check_recipient', { destination: D3_REAL, sender: PAYER, network: 'testnet' });
    expect(r.out).toMatchObject({ checked: true, verdict: 'GO', registry: 'CDT4WYV32DXYSCIJGKHWXX6LCHFCCJEXWMTFPQU2W4VRNUWHTE7UCOGE' });
    expect(rpcCalls).toEqual(['is_listed']);
  });

  test('a registry-listed destination is BLOCK with no history match', async () => {
    const c = await connect(LOCAL);
    const r = await call(c, 'check_recipient', { destination: LISTED, sender: PAYER, network: 'testnet' });
    expect(r.out.verdict).toBe('BLOCK');
    expect(r.out.recipients[0]!.reasons[0]!.code).toBe('KNOWN_POISONER');
  });

  test('without a sender only the registry runs: listed is BLOCK, otherwise WARN, never GO', async () => {
    const c = await connect(LOCAL);
    const listed = await call(c, 'check_recipient', { destination: LISTED, network: 'mainnet' });
    expect(listed.out).toMatchObject({ checked: true, verdict: 'BLOCK', source: 'registry-only' });
    const other = await call(c, 'check_recipient', { destination: D3_REAL, network: 'mainnet' });
    expect(other.out).toMatchObject({ checked: true, verdict: 'WARN' });
    expect(other.out.recipients[0]!.reasons[0]!.code).toBe('NO_SENDER');
  });

  test('a malformed address is rejected by the schema before any lookup', async () => {
    const c = await connect(LOCAL);
    for (const args of [
      { destination: 'GNOTANADDRESS', network: 'mainnet' },
      { destination: D3_FAKE.slice(0, -1) + 'A', sender: PAYER, network: 'mainnet' },
      { destination: D3_FAKE, sender: 'SB...secret', network: 'mainnet' },
      { destination: D3_FAKE, network: 'futurenet' },
    ]) {
      const r = await call(c, 'check_recipient', args);
      expect(r.isError).toBe(true);
      expect(r.text).toContain('Input validation error');
    }
    expect(rpcCalls).toEqual([]);
  });

  test('an unreachable Doppel API is an error with checked=false, never GO (no silent fallback)', async () => {
    const c = await connect({ env: { DOPPEL_API_URL: DOWN, DOPPEL_RPC_URL: RPC } });
    const r = await call(c, 'check_recipient', { destination: D3_REAL, sender: PAYER, network: 'testnet' });
    expect(r.isError).toBe(true);
    expect(r.out).toMatchObject({ checked: false, verdict: null, source: 'doppel-api' });
    expect(r.out.error).toBeTruthy();
    expect(r.text).toStartWith('NOT CHECKED');
    expect(r.text).toContain('never GO');
  });

  test('an unreachable registry RPC is an error too', async () => {
    const c = await connect({ env: { DOPPEL_RPC_URL: DOWN }, history });
    const r = await call(c, 'check_recipient', { destination: D3_REAL, sender: PAYER, network: 'testnet' });
    expect(r.out).toMatchObject({ checked: false, verdict: null });
    expect(String(r.out.error)).toContain('threat registry');
  });
});

describe('check_transaction_xdr', () => {
  const envelope = (dest: string) =>
    new TransactionBuilder(new Account(PAYER, '1'), { fee: '100', networkPassphrase: Networks.PUBLIC })
      .addOperation(Operation.payment({ destination: D3_REAL, asset: Asset.native(), amount: '1' }))
      .addOperation(Operation.payment({ destination: dest, asset: Asset.native(), amount: '1' }))
      .setTimeout(0)
      .build()
      .toXDR();

  test('checks every payment in the envelope; one lookalike makes the whole transaction BLOCK', async () => {
    const c = await connect(LOCAL);
    const r = await call(c, 'check_transaction_xdr', { xdr: envelope(D3_FAKE), network: 'mainnet' });
    expect(r.out).toMatchObject({ checked: true, verdict: 'BLOCK' });
    expect(r.out.recipients).toHaveLength(2);
    expect(r.text).toContain('(2 recipients)');
  });

  test('a string that is not an envelope is reported, not guessed', async () => {
    const c = await connect(LOCAL);
    const r = await call(c, 'check_transaction_xdr', { xdr: 'AAAAnotxdr', network: 'mainnet' });
    expect(r.isError).toBe(true);
    expect(r.out).toMatchObject({ checked: false, verdict: null });
    expect(String(r.out.error)).toStartWith('Not a transaction envelope');
  });
});

describe('registry_status', () => {
  test('a listed address returns its listing ledgers; an unlisted one says it is not proof of safety', async () => {
    const c = await connect(LOCAL);
    const listed = await call(c, 'registry_status', { address: LISTED });
    expect(listed.out).toMatchObject({ checked: true, listed: true, threat: THREAT, base: LISTED });
    const muxedOrOther = await call(c, 'registry_status', { address: D3_REAL });
    expect(muxedOrOther.out).toMatchObject({ checked: true, listed: false, threat: null });
    expect(muxedOrOther.text).toContain('does not make it safe');
  });

  test('registry RPC down is an error', async () => {
    const c = await connect({ env: { DOPPEL_RPC_URL: DOWN } });
    const r = await call(c, 'registry_status', { address: LISTED });
    expect(r.isError).toBe(true);
    expect(r.out).toMatchObject({ checked: false, listed: null });
  });
});
