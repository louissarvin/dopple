import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TESTNET_REGISTRY } from '@doppel/check';

// Real `stellar` 30.1.0 on testnet with the compiled plugin on PATH (DOPPEL_LIVE=1).
// Identities live in a throwaway XDG_CONFIG_HOME, so the user's CLI config is never touched.
const LIVE = Boolean(process.env.DOPPEL_LIVE);
const D3_REAL = 'GCHJ2FMFITRIN247AIGCOEKLFJSX66CWVN3PJ5MJRJOVJI3HP7R3MNUC';
const D3_FAKE = 'GCHJOT7PXE3B2FMVTRDKP5Y2U2FQ4K3ZH22PK5K5XVYNG63TANE4MNUC';
const HORIZON = 'https://horizon-testnet.stellar.org';

const home = mkdtempSync(join(tmpdir(), 'doppel-live-'));
const bin = join(home, 'bin');
const env = { ...process.env, XDG_CONFIG_HOME: join(home, 'config'), PATH: `${bin}:${process.env.PATH}` } as Record<string, string>;
delete env.STELLAR_NETWORK;
delete env.STELLAR_ACCOUNT;

async function sh(cmd: string[], stdin?: string) {
  const p = Bun.spawn(cmd, { env, cwd: home, stdout: 'pipe', stderr: 'pipe', stdin: stdin === undefined ? 'ignore' : new Blob([stdin]) });
  const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, stdout: stdout.trim(), stderr };
}
const json = (s: string) => JSON.parse(s.split('\n').at(-1)!) as Record<string, unknown>;

/** First address the local backend reports as listed on the current registry. */
async function listedFromBackend(api = process.env.DOPPEL_API ?? 'http://127.0.0.1:3702'): Promise<string> {
  const get = async <T>(path: string) => ((await (await fetch(`${api}/v1${path}`, { signal: AbortSignal.timeout(60_000) })).json()) as { data: T }).data;
  const list = await get<{ items: { address: string; campaignId: string | null }[] }>('/poisoners?limit=100');
  for (const { address } of [...list.items].sort((x, y) => Number(!x.campaignId) - Number(!y.campaignId)).slice(0, 100)) {
    const d = await get<{ registry: { status: string; contract: string } }>(`/poisoners/${address}`);
    if (d.registry.status === 'listed' && d.registry.contract === TESTNET_REGISTRY) return address;
  }
  throw new Error(`backend has no listed poisoner on ${TESTNET_REGISTRY}`);
}

describe.skipIf(!LIVE)('stellar doppel on testnet with stellar 30.1.0', () => {
  let alice = '';

  beforeAll(async () => {
    expect((await sh(['stellar', '--version'])).stdout).toContain('stellar 30.1.0');
    const build = await sh(['bun', 'build', '--compile', new URL('../src/main.ts', import.meta.url).pathname, '--outfile', join(bin, 'stellar-doppel')]);
    expect(build.code).toBe(0);
    expect((await sh(['stellar', 'plugin', 'ls'])).stdout).toContain('doppel');
    expect((await sh(['stellar', 'keys', 'generate', 'alice', '--fund', '--network', 'testnet'])).code).toBe(0);
    alice = (await sh(['stellar', 'keys', 'address', 'alice'])).stdout;
    // The real twin must exist on testnet before alice can pay it; friendbot refuses if it already does.
    await fetch(`https://friendbot.stellar.org/?addr=${D3_REAL}`);
  }, 180_000);
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  test('GO transfer runs the real stellar token transfer', async () => {
    const r = await sh(['stellar', 'doppel', 'transfer', '--id', 'native', '--from', 'alice', '--to', D3_REAL, '--amount', '10000000', '--network', 'testnet', '--output', 'json']);
    expect(r.code).toBe(0);
    expect(json(r.stdout)).toMatchObject({ tx_hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
  }, 120_000);

  test('after paying D3_REAL, its lookalike is BLOCK in check, transfer and check-xdr', async () => {
    // Horizon indexes the payment within a few ledgers.
    for (let i = 0; i < 30; i++) {
      const page = (await (await fetch(`${HORIZON}/accounts/${alice}/payments?order=desc&limit=10`)).json()) as { _embedded?: { records?: unknown[] } };
      if (JSON.stringify(page._embedded?.records ?? []).includes(D3_REAL)) break;
      await Bun.sleep(2000);
    }
    const check = await sh(['stellar', 'doppel', 'check', D3_FAKE, '--from', 'alice', '--network', 'testnet', '--output', 'json']);
    expect(check.code).toBe(20);
    expect(json(check.stdout)).toMatchObject({ check: { verdict: 'BLOCK', recipients: [{ variant: 'LOOKALIKE', matched: D3_REAL, from: alice }] } });

    const transfer = await sh(['stellar', 'doppel', 'transfer', '--id', 'native', '--from', 'alice', '--to', D3_FAKE, '--amount', '1', '--network', 'testnet', '--output', 'json']);
    expect(transfer.code).toBe(20);
    expect(json(transfer.stdout)).toMatchObject({ error: { type: 'doppel_blocked' } });

    const built = await sh(['stellar', 'tx', 'new', 'payment', '--source-account', 'alice', '--destination', D3_FAKE, '--amount', '1', '--build-only', '--network', 'testnet']);
    expect(built.code).toBe(0);
    const xdr = await sh(['stellar', 'doppel', 'check-xdr', '-', '--network', 'testnet', '--output', 'json'], built.stdout);
    expect(xdr.code).toBe(20);
    expect(json(xdr.stdout)).toMatchObject({ check: { recipients: [{ to: D3_FAKE, kind: 'payment', verdict: 'BLOCK' }] } });
  }, 180_000);

  test('an address the backend listed on the registry is BLOCK', async () => {
    const listed = await listedFromBackend();
    const r = await sh(['stellar', 'doppel', 'check', listed, '--from', 'alice', '--network', 'testnet', '--output', 'json']);
    expect(r.code).toBe(20);
    expect(json(r.stdout)).toMatchObject({ check: { registry: TESTNET_REGISTRY, recipients: [{ variant: 'KNOWN_POISONER' }] } });
  }, 600_000);
});
