import { afterAll, describe, expect, test } from 'bun:test';
import { Keypair } from '@stellar/stellar-sdk';
import { x402Facilitator } from '@x402/core/facilitator';
import { x402ResourceServer } from '@x402/core/server';
import type { FacilitatorClient } from '@x402/core/server';
import { paymentMiddleware } from '@x402/fastify';
import { wrapFetchWithPayment, x402Client } from '@x402/fetch';
import { createEd25519Signer, type ClientStellarSigner } from '@x402/stellar';
import { ExactStellarScheme } from '@x402/stellar/exact/client';
import { ExactStellarScheme as FacilitatorScheme } from '@x402/stellar/exact/facilitator';
import { ExactStellarScheme as ServerScheme } from '@x402/stellar/exact/server';
import Fastify from 'fastify';
import { doppelX402, type X402Decision } from '../src/x402.ts';
import { D3_FAKE, D3_REAL, LISTED, LOSS8_FAKE, history, registry, rpcCalls } from './fixtures.ts';

const XLM_SAC_TESTNET = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

/** A local x402 seller: Fastify + paymentMiddleware, settled by an in-process facilitator, priced in testnet XLM. */
async function seller(payTo: string, facilitatorSecret = Keypair.random().secret()) {
  const facilitator = new x402Facilitator().register('stellar:testnet', new FacilitatorScheme([createEd25519Signer(facilitatorSecret, 'stellar:testnet')]));
  const client: FacilitatorClient = {
    verify: (p, r) => facilitator.verify(p, r),
    settle: (p, r) => facilitator.settle(p, r),
    getSupported: async () => facilitator.getSupported() as Awaited<ReturnType<FacilitatorClient['getSupported']>>,
  };
  const app = Fastify({ logger: false });
  paymentMiddleware(
    app,
    {
      'GET /premium': {
        accepts: [{ scheme: 'exact', price: { amount: '1000000', asset: XLM_SAC_TESTNET }, network: 'stellar:testnet', payTo, maxTimeoutSeconds: 60 }],
        description: 'Local paid API',
      },
    },
    new x402ResourceServer(client).register('stellar:testnet', new ServerScheme())
  );
  app.get('/premium', async () => ({ ok: true }));
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  apps.push(app);
  return `${base}/premium`;
}
const apps: { close: () => Promise<unknown> }[] = [];
afterAll(async () => {
  for (const a of apps) await a.close();
});

/** The x402 Ed25519 signer, with every signing call counted. */
function countingSigner(secret = Keypair.random().secret()) {
  const inner = createEd25519Signer(secret, 'stellar:testnet');
  const counter = { calls: 0 };
  const signer: ClientStellarSigner = {
    address: inner.address,
    signAuthEntry: (...a) => (counter.calls++, inner.signAuthEntry(...a)),
    signTransaction: (...a) => (counter.calls++, inner.signTransaction(...a)),
  };
  return { signer, counter };
}

/** Offline tests point the x402 scheme at a closed local port, so a payment Doppel lets through fails fast instead of reaching testnet. */
const OFFLINE_SCHEME = { url: 'http://127.0.0.1:9', horizonUrl: 'http://127.0.0.1:9' };

function payingFetch(
  signer: ClientStellarSigner,
  opts: Partial<Parameters<typeof doppelX402>[0]> = {},
  scheme: { url: string; horizonUrl: string } | undefined = OFFLINE_SCHEME
) {
  const decisions: X402Decision[] = [];
  // XLM is not an x402 default asset, so the spend controls must allow it explicitly.
  const client = x402Client.fromConfig({
    schemes: [{ network: 'stellar:*', client: new ExactStellarScheme(signer, scheme) }],
    spendControls: { allowedAssets: [{ network: 'stellar:testnet', asset: XLM_SAC_TESTNET, maxAmountPerPayment: '1000000' }] },
  }).onBeforePaymentCreation(
    doppelX402({ payer: signer.address, history, registry, onDecision: (d) => decisions.push(d), ...opts })
  );
  return { fetch: wrapFetchWithPayment(fetch, client), decisions };
}

const failure = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => (e instanceof Error ? e.message : String(e)));

describe('doppelX402 (offline: real x402 client and local seller, recorded registry RPC)', () => {
  test('a lookalike payTo aborts with 0 signer calls', async () => {
    const url = await seller(D3_FAKE);
    const { signer, counter } = countingSigner();
    const { fetch: pay, decisions } = payingFetch(signer);
    const msg = await failure(pay(url));
    expect(msg).toContain('Payment creation aborted: doppel DOPPEL_BLOCKED');
    expect(counter.calls).toBe(0);
    expect(decisions).toHaveLength(1);
    expect(decisions[0]!.error).toMatchObject({ code: 'DOPPEL_BLOCKED', recipient: D3_FAKE, matched: D3_REAL, variant: 'LOOKALIKE' });
  });

  test('a registry-listed payTo aborts, and so does an unconfirmed WARN', async () => {
    for (const [payTo, code] of [
      [LISTED, 'DOPPEL_BLOCKED'],
      [LOSS8_FAKE, 'DOPPEL_WARNING_DECLINED'],
    ] as const) {
      const url = await seller(payTo);
      const { signer, counter } = countingSigner();
      expect(await failure(payingFetch(signer).fetch(url))).toContain(`doppel ${code}`);
      expect(counter.calls).toBe(0);
    }
  });

  test('an unreachable registry fails closed; failOpen lets the scheme run', async () => {
    const url = await seller(D3_REAL);
    const { signer, counter } = countingSigner();
    const down = { rpcUrl: 'http://127.0.0.1:9' };
    expect(await failure(payingFetch(signer, { registry: down }).fetch(url))).toContain('doppel DOPPEL_CHECK_FAILED');
    expect(counter.calls).toBe(0);
    const open = payingFetch(signer, { registry: down, failOpen: true });
    const msg = await failure(open.fetch(url));
    expect(msg ?? '').not.toContain('doppel');
    expect(open.decisions[0]!.error).toBeNull();
  });

  test('a known payTo passes the hook (GO) and reaches the Stellar scheme', async () => {
    const url = await seller(D3_REAL);
    const { signer } = countingSigner();
    const { fetch: pay, decisions } = payingFetch(signer);
    const msg = await failure(pay(url));
    // The fresh payer has no testnet account, so the scheme itself fails later; Doppel did not abort.
    expect(msg ?? '').not.toContain('doppel');
    expect(decisions[0]!.assessment?.verdict).toBe('GO');
  });

  test('non-Stellar requirements are left alone, and payer is validated', async () => {
    const hook = doppelX402({ payer: Keypair.random().publicKey(), history });
    const r = await hook({
      paymentRequired: { x402Version: 2, accepts: [], resource: { url: 'x' } } as never,
      selectedRequirements: { scheme: 'exact', network: 'eip155:8453', payTo: '0xabc', amount: '1', asset: '0x0', maxTimeoutSeconds: 60, extra: {} },
    });
    expect(r).toBeUndefined();
    expect(() => doppelX402({ payer: 'nope' })).toThrow(TypeError);
  });
});

