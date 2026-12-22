# Build context is the repo root (bun workspace: backend + packages/check).
FROM oven/bun:1.4.5-slim AS deps
WORKDIR /app
COPY package.json bun.lock ./
COPY backend/package.json backend/package.json
COPY packages/check/package.json packages/check/package.json
# Runtime deps only; the prisma CLI is a dependency because migrate deploy runs at container start.
RUN bun install --frozen-lockfile --production --ignore-scripts

FROM oven/bun:1.4.5-slim AS runtime
# Prisma's schema engine (migrate deploy) needs OpenSSL.
RUN apt-get update -y \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && apt-get clean
ENV NODE_ENV=production
WORKDIR /app
# --chown on copy: a recursive chown over node_modules is very slow on overlay filesystems.
COPY --chown=bun:bun --from=deps /app/node_modules ./node_modules
COPY --chown=bun:bun --from=deps /app/backend/node_modules ./backend/node_modules
COPY --chown=bun:bun package.json bun.lock ./
COPY --chown=bun:bun packages/check packages/check
COPY --chown=bun:bun backend backend
USER bun
WORKDIR /app/backend
RUN bunx --bun prisma generate --config prisma/prisma.config.ts
EXPOSE 3700
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=5 \
  CMD bun -e "fetch('http://127.0.0.1:3700/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["sh", "-c", "bunx --bun prisma migrate deploy --config prisma/prisma.config.ts && exec bun index.ts"]
