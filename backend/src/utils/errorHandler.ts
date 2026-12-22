import type { FastifyReply } from 'fastify';
import { prismaQuery } from '../lib/prisma.ts';
import { logger } from '../lib/logger.ts';

interface ErrorContext {
  [key: string]: unknown;
}

export interface ErrorResponse {
  success: false;
  error: { code: string; message: string; details?: unknown };
  data: null;
  timestamp: string;
}

export const errorBody = (code: string, message: string, details?: unknown): ErrorResponse => ({
  success: false,
  error: { code, message, ...(details === undefined ? {} : { details }) },
  data: null,
  timestamp: new Date().toISOString(),
});

/**
 * Standard error reply. Clients get the code and a generic message, never stacks or internals.
 * Only 5xx are persisted to ErrorLog, so floods of bad requests cannot turn into database writes.
 */
export const handleError = async (
  reply: FastifyReply,
  statusCode: number,
  message: string,
  errorCode: string,
  originalError: Error | null = null,
  context: ErrorContext | null = null,
  details?: unknown
): Promise<FastifyReply> => {
  const request = reply.request;
  const info = { method: request.method, path: request.routeOptions?.url ?? request.url, ip: request.ip };

  if (statusCode >= 500) {
    logger.error({ ...info, errorCode, statusCode, context, err: originalError }, message);
    prismaQuery.errorLog
      .create({
        data: {
          errorCode,
          message,
          statusCode,
          context: context ? JSON.stringify(context).slice(0, 4000) : null,
          userAgent: request.headers['user-agent']?.slice(0, 500) ?? null,
          ...info,
        },
      })
      .catch((dbError: unknown) => logger.error({ err: dbError }, 'failed to persist error log'));
  } else {
    logger.info({ ...info, errorCode, statusCode }, message);
  }

  return reply.code(statusCode).send(errorBody(errorCode, message, details));
};

export const handleValidationError = (reply: FastifyReply, issues: { path: string; message: string }[]) =>
  handleError(reply, 400, 'Invalid request', 'VALIDATION_ERROR', null, null, issues);

export const handleNotFoundError = (reply: FastifyReply, resource: string) =>
  handleError(reply, 404, `${resource} not found`, 'NOT_FOUND');

export const handleDatabaseError = (reply: FastifyReply, operation: string, originalError: Error) =>
  handleError(reply, 500, 'Internal server error', 'DATABASE_ERROR', originalError, { operation });

export const handleServerError = (reply: FastifyReply, originalError: Error) =>
  handleError(reply, 500, 'Internal server error', 'INTERNAL_ERROR', originalError);
