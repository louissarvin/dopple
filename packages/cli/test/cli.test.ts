import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Account, Address, Asset, Keypair, Networks, Operation, TransactionBuilder, type Transaction } from '@stellar/stellar-sdk';
import { muxAddress } from '@doppel/check';
import { parseTransfer } from '../src/args.ts';

// Live mainnet lookalike pairs (packages/check/test/check.test.ts).
const D3_REAL = 'GCHJ2FMFITRIN247AIGCOEKLFJSX66CWVN3PJ5MJRJOVJI3HP7R3MNUC';
const D3_FAKE = 'GCHJOT7PXE3B2FMVTRDKP5Y2U2FQ4K3ZH22PK5K5XVYNG63TANE4MNUC';
const LOSS8_REAL = 'GBCUHRFJRYFVM3PB5OLPWKRUPYY7LMW3X7GDNVWA3RCGOMGXLHBPX5NT';
const LOSS8_FAKE = 'GBTOV32BBCH3W4TQR3JJ7FMITLT77XB73QMN5UFZXEIVR3CAU4IZX5NT';
const FRESH = 'GDQE7YHNL7L7M664GJXU5VVEIBTYG44O3PHWVZCZJZQ2FDFO4S2XGAFE';
const alice = Keypair.random().publicKey();

// Raw testnet is_listed answers recorded by packages/swk/scripts/capture-registry.ts.
const sim = JSON.parse(readFileSync(new URL('../../swk/test/registry-sim.json', import.meta.url), 'utf8')) as {
  listed: { address: string; response: unknown };
  unlisted: { response: unknown };
};
const LISTED = sim.listed.address;

let rpcDown = false;
const rpc = Bun.serve({
  port: 0,
  async fetch(req) {
    if (rpcDown) return new Response('unavailable', { status: 503 });
    const body = (await req.json()) as { params: { transaction: string } };
    const tx = TransactionBuilder.fromXDR(body.params.transaction, Networks.TESTNET) as Transaction;
    const op = tx.operations[0];
    if (op?.type !== 'invokeHostFunction' || op.func.type !== 'hostFunctionTypeInvokeContract') throw new Error('unexpected op');
    const arg = op.func.invokeContract.args[0];
    if (arg?.type !== 'scvAddress') throw new Error('unexpected arg');
    return Response.json(Address.fromScAddress(arg.address).toString() === LISTED ? sim.listed.response : sim.unlisted.response);
  },
});

// Horizon /accounts/{id}/payments: alice paid D3_REAL and LOSS8_REAL.
const horizon = Bun.serve({
  port: 0,
  fetch(req) {
    if (!new URL(req.url).pathname.includes(alice)) return new Response('{}', { status: 404 });
    const records = [D3_REAL, LOSS8_REAL].map((to) => ({ type: 'payment', from: alice, to, amount: '50.0000000' }));
    return Response.json({ _links: {}, _embedded: { records } });
  },
});

// A stand-in `stellar` that resolves the alias `alice` and records every `token transfer` argv.
const dir = mkdtempSync(join(tmpdir(), 'doppel-cli-'));
const calls = join(dir, 'calls.jsonl');
const fake = join(dir, 'stellar');
writeFileSync(
  fake,
  `#!/usr/bin/env bun
const a = process.argv.slice(2);
const fs = require('node:fs');
if (a[0] === 'keys' && a[1] === 'address') { if (a[2] === 'alice') { console.log('${alice}'); process.exit(0); } console.error('error: invalid signing key or identity name'); process.exit(1); }
if (a[0] === 'contract' && a[1] === 'alias') { process.exit(1); }
if (a[0] === 'env') process.exit(0);
if (a[0] === 'token' && a[1] === 'transfer') {
  fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(a.slice(2)) + '\\n');
  console.log(JSON.stringify({ tx_hash: 'f'.repeat(64), result: null }));
  process.exit(Number(process.env.FAKE_EXIT ?? 0));
}
console.error('fake stellar: unexpected ' + a.join(' ')); process.exit(3);
`
);
chmodSync(fake, 0o755);

