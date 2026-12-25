import type { InjectOptions, LightMyRequestResponse } from 'fastify';

/** The function's own path; a rewrite may or may not keep it in the URL, so it is stripped either way. */
const FUNCTION_PREFIX = '/api/server';
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'upgrade']);

/** A fetch Request as Fastify inject() options (client IP from Vercel's headers, read under TRUST_PROXY). */
export async function toFastifyRequest(request: Request): Promise<InjectOptions> {
  const url = new URL(request.url);
  let path = url.pathname;
  if (path === FUNCTION_PREFIX || path.startsWith(`${FUNCTION_PREFIX}/`)) path = path.slice(FUNCTION_PREFIX.length) || '/';
  const headers: Record<string, string> = {};
  request.headers.forEach((value, key) => {
    headers[key] = value;
  });
  const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
  return {
    method: request.method as InjectOptions['method'],
    url: path + url.search,
    headers,
    remoteAddress: request.headers.get('x-real-ip') ?? undefined,
    ...(hasBody ? { payload: Buffer.from(await request.arrayBuffer()) } : {}),
  };
}

/** Fastify's injected response as a fetch Response. */
export function toResponse(res: LightMyRequestResponse): Response {
  const headers = new Headers();
  for (const [key, value] of Object.entries(res.headers)) {
    if (value === undefined || HOP_BY_HOP.has(key.toLowerCase())) continue;
    for (const v of Array.isArray(value) ? value : [value]) headers.append(key, String(v));
  }
  const body = res.statusCode === 204 || res.statusCode === 304 ? null : res.rawPayload;
  return new Response(body, { status: res.statusCode, headers });
}
