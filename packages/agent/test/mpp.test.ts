import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { Mppx as MppxServer, Store } from 'mppx/server';
import { Mppx } from 'mppx/client';
import { stellar as chargeServer } from '@stellar/mpp/charge/server';
import { stellar as chargeClient } from '@stellar/mpp/charge/client';
import { stellar as channelServer } from '@stellar/mpp/channel/server';
import { stellar as channelClient } from '@stellar/mpp/channel/client';
import { XLM_SAC_TESTNET } from '@stellar/mpp';
import { DoppelBlockedError, DoppelCheckError, DoppelLimitError, DoppelWarningDeclinedError, doppelMpp, mppRecipientCheck } from '../src/index.ts';

import {
  D3_FAKE,
  D3_REAL,
  LISTED,
  LOSS8_FAKE,
  RPC,
  channelRecipients,
  channelTokens,
  history,
  registry,
  rpcCalls,
} from './fixtures.ts';

/** The charge example server (stellar-mpp-sdk examples/charge-server.ts) on Bun.serve, paying in testnet XLM. */
function chargeApp(recipient: string) {
  const mppx = MppxServer.create({
    secretKey: crypto.randomUUID(),
    methods: [chargeServer.charge({ recipient, currency: XLM_SAC_TESTNET, network: 'stellar:testnet', store: Store.memory() })],
  });
  return Bun.serve({
    port: 0,
    async fetch(req) {
      const result = await mppx.charge({ amount: '0.01', description: 'Premium API access' })(req);
      if (result.status === 402) return result.challenge;
      return result.withReceipt(Response.json({ message: 'Payment verified', timestamp: new Date().toISOString() }));
    },
  });
}

/** A payer whose every signature is counted, so "refused before signing" is checked, not assumed. */
class CountingKeypair extends Keypair {
  signs = 0;
  override sign(data: Buffer): Buffer {
    this.signs++;
    return super.sign(data);
  }
}
const payer = () => {
  const raw = Keypair.random();
  return new CountingKeypair({ type: 'ed25519', secretKey: StrKey.decodeEd25519SecretSeed(raw.secret()) });
};

function client(kp: CountingKeypair, extra: Partial<Parameters<typeof doppelMpp>[1]> = {}) {
  const events: string[] = [];
  const method = doppelMpp(chargeClient.charge({ keypair: kp, onProgress: (e) => events.push(e.type) }), {
    payer: kp.publicKey(),
    history,
    registry,
    ...extra,
  });
  return { mppx: Mppx.create({ methods: [method], polyfill: false }), events };
}

const servers: { stop: (force?: boolean) => void }[] = [];
afterAll(() => {
  for (const s of servers) s.stop(true);
});
beforeEach(() => {
  rpcCalls.length = 0;
});

describe('doppelMpp charge (offline: real mppx server and client, recorded registry RPC)', () => {
  test('a server that names a STRONG lookalike recipient is refused before any signing', async () => {
    const app = chargeApp(D3_FAKE);
    servers.push(app);
    const kp = payer();
    const { mppx, events } = client(kp);
    const err = await mppx.fetch(`http://localhost:${app.port}/premium`).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DoppelBlockedError);
    expect(err).toMatchObject({ recipient: D3_FAKE, matched: D3_REAL, variant: 'LOOKALIKE' });
    expect(kp.signs).toBe(0);
    expect(events).toEqual([]);
  });

  test('a registry-listed recipient is refused, even with no history match', async () => {
    const app = chargeApp(LISTED);
    servers.push(app);
    const kp = payer();
    const err = await client(kp).mppx.fetch(`http://localhost:${app.port}/`).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'DOPPEL_BLOCKED', variant: 'KNOWN_POISONER' });
    expect(kp.signs).toBe(0);
  });

  test('a suffix lookalike needs onWarn; declining or omitting it stops before signing', async () => {
    const app = chargeApp(LOSS8_FAKE);
    servers.push(app);
    for (const onWarn of [undefined, async () => false]) {
      const kp = payer();
      const err = await client(kp, { onWarn }).mppx.fetch(`http://localhost:${app.port}/`).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(DoppelWarningDeclinedError);
      expect(kp.signs).toBe(0);
    }
  });

  test('registry RPC down fails closed before signing', async () => {
    const app = chargeApp(D3_REAL);
    servers.push(app);
    const kp = payer();
    const err = await client(kp, { registry: { rpcUrl: 'http://127.0.0.1:9' } })
      .mppx.fetch(`http://localhost:${app.port}/`)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DoppelCheckError);
    expect(kp.signs).toBe(0);
  });

  test('a safe recipient reaches the inner @stellar/mpp client', async () => {
    const app = chargeApp(D3_REAL);
    servers.push(app);
    const kp = payer();
    // The inner client then simulates against our RPC stand-in, which does not serve `transfer`.
    const events: string[] = [];
    const inner = doppelMpp(chargeClient.charge({ keypair: kp, rpcUrl: RPC, onProgress: (e) => events.push(e.type) }), {
      payer: kp.publicKey(),
      history,
      registry,
    });
    await Mppx.create({ methods: [inner], polyfill: false })
      .fetch(`http://localhost:${app.port}/`)
      .catch(() => null);
    expect(events[0]).toBe('challenge');
    expect(rpcCalls).toContain('is_listed');
  });
});

