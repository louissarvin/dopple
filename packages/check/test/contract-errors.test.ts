import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { rpc, xdr } from '@stellar/stellar-sdk';
import { CONTRACT_ERROR_REGISTRY, decodeContractError } from 'smart-account-kit';
import { POLICY_ERRORS, REGISTRY_ERRORS, TESTNET_REGISTRY, decodeDoppelError } from '../src/contract-errors.ts';

// Captured by scripts/capture-errors.ts from soroban-testnet: the demo's FAILED txs and live simulations.
const cap = JSON.parse(readFileSync(new URL('./testnet-errors.json', import.meta.url), 'utf8')) as {
  policy: string;
  registry: string;
  failed: { hash: string; errorCode: number; resultXdr: string; diagnosticEventsXdr: string[] }[];
  simulations: { contract: string; method: string; error: string | null; events: string[] }[];
};
const opts = { registries: [cap.registry] };
const sim = (method: string, contract = cap.policy) => cap.simulations.find((s) => s.method === method && s.contract === contract)!;
const names: Record<number, string> = { 3902: 'Lookalike', 3903: 'KnownPoisoner', 3904: 'MuxedLookalike', 3907: 'SuffixLookalike' };

describe('decodeDoppelError on real testnet failures', () => {
  test('SAK alone does not know Doppel codes (frozen registry)', () => {
    expect(Object.isFrozen(CONTRACT_ERROR_REGISTRY)).toBe(true);
    for (const code of Object.keys(POLICY_ERRORS)) expect(CONTRACT_ERROR_REGISTRY[Number(code)]).toBeUndefined();
    expect(decodeContractError(sim('accept_admin').error)).toBeNull();
  });

  for (const code of [3902, 3903, 3904, 3907]) {
    test(`FAILED tx diagnostic events (raw RPC base64) decode #${code}`, () => {
      const f = cap.failed.find((x) => x.errorCode === code)!;
      expect(xdr.TransactionResult.fromXdr(f.resultXdr, 'base64').result.type).toBe('txFailed');
      const raw = { status: 'FAILED', resultXdr: f.resultXdr, diagnosticEventsXdr: f.diagnosticEventsXdr };
      expect(decodeDoppelError(raw, opts)).toEqual({
        code,
        name: names[code]!,
        message: POLICY_ERRORS[code]![1],
        family: 'DoppelPolicy',
        contract: cap.policy,
        source: 'doppel',
      });
    });
  }

  test('parsed xdr.DiagnosticEvent objects, as the SDK getTransaction returns them', () => {
    const f = cap.failed.find((x) => x.errorCode === 3907)!;
    const events = f.diagnosticEventsXdr.map((e) => xdr.DiagnosticEvent.fromXdr(e, 'base64'));
    expect(decodeDoppelError({ diagnosticEventsXdr: events })?.name).toBe('SuffixLookalike');
    expect(decodeDoppelError(events)?.contract).toBe(cap.policy);
  });

  test('simulation whose error string hides the policy code behind Error(Auth, InvalidAction)', () => {
    const replay = sim('replay #3907');
    expect(replay.error).toContain('Error(Auth, InvalidAction)');
    expect(decodeDoppelError(replay.error)).toBeNull();
    expect(decodeContractError(replay)).toBeNull();
    // Same shape as the SDK's SimulateTransactionErrorResponse.
    const res = { error: replay.error, events: replay.events.map((e) => xdr.DiagnosticEvent.fromXdr(e, 'base64')) };
    expect(rpc.Api.isSimulationError(res as unknown as rpc.Api.SimulateTransactionResponse)).toBe(true);
    expect(decodeDoppelError(res)).toMatchObject({ code: 3907, name: 'SuffixLookalike', contract: cap.policy });
  });

  test('a simulation error string, bare or wrapped in an Error', () => {
    const s = sim('accept_admin').error!;
    expect(s).toBe('HostError: Error(Contract, #3909)');
    expect(decodeDoppelError(s)).toMatchObject({ code: 3909, name: 'NoPendingAdmin', contract: null });
    expect(decodeDoppelError(new Error('Simulation failed', { cause: new Error(s) }))?.code).toBe(3909);
    expect(decodeDoppelError({ code: -1, message: s })?.code).toBe(3909);
  });

  test('registry codes decode only when the registry raised them', () => {
    const accept = sim('accept_admin', cap.registry);
    expect(accept.error).toBe('HostError: Error(Contract, #5)');
    const res = { error: accept.error, events: accept.events };
    expect(decodeDoppelError(res, opts)).toMatchObject({ code: 5, name: 'NoPendingAdmin', family: 'DoppelRegistry', contract: cap.registry });
    const revoke = sim('revoke', cap.registry);
    expect(decodeDoppelError({ error: revoke.error, events: revoke.events }, opts)?.name).toBe('NotListed');
    // Without attribution, #4 could be any contract (a SAC uses small codes too).
    expect(decodeDoppelError(revoke.error, opts)).toBeNull();
    expect(decodeDoppelError({ error: revoke.error, events: revoke.events })).toBeNull();
    expect(REGISTRY_ERRORS[4]![0]).toBe('NotListed');
    expect(TESTNET_REGISTRY).toMatch(/^C[A-Z2-7]{55}$/);
  });

  test('an Error(Contract, #N) value: string, ScError and ScVal', () => {
    expect(decodeDoppelError('Error(Contract, #3902)')?.name).toBe('Lookalike');
    const scErr = xdr.ScError.sceContract(3904);
    expect(decodeDoppelError(scErr)?.name).toBe('MuxedLookalike');
    expect(decodeDoppelError(xdr.ScVal.scvError(scErr))?.name).toBe('MuxedLookalike');
    expect(decodeDoppelError(3913)?.name).toBe('UnknownCall');
  });

  test('an event log string attributes the code to its contract', () => {
    const log = `HostError: Error(Auth, InvalidAction)\n\nEvent log (newest first):\n   0: [Diagnostic Event] contract:${cap.policy}, topics:[error, Error(Contract, #3907)], data:"failing with contract error"`;
    expect(decodeDoppelError(log)).toMatchObject({ code: 3907, contract: cap.policy });
  });

  test('SAK runs first and still decodes OZ smart-account codes', () => {
    expect(decodeDoppelError('HostError: Error(Contract, #3002)')).toMatchObject({
      code: 3002,
      name: 'UnvalidatedContext',
      family: 'SmartAccount',
      source: 'smart-account-kit',
    });
    expect(decodeDoppelError(xdr.ScError.sceContract(3002))?.source).toBe('smart-account-kit');
  });

  test('3915 to 3919 and registry 6 to 10 decode with their contract names', () => {
    expect(decodeDoppelError('Error(Contract, #3915)')?.name).toBe('SignerPolicyNotApproved');
    expect(decodeDoppelError('Error(Contract, #3916)')?.name).toBe('UseRemovePolicy');
    expect(decodeDoppelError('Error(Contract, #3917)')?.name).toBe('ProposalExpired');
    expect(decodeDoppelError('Error(Contract, #3918)')?.name).toBe('DelayTooShort');
    expect(decodeDoppelError('Error(Contract, #3919)')?.name).toBe('DelayTooLong');
    const log = (n: number) => `0: [Diagnostic Event] contract:${cap.registry}, topics:[error, Error(Contract, #${n})]`;
    expect([6, 7, 8, 9, 10].map((n) => decodeDoppelError(log(n), opts)?.name)).toEqual([
      'NoPendingChange',
      'Timelocked',
      'ProposalExpired',
      'DelayTooShort',
      'DelayTooLong',
    ]);
  });

  test('unrelated failures return null', () => {
    for (const v of [null, undefined, '', 'timeout', new Error('network down'), 'Error(Contract, #10)', { foo: 1 }]) {
      expect(decodeDoppelError(v)).toBeNull();
    }
  });
});