afterAll(() => {
  rpc.stop(true);
  horizon.stop(true);
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  rpcDown = false;
  rmSync(calls, { force: true });
});

const MAIN = new URL('../src/main.ts', import.meta.url).pathname;

async function run(args: string[], opts: { stdin?: string; env?: Record<string, string> } = {}) {
  const p = Bun.spawn(['bun', MAIN, ...args], {
    stdin: opts.stdin === undefined ? 'ignore' : new Blob([opts.stdin]),
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      PATH: process.env.PATH ?? '',
      STELLAR_DOPPEL_STELLAR_BIN: fake,
      DOPPEL_HORIZON_URL: `http://localhost:${horizon.port}`,
      DOPPEL_RPC_URL: `http://localhost:${rpc.port}`,
      ...opts.env,
    },
  });
  const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(stdout.trim().split('\n').at(-1) ?? '') as Record<string, unknown>;
  } catch {
    // text mode
  }
  return { code, stdout, stderr, json };
}
const transfers = (): string[][] => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
const T = ['--network', 'testnet', '--output', 'json'];

describe('stellar doppel check', () => {
  test('GO exits 0 with a {"check": ...} envelope', async () => {
    const r = await run(['check', FRESH, '--from', 'alice', ...T]);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe('');
    expect(r.json).toMatchObject({ check: { verdict: 'GO', network: 'testnet', recipients: [{ to: FRESH, from: alice, verdict: 'GO' }] } });
  });

  test('a STRONG lookalike of a past payee is BLOCK, exit 20', async () => {
    const r = await run(['check', D3_FAKE, '--from', 'alice', ...T]);
    expect(r.code).toBe(20);
    expect(r.json).toMatchObject({ check: { verdict: 'BLOCK', recipients: [{ variant: 'LOOKALIKE', matched: D3_REAL }] } });
  });

  test('a suffix-only lookalike is WARN, exit 10; a muxed lookalike is BLOCK', async () => {
    expect((await run(['check', LOSS8_FAKE, '--from', alice, ...T])).code).toBe(10);
    expect((await run(['check', muxAddress(D3_FAKE, 9n), '--from', alice, ...T])).code).toBe(20);
  });

  test('a registry listing is BLOCK even with no history match', async () => {
    const r = await run(['check', LISTED, '--from', 'alice', ...T]);
    expect(r.code).toBe(20);
    expect(r.json).toMatchObject({ check: { recipients: [{ variant: 'KNOWN_POISONER' }] } });
  });

  test('registry unreachable: exit 1 with a network error, never GO', async () => {
    rpcDown = true;
    const r = await run(['check', FRESH, '--from', 'alice', ...T]);
    expect(r.code).toBe(1);
    expect(r.json).toMatchObject({ error: { type: 'network' } });
  });

  test('text mode prints the verdict on stdout', async () => {
    const r = await run(['check', D3_FAKE, '--from', 'alice', '--network', 'testnet']);
    expect(r.code).toBe(20);
    expect(r.stdout).toContain(`BLOCK ${D3_FAKE}  imitates ${D3_REAL}`);
  });

  test('malformed invocations exit 2', async () => {
    expect((await run(['check'])).code).toBe(2);
    expect((await run(['check', FRESH, '--from', 'alice', '--network', 'futurenet'])).code).toBe(2);
    expect((await run(['check', FRESH, '--from', 'alice', '--output', 'yaml'])).code).toBe(2);
    expect((await run(['nope'])).code).toBe(2);
    const r = await run(['check', FRESH, '--from', 'nobody', ...T]);
    expect(r.code).toBe(2);
    expect(r.json).toMatchObject({ error: { type: 'config' } });
  });
});