describe('doppelMpp channel (offline: real mppx server, channel `to()` from an RPC stand-in)', () => {
  const channelApp = (channel: string) => {
    const commitment = Keypair.random();
    const mppx = MppxServer.create({
      secretKey: crypto.randomUUID(),
      methods: [channelServer.channel({ channel, commitmentKey: commitment.publicKey(), network: 'stellar:testnet', store: Store.memory() })],
    });
    const app = Bun.serve({
      port: 0,
      async fetch(req) {
        const result = await mppx.channel({ amount: '0.01', description: 'Metered API' })(req);
        if (result.status === 402) return result.challenge;
        return result.withReceipt(Response.json({ ok: true }));
      },
    });
    servers.push(app);
    return { app, commitment };
  };
  const newChannel = (to: string) => {
    const id = StrKey.encodeContract(Buffer.from(crypto.getRandomValues(new Uint8Array(32))));
    channelRecipients.set(id, to);
    return id;
  };

  test('a channel whose on-chain recipient is a lookalike is refused before the commitment is signed', async () => {
    const channel = newChannel(D3_FAKE);
    const { app, commitment } = channelApp(channel);
    const events: string[] = [];
    const method = doppelMpp(channelClient.channel({ commitmentKey: commitment, rpcUrl: RPC, allowedChannels: [channel], store: Store.memory(), onProgress: (e) => events.push(e.type) }), {
      payer: Keypair.random().publicKey(),
      history,
      registry,
      rpcUrl: RPC,
    });
    const err = await Mppx.create({ methods: [method], polyfill: false })
      .fetch(`http://localhost:${app.port}/`)
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'DOPPEL_BLOCKED', recipient: D3_FAKE, matched: D3_REAL });
    expect(events).toEqual([]);
    expect(rpcCalls).toContain('to');
    expect(rpcCalls).not.toContain('prepare_commitment');
  });

  test('a channel paying a known recipient passes through to the inner client', async () => {
    const channel = newChannel(D3_REAL);
    const { app, commitment } = channelApp(channel);
    const events: string[] = [];
    const method = doppelMpp(channelClient.channel({ commitmentKey: commitment, rpcUrl: RPC, allowedChannels: [channel], store: Store.memory(), onProgress: (e) => events.push(e.type) }), {
      payer: Keypair.random().publicKey(),
      history,
      registry,
      rpcUrl: RPC,
    });
    await Mppx.create({ methods: [method], polyfill: false })
      .fetch(`http://localhost:${app.port}/`)
      .catch(() => null);
    // The inner client got the challenge; its own RPC client then refuses our http stand-in.
    expect(events[0]).toBe('challenge');
  });
});

