import { Account, Address, Contract, TransactionBuilder, scValToNative, xdr } from '@stellar/stellar-sdk';
import {
  REGISTRY_CHECK_CACHE_MS,
  REGISTRY_CHECK_ENABLED,
  REGISTRY_CHECK_TIMEOUT_MS,
  REGISTRY_CONTRACT_ID,
  TESTNET_PASSPHRASE,
  TESTNET_RPC_URL,
} from '../config/main-config.ts';
import { logger } from '../lib/logger.ts';
import { StellarRpc } from '../lib/stellar/rpc.ts';
import { LruCache, TrySemaphore } from '../utils/lru.ts';

/** `checked: false` means the registry could not be asked (off, slow, down or busy): callers fall back to local data. */
export type RegistryLookup = { checked: true; listed: boolean } | { checked: false; listed: null };

const UNCHECKED: RegistryLookup = { checked: false, listed: null };

// Request path: one attempt, short timeout, never waits out a provider cooldown.
const checkRpc = new StellarRpc({ urls: [TESTNET_RPC_URL], maxAttempts: 1, timeoutMs: REGISTRY_CHECK_TIMEOUT_MS, waitForCooldown: false });

// The all-zero account the SDK uses for read-only simulation; it never has to exist.
const READ_SOURCE = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

/** `is_listed(addr)` on the canonical registry via simulateTransaction (free, nothing is submitted). */
export async function simulateIsListed(
  addr: string,
  rpc: Pick<StellarRpc, 'call'> = checkRpc,
  contractId: string = REGISTRY_CONTRACT_ID
): Promise<boolean> {
  const tx = new TransactionBuilder(new Account(READ_SOURCE, '0'), { fee: '100', networkPassphrase: TESTNET_PASSPHRASE })
    .addOperation(new Contract(contractId).call('is_listed', Address.fromString(addr).toScVal()))
    .setTimeout(30)
    .build();
  const res = await rpc.call<{ results?: { xdr: string }[]; error?: string }>('simulateTransaction', {
    transaction: tx.toXDR(),
  });
  const ret = res.results?.[0]?.xdr;
  if (res.error || !ret) throw new Error(`is_listed simulation failed: ${res.error ?? 'no result'}`);
  const listed = scValToNative(xdr.ScVal.fromXDR(ret, 'base64')) as unknown;
  if (typeof listed !== 'boolean') throw new Error('is_listed returned a non-boolean');
  return listed;
}

export interface RegistryLookupOptions {
  enabled: boolean;
  cacheMs: number;
  maxInFlight: number;
}

/** Cached, bounded lookup that never throws: any failure or a full outbound budget reads as unchecked. */
export function createRegistryLookup(lookup: (addr: string) => Promise<boolean>, opts: RegistryLookupOptions) {
  const cache = new LruCache<string, boolean>(10_000, opts.cacheMs);
  const outbound = new TrySemaphore(opts.maxInFlight);
  return async (addr: string): Promise<RegistryLookup> => {
    if (!opts.enabled) return UNCHECKED;
    const hit = cache.get(addr);
    if (hit !== undefined) return { checked: true, listed: hit };
    return outbound.run(async () => {
      try {
        const listed = await lookup(addr);
        if (opts.cacheMs > 0) cache.set(addr, listed);
        return { checked: true, listed } as RegistryLookup;
      } catch (err) {
        logger.warn({ err: (err as Error).message }, 'registry is_listed lookup failed, using local data');
        return UNCHECKED;
      }
    }, UNCHECKED);
  };
}

export const registryListed = createRegistryLookup((addr) => simulateIsListed(addr), {
  enabled: REGISTRY_CHECK_ENABLED,
  cacheMs: REGISTRY_CHECK_CACHE_MS,
  maxInFlight: 8,
});
