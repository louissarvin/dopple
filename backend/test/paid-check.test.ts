import './helpers.ts';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { FastifyInstance } from 'fastify';
import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from '@x402/core/http';
import type { FacilitatorClient } from '@x402/core/server';
import { buildApp } from '../src/app.ts';
import { parseX402Config, X402_DEFAULT_FACILITATOR, type X402Config } from '../src/config/x402.ts';

const PAY_TO = 'GCPMPPLQ7SMWCMAFIGTHBCNLM2RWXXBQDY6EVKFORKLKSVHJIJKRSLFH';
const NATIVE_SAC = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const G = 'GAPQZLGAUN6DOCHGVGTIHW3OCCCAZHGXIRLMKH76Z7764CINF4P7LBD4';
const MUXED = 'MAPQZLGAUN6DOCHGVGTIHW3OCCCAZHGXIRLMKH76Z7764CINF4P7KAAAAAAAAAAAA6SHS';

describe('parseX402Config', () => {
  test('off unless X402_PAY_TO is set', () => {
    expect(parseX402Config({})).toBeNull();
    expect(parseX402Config({ X402_PAY_TO: '  ' })).toBeNull();
  });

  test('defaults: testnet, $0.001 USDC, x402.org facilitator', () => {
    expect(parseX402Config({ X402_PAY_TO: PAY_TO })).toEqual({
      payTo: PAY_TO,
      network: 'stellar:testnet',
      price: '$0.001',
      facilitatorUrl: X402_DEFAULT_FACILITATOR,
    });
  });

  test('an explicit asset takes atomic units', () => {
    const c = parseX402Config({ X402_PAY_TO: NATIVE_SAC, X402_ASSET: NATIVE_SAC, X402_PRICE: '100000' });
    expect(c?.price).toEqual({ amount: '100000', asset: NATIVE_SAC });
  });

  test.each([
    [{ X402_PAY_TO: 'GBAD' }, 'X402_PAY_TO'],
    [{ X402_PAY_TO: MUXED }, 'X402_PAY_TO'],
    [{ X402_PAY_TO: PAY_TO, X402_NETWORK: 'eip155:8453' }, 'X402_NETWORK'],
    [{ X402_PAY_TO: PAY_TO, X402_PRICE: '0.01' }, 'X402_PRICE'],
    [{ X402_PAY_TO: PAY_TO, X402_PRICE: '$0' }, 'X402_PRICE'],
    [{ X402_PAY_TO: PAY_TO, X402_PRICE: '$1e3' }, 'X402_PRICE'],
    [{ X402_PAY_TO: PAY_TO, X402_ASSET: PAY_TO, X402_PRICE: '1' }, 'X402_ASSET'],
    [{ X402_PAY_TO: PAY_TO, X402_ASSET: NATIVE_SAC, X402_PRICE: '$0.01' }, 'X402_PRICE'],
    [{ X402_PAY_TO: PAY_TO, X402_ASSET: NATIVE_SAC, X402_PRICE: '0' }, 'X402_PRICE'],
    [{ X402_PAY_TO: PAY_TO, X402_FACILITATOR_URL: 'http://facilitator.example' }, 'X402_FACILITATOR_URL'],
    [{ X402_PAY_TO: PAY_TO, X402_FACILITATOR_URL: 'not a url' }, 'X402_FACILITATOR_URL'],
  ])('rejects %j', (env, name) => {
    expect(() => parseX402Config(env)).toThrow(name);
  });

  test('plain http only on loopback', () => {
    expect(parseX402Config({ X402_PAY_TO: PAY_TO, X402_FACILITATOR_URL: 'http://127.0.0.1:4022/' })?.facilitatorUrl).toBe('http://127.0.0.1:4022');
  });
});

