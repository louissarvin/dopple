import './helpers.ts';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import {
  RelayRejection,
  checkAllowlist,
  checkFee,
  contractErrorCodes,
  executableOf,
  parseRelayBody,
  type AllowlistDeps,
  type RelayKind,
} from '../src/services/relay.ts';
import { buildApp } from '../src/app.ts';
import type { ChannelsParams } from '../src/lib/stellar/channels.ts';

// Real testnet payloads from scripts/record-relay-fixtures.ts (txs listed in each fixture's txHash).
interface Payload {
  func: string;
  auth: string[];
  wallet?: string;
  txHash?: string;
  minResourceFee?: string;
  simulationEvents?: string[];
}
const load = (name: string): Payload =>
  JSON.parse(readFileSync(join(import.meta.dir, 'fixtures', 'relay', `${name}.json`), 'utf8')) as Payload;
const instances = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures', 'relay', 'instances.json'), 'utf8')) as {
  wallet: string;
  walletInstanceXdr: string;
  registry: string;
  registryInstanceXdr: string;
  sac: string;
  sacInstanceXdr: string;
};

const OZ_WASM = 'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1';
// The canonical deployment: fixtures are re-recorded against it (bun run fixtures:relay) after every redeploy.
const DEPLOYMENT = JSON.parse(readFileSync(join(import.meta.dir, '..', '..', 'deployments', 'testnet.json'), 'utf8')) as {
  contracts: { registry: { wasmSha256: string }; policy: { id: string } };
};
const POLICY = DEPLOYMENT.contracts.policy.id;

/** Contract executables from the recorded instance entries, through the production decoder. */
const recorded: Record<string, string> = {
  [instances.wallet]: instances.walletInstanceXdr,
  [instances.registry]: instances.registryInstanceXdr,
  [instances.sac]: instances.sacInstanceXdr,
};
const deps = (forbidden: string[] = []): AllowlistDeps => ({
  executable: async (c) => (recorded[c] ? executableOf(recorded[c]) : null),
  accountWasm: OZ_WASM,
  policyId: POLICY,
  forbidden: new Set(forbidden),
});

async function rejection(p: Promise<unknown>): Promise<RelayRejection> {
  try {
    await p;
  } catch (e) {
    if (e instanceof RelayRejection) return e;
    throw e;
  }
  throw new Error('expected a RelayRejection');
}

describe('executableOf', () => {
  test('the recorded wallet runs the OZ account wasm, the registry its own wasm, and XLM is a SAC', () => {
    expect(executableOf(instances.walletInstanceXdr)).toEqual({ kind: 'wasm', hash: OZ_WASM });
    expect(executableOf(instances.registryInstanceXdr)).toEqual({
      kind: 'wasm',
      hash: DEPLOYMENT.contracts.registry.wasmSha256,
    });
    expect(executableOf(instances.sacInstanceXdr)).toEqual({ kind: 'sac' });
  });
});

