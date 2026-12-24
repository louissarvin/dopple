import { StrKey, xdr } from '@stellar/stellar-sdk';
import { TESTNET_REGISTRY } from './deployments.ts';
import { contractErrorFromCode, decodeContractError, type ContractError, type ContractErrorFamily } from 'smart-account-kit';

export { TESTNET_REGISTRY };

export type DoppelErrorFamily = 'DoppelPolicy' | 'DoppelRegistry';

export interface DecodedContractError {
  code: number;
  /** Contract enum variant, for example `SuffixLookalike`. */
  name: string;
  /** Copy a wallet can show the user. */
  message: string;
  family: DoppelErrorFamily | ContractErrorFamily;
  /** Contract that raised it, when the input carries diagnostic events or an event log. */
  contract: string | null;
  source: 'doppel' | 'smart-account-kit';
}

export interface DecodeOptions {
  /** Registry contract ids. Registry codes (1 to 10) are generic, so they only decode when raised by one of these. */
  registries?: readonly string[];
}

type Entry = readonly [name: string, message: string];

/** contracts/doppel-policy DoppelError, OZ's third-party policy range. 3909, 3911, 3912 and 3917 to 3919 are admin-only. */
export const POLICY_ERRORS: Readonly<Record<number, Entry>> = Object.freeze({
  3901: ['NoSigner', 'This payment needs an approved signer on the account.'],
  3902: ['Lookalike', 'Blocked: this address imitates one you paid before (same first and last characters). Check the full address.'],
  3903: ['KnownPoisoner', 'Blocked: this address is listed as an address poisoner.'],
  3904: ['MuxedLookalike', 'Blocked: this muxed address imitates one you paid before but belongs to a different account.'],
  3905: ['BadArgs', 'Doppel could not read the arguments of this call.'],
  3906: ['UnsupportedRule', 'Doppel can only be installed on a default or call-contract rule.'],
  3907: ['SuffixLookalike', 'Blocked: this address ends like one you paid before but is a different account. Check the full address.'],
  3908: ['NotInstalled', 'Doppel is not installed on this rule.'],
  3909: ['NoPendingAdmin', 'There is no pending admin to accept.'],
  3910: ['NeedsSignerPolicy', 'Doppel cannot be the only policy on a rule; keep a signer policy next to it.'],
  3911: ['NoPendingChange', 'There is no proposed change to execute or cancel.'],
  3912: ['Timelocked', 'This change is still timelocked; try again after its delay.'],
  3913: ['UnknownCall', 'Blocked: strict mode refuses calls Doppel cannot check.'],
  3914: ['TooManyKnown', 'At most 20 addresses can be added at once.'],
  3915: ['SignerPolicyNotApproved', "Doppel can't be added here: the rule's other policy isn't an approved signer policy."],
  3916: ['UseRemovePolicy', "To turn Doppel off, remove it from the account's rule instead of uninstalling it."],
  3917: ['ProposalExpired', 'This proposal expired before it was executed; propose it again.'],
  3918: ['DelayTooShort', 'The upgrade delay must be at least 10 ledgers.'],
  3919: ['DelayTooLong', 'The upgrade delay can be at most 535,680 ledgers (about 31 days).'],
});

/** contracts/doppel-registry RegistryError. Only `NotListed` can reach a user; the rest are attestor or admin calls. */
export const REGISTRY_ERRORS: Readonly<Record<number, Entry>> = Object.freeze({
  1: ['EmptyBatch', 'The report has no addresses.'],
  2: ['BatchTooLarge', 'A report can list at most 50 addresses.'],
  3: ['BadLifetime', 'A listing needs a lifetime above zero.'],
  4: ['NotListed', 'This address is not listed in the registry.'],
  5: ['NoPendingAdmin', 'There is no pending registry admin to accept or cancel.'],
  6: ['NoPendingChange', 'There is no proposed attestor change to apply or cancel.'],
  7: ['Timelocked', 'This registry change is still timelocked; apply it once its delay has passed.'],
  8: ['ProposalExpired', 'This registry proposal expired before it was applied; propose it again.'],
  9: ['DelayTooShort', 'The registry delay must be at least 10 ledgers.'],
  10: ['DelayTooLong', 'The registry delay can be at most 535,680 ledgers (about 31 days).'],
});

interface Raised {
  code: number;
  contract: string | null;
}

