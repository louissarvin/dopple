import { CHANNELS_API_KEY, CHANNELS_URL } from '../../config/main-config.ts';
import { logger, safeHost } from '../logger.ts';

/** OZ Channels request (relayer-plugin-channels 0.21.1 `types.ts`): a host function with auth, or a signed envelope. */
export type ChannelsParams = { func: string; auth: string[] } | { xdr: string };

export type ChannelsResult =
  | { ok: true; transactionId: string; hash: string; status: string }
  | { ok: false; httpStatus: number; code: string; message: string; details?: unknown };

export const channelsConfigured = (): boolean => Boolean(CHANNELS_API_KEY);

/**
 * POST `{params}` to Channels with the bearer key. Channels enforce-simulates `func+auth`, builds on a pooled
 * channel account and fee-bumps it. The key never reaches logs: only the host is logged.
 */
export async function sendToChannels(params: ChannelsParams): Promise<ChannelsResult> {
  if (!CHANNELS_API_KEY) return { ok: false, httpStatus: 503, code: 'RELAY_DISABLED', message: 'Relay is not configured' };
  let res: Response;
  try {
    res = await fetch(CHANNELS_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${CHANNELS_API_KEY}` },
      body: JSON.stringify({ params }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (err) {
    logger.error({ upstream: safeHost(CHANNELS_URL), err: (err as Error).message }, 'channels unreachable');
    return { ok: false, httpStatus: 502, code: 'UPSTREAM_UNAVAILABLE', message: 'Relayer is unreachable' };
  }
  type Body = { success?: boolean; data?: Record<string, unknown>; error?: unknown };
  const body: Body | null = await res.json().then(
    (j) => j as Body,
    () => null
  );
  const data = body?.data ?? {};
  if (body?.success === true && typeof data.hash === 'string' && /^[0-9a-f]{64}$/.test(data.hash)) {
    return { ok: true, transactionId: String(data.transactionId ?? ''), hash: data.hash, status: String(data.status ?? '') };
  }
  const code = typeof data.code === 'string' ? data.code : res.status === 401 ? 'API_KEY_REQUIRED' : 'UPSTREAM_ERROR';
  const message = typeof body?.error === 'string' ? body.error : `Relayer rejected the transaction (${code})`;
  logger.warn({ upstream: safeHost(CHANNELS_URL), status: res.status, code }, 'channels rejected relay');
  return { ok: false, httpStatus: channelsStatus(code, res.status), code, message, details: data.details };
}

/** Client errors (bad tx, failing auth) are 400/422; our key, quota or Channels capacity problems are 502/503. */
function channelsStatus(code: string, upstream: number): number {
  switch (code) {
    case 'INVALID_PARAMS':
      return 400;
    case 'SIMULATION_FAILED':
    case 'SIMULATION_SIGNED_AUTH_VALIDATION_FAILED':
    case 'ONCHAIN_FAILED':
      return 422;
    case 'FEE_LIMIT_EXCEEDED':
    case 'POOL_CAPACITY':
      return 503;
    case 'API_KEY_REQUIRED':
      return 502;
    default:
      return upstream >= 500 || upstream === 401 || upstream === 403 ? 502 : 400;
  }
}
