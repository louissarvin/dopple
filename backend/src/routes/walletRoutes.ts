import type { FastifyInstance, FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';
import { CORS_ORIGINS, RELAY_BODY_LIMIT_BYTES, RELAY_DAILY_CAP, RELAY_RATE_LIMIT_MAX } from '../config/main-config.ts';
import { logger } from '../lib/logger.ts';
import { channelsConfigured, sendToChannels, type ChannelsParams, type ChannelsResult } from '../lib/stellar/channels.ts';
import { attestorKeypair } from '../lib/stellar/registry.ts';
import {
  RelayRejection,
  checkAllowlist,
  checkFee,
  defaultDeps,
  parseRelayBody,
  simulatedResourceFee,
  type AllowlistDeps,
} from '../services/relay.ts';

const log = logger.child({ route: 'wallet/relay' });

/**
 * Smart Account Kit reads errors from `message | error | data.message` and codes from `code | data.code`
 * (src/relayer.ts), so this route answers in that shape rather than the /v1 envelope.
 */
function relayError(reply: FastifyReply, status: number, code: string, message: string, details?: unknown) {
  return reply.code(status).send({
    success: false,
    error: message,
    message,
    code,
    data: { code, message, ...(details === undefined ? {} : { details }) },
    timestamp: new Date().toISOString(),
  });
}

/** Relays per UTC day across all clients (single instance; a multi-instance deploy needs a shared counter). */
const daily = { day: '', count: 0 };
function underDailyCap(): boolean {
  const day = new Date().toISOString().slice(0, 10);
  if (daily.day !== day) Object.assign(daily, { day, count: 0 });
  return daily.count < RELAY_DAILY_CAP;
}

export interface WalletRouteOptions {
  /** Injected in tests; production resolves wallets on testnet and forbids the attestor key. */
  deps?: AllowlistDeps;
  channels?: { configured: () => boolean; send: (p: ChannelsParams) => Promise<ChannelsResult> };
}

/** POST /wallet/relay: allowlisted Smart Account Kit transactions, forwarded to OZ Channels on testnet. */
export const walletRoutes: FastifyPluginCallback<WalletRouteOptions> = (app: FastifyInstance, opts, done) => {
  const forbidden = new Set<string>();
  const kp = attestorKeypair();
  if (kp) forbidden.add(kp.publicKey());
  const deps = opts.deps ?? defaultDeps(forbidden);
  const channels = opts.channels ?? { configured: channelsConfigured, send: sendToChannels };

  app.post(
    '/relay',
    { bodyLimit: RELAY_BODY_LIMIT_BYTES, config: { rateLimit: { max: RELAY_RATE_LIMIT_MAX, timeWindow: '1 minute' } } },
    async (request: FastifyRequest, reply: FastifyReply) => {
      // Fail closed: without a Channels key nothing is validated, simulated or sent.
      if (!channels.configured()) return relayError(reply, 503, 'RELAY_DISABLED', 'Relay is not configured');
      const origin = request.headers.origin;
      if (!origin || !CORS_ORIGINS.includes(origin)) return relayError(reply, 403, 'ORIGIN_NOT_ALLOWED', 'Origin not allowed');
      if (!underDailyCap()) return relayError(reply, 429, 'DAILY_CAP', 'Daily relay capacity reached, try again tomorrow');

      try {
        const req = parseRelayBody(request.body);
        const kind = await checkAllowlist(req, deps);
        checkFee(req.mode === 'xdr' ? req.declaredResourceFee : await simulatedResourceFee(req.func, req.auth));
        const res = await channels.send(req.params);
        if (!res.ok) {
          log.warn({ kind, code: res.code, status: res.httpStatus }, 'relay rejected upstream');
          return relayError(reply, res.httpStatus, res.code, res.message, res.details);
        }
        daily.count++;
        log.info({ kind, hash: res.hash, status: res.status, mode: req.mode }, 'relayed');
        return reply.code(200).send({
          success: true,
          error: null,
          data: { transactionId: res.transactionId, hash: res.hash, status: res.status },
        });
      } catch (err) {
        if (err instanceof RelayRejection) {
          log.info({ code: err.code, status: err.status }, 'relay refused');
          return relayError(reply, err.status, err.code, err.message, err.details);
        }
        log.error({ err }, 'relay failed');
        return relayError(reply, 500, 'INTERNAL_ERROR', 'Internal server error');
      }
    }
  );
  done();
};