describe('allowlist on real testnet payloads', () => {
  const allowed: [string, RelayKind][] = [
    ['deploy', 'deploy'],
    ['add_policy', 'add_policy'],
    ['transfer', 'transfer'],
    ['execute_allow', 'execute'],
    ['blocked_known_poisoner', 'transfer'], // allowed by shape; the enforce simulation then refuses it
  ];
  for (const [name, kind] of allowed) {
    test(`${name} is relayed as ${kind}`, async () => {
      const p = load(name);
      expect(await checkAllowlist(parseRelayBody({ func: p.func, auth: p.auth }), deps())).toBe(kind);
    });
  }

  test('a transfer from a G account with source-account credentials is refused', async () => {
    const p = load('neg_g_transfer');
    const e = await rejection(checkAllowlist(parseRelayBody({ func: p.func, auth: p.auth }), deps()));
    expect([e.status, e.code]).toEqual([403, 'SOURCE_CREDENTIALS']);
  });

  test('a transfer on a contract that is not a Stellar Asset Contract is refused (M8)', async () => {
    const { xdr, Address } = await import('@stellar/stellar-sdk');
    const p = load('transfer');
    const fn = xdr.HostFunction.fromXDR(p.func, 'base64') as unknown as { invokeContract: { contractAddress: unknown } };
    fn.invokeContract.contractAddress = new Address(instances.registry).toScAddress();
    const func = (fn as unknown as { toXDR(f: 'base64'): string }).toXDR('base64');
    const e = await rejection(checkAllowlist(parseRelayBody({ func, auth: p.auth }), deps()));
    expect(e.code).toBe('NOT_A_TOKEN');
  });

  test('a wallet transfer must carry exactly the wallet auth entry for this call (M8)', async () => {
    const p = load('transfer');
    const none = await rejection(checkAllowlist(parseRelayBody({ func: p.func, auth: [] }), deps()));
    expect(none.code).toBe('AUTH_MISMATCH');
    // The deployer's real auth entry is a valid signature, but for another account and another invocation.
    const other = await rejection(checkAllowlist(parseRelayBody({ func: p.func, auth: load('deploy').auth }), deps()));
    expect(other.code).toBe('AUTH_MISMATCH');
    // The wallet's own entry for a different transfer (the blocked one) does not authorize this call.
    const blocked = load('blocked_known_poisoner');
    const mismatch = await rejection(checkAllowlist(parseRelayBody({ func: p.func, auth: blocked.auth }), deps()));
    expect(mismatch.code).toBe('AUTH_MISMATCH');
  });

  test('the same G transfer without its auth is refused as not-a-wallet', async () => {
    const p = load('neg_g_transfer');
    const e = await rejection(checkAllowlist(parseRelayBody({ func: p.func, auth: [] }), deps()));
    expect(e.code).toBe('NOT_A_WALLET');
  });

  test('deploying any other wasm is refused', async () => {
    const p = load('neg_other_wasm');
    const e = await rejection(checkAllowlist(parseRelayBody({ func: p.func, auth: p.auth }), deps()));
    expect(e.code).toBe('WASM_NOT_ALLOWED');
  });

  test('calls outside the allowlist are refused', async () => {
    const p = load('neg_other_call');
    const e = await rejection(checkAllowlist(parseRelayBody({ func: p.func, auth: p.auth }), deps()));
    expect([e.status, e.code]).toEqual([403, 'NOT_ALLOWED']);
  });

  test('add_policy of any other policy is refused', async () => {
    const p = load('add_policy');
    const other: AllowlistDeps = { ...deps(), policyId: 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S' };
    const e = await rejection(checkAllowlist(parseRelayBody({ func: p.func, auth: p.auth }), other));
    expect(e.code).toBe('POLICY_NOT_ALLOWED');
  });

  test('execute is refused when the target is not our policy', async () => {
    const p = load('execute_allow');
    const other: AllowlistDeps = { ...deps(), policyId: 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S' };
    const e = await rejection(checkAllowlist(parseRelayBody({ func: p.func, auth: p.auth }), other));
    expect(e.code).toBe('EXECUTE_NOT_ALLOWED');
  });

  test('a wallet whose executable is not the OZ wasm is not a wallet', async () => {
    const p = load('transfer');
    const unknown: AllowlistDeps = { ...deps(), executable: async (c) => (c === instances.sac ? { kind: 'sac' } : null) };
    const e = await rejection(checkAllowlist(parseRelayBody({ func: p.func, auth: p.auth }), unknown));
    expect(e.code).toBe('NOT_A_WALLET');
  });

  test('auth entries that name one of our own accounts are refused', async () => {
    const p = load('deploy');
    const { Address, xdr } = await import('@stellar/stellar-sdk');
    const entry = xdr.SorobanAuthorizationEntry.fromXDR(p.auth[0]!, 'base64') as unknown as {
      credentials: Record<string, unknown>;
    };
    const arm = Object.values(entry.credentials).find((v) => typeof v === 'object' && v !== null && 'address' in v) as {
      address: never;
    };
    const signer = Address.fromScAddress(arm.address).toString();
    const e = await rejection(checkAllowlist(parseRelayBody({ func: p.func, auth: p.auth }), deps([signer])));
    expect(e.code).toBe('FORBIDDEN_SIGNER');
  });
});

describe('signed envelope ({xdr}) path', () => {
  const x = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures', 'relay', 'xdr_deploy.json'), 'utf8')) as { xdr: string; source: string };

  test('a custom-deployer deploy parses with its declared resource fee and source', () => {
    const req = parseRelayBody({ xdr: x.xdr });
    expect(req.mode).toBe('xdr');
    expect(req.sources).toEqual([x.source]);
    expect(req.declaredResourceFee).toBeGreaterThan(0);
    expect(() => checkFee(req.declaredResourceFee)).not.toThrow();
    expect(req.params).toEqual({ xdr: x.xdr });
  });

  test('its source-account credentials are accepted because the user signs as the source', async () => {
    expect(await checkAllowlist(parseRelayBody({ xdr: x.xdr }), deps())).toBe('deploy');
  });

  test('an envelope sourced from one of our own accounts is refused', async () => {
    const e = await rejection(checkAllowlist(parseRelayBody({ xdr: x.xdr }), deps([x.source])));
    expect(e.code).toBe('FORBIDDEN_SOURCE');
  });
});

describe('parseRelayBody', () => {
  const p = load('transfer');
  const cases: [unknown, string][] = [
    [null, 'INVALID_BODY'],
    [[p.func], 'INVALID_BODY'],
    [{ func: p.func }, 'INVALID_BODY'],
    [{ func: p.func, auth: p.auth, extra: 1 }, 'INVALID_BODY'],
    [{ func: 'not base64!', auth: [] }, 'INVALID_XDR'],
    [{ func: p.auth[0], auth: [] }, 'INVALID_XDR'],
    [{ func: p.func, auth: [1] }, 'INVALID_XDR'],
    [{ func: p.func, auth: Array(9).fill(p.auth[0]) }, 'TOO_MANY_AUTH'],
    [{ xdr: p.func }, 'INVALID_XDR'],
  ];
  for (const [body, code] of cases) {
    test(`rejects ${JSON.stringify(body)?.slice(0, 40)} with ${code}`, () => {
      try {
        parseRelayBody(body);
        throw new Error('expected rejection');
      } catch (e) {
        expect((e as RelayRejection).code).toBe(code);
        expect((e as RelayRejection).status).toBe(400);
      }
    });
  }
});

describe('fees and simulation errors', () => {
  test('recorded wallet calls fit the 3M stroop cap; SAK-style 1M would block the add_policy', () => {
    for (const name of ['deploy', 'add_policy', 'transfer']) {
      const fee = Number(load(name).minResourceFee);
      expect(fee).toBeGreaterThan(0);
      expect(() => checkFee(fee)).not.toThrow();
    }
    expect(() => checkFee(3_000_001)).toThrow(RelayRejection);
    expect(() => checkFee(null)).toThrow(RelayRejection);
  });

  test('Doppel #3903 is decoded from the real enforce-simulation events', () => {
    const codes = contractErrorCodes(load('blocked_known_poisoner').simulationEvents!);
    expect(codes).toContain(3903);
  });
});

describe('POST /wallet/relay', () => {
  let open: FastifyInstance;
  let closed: FastifyInstance;
  const sent: ChannelsParams[] = [];
  const ORIGIN = 'http://localhost:3200';

  beforeAll(async () => {
    // Channels is replaced by a recorder that fails the test if a refused request ever reaches it.
    open = await buildApp({
      wallet: {
        deps: deps(),
        channels: {
          configured: () => true,
          send: async (p) => {
            sent.push(p);
            throw new Error('refused requests must never reach Channels');
          },
        },
      },
    });
    closed = await buildApp({ wallet: { deps: deps(), channels: { configured: () => false, send: async () => ({ ok: false, httpStatus: 503, code: 'X', message: 'x' }) } } });
  });
  afterAll(async () => {
    await open.close();
    await closed.close();
  });

  test('fails closed with 503 when no Channels key is configured', async () => {
    const p = load('transfer');
    const res = await closed.inject({ method: 'POST', url: '/wallet/relay', headers: { origin: ORIGIN }, payload: { func: p.func, auth: p.auth }, remoteAddress: '198.51.100.1' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ success: false, code: 'RELAY_DISABLED', error: 'Relay is not configured', data: { code: 'RELAY_DISABLED' } });
  });

  test('refuses requests without an allowed Origin', async () => {
    const p = load('transfer');
    const res = await open.inject({ method: 'POST', url: '/wallet/relay', headers: { origin: 'https://evil.example' }, payload: { func: p.func, auth: p.auth }, remoteAddress: '198.51.100.2' });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('ORIGIN_NOT_ALLOWED');
  });

  test('refused payloads get SAK-readable 4xx errors and never reach Channels', async () => {
    for (const name of ['neg_g_transfer', 'neg_other_wasm', 'neg_other_call']) {
      const p = load(name);
      const res = await open.inject({ method: 'POST', url: '/wallet/relay', headers: { origin: ORIGIN }, payload: { func: p.func, auth: p.auth }, remoteAddress: '198.51.100.3' });
      expect(res.statusCode).toBe(403);
      const body = res.json();
      expect(typeof body.error).toBe('string');
      expect(body.message).toBe(body.error);
      expect(body.code).toBe(body.data.code);
    }
    const bad = await open.inject({ method: 'POST', url: '/wallet/relay', headers: { origin: ORIGIN }, payload: { nope: true }, remoteAddress: '198.51.100.3' });
    expect(bad.statusCode).toBe(400);
    expect(sent).toEqual([]);
  });

  test('bodies over the relay limit are refused with 413', async () => {
    const res = await open.inject({
      method: 'POST',
      url: '/wallet/relay',
      headers: { origin: ORIGIN },
      payload: { func: 'A'.repeat(70_000), auth: [] },
      remoteAddress: '198.51.100.4',
    });
    expect(res.statusCode).toBe(413);
  });

  test('preflight from the wallet origin allows the SAK client headers', async () => {
    const res = await open.inject({
      method: 'OPTIONS',
      url: '/wallet/relay',
      headers: { origin: ORIGIN, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type,x-client-name,x-client-version' },
      remoteAddress: '198.51.100.5',
    });
    expect(res.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(String(res.headers['access-control-allow-headers']).toLowerCase()).toContain('x-client-name');
  });

});
