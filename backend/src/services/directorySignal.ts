import { StrKey } from '@stellar/stellar-sdk';
import { FLAG_TAGS } from '@doppel/check';
import {
  DIRECTORY_CHECK_CACHE_MS,
  DIRECTORY_CHECK_ENABLED,
  DIRECTORY_CHECK_TIMEOUT_MS,
} from '../config/main-config.ts';
import { logger } from '../lib/logger.ts';
import { prismaQuery } from '../lib/prisma.ts';
import { fetchDirectoryEntry, type DirectoryInfo } from '../lib/stellar/directory.ts';
import { fetchCreatorOnce } from '../lib/stellar/horizon.ts';
import { LruCache, TrySemaphore } from '../utils/lru.ts';

export const MALICIOUS_TAG = 'malicious';

export interface DirectorySignal {
  /** The destination's entry (cache or live read); null when it could not be read. */
  destination: DirectoryInfo | null;
  /** Account that created the destination; null when unknown or none. */
  creator: string | null;
  /** The creator's entry when it carries the `malicious` tag. */
  creatorFlagged: { address: string; name: string | null } | null;
}

export const UNCHECKED_DIRECTORY: DirectorySignal = { destination: null, creator: null, creatorFlagged: null };

export interface DirectorySignalOptions {
  enabled: boolean;
  cacheMs: number;
  maxInFlight: number;
  /** Directory entry for a G address; throws when the directory cannot be read. */
  fetchEntry: (addr: string) => Promise<DirectoryInfo>;
  /** Account that created `addr`, null when none is known; throws when it cannot be looked up. */
  findCreator: (addr: string) => Promise<string | null>;
}

const flagged = (d: DirectoryInfo | null): boolean => Boolean(d?.found && d.tags.some((t) => FLAG_TAGS.includes(t)));

/**
 * Directory signals for /v1/check that never throw: a live read when the DB cache has no entry for the
 * destination (a fresh node has none), and the creator's `malicious` tag. Anything unreadable is just missing.
 */
export function createDirectorySignal(opts: DirectorySignalOptions) {
  const entries = new LruCache<string, DirectoryInfo>(10_000, opts.cacheMs);
  const creators = new LruCache<string, string | null>(10_000, opts.cacheMs);
  const outbound = new TrySemaphore(opts.maxInFlight);

  const entry = async (addr: string): Promise<DirectoryInfo | null> => {
    const hit = entries.get(addr);
    if (hit) return hit;
    return outbound.run(async () => {
      try {
        const info = await opts.fetchEntry(addr);
        if (opts.cacheMs > 0) entries.set(addr, info);
        return info;
      } catch (err) {
        logger.warn({ err: (err as Error).message }, 'directory lookup failed, continuing without it');
        return null;
      }
    }, null);
  };

  const creatorOf = async (addr: string): Promise<string | null> => {
    const hit = creators.get(addr);
    if (hit !== undefined) return hit;
    try {
      const found = await opts.findCreator(addr);
      // Horizon data goes into a URL next, so only a valid account id is used.
      const creator = found && StrKey.isValidEd25519PublicKey(found) ? found : null;
      if (opts.cacheMs > 0) creators.set(addr, creator);
      return creator;
    } catch (err) {
      logger.warn({ err: (err as Error).message }, 'creator lookup failed, continuing without it');
      return null;
    }
  };

  return async (destination: string, cached: DirectoryInfo | null): Promise<DirectorySignal> => {
    if (!opts.enabled || destination[0] !== 'G') return { ...UNCHECKED_DIRECTORY, destination: cached };
    const [dest, creator] = await Promise.all([cached ?? entry(destination), creatorOf(destination)]);
    // A flagged destination already blocks through DIRECTORY_FLAG; the creator adds nothing.
    if (flagged(dest) || !creator) return { destination: dest, creator, creatorFlagged: null };
    const c = await entry(creator);
    const malicious = Boolean(c?.found && c.tags.includes(MALICIOUS_TAG));
    return { destination: dest, creator, creatorFlagged: malicious ? { address: creator, name: c!.name } : null };
  };
}

/** Latest create_account we indexed (the live lifecycle), else the first creation Horizon knows. */
async function findCreator(addr: string): Promise<string | null> {
  const origin = await prismaQuery.accountOrigin.findFirst({
    where: { account: addr },
    orderBy: { ts: 'desc' },
    select: { funder: true },
  });
  return origin?.funder ?? fetchCreatorOnce(addr, DIRECTORY_CHECK_TIMEOUT_MS);
}

export const directorySignal = createDirectorySignal({
  enabled: DIRECTORY_CHECK_ENABLED,
  cacheMs: DIRECTORY_CHECK_CACHE_MS,
  maxInFlight: 8,
  fetchEntry: (addr) => fetchDirectoryEntry(addr, DIRECTORY_CHECK_TIMEOUT_MS),
  findCreator,
});
