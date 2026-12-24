import { describe, expect, test } from 'bun:test';
import { claim } from '../src/claims.ts';

const input = { real: 'GBK2AHUXLABGEHJAUKW5LT6IZY6XMPTUWYPVAYBMPK77C7WSIJ2K5TPS', p: 'GAG2S6V5MZBD72E3Q2E23MZSXKAEXAIH3LQC4HEYQGNZ6VAALCA3XB35', censusDate: '2026-05-11', x402Verdict: 'BLOCK', liveUntil: 6924747, expires: 6924747, upgradeDelay: 10, canonicalDelay: 17280, proposedAt: 100, eta: 110, n1Code: 3910, n1Name: 'NeedsSignerPolicy' };

describe('proof claims name the tier and code', () => {
  test.each([
    [1, 'No tier', 'no error code'],
    [2, 'SUFFIX tier', '#3907 SuffixLookalike'],
    [3, 'no lookalike tier', '#3903 KnownPoisoner'],
    [4, 'STRONG tier', '#3902 Lookalike'],
    [5, 'Muxed STRONG tier', '#3904 MuxedLookalike'],
    [6, 'No tier', 'no error code'],
    [7, 'SUFFIX tier', '#3907 SuffixLookalike'],
    [8, 'no lookalike tier', '#3913 UnknownCall'],
    [9, 'no lookalike tier', '#3910 NeedsSignerPolicy'],
    [10, 'no lookalike tier', 'no error code'],
    [10, '10b', '#3901 NoSigner'],
  ])('proof %d', (id, tier, code) => {
    const c = claim(id, input);
    expect(c).toContain(tier);
    expect(c).toContain(code);
    expect(c).not.toMatch(/--|\u2014/);
  });

  test('proof 5 labels the demo-only delay and the timelock', () => {
    const c = claim(5, input);
    for (const s of ['demo-only upgrade_delay of 10', '17280', 'propose_upgrade', 'upgrade_proposed with eta 110', '#3912 Timelocked', 'execute_upgrade']) expect(c).toContain(s);
  });

  test('unknown proof id throws', () => {
    expect(() => claim(11, input)).toThrow();
  });
});
