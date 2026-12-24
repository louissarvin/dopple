import { TESTNET_REGISTRY } from '@doppel/check';
import { decodeDoppelError } from '@doppel/check/errors';
import type { ModuleInterface } from '@creit.tech/stellar-wallets-kit/types';
import { createGuard, type DoppelOptions } from './assess.ts';
import { DoppelContractError } from './errors.ts';

/**
 * Wrap a Stellar Wallets Kit module so signTransaction and signAndSubmitTransaction refuse
 * address-poisoning recipients before the wallet ever sees the transaction.
 * Every other member, including optional ones the kit probes for, is the inner module's own.
 */
export function withDoppel<T extends ModuleInterface>(module: T, opts: DoppelOptions = {}): T {
  const guard = createGuard(opts);
  const registries = [TESTNET_REGISTRY, ...(opts.registry && opts.registry.contractId ? [opts.registry.contractId] : [])];
  // Wallets and SAK show Doppel's contract codes as a generic failure; name them instead.
  const named = (err: unknown): never => {
    const info = decodeDoppelError(err, { registries });
    throw info?.source === 'doppel' ? new DoppelContractError(info, err) : err;
  };
  const signTransaction: ModuleInterface['signTransaction'] = async (xdr, o) => {
    await guard(xdr, o?.networkPassphrase);
    return module.signTransaction(xdr, o).catch(named);
  };
  const signAndSubmitTransaction: NonNullable<ModuleInterface['signAndSubmitTransaction']> = async (xdr, o) => {
    await guard(xdr, o?.networkPassphrase);
    return module.signAndSubmitTransaction!(xdr, o).catch(named);
  };
  // Stable identities, and `this` is the inner module so private fields keep working.
  const bound = new Map<PropertyKey, { fn: unknown; out: unknown }>();

  return new Proxy(module, {
    get(target, prop) {
      if (prop === 'signTransaction') return signTransaction;
      const value: unknown = Reflect.get(target, prop, target);
      if (prop === 'signAndSubmitTransaction') return typeof value === 'function' ? signAndSubmitTransaction : value;
      if (typeof value !== 'function') return value;
      const hit = bound.get(prop);
      if (hit?.fn === value) return hit.out;
      const out = (value as (...a: unknown[]) => unknown).bind(target);
      bound.set(prop, { fn: value, out });
      return out;
    },
  });
}
