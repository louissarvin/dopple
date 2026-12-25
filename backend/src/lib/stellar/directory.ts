import { DIRECTORY_TTL_HOURS, STELLAR_EXPERT_URL } from '../../config/main-config.ts';
import { prismaQuery } from '../prisma.ts';
import { logger } from '../logger.ts';

export interface DirectoryInfo {
  found: boolean;
  name: string | null;
  domain: string | null;
  tags: string[];
}

const inflight = new Map<string, Promise<DirectoryInfo | null>>();

/** One directory read; the URL carries only the address. Throws on network errors and non-404 failures. */
export async function fetchDirectoryEntry(address: string, timeoutMs = 5000): Promise<DirectoryInfo> {
  const res = await fetch(`${STELLAR_EXPERT_URL}/explorer/directory/${address}`, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { accept: 'application/json' },
  });
  if (res.status === 404) return { found: false, name: null, domain: null, tags: [] };
  if (!res.ok) throw new Error(`Stellar Expert HTTP ${res.status}`);
  const body = (await res.json()) as { name?: unknown; domain?: unknown; tags?: unknown };
  return {
    found: true,
    name: typeof body.name === 'string' ? body.name.slice(0, 200) : null,
    domain: typeof body.domain === 'string' ? body.domain.slice(0, 200) : null,
    tags: Array.isArray(body.tags) ? body.tags.filter((t): t is string => typeof t === 'string').slice(0, 20) : [],
  };
}

/**
 * Cached directory entry only, never a network call or a write: the request path must not let a client
 * trigger outbound lookups or grow the cache table. The vetting worker fills the cache for stored addresses.
 */
export async function getCachedDirectory(address: string): Promise<DirectoryInfo | null> {
  const cached = await prismaQuery.directoryEntry.findUnique({ where: { address } });
  return cached ? { found: cached.found, name: cached.name, domain: cached.domain, tags: cached.tags } : null;
}

/**
 * Stellar Expert directory entry, cached in Postgres for DIRECTORY_TTL_HOURS (404 = untagged, cached too).
 * Returns null when the directory is unreachable, so callers treat it as "unknown" rather than "clean".
 */
export async function getDirectory(address: string): Promise<DirectoryInfo | null> {
  const cached = await prismaQuery.directoryEntry.findUnique({ where: { address } });
  if (cached && Date.now() - cached.fetchedAt.getTime() < DIRECTORY_TTL_HOURS * 3600_000) {
    return { found: cached.found, name: cached.name, domain: cached.domain, tags: cached.tags };
  }
  const pending = inflight.get(address);
  if (pending) return pending;

  const p = (async () => {
    try {
      const info = await fetchDirectoryEntry(address);
      const data = { ...info, fetchedAt: new Date() };
      await prismaQuery.directoryEntry.upsert({ where: { address }, create: { address, ...data }, update: data });
      return info;
    } catch (err) {
      logger.warn({ address, err: (err as Error).message }, 'directory lookup failed');
      return cached ? { found: cached.found, name: cached.name, domain: cached.domain, tags: cached.tags } : null;
    } finally {
      inflight.delete(address);
    }
  })();
  inflight.set(address, p);
  return p;
}
