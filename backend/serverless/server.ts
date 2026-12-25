// Vercel entry (Bun runtime): one function serves the whole Fastify API. Requests reach Fastify through
// inject(), so there is no listening socket and no background worker in this process.
// No dotenv here: Vercel injects env vars, and importing dotenv.ts would trace local .env files into the bundle.
import { buildApp } from '../src/app.ts';
import { toFastifyRequest, toResponse } from '../src/lib/serverless.ts';

const app = await buildApp();
await app.ready();

Bun.serve({
  async fetch(request) {
    const res = await app.inject(await toFastifyRequest(request));
    return toResponse(res);
  },
});
