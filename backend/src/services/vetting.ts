import { Keypair, xdr } from '@stellar/stellar-sdk';
import { FLAG_TAGS } from '@doppel/check';
import { prismaQuery } from '../lib/prisma.ts';
import { logger } from '../lib/logger.ts';
import { lookupRpc } from '../lib/stellar/rpc.ts';
import { getDirectory, type DirectoryInfo } from '../lib/stellar/directory.ts';

export interface AccountFacts {
  exists: boolean;
  homeDomain: string | null;
  flags: number;
}

/** A Stellar Expert entry with only non-hostile tags is a known service (exchange, anchor, wallet, issuer). */
export const isKnownService = (d: Pick<DirectoryInfo, 'found' | 'tags'>): boolean =>
  d.found && !d.tags.some((t) => FLAG_TAGS.includes(t));

/**
 * Why an address must not be published, or null. Lookalikes are freshly made, untagged, have no home domain
 * and never set auth flags. An issuer (auth flags) or anything with a home domain is held for manual review.
 */
export function holdFor(dir: Pick<DirectoryInfo, 'found' | 'tags'>, facts: AccountFacts): string | null {
  if (isKnownService(dir)) return 'directory_listed';
  if (facts.homeDomain) return 'home_domain';
  if (facts.flags !== 0) return 'issuer_flags';
  return null;
}

/** Account facts from a mainnet account `LedgerEntryData` XDR; null input means the account does not exist. */
export function accountFactsFromEntry(entryXdr: string | null): AccountFacts {
  if (!entryXdr) return { exists: false, homeDomain: null, flags: 0 };
  const acc = (xdr.LedgerEntryData.fromXDR(entryXdr, 'base64') as unknown as {
    account: { flags: number; homeDomain: { toString(): string } | string };
  }).account;
  const home = String(acc.homeDomain ?? '').trim();
  return { exists: true, homeDomain: home || null, flags: Number(acc.flags) };
}

/** Home domain and flags of a mainnet G account; merged accounts (typical for lookalikes) have none. Null on RPC error. */
export async function mainnetAccountFacts(address: string): Promise<AccountFacts | null> {
  if (address[0] !== 'G') return { exists: false, homeDomain: null, flags: 0 };
  const key = xdr.LedgerKey.account(
    new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(address).xdrAccountId() })
  ).toXDR('base64');
  try {
    const res = await lookupRpc.getLedgerEntries([key]);
    return accountFactsFromEntry(res.entries?.[0]?.xdr ?? null);
  } catch (err) {
    logger.warn({ address, err: (err as Error).message }, 'account facts lookup failed');
    return null;
  }
}

/**
 * Services identified by hand. Untagged in Stellar Expert, so the directory seed alone would miss them.
 * GC2XJKN5 created GBC7NM but behaves like an exchange hot wallet (about 624k XLM, payment-only traffic),
 * so it must be neither a campaign funder nor ever reported (census correction, 2026-12-23).
 */
export const MANUAL_EXCLUSIONS: readonly { address: string; reason: string }[] = [
  {
    address: 'GC2XJKN5VZEMM35F5LRSUP5CWVDZJVM37YKR7UYYXGN3TGKZXMP5FZIB',
    reason: 'exchange-like hot wallet that created GBC7NM; not a funder (census correction)',
  },
];

/** Seed the never-report list: the manual services above, then every cached directory entry with non-hostile tags. */
export async function seedExclusions(): Promise<number> {
  await prismaQuery.reportExclusion.createMany({
    data: MANUAL_EXCLUSIONS.map((e) => ({ ...e, source: 'manual' })),
    skipDuplicates: true,
  });
  return prismaQuery.$executeRaw`
    INSERT INTO "ReportExclusion" ("address", "reason", "source")
    SELECT d."address", 'directory: ' || COALESCE(d."name", array_to_string(d."tags", ',')), 'stellar.expert'
    FROM "DirectoryEntry" d
    WHERE d."found" AND NOT (d."tags" && ${[...FLAG_TAGS]}::text[])
    ON CONFLICT ("address") DO NOTHING`;
}

async function pool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]!);
  }));
}

/**
 * Vet attributed poisoners before they can be reported. Fails closed: if the directory or the account read
 * is unavailable the row stays unvetted (and so unreportable) until a later run succeeds.
 */
export async function vetPending(batch = 60, concurrency = 4): Promise<{ vetted: number; held: number }> {
  const pending = await prismaQuery.poisoner.findMany({
    where: { attributedAt: { not: null }, vettedAt: null, suppressedAt: null },
    orderBy: { lastSeen: 'desc' },
    take: batch,
    select: { address: true },
  });
  let vetted = 0;
  let held = 0;
  await pool(pending, concurrency, async ({ address }) => {
    const dir = await getDirectory(address);
    if (!dir) return;
    const facts = await mainnetAccountFacts(address);
    if (!facts) return;
    const hold = holdFor(dir, facts);
    if (hold === 'directory_listed') {
      await prismaQuery.reportExclusion.createMany({
        data: [{ address, reason: `directory: ${dir.name ?? dir.tags.join(',')}`, source: 'stellar.expert' }],
        skipDuplicates: true,
      });
    }
    await prismaQuery.poisoner.update({ where: { address }, data: { vettedAt: new Date(), holdReason: hold } });
    vetted++;
    if (hold) held++;
  });
  return { vetted, held };
}