// The tables must track the Rust enums exactly, so a renamed or added variant fails here, not in a wallet.
function rustEnum(file: string, name: string): Record<number, string> {
  const src = readFileSync(new URL(`../../../contracts/${file}`, import.meta.url), 'utf8');
  const body = src.match(new RegExp(`pub enum ${name} \\{([^}]*)\\}`))?.[1];
  if (!body) throw new Error(`${name} not found in ${file}`);
  const code = body.replace(/\/\/.*$/gm, '');
  return Object.fromEntries([...code.matchAll(/^\s*(\w+)\s*=\s*(\d+)\s*,?\s*$/gm)].map((m) => [Number(m[2]), m[1]!]));
}
const tableNames = (t: Readonly<Record<number, readonly [string, string]>>) =>
  Object.fromEntries(Object.entries(t).map(([k, v]) => [Number(k), v[0]]));

describe('decoder tables match contracts/*/src', () => {
  test('DoppelError in doppel-policy', () => {
    const rust = rustEnum('doppel-policy/src/lib.rs', 'DoppelError');
    expect(Object.keys(rust).length).toBeGreaterThanOrEqual(18);
    expect(tableNames(POLICY_ERRORS)).toEqual(rust);
  });

  test('RegistryError in doppel-registry', () => {
    const rust = rustEnum('doppel-registry/src/lib.rs', 'RegistryError');
    expect(Object.keys(rust).length).toBeGreaterThanOrEqual(9);
    expect(tableNames(REGISTRY_ERRORS)).toEqual(rust);
  });

  test('every entry has user copy', () => {
    for (const [, msg] of [...Object.values(POLICY_ERRORS), ...Object.values(REGISTRY_ERRORS)]) expect(msg.length).toBeGreaterThan(20);
  });
});
