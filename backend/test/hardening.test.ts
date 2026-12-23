import './helpers.ts';
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { accountFactsFromEntry, holdFor, isKnownService } from '../src/services/vetting.ts';
import { breakerTrip, needsReport, type Candidate, type PlannedCall } from '../src/services/attestation.ts';
import { LruCache, TrySemaphore } from '../src/utils/lru.ts';
import { StellarRpc, rpc, lookupRpc } from '../src/lib/stellar/rpc.ts';
import { checkRpc } from '../src/lib/stellar/accounts.ts';
import { retentionAction } from '../src/workers/indexer.ts';
import { liveIsLagging, liveLag, recordLive } from '../src/workers/liveLag.ts';
import { APP_HOST, REGISTRY_CONTRACT_ID } from '../src/config/main-config.ts';

// Real Stellar Expert answers and mainnet account entries (scripts/record-fixtures.ts recordVetting).
const V = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures', 'vetting.json'), 'utf8')) as {
  directory: Record<string, { status: number; body: { tags: string[]; name: string } | null }>;
  accounts: Record<string, { entryXdr: string | null }>;
};
const dir = (label: string) => {
  const d = V.directory[label]!;
  return d.body ? { found: true, tags: d.body.tags } : { found: false, tags: [] };
};
const facts = (label: string) => accountFactsFromEntry(V.accounts[label]!.entryXdr);

describe('vetting holds (doppel/07 H2) on recorded mainnet data', () => {
  test('a census lookalike (untagged, merged away) is clear to report', () => {
    expect(facts('lookalike')).toEqual({ exists: false, homeDomain: null, flags: 0 });
    expect(holdFor(dir('lookalike'), facts('lookalike'))).toBeNull();
  });

  test('an exchange in the directory is never reported (Coinbase Deposits)', () => {
    expect(isKnownService(dir('exchange'))).toBe(true);
    expect(holdFor(dir('exchange'), { exists: true, homeDomain: null, flags: 0 })).toBe('directory_listed');
  });

  test('an issuer is held: directory tags first, then home domain and auth flags (USDC issuer)', () => {
    const f = facts('issuer');
    expect(f.homeDomain).toBe('circle.com');
    expect(f.flags).not.toBe(0);
    expect(holdFor(dir('issuer'), f)).toBe('directory_listed');
    expect(holdFor({ found: false, tags: [] }, f)).toBe('home_domain');
    expect(holdFor({ found: false, tags: [] }, { ...f, homeDomain: null })).toBe('issuer_flags');
  });

  test('a known attacker tag does not shield an address (GBC7NM: malicious, unsafe)', () => {
    expect(isKnownService(dir('hostileFunder'))).toBe(false);
    expect(holdFor(dir('hostileFunder'), { exists: true, homeDomain: null, flags: 0 })).toBeNull();
  });

  test('a plain wallet with no tags, domain or flags is clear', () => {
    expect(holdFor(dir('wallet'), facts('wallet'))).toBeNull();
  });
});

describe('attestor renewal and circuit breaker', () => {
  const at = new Date('2026-12-23T00:00:00Z');
  const before = new Date('2026-12-22T00:00:00Z');

  test('a report to a superseded registry counts as never listed', () => {
    const old = { reportedAt: before, expiresLedger: 9_999_999, reportRegistry: 'CDKGOJW6UUQIHEGPXE3HKZD6PSOXFX3IY3HBCZKMIHNCDLXHYCQGRWXE', lastSeen: before };
    expect(needsReport(old, 1000, 100, REGISTRY_CONTRACT_ID)).toBe(true);
    expect(needsReport({ ...old, reportRegistry: REGISTRY_CONTRACT_ID }, 1000, 100, REGISTRY_CONTRACT_ID)).toBe(false);
    expect(needsReport({ ...old, reportRegistry: REGISTRY_CONTRACT_ID, expiresLedger: 1050, lastSeen: at }, 1000, 100, REGISTRY_CONTRACT_ID)).toBe(true);
  });

  const cands = (n: number, census: boolean, from = 0): Candidate[] =>
    Array.from({ length: n }, (_, i) => ({ address: `G${String(from + i).padStart(55, 'A')}`, variant: 1, census }));
  const planOf = (c: Candidate[]): PlannedCall[] => [{ variant: 1, addrs: c.map((x) => x.address) }];

  test('trips when a run would list too many addresses outside census campaigns', () => {
    const c = [...cands(10, true), ...cands(60, false, 10)];
    const reason = breakerTrip({ plan: planOf(c), candidates: c, due: 70, history: [], maxNonCensus: 50, backlogFactor: 5 });
    expect(reason).toMatch(/60 addresses outside census/);
  });

  test('census-only runs of any size pass', () => {
    const c = cands(200, true);
    expect(breakerTrip({ plan: planOf(c), candidates: c, due: 200, history: [], maxNonCensus: 50, backlogFactor: 5 })).toBeNull();
  });

  test('trips on a backlog jump over its trailing average, but not without history', () => {
    const c = cands(10, true);
    const base = { plan: planOf(c), candidates: c, maxNonCensus: 50, backlogFactor: 5 };
    expect(breakerTrip({ ...base, due: 5000, history: [400, 380, 420] })).toMatch(/hourly average/);
    expect(breakerTrip({ ...base, due: 5000, history: [] })).toBeNull();
    expect(breakerTrip({ ...base, due: 900, history: [400, 380, 420] })).toBeNull();
  });
});

