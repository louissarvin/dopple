import { compareAddresses, type LookalikeMatch } from './match.ts';
import { parseAddress } from './strkey.ts';

/** A mainnet asset whose code is worth copying, with the issuer its own SEP-1 stellar.toml publishes. */
export interface KnownAsset {
  code: string;
  issuer: string;
  /** The stellar.toml that lists this code and issuer under [[CURRENCIES]]. */
  source: string;
  readOn: string;
}

/**
 * Mainnet issuers read from each organization's own stellar.toml. Only codes seen counterfeited on mainnet
 * (Doppel's indexed payments, 2026-12-16 to 2026-12-25) or issued alongside them are listed.
 */
export const KNOWN_ASSETS: readonly KnownAsset[] = [
  { code: 'USDC', issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN', source: 'https://www.circle.com/.well-known/stellar.toml', readOn: '2026-12-25' },
  { code: 'EURC', issuer: 'GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2', source: 'https://www.circle.com/.well-known/stellar.toml', readOn: '2026-12-25' },
  { code: 'AQUA', issuer: 'GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA', source: 'https://aqua.network/.well-known/stellar.toml', readOn: '2026-12-25' },
  { code: 'yUSDC', issuer: 'GDGTVWSM4MGS4T7Z6W4RPWOCHE2I6RDFCIFZGS3DOA63LWQTRNZNTTFF', source: 'https://ultracapital.xyz/.well-known/stellar.toml', readOn: '2026-12-25' },
  { code: 'yXLM', issuer: 'GARDNV3Q7YGT4AKSDF25LT32YSCCW4EV22Y2TV3I2PU2MMXJTEDL5T55', source: 'https://ultracapital.xyz/.well-known/stellar.toml', readOn: '2026-12-25' },
];

export type ParsedAsset = { native: true } | { native: false; code: string; issuer: string };

const CODE = /^[A-Za-z0-9]{1,12}$/;

/** SEP-11 `native` or `CODE:ISSUER` (issuer a G account); null when malformed. */
export function parseAsset(asset: string): ParsedAsset | null {
  if (asset === 'native') return { native: true };
  const parts = asset.split(':');
  if (parts.length !== 2) return null;
  const [code, issuer] = parts as [string, string];
  if (!CODE.test(code)) return null;
  const p = parseAddress(issuer);
  if (!p || p.kind !== 'G') return null;
  return { native: false, code, issuer };
}

export interface Counterfeit {
  /** The real asset whose code this one copies. */
  imitates: KnownAsset;
  /** Set when the counterfeit's issuer also looks like the real issuer (first or last characters). */
  issuerLookalike: LookalikeMatch | null;
}

/**
 * Whether `asset` copies a known code (case-insensitive, since wallets show `usdc` and `USDC` alike)
 * from an issuer other than the real one. Mainnet list only.
 */
export function counterfeitAsset(asset: ParsedAsset, known: readonly KnownAsset[] = KNOWN_ASSETS): Counterfeit | null {
  if (asset.native) return null;
  const code = asset.code.toUpperCase();
  const real = known.filter((k) => k.code.toUpperCase() === code);
  if (!real.length || real.some((k) => k.issuer === asset.issuer)) return null;
  const imitates = real[0]!;
  return { imitates, issuerLookalike: compareAddresses(asset.issuer, imitates.issuer) };
}