describe('doppelX402 merchant allowlist and per-payment cap (offline)', () => {
  const OTHER_ASSET = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';

  test('a payTo off the merchant list aborts with 0 signer calls and no registry lookup', async () => {
    const url = await seller(D3_REAL);
    const { signer, counter } = countingSigner();
    rpcCalls.length = 0;
    const { fetch: pay, decisions } = payingFetch(signer, { merchants: [Keypair.random().publicKey()] });
    expect(await failure(pay(url))).toContain('Payment creation aborted: doppel DOPPEL_MERCHANT_NOT_APPROVED');
    expect(counter.calls).toBe(0);
    expect(rpcCalls).not.toContain('is_listed');
    expect(decisions[0]!.error).toMatchObject({ code: 'DOPPEL_MERCHANT_NOT_APPROVED', recipient: D3_REAL });
  });

  test('an approved merchant that is registry-listed is still blocked', async () => {
    const url = await seller(LISTED);
    const { signer, counter } = countingSigner();
    expect(await failure(payingFetch(signer, { merchants: [LISTED] }).fetch(url))).toContain('doppel DOPPEL_BLOCKED');
    expect(counter.calls).toBe(0);
  });

  test('an amount over the cap, or a payment in another asset, aborts; failOpen does not lift limits', async () => {
    const url = await seller(D3_REAL);
    for (const cap of [
      { asset: XLM_SAC_TESTNET, max: 999_999n },
      { asset: OTHER_ASSET, max: 10_000_000n },
    ]) {
      const { signer, counter } = countingSigner();
      const msg = await failure(payingFetch(signer, { cap, merchants: [D3_REAL], failOpen: true }).fetch(url));
      expect(msg).toContain('doppel DOPPEL_OVER_CAP');
      expect(counter.calls).toBe(0);
    }
  });

  test('an approved merchant within the cap passes the hook (GO)', async () => {
    const url = await seller(D3_REAL);
    const { signer } = countingSigner();
    const { fetch: pay, decisions } = payingFetch(signer, { merchants: [D3_REAL], cap: { asset: XLM_SAC_TESTNET, max: 1_000_000n } });
    expect((await failure(pay(url))) ?? '').not.toContain('doppel');
    expect(decisions[0]!.error).toBeNull();
    expect(decisions[0]!.assessment?.verdict).toBe('GO');
  });

  test('bad limits are rejected when the hook is built', () => {
    const payer = Keypair.random().publicKey();
    expect(() => doppelX402({ payer, merchants: ['nope'] })).toThrow(TypeError);
    expect(() => doppelX402({ payer, cap: { asset: payer, max: 1n } })).toThrow(TypeError);
    expect(() => doppelX402({ payer, cap: { asset: XLM_SAC_TESTNET, max: 0n } })).toThrow(TypeError);
  });
});

// Real testnet: friendbot-funded payer, payTo and facilitator; live Horizon-free history and the live registry.
describe.skipIf(!process.env.DOPPEL_LIVE)('doppelX402 on testnet (DOPPEL_LIVE=1)', () => {
  const fund = async (a: string) => {
    const r = await fetch(`https://friendbot.stellar.org/?addr=${a}`);
    if (!r.ok) throw new Error(`friendbot ${r.status}`);
  };

  test(
    'a normal payTo is paid; a lookalike payTo aborts with 0 signer calls',
    async () => {
      const payer = Keypair.random();
      const payTo = Keypair.random();
      const facilitator = Keypair.random();
      await Promise.all([payer, payTo, facilitator].map((k) => fund(k.publicKey())));

      const { signer, counter } = countingSigner(payer.secret());
      const good = payingFetch(signer, { registry: {}, history: () => [D3_REAL] }, undefined);
      const res = await good.fetch(await seller(payTo.publicKey(), facilitator.secret()));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
      expect(res.headers.get('payment-response')).toBeTruthy();
      expect(good.decisions[0]!.assessment?.verdict).toBe('GO');
      expect(counter.calls).toBeGreaterThan(0);

      const fresh = countingSigner(payer.secret());
      const bad = payingFetch(fresh.signer, { registry: {}, history: () => [D3_REAL] }, undefined);
      expect(await failure(bad.fetch(await seller(D3_FAKE, facilitator.secret())))).toContain('doppel DOPPEL_BLOCKED');
      expect(fresh.counter.calls).toBe(0);
    },
    180_000
  );
});