describe('doppelMpp merchant allowlist and per-payment cap (offline)', () => {
  const USDC_TESTNET = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
  // chargeApp asks for 0.01 XLM, which @stellar/mpp sends as 100000 stroops.
  const fetchErr = (app: { port?: number }, kp: CountingKeypair, extra: Partial<Parameters<typeof doppelMpp>[1]>) =>
    client(kp, extra).mppx.fetch(`http://localhost:${app.port}/`).catch((e: unknown) => e);

  test('a charge to a recipient off the merchant list is refused before signing, even with failOpen', async () => {
    const app = chargeApp(D3_REAL);
    servers.push(app);
    const kp = payer();
    const err = await fetchErr(app, kp, { merchants: [Keypair.random().publicKey()], failOpen: true });
    expect(err).toBeInstanceOf(DoppelLimitError);
    expect(err).toMatchObject({ code: 'DOPPEL_MERCHANT_NOT_APPROVED', recipient: D3_REAL });
    expect(kp.signs).toBe(0);
    expect(rpcCalls).not.toContain('is_listed');
  });

  test('an approved but listed merchant is still blocked', async () => {
    const app = chargeApp(LISTED);
    servers.push(app);
    const kp = payer();
    expect(await fetchErr(app, kp, { merchants: [LISTED] })).toMatchObject({ code: 'DOPPEL_BLOCKED', variant: 'KNOWN_POISONER' });
    expect(kp.signs).toBe(0);
  });

  test('a charge over the cap or in another asset is refused; within the cap it reaches the inner client', async () => {
    const app = chargeApp(D3_REAL);
    servers.push(app);
    for (const cap of [
      { asset: XLM_SAC_TESTNET, max: 99_999n },
      { asset: USDC_TESTNET, max: 10_000_000n },
    ]) {
      const kp = payer();
      expect(await fetchErr(app, kp, { merchants: [D3_REAL], cap })).toMatchObject({ code: 'DOPPEL_OVER_CAP' });
      expect(kp.signs).toBe(0);
    }
    const kp = payer();
    const events: string[] = [];
    const inner = doppelMpp(chargeClient.charge({ keypair: kp, rpcUrl: RPC, onProgress: (e) => events.push(e.type) }), {
      payer: kp.publicKey(),
      history,
      registry,
      merchants: [D3_REAL],
      cap: { asset: XLM_SAC_TESTNET, max: 100_000n },
    });
    await Mppx.create({ methods: [inner], polyfill: false })
      .fetch(`http://localhost:${app.port}/`)
      .catch(() => null);
    expect(events[0]).toBe('challenge');
  });

  test('a channel cap reads the channel token(); a channel in another asset is refused before the commitment', async () => {
    const id = StrKey.encodeContract(Buffer.from(crypto.getRandomValues(new Uint8Array(32))));
    channelRecipients.set(id, D3_REAL);
    channelTokens.set(id, USDC_TESTNET);
    const commitment = Keypair.random();
    const mppx = MppxServer.create({
      secretKey: crypto.randomUUID(),
      methods: [channelServer.channel({ channel: id, commitmentKey: commitment.publicKey(), network: 'stellar:testnet', store: Store.memory() })],
    });
    const app = Bun.serve({
      port: 0,
      async fetch(req) {
        const result = await mppx.channel({ amount: '0.01', description: 'Metered API' })(req);
        if (result.status === 402) return result.challenge;
        return result.withReceipt(Response.json({ ok: true }));
      },
    });
    servers.push(app);
    const events: string[] = [];
    const method = doppelMpp(channelClient.channel({ commitmentKey: commitment, rpcUrl: RPC, allowedChannels: [id], store: Store.memory(), onProgress: (e) => events.push(e.type) }), {
      payer: Keypair.random().publicKey(),
      history,
      registry,
      rpcUrl: RPC,
      cap: { asset: XLM_SAC_TESTNET, max: 10_000_000n },
    });
    const err = await Mppx.create({ methods: [method], polyfill: false })
      .fetch(`http://localhost:${app.port}/`)
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'DOPPEL_OVER_CAP', recipient: D3_REAL });
    expect(rpcCalls).toContain('token');
    expect(rpcCalls).not.toContain('prepare_commitment');
    expect(events).toEqual([]);
  });

  test('bad limits are rejected when the wrapper is built', () => {
    const kp = payer();
    expect(() => doppelMpp(chargeClient.charge({ keypair: kp }), { payer: kp.publicKey(), merchants: ['nope'] })).toThrow(TypeError);
  });
});

describe('mppRecipientCheck before opening a channel', () => {
  test('blocks a lookalike channel recipient and passes a known one', async () => {
    const check = mppRecipientCheck({ payer: Keypair.random().publicKey(), history, registry });
    expect(await check(D3_FAKE).catch((e: unknown) => e)).toBeInstanceOf(DoppelBlockedError);
    await check(D3_REAL);
  });
});

// Real testnet: friendbot-funded payer and recipient, the charge example server, live Horizon and registry.
describe.skipIf(!process.env.DOPPEL_LIVE)('doppelMpp charge on testnet (DOPPEL_LIVE=1)', () => {
  const fund = async (a: string) => {
    const r = await fetch(`https://friendbot.stellar.org/?addr=${a}`);
    if (!r.ok) throw new Error(`friendbot ${r.status}`);
  };

  test(
    'a normal recipient is paid; a lookalike recipient is refused before signing',
    async () => {
      const kp = payer();
      const recipient = Keypair.random().publicKey();
      await Promise.all([fund(kp.publicKey()), fund(recipient)]);

      const ok = chargeApp(recipient);
      servers.push(ok);
      const events: string[] = [];
      const good = doppelMpp(chargeClient.charge({ keypair: kp, onProgress: (e) => events.push(e.type) }), {
        payer: kp.publicKey(),
        history: () => [D3_REAL],
      });
      const res = await Mppx.create({ methods: [good], polyfill: false }).fetch(`http://localhost:${ok.port}/premium`);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ message: 'Payment verified' });
      expect(events).toContain('signed');
      expect(kp.signs).toBeGreaterThan(0);

      const bad = chargeApp(D3_FAKE);
      servers.push(bad);
      const kp2 = payer();
      const guarded = doppelMpp(chargeClient.charge({ keypair: kp2 }), { payer: kp2.publicKey(), history: () => [D3_REAL] });
      const err = await Mppx.create({ methods: [guarded], polyfill: false })
        .fetch(`http://localhost:${bad.port}/premium`)
        .catch((e: unknown) => e);
      expect(err).toMatchObject({ code: 'DOPPEL_BLOCKED', recipient: D3_FAKE });
      expect(kp2.signs).toBe(0);
    },
    180_000
  );
});
