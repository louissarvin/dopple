/**
 * Minimal SEP-23 strkey codec for the address kinds a payment can target.
 * Kept dependency-free so the matcher runs in browsers, agents and the backend alike.
 */

export type AddressKind = 'G' | 'M' | 'C' | 'W';

export interface ParsedAddress {
  kind: AddressKind;
  /** Canonical strkey as given. */
  address: string;
  /** Base account (G) or contract (C); equals `address` for unmuxed kinds. */
  base: string;
  /** Muxed id as a decimal string, or null for G and C. */
  muxedId: string | null;
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const LOOKUP: Record<string, number> = Object.fromEntries([...ALPHABET].map((c, i) => [c, i]));

const VERSION: Record<AddressKind, number> = { G: 6 << 3, M: 12 << 3, C: 2 << 3, W: 22 << 3 };
const BASE_OF: Record<AddressKind, AddressKind> = { G: 'G', M: 'G', C: 'C', W: 'C' };
const PAYLOAD_LEN: Record<AddressKind, number> = { G: 32, M: 40, C: 32, W: 40 };
const STR_LEN: Record<AddressKind, number> = { G: 56, M: 69, C: 56, W: 69 };

function crc16xmodem(bytes: Uint8Array): number {
  let crc = 0;
  for (const b of bytes) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

function base32Encode(bytes: Uint8Array): string {
  let out = '';
  let buf = 0;
  let bits = 0;
  for (const b of bytes) {
    buf = (buf << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(buf >>> (bits - 5)) & 31];
      bits -= 5;
    }
    buf &= (1 << bits) - 1;
  }
  if (bits > 0) out += ALPHABET[(buf << (5 - bits)) & 31];
  return out;
}

function base32Decode(s: string): Uint8Array | null {
  const out: number[] = [];
  let buf = 0;
  let bits = 0;
  for (const c of s) {
    const v = LOOKUP[c];
    if (v === undefined) return null;
    buf = (buf << 5) | v;
    bits += 5;
    if (bits >= 8) {
      out.push((buf >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
    buf &= (1 << bits) - 1;
  }
  return Uint8Array.from(out);
}

function encode(kind: AddressKind, payload: Uint8Array): string {
  const body = new Uint8Array(1 + payload.length);
  body[0] = VERSION[kind];
  body.set(payload, 1);
  const crc = crc16xmodem(body);
  const full = new Uint8Array(body.length + 2);
  full.set(body);
  full[body.length] = crc & 0xff;
  full[body.length + 1] = crc >> 8;
  return base32Encode(full);
}

function isKind(c: string | undefined): c is AddressKind {
  return c === 'G' || c === 'M' || c === 'C' || c === 'W';
}

/** Parse and fully validate (length, alphabet, version, checksum, canonical padding). */
export function parseAddress(input: unknown): ParsedAddress | null {
  if (typeof input !== 'string') return null;
  const kind = input[0];
  if (!isKind(kind) || input.length !== STR_LEN[kind]) return null;
  const raw = base32Decode(input);
  if (!raw || raw.length !== 1 + PAYLOAD_LEN[kind] + 2 || raw[0] !== VERSION[kind]) return null;
  const body = raw.subarray(0, raw.length - 2);
  const crc = crc16xmodem(body);
  if (raw[raw.length - 2] !== (crc & 0xff) || raw[raw.length - 1] !== crc >> 8) return null;
  // Re-encoding rejects non-zero padding bits, so every address has exactly one spelling.
  if (base32Encode(raw) !== input) return null;

  if (kind === 'G' || kind === 'C') return { kind, address: input, base: input, muxedId: null };
  const key = body.subarray(1, 33);
  let id = 0n;
  for (const b of body.subarray(33, 41)) id = (id << 8n) | BigInt(b);
  return { kind, address: input, base: encode(BASE_OF[kind], key), muxedId: id.toString() };
}

export function isValidAddress(input: unknown): input is string {
  return parseAddress(input) !== null;
}

const U64_MAX = (1n << 64n) - 1n;

/** Build the M (from G) or W (from C) strkey for a base address and a u64 id. */
export function muxAddress(base: string, id: string | bigint): string {
  const parsed = parseAddress(base);
  if (!parsed || (parsed.kind !== 'G' && parsed.kind !== 'C')) throw new TypeError('base must be a G or C address');
  const n = typeof id === 'bigint' ? id : /^\d{1,20}$/.test(id) ? BigInt(id) : -1n;
  if (n < 0n || n > U64_MAX) throw new RangeError('muxed id must be a u64');
  const key = base32Decode(base)!.subarray(1, 33);
  const payload = new Uint8Array(40);
  payload.set(key);
  let v = n;
  for (let i = 39; i >= 32; i--) {
    payload[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return encode(parsed.kind === 'G' ? 'M' : 'W', payload);
}
