import { describe, expect, test } from 'bun:test';
import { KNOWN_ASSETS, checkRecipient, counterfeitAsset, parseAsset } from '../src/index.ts';

const CIRCLE_USDC = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const CIRCLE_EURC = 'GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2';
// Mainnet counterfeit USDC issuer: 1,353 payments to 1,353 accounts on 2026-12-22, memo "GoogleSummit Bonus" (tx 0188435f...).
const FAKE_USDC = 'GDGEWBPMPQTRAKMD4V4SOK3XZNIUGC5BYKFDKF73QSDAPPEMF72NCIP5';
// Generated for tests: valid strkeys sharing the real issuer's last 4 (and first 4) characters.
const SUFFIX_TWIN = 'GCORSOQBVJOV6XXCI7OQUURXFDSAIS3FGMWBHARSCX7P5ASTZD4IKZVN';
const STRONG_TWIN = 'GA5ZTZZOCUCHK2HR5XZQLHCFOASV5KLIDCPIHLUMBRSJZWSLQ3F4KZVN';

const SENDER = 'GAQF7FF7I6O7KT47XJTINYTXLFKLOH4G7OSVNUXVYHNWV5Y4N5GRLBOP';
const DEST = 'GBCUHRFJRYFVM3PB5OLPWKRUPYY7LMW3X7GDNVWA3RCGOMGXLHBPX5NT';
const codes = (r: ReturnType<typeof checkRecipient>) => r.reasons.map((x) => x.code);

describe('parseAsset', () => {
  test('native and CODE:ISSUER', () => {
    expect(parseAsset('native')).toEqual({ native: true });
    expect(parseAsset(`USDC:${CIRCLE_USDC}`)).toEqual({ native: false, code: 'USDC', issuer: CIRCLE_USDC });
  });

  test.each([
    'NATIVE',
    'USDC',
    `USDC:${CIRCLE_USDC}:x`,
    `:${CIRCLE_USDC}`,
    `TOOLONGCODE13:${CIRCLE_USDC}`,
    `US-C:${CIRCLE_USDC}`,
    'USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVM',
    'USDC:CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
  ])('rejects %s', (a) => expect(parseAsset(a)).toBeNull());
});

describe('counterfeitAsset', () => {
  test('every known asset is itself genuine and has a SEP-1 source', () => {
    for (const k of KNOWN_ASSETS) {
      expect(counterfeitAsset({ native: false, code: k.code, issuer: k.issuer })).toBeNull();
      expect(k.source).toMatch(/^https:\/\/.+\/\.well-known\/stellar\.toml$/);
    }
  });

  test('a known code from another issuer is counterfeit, case-insensitively', () => {
    const c = counterfeitAsset({ native: false, code: 'usdc', issuer: FAKE_USDC });
    expect(c?.imitates.issuer).toBe(CIRCLE_USDC);
    expect(c?.issuerLookalike).toBeNull();
  });

  test('issuer lookalike of the real issuer is reported', () => {
    expect(counterfeitAsset({ native: false, code: 'USDC', issuer: STRONG_TWIN })?.issuerLookalike).toMatchObject({ tier: 'STRONG', pre: 4 });
    expect(counterfeitAsset({ native: false, code: 'USDC', issuer: SUFFIX_TWIN })?.issuerLookalike).toMatchObject({ tier: 'SUFFIX' });
  });

  test('unknown codes, native, and another known issuer of a different code are not counterfeit', () => {
    expect(counterfeitAsset({ native: true })).toBeNull();
    expect(counterfeitAsset({ native: false, code: 'XRP', issuer: FAKE_USDC })).toBeNull();
    // EURC from Circle's USDC issuer is still not the real EURC.
    expect(counterfeitAsset({ native: false, code: 'EURC', issuer: CIRCLE_USDC })?.imitates.issuer).toBe(CIRCLE_EURC);
  });
});

describe('checkRecipient with an asset', () => {
  test('no asset or a genuine asset keeps the verdict', () => {
    expect(checkRecipient({ sender: SENDER, destination: DEST }, { history: [] }).verdict).toBe('GO');
    expect(checkRecipient({ sender: SENDER, destination: DEST, asset: 'native' }, { history: [] }).verdict).toBe('GO');
    expect(checkRecipient({ sender: SENDER, destination: DEST, asset: `USDC:${CIRCLE_USDC}` }, { history: [] }).verdict).toBe('GO');
  });

  test('counterfeit code alone: WARN', () => {
    const r = checkRecipient({ sender: SENDER, destination: DEST, asset: `USDC:${FAKE_USDC}` }, { history: [] });
    expect(r.verdict).toBe('WARN');
    expect(codes(r)).toEqual(['COUNTERFEIT_ASSET']);
  });

  test('counterfeit with a lookalike issuer or a flagged issuer: BLOCK', () => {
    const look = checkRecipient({ sender: SENDER, destination: DEST, asset: `USDC:${SUFFIX_TWIN}` }, { history: [] });
    expect(look.verdict).toBe('BLOCK');
    expect(look.reasons[0]!.message).toContain('imitates the real issuer');
    const flagged = checkRecipient(
      { sender: SENDER, destination: DEST, asset: `USDC:${FAKE_USDC}` },
      { history: [], assetIssuerFlagged: true },
    );
    expect(flagged.verdict).toBe('BLOCK');
  });

  test('a flagged issuer of an uncopied code adds nothing', () => {
    const r = checkRecipient({ sender: SENDER, destination: DEST, asset: `XRP:${FAKE_USDC}` }, { history: [], assetIssuerFlagged: true });
    expect(r.verdict).toBe('GO');
  });

  test('malformed asset: BLOCK INVALID_ASSET', () => {
    const r = checkRecipient({ sender: SENDER, destination: DEST, asset: 'USDC' }, { history: [] });
    expect(r.verdict).toBe('BLOCK');
    expect(codes(r)).toEqual(['INVALID_ASSET']);
  });
});
