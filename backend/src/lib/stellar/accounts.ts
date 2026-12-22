import { Keypair, xdr } from '@stellar/stellar-sdk';
import { parseAddress } from '@doppel/check';
import { logger } from '../logger.ts';
import { StellarRpc } from './rpc.ts';
import { LruCache, TrySemaphore } from '../../utils/lru.ts';

/**
 * Request-path RPC for /v1/check: one attempt, 3 s, never waits out a cooldown. Kept apart from the
 * indexer's client so check traffic can never penalize the providers the live tail depends on.
 */
export const checkRpc = new StellarRpc({ maxAttempts: 1, timeoutMs: 3000, waitForCooldown: false });

const existsCache = new LruCache<string, boolean>(10_000, 5 * 60_000);
const outbound = new TrySemaphore(4);

/**
 * Whether a G account exists on mainnet right now. Poisoners collect create_account sends into merged
 * lookalikes, so "does not exist" is a block signal. Undefined for contracts, when RPC is slow or down,
 * or when the outbound budget is in use: the verdict then simply lacks this signal.
 */
export async function accountExists(address: string): Promise<boolean | undefined> {
  const parsed = parseAddress(address);
  if (!parsed || parsed.base[0] !== 'G') return undefined;
  const cached = existsCache.get(parsed.base);
  if (cached !== undefined) return cached;
  const key = xdr.LedgerKey.account(
    new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(parsed.base).xdrAccountId() })
  ).toXDR('base64');
  return outbound.run(async () => {
    try {
      const res = await checkRpc.getLedgerEntries([key]);
      const exists = Boolean(res.entries?.length);
      existsCache.set(parsed.base, exists);
      return exists;
    } catch (err) {
      logger.debug({ err: (err as Error).message }, 'account existence lookup failed');
      return undefined;
    }
  }, undefined);
}
