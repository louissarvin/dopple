// `bun run demo:local`: starts a CPU-capped stellar/quickstart node, runs the demo and verify
// against it, then always stops the node (also on failure or Ctrl-C). `--keep` leaves it running.
import { Keypair } from '@stellar/stellar-sdk';
import { log } from './log.ts';

const NAME = 'doppel-quickstart';
const BASE = 'http://localhost:8000';
// Quickstart can use several cores; the cap keeps it from starving other containers in the VM.
const CPUS = process.env.DOPPEL_LOCAL_CPUS ?? '2';
const keep = process.argv.includes('--keep');

async function run(cmd: string[], env: Record<string, string> = {}): Promise<number> {
  const p = Bun.spawn(cmd, { stdout: 'inherit', stderr: 'inherit', env: { ...process.env, ...env } });
  return p.exited;
}

async function quiet(cmd: string[]): Promise<{ code: number; out: string }> {
  const p = Bun.spawn(cmd, { stdout: 'pipe', stderr: 'pipe' });
  const [out, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
  return { code, out: out.trim() };
}

async function running(): Promise<boolean> {
  const r = await quiet(['docker', 'ps', '--filter', `name=^${NAME}$`, '--format', '{{.Names}}']);
  return r.code === 0 && r.out === NAME;
}

let stopped = false;
async function stop(): Promise<void> {
  if (keep || stopped) return;
  stopped = true;
  const r = await quiet(['docker', 'stop', NAME]);
  log('local.stopped', { name: NAME, ok: r.code === 0 });
}

/** Capped at 2 CPUs, RPC answers after about 160 s and friendbot after about 190 s. */
async function ready(timeoutMs = 600_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  const probe = Keypair.random().publicKey();
  while (Date.now() < until) {
    try {
      const h = await fetch(`${BASE}/rpc`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getHealth' }),
        signal: AbortSignal.timeout(10_000),
      });
      const body = (await h.json()) as { result?: { status?: string } };
      // Friendbot comes up after RPC; a 400 (already funded) also means it is serving.
      const fb = body.result?.status === 'healthy' ? await fetch(`${BASE}/friendbot?addr=${probe}`, { signal: AbortSignal.timeout(15_000) }) : undefined;
      if (fb && (fb.ok || fb.status === 400)) return;
    } catch {
      /* not listening yet, or a probe timed out */
    }
    await Bun.sleep(5000);
  }
  throw new Error(`quickstart not ready after ${timeoutMs / 1000}s`);
}

async function main(): Promise<number> {
  if (await running()) {
    log('local.reuse', { name: NAME, note: keep ? 'kept running' : 'will be stopped at the end' });
  } else {
    const start = await quiet([
      'docker', 'run', '-d', '--rm', `--cpus=${CPUS}`, '-p', '127.0.0.1:8000:8000', '--name', NAME,
      'stellar/quickstart', '--local', '--enable', 'core,horizon,rpc',
    ]);
    if (start.code !== 0) throw new Error(`docker run failed: ${start.out}`);
    log('local.started', { name: NAME, cpus: CPUS });
  }
  await ready();
  const env = { DOPPEL_NETWORK: 'local' };
  const demo = await run(['bun', 'src/demo.ts'], env);
  if (demo !== 0) return demo;
  return run(['bun', 'src/verify.ts'], env);
}

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    void stop().finally(() => process.exit(130));
  });
}

let code = 1;
try {
  code = await main();
} catch (e) {
  log('local.failed', { error: e instanceof Error ? e.message : String(e) });
} finally {
  await stop();
}
process.exit(code);
