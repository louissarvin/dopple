// Runs every workspace suite even when one fails, then exits non-zero if any did.
const SUITES = [
  '@doppel/check',
  '@doppel/swk',
  '@doppel/agent',
  '@doppel/mcp',
  'stellar-doppel',
  '@doppel/backend',
  '@doppel/demo',
  '@doppel/verify-losses',
];

const failed: string[] = [];
for (const name of SUITES) {
  process.stdout.write(`\n== ${name}\n`);
  const proc = Bun.spawn(['bun', 'run', '--filter', name, 'test'], { stdout: 'inherit', stderr: 'inherit' });
  if ((await proc.exited) !== 0) failed.push(name);
}

process.stdout.write(`\n${SUITES.length - failed.length}/${SUITES.length} suites passed${failed.length ? `; failed: ${failed.join(', ')}` : ''}\n`);
process.exit(failed.length ? 1 : 0);
