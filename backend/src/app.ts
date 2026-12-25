import Fastify, { type FastifyBaseLogger, type FastifyError, type FastifyInstance, type FastifyRequest } from 'fastify';
import FastifyCors from '@fastify/cors';
import FastifyHelmet from '@fastify/helmet';
import FastifyRateLimit from '@fastify/rate-limit';
import { BODY_LIMIT_BYTES, CORS_ORIGINS, RATE_LIMIT_MAX, TRUST_PROXY } from './config/main-config.ts';
import { logger } from './lib/logger.ts';
import { handleError } from './utils/errorHandler.ts';
import { feedRoutes } from './routes/feedRoutes.ts';
import { checkRoutes } from './routes/checkRoutes.ts';
import { healthRoutes } from './routes/healthRoutes.ts';
import { walletRoutes, type WalletRouteOptions } from './routes/walletRoutes.ts';
import { paidCheckRoutes, type PaidCheckRouteOptions } from './routes/paidCheckRoutes.ts';

class RateLimitError extends Error {
  statusCode = 429;
  code = 'RATE_LIMITED';
}

/** CORS: any origin may read GET /v1; only configured origins may POST /v1/check or /wallet/relay from a browser. */
function corsFor(req: FastifyRequest): { origin: boolean | string | string[]; methods: string[] } {
  const path = req.url.split('?')[0] ?? '';
  const method = req.method === 'OPTIONS' ? String(req.headers['access-control-request-method'] ?? '') : req.method;
  if (path.startsWith('/v1/') && (method === 'GET' || method === 'HEAD')) return { origin: '*', methods: ['GET', 'HEAD'] };
  if ((path === '/v1/check' || path === '/wallet/relay') && method === 'POST' && CORS_ORIGINS.length) {
    return { origin: CORS_ORIGINS, methods: ['POST'] };
  }
  return { origin: false, methods: [] };
}

export async function buildApp(opts: { wallet?: WalletRouteOptions; paidCheck?: PaidCheckRouteOptions } = {}): Promise<FastifyInstance> {
  const app = Fastify({
    loggerInstance: logger as FastifyBaseLogger,
    // Fastify accepts a hop count at runtime; its typings only list the other forms.
    trustProxy: TRUST_PROXY as boolean | string | string[],
    bodyLimit: BODY_LIMIT_BYTES,
    routerOptions: { maxParamLength: 128 },
    requestTimeout: 30_000,
  });

  // JSON only: drop Fastify's default text/plain parser so other bodies get a 415.
  app.removeContentTypeParser('text/plain');

  await app.register(FastifyHelmet, {
    // JSON API: nothing to render, nothing to frame.
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  });

  await app.register(FastifyCors, {
    delegator: (req, cb) => {
      const c = corsFor(req);
      // Smart Account Kit sends X-Client-Name and X-Client-Version to its relayer.
      cb(null, { ...c, allowedHeaders: ['Content-Type', 'X-Client-Name', 'X-Client-Version'], maxAge: 600 });
    },
  });

  await app.register(FastifyRateLimit, {
    global: true,
    max: RATE_LIMIT_MAX,
    timeWindow: '1 minute',
    errorResponseBuilder: (_req, ctx) => new RateLimitError(`Too many requests, retry in ${ctx.after}`),
  });

  app.setErrorHandler((err: FastifyError, _request, reply) => {
    if (err instanceof RateLimitError) return handleError(reply, 429, err.message, 'RATE_LIMITED');
    const status = err.statusCode ?? 500;
    if (status === 413) return handleError(reply, 413, 'Request body too large', 'PAYLOAD_TOO_LARGE');
    if (status === 415) return handleError(reply, 415, 'Content-Type must be application/json', 'UNSUPPORTED_MEDIA_TYPE');
    if (status >= 400 && status < 500) return handleError(reply, status, 'Bad request', 'BAD_REQUEST');
    return handleError(reply, 500, 'Internal server error', 'INTERNAL_ERROR', err);
  });

  // Rate-limit unknown routes too, so path scanning is throttled like everything else.
  app.setNotFoundHandler({ preHandler: app.rateLimit() }, (_request, reply) =>
    handleError(reply, 404, 'Route not found', 'NOT_FOUND')
  );

  await app.register(healthRoutes);
  await app.register(feedRoutes, { prefix: '/v1' });
  await app.register(checkRoutes, { prefix: '/v1' });
  await app.register(paidCheckRoutes, { prefix: '/v1/paid', ...opts.paidCheck });
  await app.register(walletRoutes, { prefix: '/wallet', ...opts.wallet });

  return app;
}