describe('stellar doppel transfer', () => {
  const base = ['--id', 'native', '--from', 'alice', '--amount', '10000000', '-n', 'testnet'];

  test('GO runs stellar token transfer with the args unchanged and returns its exit code', async () => {
    const args = [...base, '--to', FRESH, '--output', 'json', '--rpc-header', 'X-Key: a b', '--doppel-rpc-url', `http://localhost:${rpc.port}`];
    const r = await run(['transfer', ...args]);
    expect(r.code).toBe(0);
    expect(transfers()).toEqual([[...base, '--to', FRESH, '--output', 'json', '--rpc-header', 'X-Key: a b']]);
    expect(r.json).toEqual({ tx_hash: 'f'.repeat(64), result: null });
    expect((await run(['transfer', ...args], { env: { FAKE_EXIT: '1' } })).code).toBe(1);
  });

  test('BLOCK refuses and never runs the transfer', async () => {
    const r = await run(['transfer', ...base, `--to=${D3_FAKE}`, '--output', 'json', '--confirm-warn']);
    expect(r.code).toBe(20);
    expect(r.json).toMatchObject({ error: { type: 'doppel_blocked' }, check: { verdict: 'BLOCK' } });
    expect(transfers()).toEqual([]);
  });

  test('WARN needs --confirm-warn, which is not passed through', async () => {
    const r = await run(['transfer', ...base, '--to', LOSS8_FAKE, '--output', 'json']);
    expect(r.code).toBe(10);
    expect(r.json).toMatchObject({ error: { type: 'doppel_warning' } });
    expect(transfers()).toEqual([]);
    const ok = await run(['transfer', ...base, '--confirm-warn', '--to', LOSS8_FAKE]);
    expect(ok.code).toBe(0);
    expect(ok.stderr).toContain('doppel: WARN');
    expect(transfers()).toEqual([[...base, '--to', LOSS8_FAKE]]);
  });

  test('a failed check never runs the transfer', async () => {
    rpcDown = true;
    expect((await run(['transfer', ...base, '--to', FRESH])).code).toBe(1);
    expect(transfers()).toEqual([]);
  });

  test('missing --to is a usage error', async () => {
    expect((await run(['transfer', ...base])).code).toBe(2);
  });
});

describe('stellar doppel check-xdr', () => {
  const envelope = (to: string) =>
    new TransactionBuilder(new Account(alice, '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.payment({ destination: FRESH, asset: Asset.native(), amount: '1' }))
      .addOperation(Operation.payment({ destination: to, asset: Asset.native(), amount: '1' }))
      .setTimeout(300)
      .build()
      .toXDR();

  test('checks every destination of a --build-only envelope from stdin', async () => {
    const r = await run(['check-xdr', '-', ...T], { stdin: envelope(D3_FAKE) + '\n' });
    expect(r.code).toBe(20);
    expect(r.json).toMatchObject({ check: { verdict: 'BLOCK', recipients: [{ to: FRESH, verdict: 'GO' }, { to: D3_FAKE, verdict: 'BLOCK', op: 1 }] } });
  });

  test('reads a file; a clean envelope exits 0; garbage is a decode error', async () => {
    const file = join(dir, 'tx.xdr');
    writeFileSync(file, envelope(D3_REAL));
    expect((await run(['check-xdr', file, ...T])).code).toBe(0);
    const bad = await run(['check-xdr', '-', ...T], { stdin: 'AAAA' });
    expect(bad.code).toBe(1);
    expect(bad.json).toMatchObject({ error: { type: 'decode' } });
  });
});

describe('parseTransfer', () => {
  test('drops only Doppel flags, in both spellings, and keeps order', () => {
    const argv = ['--id', 'native', '--doppel-api=http://x', '--from', 'alice', '--confirm-warn', '--to', 'bob', '--doppel-registry', 'C1', '--amount', '5', '-q'];
    const p = parseTransfer(argv);
    expect(p.passthrough).toEqual(['--id', 'native', '--from', 'alice', '--to', 'bob', '--amount', '5', '-q']);
    expect(p).toMatchObject({ from: 'alice', to: 'bob', doppel: { api: 'http://x', registry: 'C1', confirmWarn: true } });
  });

  test('a value that looks like a Doppel flag stays a value', () => {
    const p = parseTransfer(['--rpc-header', '--confirm-warn', '--to', 'bob']);
    expect(p.passthrough).toEqual(['--rpc-header', '--confirm-warn', '--to', 'bob']);
    expect(p.doppel.confirmWarn).toBe(false);
  });
});