describe('POST /v1/paid/check disabled (default)', () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildApp();
  });
  afterAll(() => app.close());

  test('answers 503 PAID_CHECK_DISABLED and leaves /v1/check alone', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/paid/check', payload: { sender: G, destination: G } });
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe('PAID_CHECK_DISABLED');
    expect(res.headers['payment-required']).toBeUndefined();
    const free = await app.inject({ method: 'POST', url: '/v1/check', payload: { sender: G } });
    expect(free.statusCode).toBe(400);
  });
});

describe('POST /v1/paid/check enabled (stub facilitator, no network)', () => {
  const config: X402Config = { payTo: PAY_TO, network: 'stellar:testnet', price: { amount: '100000', asset: NATIVE_SAC }, facilitatorUrl: X402_DEFAULT_FACILITATOR };
  const calls = { verify: 0, settle: 0 };
  let verdict = true;
  // Mirrors x402.org/facilitator/supported for stellar:testnet (read 2026-12-25).
  const facilitator: FacilitatorClient = {
    getSupported: async () => ({
      kinds: [{ x402Version: 2, scheme: 'exact', network: 'stellar:testnet', extra: { areFeesSponsored: true } }],
      extensions: [],
      signers: { 'stellar:*': ['GC6CSXBV4C6RL3HEDTW57KXYXSSXKAWKGYDEOSATXM3XNKXSR2VRYN3K'] },
    }),
    verify: async () => {
      calls.verify++;
      return verdict ? { isValid: true, payer: G } : { isValid: false, invalidReason: 'invalid_exact_stellar_payload_wrong_amount', payer: G };
    },
    settle: async () => {
      calls.settle++;
      return { success: true, transaction: 'a'.repeat(64), network: 'stellar:testnet', payer: G };
    },
  };
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildApp({ paidCheck: { config, facilitator } });
  });
  afterAll(() => app.close());

  async function challenge() {
    const res = await app.inject({ method: 'POST', url: '/v1/paid/check', payload: { sender: G, destination: G } });
    expect(res.statusCode).toBe(402);
    const header = res.headers['payment-required'];
    expect(typeof header).toBe('string');
    return decodePaymentRequiredHeader(header as string);
  }

  test('no payment: 402 with the exact Stellar requirement and no facilitator call', async () => {
    const before = { ...calls };
    const required = await challenge();
    expect(required.x402Version).toBe(2);
    expect(required.accepts).toHaveLength(1);
    const a = required.accepts[0]!;
    expect(a).toMatchObject({ scheme: 'exact', network: 'stellar:testnet', payTo: PAY_TO, asset: NATIVE_SAC, amount: '100000', maxTimeoutSeconds: 60 });
    expect(a.extra).toMatchObject({ areFeesSponsored: true });
    expect(required.resource?.url).toContain('/v1/paid/check');
    expect(calls).toEqual(before);
  });

  test('a payment the facilitator rejects gets 402 and is never settled', async () => {
    const accepted = (await challenge()).accepts[0]!;
    verdict = false;
    const before = calls.settle;
    const res = await app.inject({
      method: 'POST',
      url: '/v1/paid/check',
      headers: { 'payment-signature': encodePaymentSignatureHeader({ x402Version: 2, accepted, payload: { transaction: 'AAAA' } }) },
      payload: { sender: G, destination: G },
    });
    verdict = true;
    expect(res.statusCode).toBe(402);
    expect(res.body).not.toContain('at ');
    expect(calls.settle).toBe(before);
  });

  test('a verified payment with an invalid body gets 400 and settlement is cancelled', async () => {
    const accepted = (await challenge()).accepts[0]!;
    const before = { ...calls };
    const res = await app.inject({
      method: 'POST',
      url: '/v1/paid/check',
      headers: { 'payment-signature': encodePaymentSignatureHeader({ x402Version: 2, accepted, payload: { transaction: 'AAAA' } }) },
      payload: { sender: G },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_ERROR');
    expect(calls.verify).toBe(before.verify + 1);
    expect(calls.settle).toBe(before.settle);
  });

  test('the free route needs no payment', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/check', payload: { sender: G } });
    expect(res.statusCode).toBe(400);
    expect(res.headers['payment-required']).toBeUndefined();
  });
});
