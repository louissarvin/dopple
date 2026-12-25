/** Centralized env config. Import from here instead of reading process.env elsewhere. */
import { parseX402Config, type X402Config } from './x402.ts';

const requiredEnvVars: string[] = ['DATABASE_URL'];

for (const envVar of requiredEnvVars) {
  if (!process.env[envVar]) {
    // Logger is not configured yet at this point; stderr is the only safe channel.
    process.stderr.write(`FATAL: Missing required environment variable: ${envVar}\n`);
    process.exit(1);
  }
}

function num(name: string, fallback: number, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) {
    process.stderr.write(`FATAL: ${name} must be a number in [${min}, ${max}]\n`);
    process.exit(1);
  }
  return n;
}

function bool(name: string, fallback: boolean): boolean {
  const raw = process.env[name]?.trim().toLowerCase();
  if (!raw) return fallback;
  return raw === 'true' || raw === '1' || raw === 'yes';
}

function list(name: string, fallback: string[]): string[] {
  const raw = process.env[name];
  if (!raw || !raw.trim()) return fallback;
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

// App
/** 3702 matches the web app's default API URL; compose overrides it to 3700 inside the container. */
export const APP_PORT: number = num('APP_PORT', 3702, 1, 65535);
/** Loopback by default so a dev server is not reachable from the LAN; compose sets 0.0.0.0 inside the container. */
export const APP_HOST: string = process.env.APP_HOST || '127.0.0.1';
// Production by default so a missing NODE_ENV never leaks error details.
export const NODE_ENV: string = process.env.NODE_ENV || 'production';
export const IS_DEV: boolean = NODE_ENV === 'development';
export const IS_PROD: boolean = NODE_ENV === 'production';
export const IS_TEST: boolean = NODE_ENV === 'test';
export const LOG_LEVEL: string = process.env.LOG_LEVEL || (IS_DEV ? 'debug' : 'info');
export const WORKERS_ENABLED: boolean = bool('WORKERS_ENABLED', !IS_TEST);
/**
 * `all` runs HTTP and every worker in one process. `api` serves HTTP only (plus the stats snapshot), and `worker`
 * runs the indexer, backfill, detector, attestor, keepalive and cleanup, so worker CPU never stalls requests.
 * Run exactly one `worker` (or `all`): the attestor and keepalive serialize one account sequence in memory.
 */
export const ROLE: 'all' | 'api' | 'worker' = (() => {
  const raw = (process.env.ROLE || 'all').trim().toLowerCase();
  if (raw !== 'all' && raw !== 'api' && raw !== 'worker') throw new Error(`ROLE must be all, api or worker, got "${raw}"`);
  return raw;
})();

// HTTP hardening
/** `true`, a hop count, or a comma list of trusted proxy IPs/CIDRs. Off by default. */
export const TRUST_PROXY: boolean | number | string[] = (() => {
  const raw = process.env.TRUST_PROXY?.trim();
  if (!raw || raw === 'false') return false;
  if (raw === 'true') return true;
  if (/^\d+$/.test(raw)) return Number(raw);
  return list('TRUST_PROXY', []);
})();
/** Extra origins allowed to POST /v1/check from a browser. GET /v1 is open to any origin. */
export const CORS_ORIGINS: string[] = list('CORS_ORIGINS', []);
export const BODY_LIMIT_BYTES: number = num('BODY_LIMIT_BYTES', 4096, 256, 1_048_576);
export const RATE_LIMIT_MAX: number = num('RATE_LIMIT_MAX', 300, 1);
export const CHECK_RATE_LIMIT_MAX: number = num('CHECK_RATE_LIMIT_MAX', 30, 1);

// Database
export const DATABASE_URL: string = process.env.DATABASE_URL as string;

// Stellar mainnet data sources (keyless public endpoints by default, research/03 A2)
export const RPC_URLS: string[] = list('RPC_URLS', [
  'https://mainnet.sorobanrpc.com',
  'https://soroban-rpc.mainnet.stellar.gateway.fm',
  'https://rpc.lightsail.network',
]);
export const HORIZON_URL: string = process.env.HORIZON_URL || 'https://horizon.stellar.org';
export const STELLAR_EXPERT_URL: string = process.env.STELLAR_EXPERT_URL || 'https://api.stellar.expert';
/** /v1/check reads the Stellar Expert directory for the destination and its creator (malicious tag). */
export const DIRECTORY_CHECK_ENABLED: boolean = bool('DIRECTORY_CHECK_ENABLED', !IS_TEST);
export const DIRECTORY_CHECK_TIMEOUT_MS: number = num('DIRECTORY_CHECK_TIMEOUT_MS', 1500, 200, 10_000);
export const DIRECTORY_CHECK_CACHE_MS: number = num('DIRECTORY_CHECK_CACHE_MS', 3_600_000, 0, 86_400_000);
export const RPC_TIMEOUT_MS: number = num('RPC_TIMEOUT_MS', 20_000, 1000, 120_000);

// Indexer
/** Ledgers behind the tip to start from on a fresh database, so the detector has context. */
export const INDEXER_START_LAG: number = num('INDEXER_START_LAG', 120, 0, 100_000);
/** getEvents page size (RPC max 10000). Smaller pages keep each page's write transaction short. */
export const EVENTS_PAGE_LIMIT: number = num('EVENTS_PAGE_LIMIT', 5000, 100, 10_000);
/** Live tail priority: pause backfill, attribution and vetting while the tail is this many ledgers behind the tip. */
export const LIVE_LAG_PAUSE_LEDGERS: number = num('LIVE_LAG_PAUSE_LEDGERS', 100, 10, 1_000_000);
/** /health reports `degraded` past this lag (ledgers) or when the tail has not advanced for 5 minutes. */
export const HEALTH_DEGRADED_LAG_LEDGERS: number = num('HEALTH_DEGRADED_LAG_LEDGERS', 120, 10, 1_000_000);
export const INDEXER_MAX_PAGES_PER_RUN: number = num('INDEXER_MAX_PAGES_PER_RUN', 60, 1, 10_000);
export const BACKFILL_ENABLED: boolean = bool('BACKFILL_ENABLED', true);
export const BACKFILL_SEGMENT_LEDGERS: number = num('BACKFILL_SEGMENT_LEDGERS', 8640, 100, 120_960);
export const BACKFILL_CONCURRENCY: number = num('BACKFILL_CONCURRENCY', 2, 1, 16);
/** Ledgers kept clear of the RPC retention edge, which moves while we walk back. */
export const BACKFILL_SAFETY_LEDGERS: number = num('BACKFILL_SAFETY_LEDGERS', 2000, 0, 60_000);

// Detection (amounts in asset units, 7 decimals)
export const DUST_MAX: number = num('DUST_MAX', 0.01, 0);
/** STRONG lookalikes dust within seconds to minutes of the real payment (census: 10 to 60 s). */
export const STRONG_WINDOW_SEC: number = num('STRONG_WINDOW_SEC', 3600, 10, 7 * 86400);
/** SUFFIX-only has 2^-20 odds per pair, so a tighter window keeps busy hot wallets from false positives. */
export const SUFFIX_WINDOW_SEC: number = num('SUFFIX_WINDOW_SEC', 600, 10, 7 * 86400);
/** Smallest inbound native value counted as a loss to a poisoner (census used 5 XLM). */
export const LOSS_MIN_XLM: number = num('LOSS_MIN_XLM', 5, 0);

// Testnet registry (deployments/testnet.json). Kept apart from the mainnet data sources above.
export const TESTNET_RPC_URL: string = process.env.TESTNET_RPC_URL || 'https://soroban-testnet.stellar.org';
export const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';
export const REGISTRY_CONTRACT_ID: string =
  process.env.REGISTRY_CONTRACT_ID || 'CDT4WYV32DXYSCIJGKHWXX6LCHFCCJEXWMTFPQU2W4VRNUWHTE7UCOGE';
/** /v1/check also asks the canonical registry (is_listed simulation), so a fresh node with an empty DB still blocks. */
export const REGISTRY_CHECK_ENABLED: boolean = bool('REGISTRY_CHECK_ENABLED', !IS_TEST);
export const REGISTRY_CHECK_TIMEOUT_MS: number = num('REGISTRY_CHECK_TIMEOUT_MS', 1500, 200, 10_000);
export const REGISTRY_CHECK_CACHE_MS: number = num('REGISTRY_CHECK_CACHE_MS', 60_000, 0, 3_600_000);
export const POLICY_CONTRACT_ID: string =
  process.env.POLICY_CONTRACT_ID || 'CCK74XVRU4D6YKSYXQW4ZP7MEKPUUQCOM53AVPIJOF3HJ2LKPKH3A5YF';
/** Secret of the registry attestor key. Env only; without it the attestor and keepalive stay off. */
export const ATTESTOR_SECRET: string | undefined = process.env.ATTESTOR_SECRET || undefined;
export const ATTESTOR_ENABLED: boolean = bool('ATTESTOR_ENABLED', true);
/** Listing lifetime in ledgers: 30 days at ~5 s per ledger. */
export const REPORT_LIFETIME_LEDGERS: number = num('REPORT_LIFETIME_LEDGERS', 30 * 17_280, 1, 3_110_400);
/** Re-report a re-seen poisoner when its listing has fewer ledgers left than this (3 days). */
export const REPORT_RENEW_LEDGERS: number = num('REPORT_RENEW_LEDGERS', 3 * 17_280, 0, 3_110_400);
/** Throttle: report calls per run (each lists up to 50 addresses); the worker runs every 2 minutes. */
export const ATTESTOR_MAX_CALLS_PER_RUN: number = num('ATTESTOR_MAX_CALLS_PER_RUN', 4, 1, 100);
/** Reporting gate (doppel/07 H1, H2): hold an address unless all of these hold. */
export const REPORT_SETTLE_MINUTES: number = num('REPORT_SETTLE_MINUTES', 10, 0, 1440);
export const REPORT_MAX_ACCOUNT_AGE_DAYS: number = num('REPORT_MAX_ACCOUNT_AGE_DAYS', 30, 1, 3650);
export const REPORT_MIN_TARGETS: number = num('REPORT_MIN_TARGETS', 3, 1, 1000);
export const REPORT_MIN_CAMPAIGN_SIZE: number = num('REPORT_MIN_CAMPAIGN_SIZE', 5, 1, 100_000);
/** Distinct non-dust senders it never dusted: the signature of a service, not a lookalike. */
export const REPORT_MANY_SENDERS: number = num('REPORT_MANY_SENDERS', 20, 1, 100_000);
/** Circuit breaker: skip a run that would list more than this many addresses outside census campaigns. */
export const ATTESTOR_BREAKER_NON_CENSUS: number = num('ATTESTOR_BREAKER_NON_CENSUS', 50, 1, 10_000);
/** Circuit breaker: skip a run when the due backlog exceeds this multiple of its trailing hourly average. */
export const ATTESTOR_BREAKER_BACKLOG_FACTOR: number = num('ATTESTOR_BREAKER_BACKLOG_FACTOR', 5, 1, 1000);
/** Stop reporting when the attestor's testnet XLM balance falls below this. */
export const ATTESTOR_MIN_BALANCE_XLM: number = num('ATTESTOR_MIN_BALANCE_XLM', 50, 0);

// Wallet relay (POST /wallet/relay) to OZ Channels on testnet
export const CHANNELS_URL: string = process.env.CHANNELS_URL || 'https://channels.openzeppelin.com/testnet';
/** Bearer key for Channels. Env only and never logged; unset means the relay answers 503. */
export const CHANNELS_API_KEY: string | undefined = process.env.CHANNELS_API_KEY || undefined;
/** OZ v0.8 smart account wasm that Smart Account Kit deploys (shared testnet build). */
export const OZ_ACCOUNT_WASM_HASH: string =
  process.env.OZ_ACCOUNT_WASM_HASH || 'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1';
/** Resource fee cap per relayed call. A two-policy wallet deploy needs ~1.44M stroops, so SAK's 1M cap is too low. */
export const RELAY_MAX_RESOURCE_FEE: number = num('RELAY_MAX_RESOURCE_FEE', 3_000_000, 100_000, 100_000_000);
export const RELAY_RATE_LIMIT_MAX: number = num('RELAY_RATE_LIMIT_MAX', 5, 1, 1000);
/** Relayed transactions per UTC day across all clients, so a leaked origin cannot drain the Channels budget. */
export const RELAY_DAILY_CAP: number = num('RELAY_DAILY_CAP', 200, 1, 1_000_000);
export const RELAY_BODY_LIMIT_BYTES: number = num('RELAY_BODY_LIMIT_BYTES', 65_536, 1024, 1_048_576);

// Paid check (POST /v1/paid/check) sold over x402. Off unless X402_PAY_TO is set; the free /v1/check is unchanged.
export const X402: X402Config | null = (() => {
  try {
    return parseX402Config(process.env);
  } catch (e) {
    process.stderr.write(`FATAL: ${(e as Error).message}\n`);
    process.exit(1);
  }
})();

// Retention
export const EDGE_RETENTION_DAYS: number = num('EDGE_RETENTION_DAYS', 30, 1, 365);
/** Hour-level override for small hosted databases (Neon Free is 1 GB); must cover STRONG_WINDOW_SEC. */
export const EDGE_RETENTION_HOURS: number = num('EDGE_RETENTION_HOURS', 0, 0, 8760);
export const EDGE_RETENTION_MS: number = (() => {
  if (!EDGE_RETENTION_HOURS) return EDGE_RETENTION_DAYS * 86_400_000;
  if (EDGE_RETENTION_HOURS * 3600 < STRONG_WINDOW_SEC) {
    process.stderr.write('FATAL: EDGE_RETENTION_HOURS must cover STRONG_WINDOW_SEC, or the matcher loses its payments\n');
    process.exit(1);
  }
  return EDGE_RETENTION_HOURS * 3_600_000;
})();
/** /v1/stats snapshot age at which a request recomputes it, in a process without the stats worker (serverless API). */
export const STATS_TTL_MS: number = num('STATS_TTL_MS', 60_000, 5_000, 3_600_000);
export const DIRECTORY_TTL_HOURS: number = num('DIRECTORY_TTL_HOURS', 24, 1, 24 * 30);
export const ERROR_LOG_MAX_RECORDS: number = 10000;
export const ERROR_LOG_CLEANUP_INTERVAL: string = '0 * * * *';
