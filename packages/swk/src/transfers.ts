import { Address, FeeBumpTransaction, Networks, TransactionBuilder, xdr, type Memo, type Transaction } from '@stellar/stellar-sdk';
import type { MemoInput } from '@doppel/check';

export type TransferKind =
  | 'payment'
  | 'pathPaymentStrictSend'
  | 'pathPaymentStrictReceive'
  | 'createAccount'
  | 'accountMerge'
  | 'transfer'
  | 'transfer_from'
  | 'approve';

export interface Transfer {
  /** Paying account: the token `from` argument, else the op source, else the tx source. */
  sender: string;
  destination: string;
  kind: TransferKind;
  /** Operation index inside the (inner) transaction. */
  op: number;
}

export interface DecodedTransfers {
  transfers: Transfer[];
  memo: MemoInput;
}

/** SEP-41 calls that move or grant value: [function, sender arg, destination arg]. */
const TOKEN_CALLS: Record<string, [number, number]> = {
  transfer: [0, 1],
  transfer_from: [1, 2],
  approve: [0, 1],
};

/**
 * Every value destination in a transaction envelope (fee-bump inner included), deduplicated by
 * sender and destination. Contract calls are read from the host function and from every auth tree,
 * so a router that calls `transfer` on the user's behalf is covered too.
 */
export function decodeTransfers(envelope: string, networkPassphrase?: string): DecodedTransfers {
  // The passphrase only feeds the tx hash, which is not used here.
  const parsed = TransactionBuilder.fromXDR(envelope, networkPassphrase ?? Networks.PUBLIC);
  const tx: Transaction = parsed instanceof FeeBumpTransaction ? parsed.innerTransaction : parsed;

  const out: Transfer[] = [];
  const seen = new Set<string>();
  const add = (t: Transfer) => {
    const key = `${t.sender}|${t.destination}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(t);
  };

  tx.operations.forEach((op, i) => {
    const sender = op.source ?? tx.source;
    switch (op.type) {
      case 'payment':
      case 'pathPaymentStrictSend':
      case 'pathPaymentStrictReceive':
      case 'createAccount':
      case 'accountMerge':
        add({ sender, destination: op.destination, kind: op.type, op: i });
        break;
      case 'invokeHostFunction':
        if (op.func.type === 'hostFunctionTypeInvokeContract') tokenCall(op.func.invokeContract, i, add);
        for (const entry of op.auth ?? []) walkInvocation(entry.rootInvocation, i, add);
        break;
    }
  });

  return { transfers: out, memo: memoInput(tx.memo) };
}

function walkInvocation(inv: xdr.SorobanAuthorizedInvocation, op: number, add: (t: Transfer) => void): void {
  if (inv.function.type === 'sorobanAuthorizedFunctionTypeContractFn') tokenCall(inv.function.contractFn, op, add);
  for (const sub of inv.subInvocations) walkInvocation(sub, op, add);
}

function tokenCall(call: xdr.InvokeContractArgs, op: number, add: (t: Transfer) => void): void {
  const name = call.functionName.toString();
  const shape = Object.hasOwn(TOKEN_CALLS, name) ? TOKEN_CALLS[name] : undefined;
  if (!shape) return;
  const args = call.args;
  const sender = scAddress(args[shape[0]]);
  const destination = scAddress(args[shape[1]]);
  if (sender && destination) add({ sender, destination, kind: name as TransferKind, op });
}

function scAddress(v: xdr.ScVal | undefined): string | null {
  if (v?.type !== 'scvAddress') return null;
  try {
    const a = Address.fromScAddress(v.address).toString();
    // Claimable balance (B) and pool (L) addresses are not payees a user can be tricked into.
    return /^[GMCW]/.test(a) ? a : null;
  } catch {
    return null;
  }
}

function hex(v: Uint8Array): string {
  return Array.from(v, (b) => b.toString(16).padStart(2, '0')).join('');
}

function memoInput(memo: Memo): MemoInput {
  const v = memo.value;
  switch (memo.type) {
    case 'id':
      return { type: 'id', value: String(v) };
    case 'text':
      return { type: 'text', value: typeof v === 'string' ? v : new TextDecoder().decode(v as Uint8Array) };
    case 'hash':
    case 'return':
      return { type: memo.type, value: typeof v === 'string' ? v : hex(v as Uint8Array) };
    default:
      return null;
  }
}