const PATTERN = /Error\(Contract,\s*#(\d+)\)/g;
// RPC event logs print one event per line as `contract:C..., topics:[error, Error(Contract, #N)], ...`.
const LOG_LINE = /contract:\s*(C[A-Z2-7]{55})[^\n]*?Error\(Contract,\s*#(\d+)\)/g;

function fromEvent(d: unknown): Raised | null {
  let ev: xdr.DiagnosticEvent;
  try {
    ev = typeof d === 'string' ? xdr.DiagnosticEvent.fromXdr(d, 'base64') : (d as xdr.DiagnosticEvent);
  } catch {
    return null;
  }
  const body = ev?.event?.body;
  if (body?.type !== 'v0') return null;
  const [topic, err] = body.v0.topics;
  if (topic?.type !== 'scvSymbol' || topic.sym.toString() !== 'error') return null;
  if (err?.type !== 'scvError' || err.error.type !== 'sceContract') return null;
  const id = ev.event.contractId;
  return { code: err.error.contractCode, contract: id ? StrKey.encodeContract(id.value) : null };
}

function fromText(text: string, out: Raised[]): void {
  const attributed = new Map<number, string>();
  for (const m of text.matchAll(LOG_LINE)) if (!attributed.has(Number(m[2]))) attributed.set(Number(m[2]), m[1]!);
  for (const m of text.matchAll(PATTERN)) {
    const code = Number(m[1]);
    out.push({ code, contract: attributed.get(code) ?? null });
  }
}

function isScError(v: unknown): v is { type: 'sceContract'; contractCode: number } {
  return typeof v === 'object' && v !== null && (v as { type?: unknown }).type === 'sceContract' && 'contractCode' in v;
}

/** Every contract error the input carries, in emission order (innermost frame first). */
function collect(input: unknown, out: Raised[], depth = 0): void {
  if (input == null || depth > 4) return;
  if (typeof input === 'number') {
    if (Number.isInteger(input) && input >= 0) out.push({ code: input, contract: null });
    return;
  }
  if (typeof input === 'string') return fromText(input, out);
  if (Array.isArray(input)) {
    for (const d of input) {
      const r = fromEvent(d);
      if (r) out.push(r);
      else if (typeof d !== 'string') collect(d, out, depth + 1);
    }
    return;
  }
  if (typeof input !== 'object') return;
  if (isScError(input)) return void out.push({ code: input.contractCode, contract: null });
  const o = input as Record<string, unknown>;
  if (o.type === 'scvError') return collect(o.error, out, depth + 1);
  if ('event' in o && 'inSuccessfulContractCall' in o) {
    const r = fromEvent(o);
    if (r) out.push(r);
    return;
  }
  const sak = o as Partial<ContractError>;
  if (typeof sak.contractCode === 'number') out.push({ code: sak.contractCode, contract: null });
  // Simulation responses (`events`), getTransaction (`diagnosticEventsXdr`), SWK/Error (`message`), wrapped causes.
  for (const k of ['events', 'diagnosticEventsXdr', 'error', 'message', 'ext', 'cause', 'context', 'diagnostic']) {
    if (k in o) collect(o[k], out, depth + 1);
  }
}

function fromSak(e: ContractError, contract: string | null): DecodedContractError {
  return { code: e.contractCode, name: e.contractErrorName, message: e.message, family: e.family as ContractErrorFamily, contract, source: 'smart-account-kit' };
}

/**
 * Decode a Soroban failure into a named error. Runs smart-account-kit's decoder first (OZ codes 3000 to 3227),
 * then Doppel's policy codes 3901 to 3919 and registry codes 1 to 10. Accepts a simulation error string or response,
 * a getTransaction result with diagnostic events (base64 or parsed), an `Error(Contract, #N)` string, ScError
 * or ScVal, an Error, or a wallet error object. Returns null when nothing decodes.
 */
export function decodeDoppelError(input: unknown, opts: DecodeOptions = {}): DecodedContractError | null {
  const sak = decodeContractError(input);
  if (sak) return fromSak(sak, null);

  const registries = new Set(opts.registries ?? [TESTNET_REGISTRY]);
  const raised: Raised[] = [];
  collect(input, raised);
  for (const { code, contract } of raised) {
    const policy = POLICY_ERRORS[code];
    if (policy) return { code, name: policy[0], message: policy[1], family: 'DoppelPolicy', contract, source: 'doppel' };
    const reg = REGISTRY_ERRORS[code];
    if (reg && contract && registries.has(contract)) {
      return { code, name: reg[0], message: reg[1], family: 'DoppelRegistry', contract, source: 'doppel' };
    }
    const known = contractErrorFromCode(code);
    if (known) return fromSak(known, contract);
  }
  return null;
}
