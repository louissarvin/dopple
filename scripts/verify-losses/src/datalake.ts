import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { zstdDecompressSync } from 'node:zlib';
import { z } from 'zod';

/** AWS Open Data copy of the SDF Galexie pubnet data lake (anonymous HTTPS). */
export const PUBNET_BASE = 'https://aws-public-blockchain.s3.us-east-2.amazonaws.com/v1.1/stellar/ledgers/pubnet';

/** `<ledgers-path>/.config.json`, per the Galexie data-lake-format page. */
export const LakeConfig = z.object({
  networkPassphrase: z.string().min(1),
  version: z.string(),
  compression: z.literal('zstd'),
  ledgersPerBatch: z.number().int().positive(),
  batchesPerPartition: z.number().int().positive(),
});
export type LakeConfigT = z.infer<typeof LakeConfig>;

const MAX_LEDGER = 0xffffffff;

/** 8 uppercase hex digits of 0xFFFFFFFF minus the first ledger of the range. */
export function hexPrefix(start: number): string {
  if (!Number.isInteger(start) || start < 0 || start > MAX_LEDGER) throw new RangeError(`bad ledger ${start}`);
  return (MAX_LEDGER - start).toString(16).toUpperCase().padStart(8, '0');
}

/** Object key (relative to the ledgers path) holding `ledger`. */
export function objectKey(ledger: number, cfg: LakeConfigT): string {
  if (!Number.isInteger(ledger) || ledger < 2 || ledger > MAX_LEDGER) throw new RangeError(`bad ledger ${ledger}`);
  const lpb = cfg.ledgersPerBatch;
  const bStart = Math.floor(ledger / lpb) * lpb;
  const bEnd = bStart + lpb - 1;
  const file = `${hexPrefix(bStart)}--${lpb === 1 ? bStart : `${bStart}-${bEnd}`}.xdr.zst`;
  if (cfg.batchesPerPartition === 1) return file;
  const span = lpb * cfg.batchesPerPartition;
  const pStart = Math.floor(ledger / span) * span;
  return `${hexPrefix(pStart)}--${pStart}-${pStart + span - 1}/${file}`;
}

export function sha256Hex(b: Uint8Array): string {
  return createHash('sha256').update(b).digest('hex');
}

export function decompress(buf: Uint8Array): Uint8Array {
  return zstdDecompressSync(buf);
}

async function get(url: string): Promise<{ bytes: Uint8Array; headers: Headers }> {
  let last: unknown;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      if (res.status === 404 || res.status === 403) throw Object.assign(new Error(`${res.status} for ${url}`), { fatal: true });
      if (!res.ok) throw new Error(`${res.status} for ${url}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      const len = res.headers.get('content-length');
      if (len !== null && Number(len) !== bytes.length) throw new Error(`short read for ${url}: ${bytes.length}/${len}`);
      return { bytes, headers: res.headers };
    } catch (err) {
      if ((err as { fatal?: boolean }).fatal) throw err;
      last = err;
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}

function writeAtomic(file: string, bytes: Uint8Array): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, bytes);
  renameSync(tmp, file);
}

export interface LakeObject {
  url: string;
  key: string;
  bytes: Uint8Array;
  sha256: string;
  fromCache: boolean;
  coreVersion: string | null;
}

export class DataLake {
  constructor(
    readonly base: string,
    readonly cacheDir: string,
    readonly offline = false,
  ) {}

  /** Fetches .config.json (falls back to the cached copy only in offline mode). */
  async config(): Promise<{ cfg: LakeConfigT; raw: string; fromCache: boolean }> {
    const file = path.join(this.cacheDir, '.config.json');
    if (this.offline) {
      const raw = readFileSync(file, 'utf8');
      return { cfg: LakeConfig.parse(JSON.parse(raw)), raw, fromCache: true };
    }
    const { bytes } = await get(`${this.base}/.config.json`);
    const raw = new TextDecoder().decode(bytes);
    const cfg = LakeConfig.parse(JSON.parse(raw));
    writeAtomic(file, bytes);
    return { cfg, raw, fromCache: false };
  }

  /** Compressed object for `ledger`, from the cache or one anonymous GET. */
  async ledgerObject(ledger: number, cfg: LakeConfigT): Promise<LakeObject> {
    const key = objectKey(ledger, cfg);
    const url = `${this.base}/${key}`;
    // Key is built from integers and hex only, so it cannot escape the cache dir.
    const file = path.join(this.cacheDir, key);
    if (existsSync(file)) {
      const bytes = new Uint8Array(readFileSync(file));
      return { url, key, bytes, sha256: sha256Hex(bytes), fromCache: true, coreVersion: null };
    }
    if (this.offline) throw new Error(`offline and not cached: ${key}`);
    const { bytes, headers } = await get(url);
    writeAtomic(file, bytes);
    return { url, key, bytes, sha256: sha256Hex(bytes), fromCache: false, coreVersion: headers.get('x-amz-meta-core-version') };
  }
}
