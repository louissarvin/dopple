import './helpers.ts';
import { describe, expect, test } from 'bun:test';
import { checkRecipient } from '@doppel/check';
import { createDirectorySignal, directorySignal } from '../src/services/directorySignal.ts';
import { issuerCheck, withCreatorReason } from '../src/services/check.ts';
import type { DirectoryInfo } from '../src/lib/stellar/directory.ts';

// GBC7NM is tagged in the live directory as {"name":"Address Poisoning Attacker","tags":["malicious","unsafe"]}.
const ATTACKER = 'GBC7NMD7UZBEEV2ONYQ73X3J6PBOCE57W574F5GIRFM7XX4L6BVGQQLU';
const LOOKALIKE = 'GBTOV32BBCH3W4TQR3JJ7FMITLT77XB73QMN5UFZXEIVR3CAU4IZX5NT';
const VICTIM = 'GAQF7FF7I6O7KT47XJTINYTXLFKLOH4G7OSVNUXVYHNWV5Y4N5GRLBOP';
const REAL = 'GBCUHRFJRYFVM3PB5OLPWKRUPYY7LMW3X7GDNVWA3RCGOMGXLHBPX5NT'; // shares LOOKALIKE's suffix only
const CLEAN = 'GAPQZLGAUN6DOCHGVGTIHW3OCCCAZHGXIRLMKH76Z7764CINF4P7LBD4';

const entry = (tags: string[], name: string | null = null): DirectoryInfo => ({ found: true, name, domain: null, tags });
const NOT_FOUND: DirectoryInfo = { found: false, name: null, domain: null, tags: [] };
const ATTACKER_ENTRY = entry(['malicious', 'unsafe'], 'Address Poisoning Attacker');

function build(dir: Record<string, DirectoryInfo | Error>, creators: Record<string, string | null | Error>) {
  const fetched: string[] = [];
  const signal = createDirectorySignal({
    enabled: true,
    cacheMs: 60_000,
    maxInFlight: 8,
    fetchEntry: async (a) => {
      fetched.push(a);
      const d = dir[a] ?? NOT_FOUND;
      if (d instanceof Error) throw d;
      return d;
    },
    findCreator: async (a) => {
      const c = creators[a] ?? null;
      if (c instanceof Error) throw c;
      return c;
    },
  });
  return { signal, fetched };
}

describe('directory signal for /v1/check', () => {
  test('a cache miss reads the destination live, so a fresh node still sees its tags', async () => {
    const { signal, fetched } = build({ [ATTACKER]: ATTACKER_ENTRY }, {});
    expect((await signal(ATTACKER, null)).destination).toEqual(ATTACKER_ENTRY);
    expect(fetched).toEqual([ATTACKER]);
  });

  test('a cached entry is used as is, with no live read', async () => {
    const { signal, fetched } = build({}, {});
    const cached = entry(['exchange'], 'Some Exchange');
    expect((await signal(CLEAN, cached)).destination).toBe(cached);
    expect(fetched).toEqual([]);
  });

  test('a creator tagged malicious is flagged with its label', async () => {
    const { signal } = build({ [ATTACKER]: ATTACKER_ENTRY }, { [LOOKALIKE]: ATTACKER });
    expect(await signal(LOOKALIKE, null)).toEqual({
      destination: NOT_FOUND,
      creator: ATTACKER,
      creatorFlagged: { address: ATTACKER, name: 'Address Poisoning Attacker' },
    });
  });

  test('only `malicious` flags a creator; a flagged destination skips the creator read', async () => {
    const unsafeOnly = build({ [ATTACKER]: entry(['unsafe']) }, { [LOOKALIKE]: ATTACKER });
    expect((await unsafeOnly.signal(LOOKALIKE, null)).creatorFlagged).toBeNull();
    const flaggedDest = build({ [LOOKALIKE]: entry(['malicious']), [ATTACKER]: ATTACKER_ENTRY }, { [LOOKALIKE]: ATTACKER });
    expect((await flaggedDest.signal(LOOKALIKE, null)).creatorFlagged).toBeNull();
    expect(flaggedDest.fetched).toEqual([LOOKALIKE]);
  });

  test('fails open: unreadable directory or creator is just missing, never a throw', async () => {
    const down = build({ [LOOKALIKE]: new Error('HTTP 503') }, { [LOOKALIKE]: new Error('timeout') });
    expect(await down.signal(LOOKALIKE, null)).toEqual({ destination: null, creator: null, creatorFlagged: null });
    const creatorDirDown = build({ [ATTACKER]: new Error('HTTP 503') }, { [LOOKALIKE]: ATTACKER });
    expect(await creatorDirDown.signal(LOOKALIKE, null)).toMatchObject({ creator: ATTACKER, creatorFlagged: null });
  });

  test('caches entries (404s too) and creators; refuses instead of queueing past the outbound budget', async () => {
    const { signal, fetched } = build({ [ATTACKER]: ATTACKER_ENTRY }, { [LOOKALIKE]: ATTACKER });
    await signal(LOOKALIKE, null);
    await signal(LOOKALIKE, null);
    expect(fetched.sort()).toEqual([ATTACKER, LOOKALIKE].sort());

    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = createDirectorySignal({
      enabled: true,
      cacheMs: 0,
      maxInFlight: 1,
      fetchEntry: async () => {
        await gate;
        return ATTACKER_ENTRY;
      },
      findCreator: async () => null,
    });
    const first = slow(ATTACKER, null);
    expect((await slow(LOOKALIKE, null)).destination).toBeNull();
    release();
    expect((await first).destination).toEqual(ATTACKER_ENTRY);
  });

  test('ignores a creator that is not a valid account id and skips non-G destinations', async () => {
    const { signal, fetched } = build({}, { [LOOKALIKE]: '../../etc' });
    expect(await signal(LOOKALIKE, null)).toMatchObject({ creator: null, creatorFlagged: null });
    expect(fetched).toEqual([LOOKALIKE]);
    const contract = await signal('CDT4WYV32DXYSCIJGKHWXX6LCHFCCJEXWMTFPQU2W4VRNUWHTE7UCOGE', null);
    expect(contract).toEqual({ destination: null, creator: null, creatorFlagged: null });
  });

  test('is off under NODE_ENV=test (the cached entry still passes through)', async () => {
    const cached = entry(['malicious']);
    expect(await directorySignal(ATTACKER, cached)).toEqual({ destination: cached, creator: null, creatorFlagged: null });
  });
});

