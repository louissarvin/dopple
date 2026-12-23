import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EventsPage, RpcTransaction } from '../src/lib/stellar/rpc.ts';

// Never let tests reach the dev database Bun may have loaded from .env. Unit tests never connect;
// the opt-in integration suite uses TEST_DATABASE_URL, whose database name must contain "test".
export const TEST_DB = process.env.TEST_DATABASE_URL && /test/i.test(new URL(process.env.TEST_DATABASE_URL).pathname)
  ? process.env.TEST_DATABASE_URL
  : null;
process.env.DATABASE_URL = TEST_DB ?? 'postgresql://unused:unused@127.0.0.1:1/unused';
process.env.NODE_ENV = 'test';
// The browser origin allowed to POST /v1/check and /wallet/relay in tests (config reads it at import).
process.env.CORS_ORIGINS = 'http://localhost:3200';
process.env.LOG_LEVEL = process.env.TEST_LOG_LEVEL || 'silent';

export function fixture(name: string): RpcTransaction {
  return JSON.parse(readFileSync(join(import.meta.dir, 'fixtures', `${name}.json`), 'utf8')) as RpcTransaction;
}

export function eventsFixture(name: string): EventsPage {
  return JSON.parse(readFileSync(join(import.meta.dir, 'fixtures', `${name}.json`), 'utf8')) as EventsPage;
}
