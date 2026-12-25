import type { FastifyInstance, FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';
import { HTTPFacilitatorClient, type FacilitatorClient } from '@x402/core/server';
import { paymentMiddleware, x402ResourceServer } from '@x402/fastify';
import { ExactStellarScheme } from '@x402/stellar/exact/server';
import { CHECK_RATE_LIMIT_MAX, X402 } from '../config/main-config.ts';
import type { X402Config } from '../config/x402.ts';
import { handleError } from '../utils/errorHandler.ts';
import { checkHandler } from './checkRoutes.ts';

export const PAID_CHECK_PATH = '/v1/paid/check';

export interface PaidCheckRouteOptions {
  /** Injected in tests; production reads X402_* from main-config. `null` forces the route off. */
  config?: X402Config | null;
  /** Injected in tests; production calls the configured facilitator over HTTP. */
  facilitator?: FacilitatorClient;
}

/**
 * POST /v1/paid/check: the same check as /v1/check, sold over x402 (exact scheme, Stellar).
 * The verdict is sent only after the facilitator settles; a 4xx from the handler cancels settlement.
 */
export const paidCheckRoutes: FastifyPluginCallback<PaidCheckRouteOptions> = (app: FastifyInstance, opts, done) => {
  const config = opts.config === undefined ? X402 : opts.config;
  if (!config) {
    app.post('/check', (_request: FastifyRequest, reply: FastifyReply) =>
      handleError(reply, 503, 'Paid check is not enabled on this node; use POST /v1/check', 'PAID_CHECK_DISABLED')
    );
    done();
    return;
  }

  // Runs before the payment hook, so forged payment headers cannot make us call the facilitator unthrottled.
  app.addHook('onRequest', app.rateLimit({ max: CHECK_RATE_LIMIT_MAX, timeWindow: '1 minute' }));

  const facilitator = opts.facilitator ?? new HTTPFacilitatorClient({ url: config.facilitatorUrl });
  const resource = new x402ResourceServer(facilitator).register(config.network, new ExactStellarScheme());
  paymentMiddleware(
    app,
    {
      [`POST ${PAID_CHECK_PATH}`]: {
        accepts: [{ scheme: 'exact', price: config.price, network: config.network, payTo: config.payTo, maxTimeoutSeconds: 60 }],
        description: 'Doppel address-poisoning check: GO, WARN or BLOCK for one Stellar payment before it is signed',
        mimeType: 'application/json',
      },
    },
    resource
  );

  app.post('/check', { config: { rateLimit: false } }, checkHandler);
  done();
};
