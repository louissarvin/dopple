import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { PATHS } from './config.ts';
import { log } from './log.ts';

const BIN = join(PATHS.grind, 'target/release/grind');

/** Redacted stdout record: secrets stay in the 0600 output file. */
const Record = z.object({
  mode: z.string(),
  label: z.string(),
  target: z.string().optional(),
  keys: z.array(z.object({ public: z.string(), muxed: z.string().optional(), memo_id: z.string().optional() })).min(1),
  stats: z.object({ tries: z.number(), seconds: z.number(), keys_per_second: z.number() }),
  out: z.string(),
});
export type GrindRecord = z.infer<typeof Record>;

async function exec(cmd: string[], cwd: string): Promise<string> {
  const p = Bun.spawn(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  if (code !== 0) throw new Error(`${cmd.join(' ')} exited ${code}: ${err.trim().slice(-400)}`);
  return out;
}

export async function ensureGrinder(): Promise<void> {
  if (existsSync(BIN)) return;
  log('grind.build');
  await exec(['cargo', 'build', '--release'], PATHS.grind);
}

export async function grind(mode: 'suffix' | 'birthday' | 'muxed', target: string | undefined, outDir: string): Promise<GrindRecord> {
  const args = [BIN, mode, ...(target ? [target] : []), '--out', join(outDir, `${mode}.json`)];
  const rec = Record.parse(JSON.parse((await exec(args, PATHS.grind)).trim()));
  log('grind', { mode, target, keys: rec.keys, stats: rec.stats, label: rec.label });
  return rec;
}

export async function cliVersion(): Promise<string> {
  const out = await exec(['stellar', '--version'], PATHS.contracts);
  return out.split('\n')[0]?.replace(/^stellar\s+/, '').split(' ')[0] ?? 'unknown';
}

/** Builds the v1 policy (no `muxed` feature) into its own target dir, per contracts/README.md. */
export async function buildPolicyV1(): Promise<void> {
  const p = Bun.spawn(['stellar', 'contract', 'build', '--package', 'doppel-policy', '--no-default-features'], {
    cwd: PATHS.contracts,
    env: { ...process.env, CARGO_TARGET_DIR: 'target/v1' },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [err, code] = await Promise.all([new Response(p.stderr).text(), p.exited]);
  if (code !== 0) throw new Error(`v1 build exited ${code}: ${err.trim().slice(-400)}`);
}

export async function buildDefault(): Promise<void> {
  await exec(['stellar', 'contract', 'build'], PATHS.contracts);
}
