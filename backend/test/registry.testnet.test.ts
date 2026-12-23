import { config } from 'dotenv';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { Keypair } from '@stellar/stellar-sdk';

// Opt-in live test that spends testnet XLM: RUN_TESTNET_TESTS=1 bun test test/registry.testnet.test.ts
// ATTESTOR_SECRET comes from the environment or the gitignored repo-root .env.
const LIVE = process.env.RUN_TESTNET_TESTS === '1';
if (LIVE) config({ path: join(import.meta.dir, '..', '..', '.env'), quiet: true });
process.env.DATABASE_URL = 'postgresql://unused:unused@127.0.0.1:1/unused';

describe.skipIf(!LIVE)('registry on testnet (live)', () => {
  test(
    'report a fresh random address, then is_listed and threat read it back',
    async () => {
      const reg = await import('../src/lib/stellar/registry.ts');
      const target = Keypair.random().publicKey();
      expect(await reg.isListed(target)).toBe(false);

      const lifetime = 17_280; // one day keeps the rent for this throwaway entry small
      const res = await reg.report([target], lifetime, 1);
      process.stdout.write(`testnet report tx: ${res.txHash} (ledger ${res.ledger}) for ${target}\n`);
      expect(res.txHash).toMatch(/^[0-9a-f]{64}$/);
      expect(res.expires.get(target)).toBe(res.ledger + lifetime);

      expect(await reg.isListed(target)).toBe(true);
      const t = await reg.threat(target);
      expect(t).toMatchObject({ expires: res.ledger + lifetime, first_seen: res.ledger, variant: 1 });
    },
    120_000
  );
});
