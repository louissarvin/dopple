import type { FastifyInstance, FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { CHECK_RATE_LIMIT_MAX } from '../config/main-config.ts';
import { runCheck } from '../services/check.ts';
import { handleServerError } from '../utils/errorHandler.ts';
import { ok } from '../utils/reply.ts';
import { parseOr400, zAddress, zAsset, zMemo } from '../utils/validation.ts';

const checkBody = z.strictObject({
  sender: zAddress,
  destination: zAddress,
  memo: zMemo.optional(),
  asset: zAsset.optional(),
});

/** Shared by POST /v1/check and the x402 POST /v1/paid/check, so both answer the same way. */
export async function checkHandler(request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
  const body = parseOr400(checkBody, request.body, reply);
  if (!body) return reply;
  try {
    return ok(reply, await runCheck(body));
  } catch (err) {
    return handleServerError(reply, err as Error);
  }
}

/** POST /v1/check: GO / WARN / BLOCK for one payment before it is signed. */
export const checkRoutes: FastifyPluginCallback = (app: FastifyInstance, _opts, done) => {
  app.post('/check', { config: { rateLimit: { max: CHECK_RATE_LIMIT_MAX, timeWindow: '1 minute' } } }, checkHandler);
  done();
};