describe('request-path isolation (doppel/07 M2, M7, M9)', () => {
  test('the server binds to loopback unless APP_HOST says otherwise', () => {
    expect(APP_HOST).toBe('127.0.0.1');
  });

  test('/v1/check, workers and the live tail use three separate RPC clients', () => {
    expect(new Set([checkRpc, rpc, lookupRpc]).size).toBe(3);
  });

  test('a fail-fast client gives up within its budget instead of retrying', async () => {
    const dead = new StellarRpc({ urls: ['http://127.0.0.1:9'], maxAttempts: 1, timeoutMs: 3000, waitForCooldown: false });
    const t = performance.now();
    await expect(dead.getHealth()).rejects.toThrow();
    expect(performance.now() - t).toBeLessThan(3500);
    // Its provider is now cooling down; a fail-fast client refuses at once rather than sleeping.
    const t2 = performance.now();
    await expect(dead.getHealth()).rejects.toThrow(/cooling down/);
    expect(performance.now() - t2).toBeLessThan(100);
  });

  test('an out-of-range error rewinds only when the cursor is behind retention', () => {
    expect(retentionAction(100, 200)).toBe('rewind');
    expect(retentionAction(300, 200)).toBe('retry');
    expect(retentionAction(200, 200)).toBe('retry');
  });

  test('a sticky client stays on its primary provider and fails over after repeated failures', async () => {
    const c = new StellarRpc({ urls: ['http://127.0.0.1:9', 'http://127.0.0.1:10'], sticky: true, failoverAfter: 2, maxAttempts: 1, timeoutMs: 500 });
    expect(c.currentHost()).toBe('127.0.0.1:9');
    await expect(c.getHealth()).rejects.toThrow();
    expect(c.currentHost()).toBe('127.0.0.1:9');
    await expect(c.getHealth()).rejects.toThrow();
    expect(c.currentHost()).toBe('127.0.0.1:10');
  });
});

describe('LruCache and TrySemaphore', () => {
  test('evicts the least recently used entry and expires entries', async () => {
    const lru = new LruCache<string, number>(2, 50);
    lru.set('a', 1);
    lru.set('b', 2);
    expect(lru.get('a')).toBe(1); // a is now most recent
    lru.set('c', 3);
    expect(lru.get('b')).toBeUndefined();
    expect(lru.get('a')).toBe(1);
    await Bun.sleep(60);
    expect(lru.get('a')).toBeUndefined();
  });

  test('refuses instead of queueing when every slot is busy', async () => {
    const sem = new TrySemaphore(1);
    let release!: () => void;
    const held = sem.run(() => new Promise<string>((r) => (release = () => r('first'))), 'skipped');
    expect(await sem.run(async () => 'second', 'skipped')).toBe('skipped');
    release();
    expect(await held).toBe('first');
    expect(await sem.run(async () => 'third', 'skipped')).toBe('third');
  });
});

describe('live tail priority', () => {
  test('lag is tip minus live ledger; background work pauses above 100 and resumes below 50', () => {
    recordLive(1000, 1000);
    expect(liveLag()).toMatchObject({ tip: 1000, ledger: 1000, lagLedgers: 0 });
    expect(liveIsLagging()).toBe(false);
    recordLive(1200, 1050); // 150 behind
    expect(liveIsLagging()).toBe(true);
    recordLive(1200, 1130); // 70 behind: still paused (hysteresis)
    expect(liveIsLagging()).toBe(true);
    recordLive(1200, 1160); // 40 behind: resume
    expect(liveIsLagging()).toBe(false);
    recordLive(1200, 1130); // 70 behind again: below the pause threshold, stays running
    expect(liveIsLagging()).toBe(false);
  });
});

describe('http:// RPC URLs', () => {
  test('allowHttp is set only for http:// URLs', async () => {
    const { httpOption } = await import('../src/lib/stellar/rpc.ts');
    expect(httpOption('http://127.0.0.1:8000/rpc')).toEqual({ allowHttp: true });
    expect(httpOption('https://soroban-testnet.stellar.org')).toEqual({ allowHttp: false });
  });

  test('an http:// TESTNET_RPC_URL no longer crashes the backend at import', () => {
    // relay.ts and registry.ts build SDK servers at import; a fresh process sees the env before config loads.
    const proc = Bun.spawnSync(
      ['bun', '-e', "await import('./src/services/relay.ts'); await import('./src/lib/stellar/registry.ts'); console.log('ok')"],
      {
        cwd: join(import.meta.dir, '..'),
        env: { ...process.env, TESTNET_RPC_URL: 'http://127.0.0.1:9', DATABASE_URL: 'postgresql://unused:unused@127.0.0.1:1/unused', NODE_ENV: 'test' },
      }
    );
    expect(proc.stderr.toString()).not.toContain('insecure');
    expect(proc.exitCode).toBe(0);
    expect(proc.stdout.toString()).toContain('ok');
  });
});
