// Vercel function entry. The build command bundles backend/serverless/server.ts (the whole Fastify API)
// into ../.serverless/server.js; Vercel detects functions before the build runs, so this file is committed.
import '../.serverless/server.js';
