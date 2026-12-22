/**
 * Registry corrections (doppel/07 H3). Runs outside the server and signs with the registry ADMIN key,
 * never ATTESTOR_SECRET. The key comes from ADMIN_SECRET or the stellar CLI identity ADMIN_IDENTITY
 * (default doppel-admin); it is never stored in source or logged.
 *
 *   bun scripts/registry-admin.ts revoke "<reason>" G... [G...]   delist on chain, suppress in the DB
 *   bun scripts/registry-admin.ts exclude "<reason>" G... [G...]  never report (no chain call)
 *   bun scripts/registry-admin.ts unsuppress G... [G...]          undo a mistaken revoke/exclude: back under the normal gate
 *   bun scripts/registry-admin.ts status                         admin, attestor, pause, delay, pending rotation
 *   bun scripts/registry-admin.ts pause | unpause                emergency switch (a leaked attestor key)
 *   bun scripts/registry-admin.ts propose-attestor G...          rotation, applicable after the registry delay
 *   bun scripts/registry-admin.ts apply-attestor | cancel-attestor
 */
import '../dotenv.ts';
import { execFileSync } from 'node:child_process';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { parseAddress } from '@doppel/check';
import { MAX_BATCH, adminCall, onChainAdmin, registryStatus, revokeBatch, type AdminMethod } from '../src/lib/stellar/registry.ts';
import { prismaQuery } from '../src/lib/prisma.ts';
import { REGISTRY_CONTRACT_ID } from '../src/config/main-config.ts';

function adminKeypair(): Keypair {
  const fromEnv = process.env.ADMIN_SECRET?.trim();
  const secret =
    fromEnv ||
    execFileSync('stellar', ['keys', 'show', process.env.ADMIN_IDENTITY || 'doppel-admin'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .split('\n')
      .map((l) => l.trim())
      .find((l) => StrKey.isValidEd25519SecretSeed(l));
  if (!secret || !StrKey.isValidEd25519SecretSeed(secret)) throw new Error('No admin secret in ADMIN_SECRET or the CLI identity');
  return Keypair.fromSecret(secret);
}

/** Admin key, checked against the on-chain admin before anything is signed. */
async function verifiedAdmin(): Promise<Keypair> {
  const admin = adminKeypair();
  const onChain = await onChainAdmin();
  if (onChain !== admin.publicKey()) throw new Error(`key ${admin.publicKey()} is not the registry admin ${onChain}`);
  return admin;
}

const ADMIN_COMMANDS: Record<string, AdminMethod> = {
  pause: 'pause',
  unpause: 'unpause',
  'propose-attestor': 'propose_attestor',
  'apply-attestor': 'apply_attestor',
  'cancel-attestor': 'cancel_attestor',
};

async function main(): Promise<void> {
  const [cmd, reason, ...addrs] = process.argv.slice(2);
  if (cmd === 'status') {
    process.stdout.write(`${JSON.stringify(await registryStatus(), null, 2)}\n`);
    return;
  }
  if (cmd && ADMIN_COMMANDS[cmd]) {
    const method = ADMIN_COMMANDS[cmd]!;
    let args: Record<string, unknown> = {};
    if (method === 'propose_attestor') {
      const p = parseAddress(reason);
      if (!p || p.kind !== 'G') throw new Error('propose-attestor needs the new attestor G address');
      args = { attestor: p.address };
    }
    const tx = await adminCall(method, args, await verifiedAdmin());
    process.stdout.write(`${method} ${tx} on ${REGISTRY_CONTRACT_ID}\n`);
    return;
  }
  if (cmd === 'unsuppress') {
    const targets = [reason, ...addrs].filter((a): a is string => Boolean(a));
    for (const a of targets) {
      const p = parseAddress(a);
      if (!p || p.address !== p.base) throw new Error(`not a G or C address: ${a}`);
    }
    const { count } = await prismaQuery.poisoner.updateMany({
      where: { address: { in: targets } },
      data: { suppressedAt: null, suppressedReason: null },
    });
    // Only hand-made entries; directory-derived exclusions are re-seeded from Stellar Expert anyway.
    const removed = await prismaQuery.reportExclusion.deleteMany({ where: { address: { in: targets }, source: 'manual' } });
    process.stdout.write(`unsuppressed ${count} poisoner rows, removed ${removed.count} manual exclusions; the attestor re-checks them\n`);
    await prismaQuery.$disconnect();
    return;
  }
  if ((cmd !== 'revoke' && cmd !== 'exclude') || !reason || addrs.length === 0) {
    throw new Error(
      'usage: registry-admin.ts revoke|exclude "<reason>" <address>... | unsuppress <address>... | status | pause | unpause | propose-attestor <G> | apply-attestor | cancel-attestor'
    );
  }
  for (const a of addrs) {
    const p = parseAddress(a);
    if (!p || p.address !== p.base) throw new Error(`not a G or C address: ${a}`);
  }

  if (cmd === 'revoke') {
    const admin = await verifiedAdmin();
    for (let i = 0; i < addrs.length; i += MAX_BATCH) {
      const chunk = addrs.slice(i, i + MAX_BATCH);
      const { txHash, removed } = await revokeBatch(chunk, admin);
      process.stdout.write(`revoke_batch ${txHash}: removed ${removed} of ${chunk.length} on ${REGISTRY_CONTRACT_ID}\n`);
    }
    // Suppressed rows are excluded from the attestor, /v1/check and the feed, so a revoke stays revoked.
    const { count } = await prismaQuery.poisoner.updateMany({
      where: { address: { in: addrs } },
      data: { suppressedAt: new Date(), suppressedReason: reason, expiresLedger: null },
    });
    process.stdout.write(`suppressed ${count} poisoner rows\n`);
  }
  await prismaQuery.reportExclusion.createMany({
    data: addrs.map((address) => ({ address, reason, source: 'manual' })),
    skipDuplicates: true,
  });
  process.stdout.write(`never-report list: ${addrs.length} addresses recorded (${cmd})\n`);
  await prismaQuery.$disconnect();
}

await main();
