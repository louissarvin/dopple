import './helpers.ts';
import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { xdr } from '@stellar/stellar-sdk';
import { CENSUS_FUNDERS, VARIANT, needsReport, planReports, reportableSql, variantFlags, type Candidate } from '../src/services/attestation.ts';
import { MANUAL_EXCLUSIONS } from '../src/services/vetting.ts';
import { MAX_BATCH, extend, parseReportedEvents } from '../src/lib/stellar/registry.ts';
import { POLICY_CONTRACT_ID, REGISTRY_CONTRACT_ID } from '../src/config/main-config.ts';
const REG = REGISTRY_CONTRACT_ID;
import { fixture } from './helpers.ts';

const ROOT = join(import.meta.dir, '..', '..');
const addr = (i: number) => `G${String(i).padStart(55, 'A')}`;

describe('variantFlags', () => {
  test('bits combine per observed pattern', () => {
    expect(variantFlags({ strong: true, suffix: false, muxed: false, memoCopy: false })).toBe(VARIANT.STRONG);
    expect(variantFlags({ strong: true, suffix: false, muxed: false, memoCopy: true })).toBe(9);
    expect(variantFlags({ strong: false, suffix: true, muxed: true, memoCopy: false })).toBe(6);
    expect(variantFlags({ strong: false, suffix: false, muxed: false, memoCopy: false })).toBe(0);
  });
});

describe('needsReport', () => {
  const now = new Date('2026-12-23T00:00:00Z');
  const earlier = new Date('2026-12-20T00:00:00Z');
  test('never reported: yes', () => {
    expect(needsReport({ reportedAt: null, expiresLedger: null, reportRegistry: null, lastSeen: now }, 1000, 100, REG)).toBe(true);
  });
  test('re-seen and close to expiry: yes', () => {
    expect(needsReport({ reportedAt: earlier, expiresLedger: 1050, reportRegistry: REG, lastSeen: now }, 1000, 100, REG)).toBe(true);
  });
  test('re-seen but far from expiry: no (re-reporting would not extend anything useful)', () => {
    expect(needsReport({ reportedAt: earlier, expiresLedger: 5000, reportRegistry: REG, lastSeen: now }, 1000, 100, REG)).toBe(false);
  });
  test('not seen since the report: no, let it expire', () => {
    expect(needsReport({ reportedAt: now, expiresLedger: 1050, reportRegistry: REG, lastSeen: earlier }, 1000, 100, REG)).toBe(false);
  });
});

describe('planReports', () => {
  const many = (n: number, variant: number, from = 0): Candidate[] =>
    Array.from({ length: n }, (_, i) => ({ address: addr(from + i), variant, census: true }));

  test('never exceeds MAX_BATCH per call or the call budget', () => {
    const plan = planReports(many(237, 1), MAX_BATCH, 4);
    expect(plan.map((c) => c.addrs.length)).toEqual([50, 50, 50, 50]);
    expect(planReports(many(237, 1), MAX_BATCH, 10).map((c) => c.addrs.length)).toEqual([50, 50, 50, 50, 37]);
  });

  test('one variant per call, priority order kept inside each call', () => {
    const cands = [...many(3, 1, 0), ...many(2, 9, 3), ...many(2, 1, 5)];
    const plan = planReports(cands, MAX_BATCH, 5);
    expect(plan).toEqual([
      { variant: 1, addrs: [addr(0), addr(1), addr(2), addr(5), addr(6)] },
      { variant: 9, addrs: [addr(3), addr(4)] },
    ]);
  });

  test('full batches ship before partial ones when the budget is tight', () => {
    const cands = [...many(1, 9, 0), ...many(50, 1, 1)];
    expect(planReports(cands, MAX_BATCH, 1)).toEqual([{ variant: 1, addrs: many(50, 1, 1).map((c) => c.address) }]);
  });

  test('duplicates are reported once; empty input plans nothing', () => {
    expect(planReports([...many(2, 1), ...many(2, 1)], MAX_BATCH, 3)).toEqual([{ variant: 1, addrs: [addr(0), addr(1)] }]);
    expect(planReports([], MAX_BATCH, 3)).toEqual([]);
  });
});

describe('registry integration details', () => {
  test('Reported events of the real testnet smoke report parse to the on-chain expiry', () => {
    const f = fixture('registry_report_testnet') as unknown as { events: { contractEventsXdr: string[][] } };
    const events = f.events.contractEventsXdr.flat().map((e) => xdr.ContractEvent.fromXDR(e, 'base64'));
    const parsed = parseReportedEvents(events);
    // threat(GBC7NM).expires read live on testnet: 6509415 = ledger 6388455 + 120960.
    expect(parsed).toEqual(new Map([['GBC7NMD7UZBEEV2ONYQ73X3J6PBOCE57W574F5GIRFM7XX4L6BVGQQLU', 6509415]]));
  });

  test('MAX_BATCH matches the contract constant', () => {
    const src = readFileSync(join(ROOT, 'contracts', 'doppel-registry', 'src', 'lib.rs'), 'utf8');
    expect(Number(/pub const MAX_BATCH: u32 = (\d+);/.exec(src)?.[1])).toBe(MAX_BATCH);
  });

  test.skipIf(!existsSync(join(ROOT, 'deployments', 'testnet.json')))('contract ids match deployments/testnet.json', () => {
    const dep = JSON.parse(readFileSync(join(ROOT, 'deployments', 'testnet.json'), 'utf8'));
    expect(REGISTRY_CONTRACT_ID).toBe(dep.contracts.registry.id);
    expect(POLICY_CONTRACT_ID).toBe(dep.contracts.policy.id);
  });

  test('keepalive cannot extend any other contract', () => {
    expect(() => extend('CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA')).toThrow(/only extends/);
  });

  test('census funders: the five from research/05 plus GDBIAH4O (GBC7NM -> GAVNQY -> GDBIAH4O -> GBEUNV)', () => {
    expect(CENSUS_FUNDERS).toHaveLength(6);
    expect(new Set(CENSUS_FUNDERS.map((a) => a.slice(0, 6)))).toEqual(
      new Set(['GDNHPX', 'GCWB3T', 'GBC7NM', 'GAVNQY', 'GDBIAH', 'GBEUNV'])
    );
  });

  test('census funders are excluded by the gate itself, not only once a Campaign row exists', () => {
    const q = reportableSql();
    expect(q.sql).toContain('p."address" NOT IN');
    expect(q.values).toContain('GDBIAH4OY5CPMJPONYEDYF4HWEMRYFWFGSLPCDPHH6L7EDWRCNEETLBO');
  });

  test('GC2XJKN5 (exchange-like wallet that created GBC7NM) is a manual exclusion, not a funder', () => {
    const gc2 = 'GC2XJKN5VZEMM35F5LRSUP5CWVDZJVM37YKR7UYYXGN3TGKZXMP5FZIB';
    expect(MANUAL_EXCLUSIONS.map((e) => e.address)).toContain(gc2);
    expect(CENSUS_FUNDERS).not.toContain(gc2);
  });
});
