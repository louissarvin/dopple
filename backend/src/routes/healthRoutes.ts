import type { FastifyInstance, FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';
import { prismaQuery } from '../lib/prisma.ts';
import { logger } from '../lib/logger.ts';
import { HEALTH_DEGRADED_LAG_LEDGERS } from '../config/main-config.ts';
import { currentLiveLag } from '../workers/liveLag.ts';

/** Liveness plus database reachability and indexer freshness. 503 when the database is down. */
export const healthRoutes: FastifyPluginCallback = (app: FastifyInstance, _opts, done) => {
  /**
   * 200 with `ok` or `degraded` (live tail behind or stalled) so an orchestrator does not restart a container
   * that is merely catching up; 503 only when the database is down.
   */
  const handler = async (_request: FastifyRequest, reply: FastifyReply) => {
    try {
      await prismaQuery.$queryRaw`SELECT 1`;
      const live = await currentLiveLag();
      const stalled = live.secondsSinceUpdate !== null && live.secondsSinceUpdate > 300;
      const behind = live.lagLedgers !== null && live.lagLedgers > HEALTH_DEGRADED_LAG_LEDGERS;
      return reply.code(200).send({
        success: true,
        error: null,
        data: { status: stalled || behind ? 'degraded' : 'ok', database: 'up', indexer: live },
      });
    } catch (err) {
      logger.error({ err: (err as Error).message }, 'health check failed');
      return reply.code(503).send({
        success: false,
        error: { code: 'UNAVAILABLE', message: 'Database unavailable' },
        data: null,
        timestamp: new Date().toISOString(),
      });
    }
  };
  app.get('/health', { config: { rateLimit: false }, logLevel: 'warn' }, handler);
  app.get('/healthz', { config: { rateLimit: false }, logLevel: 'warn' }, handler);
  done();
};
