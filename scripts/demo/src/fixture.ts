// Records the raw RPC getTransaction response of a tx as a test fixture.
// Usage: bun src/fixture.ts <hash> <name>
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { server } from './chain.ts';
import { fail, log } from './log.ts';

const [hash, name] = process.argv.slice(2);
if (!hash || !/^[0-9a-f]{64}$/.test(hash) || !name || !/^[a-z0-9-]+$/.test(name)) fail('fixture.usage', 'usage: bun src/fixture.ts <hash> <name>');
const raw = await server._getTransaction(hash);
if (raw.status === 'NOT_FOUND') fail('fixture.missing', `${hash} not found on RPC`);
const out = join(import.meta.dir, `../test/fixtures/${name}.json`);
writeFileSync(out, `${JSON.stringify({ capturedAt: new Date().toISOString(), rpc: 'getTransaction', ...raw }, null, 2)}\n`);
log('fixture', { hash, out, status: raw.status });
