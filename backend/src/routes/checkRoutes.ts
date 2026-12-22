import type { FastifyInstance, FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { CHECK_RATE_LIMIT_MAX } from '../config/main-config.ts';
import { runCheck } from '../services/check.ts';
import { handleServerError } from '../utils/errorHandler.ts';
import { ok } from '../utils/reply.ts';
import { parseOr400, zAddress, zMemo } from '../utils/validation.ts';

const checkBody = z.strictObject({
  sender: zAddress,
  destination: zAddress,
  memo: zMemo.optional(),
});

/** POST /v1/check: GO / WARN / BLOCK for one payment before it is signed. */
export const checkRoutes: FastifyPluginCallback = (app: FastifyInstance, _opts, done) => {
  app.post(
    '/check',
    { config: { rateLimit: { max: CHECK_RATE_LIMIT_MAX, timeWindow: '1 minute' } } },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const body = parseOr400(checkBody, request.body, reply);
      if (!body) return reply;
      try {
        return ok(reply, await runCheck(body));
      } catch (err) {
        return handleServerError(reply, err as Error);
      }
    }
  );
  done();
};
