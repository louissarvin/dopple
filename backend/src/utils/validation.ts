import { z } from 'zod';
import type { FastifyReply } from 'fastify';
import { parseAddress, parseAsset } from '@doppel/check';
import { handleValidationError } from './errorHandler.ts';

/** Any payable strkey (G, M, C, W) with a valid checksum. */
export const zAddress = z
  .string()
  .max(69)
  .refine((s) => parseAddress(s) !== null, 'must be a valid Stellar address (G, M, C or W)');

/** Base account or contract only (no muxed), as stored for poisoners and funders. */
export const zBaseAddress = z
  .string()
  .max(56)
  .refine((s) => {
    const p = parseAddress(s);
    return p !== null && p.address === p.base;
  }, 'must be a valid G or C address');

export const zTxHash = z.string().regex(/^[0-9a-f]{64}$/, 'must be a 64-char lowercase hex transaction hash');

/** Opaque id cursors are row ids we issued: txHash:op:sub for events, strkeys for poisoners and campaigns. */
export const zEventCursor = z.string().regex(/^[0-9a-f]{64}:\d{1,5}:\d{1,5}$/, 'invalid cursor');

export const zLimit = z.coerce.number().int().min(1).max(100).default(50);

/** SEP-11 asset: `native` or `CODE:ISSUER` with a G issuer. */
export const zAsset = z
  .string()
  .max(69)
  .refine((s) => parseAsset(s) !== null, 'must be native or CODE:ISSUER (1 to 12 alphanumerics, a G issuer)');

export const zMemo = z.union([
  z.string().max(64),
  z.object({
    type: z.enum(['none', 'id', 'text', 'hash', 'return']),
    value: z.string().max(128).nullish(),
  }),
]);

/** Parse or reply 400 with field-level issues. Returns null when a reply was sent. */
export function parseOr400<T extends z.ZodType>(schema: T, data: unknown, reply: FastifyReply): z.infer<T> | null {
  const r = schema.safeParse(data);
  if (r.success) return r.data;
  void handleValidationError(
    reply,
    r.error.issues.map((i) => ({ path: i.path.join('.') || '(root)', message: i.message }))
  );
  return null;
}