describe('verdicts from the directory', () => {
  const creator = { address: ATTACKER, name: 'Address Poisoning Attacker' };

  test('CREATOR_FLAGGED is WARN when it is the only signal', () => {
    const r = withCreatorReason(checkRecipient({ sender: VICTIM, destination: CLEAN }, { history: [] }), creator);
    expect(r.verdict).toBe('WARN');
    expect(r.reasons.map((x) => [x.code, x.severity])).toEqual([['CREATOR_FLAGGED', 'WARN']]);
    expect(r.reasons[0]!.message).toContain('Address Poisoning Attacker');
  });

  test('CREATOR_FLAGGED is BLOCK next to a SUFFIX lookalike, which alone is only WARN', () => {
    const base = checkRecipient({ sender: VICTIM, destination: LOOKALIKE }, { history: [REAL] });
    expect(base.verdict).toBe('WARN');
    const r = withCreatorReason(base, creator);
    expect(r.verdict).toBe('BLOCK');
    expect(r.reasons.at(-1)).toMatchObject({ code: 'CREATOR_FLAGGED', severity: 'BLOCK' });
  });

  test('a destination tag read live still goes through the shared DIRECTORY_FLAG (BLOCK)', () => {
    const r = checkRecipient({ sender: VICTIM, destination: ATTACKER }, { history: [], directoryTags: ATTACKER_ENTRY.tags });
    expect(r.verdict).toBe('BLOCK');
    expect(r.reasons.map((x) => x.code)).toEqual(['DIRECTORY_FLAG']);
  });

  test('no creator flag leaves the shared verdict untouched', () => {
    const base = checkRecipient({ sender: VICTIM, destination: CLEAN }, { history: [CLEAN] });
    expect(withCreatorReason(base, null)).toEqual({ verdict: 'GO', reasons: base.reasons });
  });
});

describe('counterfeit asset issuer lookup for /v1/check', () => {
  const CIRCLE_USDC = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
  // Mainnet counterfeit USDC issuer (tx 0188435f..., memo "GoogleSummit Bonus").
  const FAKE = 'GDGEWBPMPQTRAKMD4V4SOK3XZNIUGC5BYKFDKF73QSDAPPEMF72NCIP5';
  const notListed = async () => ({ checked: true, listed: false }) as const;
  const noCache = async () => null;
  const dirOf = (d: DirectoryInfo | null) => async () => ({ destination: d, creator: null, creatorFlagged: null });
  const calls: string[] = [];
  const spy = async (a: string) => {
    calls.push(a);
    return { checked: true as const, listed: false };
  };

  test('no asset: no signal; genuine or uncopied asset: no lookup', async () => {
    expect(await issuerCheck(undefined, { registryListed: spy })).toBeNull();
    expect(await issuerCheck(`USDC:${CIRCLE_USDC}`, { registryListed: spy, cachedDirectory: noCache })).toEqual({
      given: `USDC:${CIRCLE_USDC}`,
      imitates: null,
      issuerFlagged: null,
    });
    expect(await issuerCheck('native', { registryListed: spy })).toMatchObject({ imitates: null });
    expect(await issuerCheck(`XRP:${FAKE}`, { registryListed: spy })).toMatchObject({ imitates: null });
    expect(calls).toEqual([]);
  });

  test('counterfeit: issuer flagged by the directory or the registry, clean, or unknown', async () => {
    const base = { cachedDirectory: noCache };
    const tagged = await issuerCheck(`USDC:${FAKE}`, { ...base, registryListed: notListed, directorySignal: dirOf(ATTACKER_ENTRY) });
    expect(tagged).toEqual({ given: `USDC:${FAKE}`, imitates: `USDC:${CIRCLE_USDC}`, issuerFlagged: true });
    const listed = await issuerCheck(`USDC:${FAKE}`, { ...base, registryListed: async () => ({ checked: true, listed: true }) as const, directorySignal: dirOf(NOT_FOUND) });
    expect(listed?.issuerFlagged).toBe(true);
    const clean = await issuerCheck(`USDC:${FAKE}`, { ...base, registryListed: notListed, directorySignal: dirOf(NOT_FOUND) });
    expect(clean?.issuerFlagged).toBe(false);
    const unknown = await issuerCheck(`USDC:${FAKE}`, { ...base, registryListed: async () => ({ checked: false, listed: null }) as const, directorySignal: dirOf(null) });
    expect(unknown?.issuerFlagged).toBeNull();
  });

  test('the flag turns the shared WARN into BLOCK', () => {
    const input = { sender: VICTIM, destination: CLEAN, asset: `USDC:${FAKE}` };
    expect(checkRecipient(input, { history: [] }).verdict).toBe('WARN');
    expect(checkRecipient(input, { history: [], assetIssuerFlagged: true }).verdict).toBe('BLOCK');
  });
});
