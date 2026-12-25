import './helpers.ts';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';

// These requests are all rejected before any database access, so no database is needed.
const G = 'GDQE7YHNL7L7M664GJXU5VVEIBTYG44O3PHWVZCZJZQ2FDFO4S2XGAFE';
const BAD_CHECKSUM = `${G.slice(0, 55)}${G.endsWith('E') ? 'F' : 'E'}`;

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(async () => {
  await app.close();
});

function expectEnvelope(body: { success: boolean; error: { code: string; message: string }; data: null }, code: string) {
  expect(body.success).toBe(false);
  expect(body.data).toBeNull();
  expect(body.error.code).toBe(code);
  expect(JSON.stringify(body)).not.toMatch(/stack|at \w+ \(|node_modules|prisma/i);
}

describe('input validation', () => {
  const cases: [string, string][] = [
    ['/v1/events?limit=0', 'limit below 1'],
    ['/v1/events?limit=101', 'limit above 100'],
    ['/v1/events?limit=abc', 'non-numeric limit'],
    ['/v1/events?variant=EVIL', 'unknown variant'],
    ['/v1/events?tier=WEAK', 'unknown tier'],
    ['/v1/events?cursor=1%27%20OR%201=1', 'injection-shaped cursor'],
    ['/v1/events?poisoner=GABC', 'short address'],
    [`/v1/events?target=${BAD_CHECKSUM}`, 'bad checksum'],
    ['/v1/events?unknown=1', 'unknown query key'],
    ['/v1/poisoners?cursor=xyz', 'bad poisoner cursor'],
    [`/v1/poisoners/${G.toLowerCase()}`, 'lowercase address'],
    [`/v1/poisoners/M${G.slice(1)}`, 'not a base address'],
    ['/v1/campaigns/not-an-address', 'bad campaign id'],
    ['/v1/campaigns?limit=-5', 'negative limit'],
    ['/v1/evidence/xyz', 'short tx hash'],
    [`/v1/evidence/${'A'.repeat(64)}`, 'uppercase tx hash'],
  ];
  for (const [url, why] of cases) {
    test(`GET ${url.slice(0, 50)} (${why}) -> 400`, async () => {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode).toBe(400);
      expectEnvelope(res.json(), 'VALIDATION_ERROR');
    });
  }

  const bodies: [unknown, string][] = [
    [{}, 'empty body'],
    [{ sender: G }, 'missing destination'],
    [{ sender: G, destination: BAD_CHECKSUM }, 'bad checksum'],
    [{ sender: 'SBXXX', destination: G }, 'secret-key-shaped sender'],
    [{ sender: G, destination: G, memo: { type: 'id', value: 'x'.repeat(200) } }, 'memo too long'],
    [{ sender: G, destination: G, memo: { type: 'evil', value: '1' } }, 'unknown memo type'],
    [{ sender: G, destination: G, extra: true }, 'unknown key'],
    [{ sender: G, destination: G, asset: 'USDC' }, 'asset without issuer'],
    [{ sender: G, destination: G, asset: `USDC:${BAD_CHECKSUM}` }, 'asset issuer bad checksum'],
    [{ sender: G, destination: G, asset: 'XLM:native' }, 'malformed asset'],
    [[G, G], 'array body'],
  ];
  for (const [payload, why] of bodies) {
    test(`POST /v1/check (${why}) -> 400`, async () => {
      const res = await app.inject({ method: 'POST', url: '/v1/check', payload: payload as object });
      expect(res.statusCode).toBe(400);
      expectEnvelope(res.json(), 'VALIDATION_ERROR');
    });
  }

  test('field-level issues are reported', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/check', payload: { sender: G } });
    expect(res.json().error.details).toEqual([{ path: 'destination', message: expect.any(String) }]);
  });

  test('malformed JSON -> 400 envelope', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/check', headers: { 'content-type': 'application/json' }, payload: '{"sender":' });
    expect(res.statusCode).toBe(400);
    expectEnvelope(res.json(), 'BAD_REQUEST');
  });

  test('oversized body -> 413', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/check', payload: { sender: G, destination: G, memo: 'x'.repeat(10_000) } });
    expect(res.statusCode).toBe(413);
    expectEnvelope(res.json(), 'PAYLOAD_TOO_LARGE');
  });

  test('non-JSON content type -> 415', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/check', headers: { 'content-type': 'text/plain' }, payload: 'hi' });
    expect(res.statusCode).toBe(415);
    expectEnvelope(res.json(), 'UNSUPPORTED_MEDIA_TYPE');
  });

  test('unknown route -> 404 envelope', async () => {
    const res = await app.inject({ method: 'GET', url: '/admin' });
    expect(res.statusCode).toBe(404);
    expectEnvelope(res.json(), 'NOT_FOUND');
  });
});

describe('health', () => {
  test('/healthz is served with the /health shape (200 ok or degraded, or 503 when the database is down)', async () => {
    const res = await app.inject({ method: 'GET', url: '/healthz' });
    const body = res.json();
    if (res.statusCode === 200) {
      expect(['ok', 'degraded']).toContain(body.data.status);
      expect(body.data.indexer).toHaveProperty('lagLedgers');
    } else {
      expect(res.statusCode).toBe(503);
      expect(body.error.code).toBe('UNAVAILABLE');
    }
  });
});

describe('hardening', () => {
  test('helmet headers are set', async () => {
    const res = await app.inject({ method: 'GET', url: '/nope' });
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(res.headers['strict-transport-security']).toBeDefined();
  });

  test('CORS is open for GET /v1 preflight', async () => {
    const res = await app.inject({
      method: 'OPTIONS',
      url: '/v1/events',
      headers: { origin: 'https://example.org', 'access-control-request-method': 'GET' },
    });
    expect(res.headers['access-control-allow-origin']).toBe('*');
  });

  test('CORS is closed for POST /v1/check from an unlisted origin', async () => {
    const res = await app.inject({
      method: 'OPTIONS',
      url: '/v1/check',
      headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' },
    });
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  test('POST /v1/check is rate limited tighter than the global limit', async () => {
    let limited = null as null | { statusCode: number; body: string };
    for (let i = 0; i < 40 && !limited; i++) {
      const res = await app.inject({ method: 'POST', url: '/v1/check', payload: {}, remoteAddress: '203.0.113.7' });
      if (res.statusCode === 429) limited = { statusCode: res.statusCode, body: res.body };
    }
    expect(limited).not.toBeNull();
    expectEnvelope(JSON.parse(limited!.body), 'RATE_LIMITED');
  });
});
