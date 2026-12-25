import { Account, Address, Contract, Keypair, Networks, TransactionBuilder, scValToNative, xdr } from '@stellar/stellar-sdk';
import { TESTNET_REGISTRY, parseAddress } from '@doppel/check';

export interface RegistryOptions {
  /** Doppel threat registry contract. Defaults to the testnet deployment on testnet; no mainnet default yet. */
  contractId?: string;
  /** Soroban RPC. Defaults to SDF's testnet RPC on testnet. */
  rpcUrl?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export const TESTNET_RPC = 'https://soroban-testnet.stellar.org';

const DEFAULTS: Record<string, { contractId: string; rpcUrl: string }> = {
  [Networks.TESTNET]: { contractId: TESTNET_REGISTRY, rpcUrl: TESTNET_RPC },
};

/** Resolves `is_listed` for an address, or null when no registry is configured for the network. */
export type ListedLookup = (address: string, networkPassphrase?: string) => Promise<boolean> | null;

/** `is_listed(addr)` through a free simulation (see simulateView), cached for the lookup's lifetime. */
export function registryLookup(opts: RegistryOptions = {}): ListedLookup {
  const doFetch = opts.fetch ?? fetch;
  const cache = new Map<string, Promise<boolean>>();

  return (address, networkPassphrase) => {
    const def = networkPassphrase ? DEFAULTS[networkPassphrase] : undefined;
    const contractId = opts.contractId ?? def?.contractId;
    const rpcUrl = opts.rpcUrl ?? def?.rpcUrl;
    if (!contractId || !rpcUrl) return null;
    // Listings are keyed by base account or contract; a muxed id never changes who receives.
    const base = parseAddress(address)?.base;
    if (!base) return Promise.reject(new Error(`not a Stellar address: ${address}`));

    const key = `${rpcUrl}|${contractId}|${base}`;
    const hit = cache.get(key);
    if (hit) return hit;
    const p = simulateView({ rpcUrl, contractId, method: 'is_listed', args: [base], networkPassphrase, fetch: doFetch, timeoutMs: opts.timeoutMs }).then(
      (v) => {
        if (typeof v !== 'boolean') throw new Error('is_listed returned a non-boolean');
        return v;
      }
    );
    cache.set(key, p);
    // Never cache a failure: the next signature retries.
    p.catch(() => cache.delete(key));
    return p;
  };
}

export interface ViewCall {
  rpcUrl: string;
  contractId: string;
  method: string;
  /** Address arguments (G, C or M), passed as ScAddress. */
  args?: string[];
  networkPassphrase?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Read-only contract call through simulateTransaction, returned as a native value (addresses as strkeys).
 * The source is a throwaway key: simulation neither needs it funded nor signs anything.
 */
export async function simulateView(c: ViewCall): Promise<unknown> {
  const tx = new TransactionBuilder(new Account(Keypair.random().publicKey(), '0'), {
    fee: '100',
    networkPassphrase: c.networkPassphrase ?? Networks.TESTNET,
  })
    .addOperation(new Contract(c.contractId).call(c.method, ...(c.args ?? []).map((a) => new Address(a).toScVal())))
    .setTimeout(0)
    .build();
  const res = await (c.fetch ?? fetch)(c.rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'simulateTransaction', params: { transaction: tx.toXDR() } }),
    signal: AbortSignal.timeout(c.timeoutMs ?? 10_000),
  });
  if (!res.ok) throw new Error(`Soroban RPC answered ${res.status}`);
  const body = (await res.json()) as { result?: { error?: string; results?: { xdr?: string }[] }; error?: { message?: string } };
  if (body.error) throw new Error(`Soroban RPC error: ${body.error.message ?? 'unknown'}`);
  if (body.result?.error) throw new Error(`${c.method} simulation failed: ${body.result.error}`);
  const ret = body.result?.results?.[0]?.xdr;
  if (!ret) throw new Error(`${c.method} simulation returned no value`);
  return scValToNative(xdr.ScVal.fromXdr(ret, 'base64'));
}
