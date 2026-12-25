import { HORIZON_URL } from '../config.ts';

export interface SettledTransfer {
  successful: boolean;
  ledger: number;
  feeSource: string;
  /** The single SAC transfer the settlement made. */
  from: string;
  to: string;
  assetType: string;
  stroops: string;
}

/** Horizon's 7-decimal amount string as stroops. */
export const toStroops = (amount: string): string => {
  const [whole = '0', frac = ''] = amount.split('.');
  return (BigInt(whole) * 10_000_000n + BigInt(frac.padEnd(7, '0').slice(0, 7))).toString();
};

/** Reads a settlement from Horizon (keyless, kept long after the RPC window): outcome, fee source and its one transfer. */
export async function settledTransfer(hash: string): Promise<SettledTransfer> {
  const tx = await fetch(`${HORIZON_URL}/transactions/${hash}`);
  if (!tx.ok) throw new Error(`${hash}: Horizon ${tx.status}`);
  const t = (await tx.json()) as { successful: boolean; ledger: number; fee_account?: string; source_account: string };
  const ops = await fetch(`${HORIZON_URL}/transactions/${hash}/operations`);
  if (!ops.ok) throw new Error(`${hash}: Horizon operations ${ops.status}`);
  const records = ((await ops.json()) as { _embedded: { records: { type: string; asset_balance_changes?: { type: string; from: string; to: string; amount: string; asset_type: string }[] }[] } })._embedded.records;
  if (records.length !== 1 || records[0]?.type !== 'invoke_host_function') throw new Error(`${hash}: expected one invoke_host_function operation`);
  const changes = (records[0].asset_balance_changes ?? []).filter((c) => c.type === 'transfer');
  if (changes.length !== 1) throw new Error(`${hash}: expected one transfer, found ${changes.length}`);
  const c = changes[0]!;
  return { successful: t.successful, ledger: t.ledger, feeSource: t.fee_account ?? t.source_account, from: c.from, to: c.to, assetType: c.asset_type, stroops: toStroops(c.amount) };
}
