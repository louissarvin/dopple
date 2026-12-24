#!/usr/bin/env bun
import { main, type Deps } from './cli.ts';

// The Stellar CLI to wrap; overridable for tests and custom installs.
const STELLAR = process.env.STELLAR_DOPPEL_STELLAR_BIN || 'stellar';

const deps: Deps = {
  async stellar(args) {
    const p = Bun.spawn([STELLAR, ...args], { stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' });
    const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { code, stdout, stderr };
  },
  async exec(args) {
    const p = Bun.spawn([STELLAR, ...args], { stdout: 'inherit', stderr: 'inherit', stdin: 'inherit' });
    return p.exited;
  },
  out: (s) => void process.stdout.write(s),
  err: (s) => void process.stderr.write(s),
  env: process.env,
  read: async (path) => (path === '-' ? Bun.stdin.text() : Bun.file(path).text()),
};

process.exit(await main(process.argv.slice(2), deps));
