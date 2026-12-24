import {
  Account,
  Address,
  Asset,
  Keypair,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  xdr,
  type Transaction,
} from '@stellar/stellar-sdk';

export const NETWORK = Networks.TESTNET;

// Live mainnet pairs from packages/check/test/check.test.ts.
// D3: STRONG lookalike (first 4, last 4) that dusted a Mercado Bitcoin wallet 20 s after the real payment.
export const D3_REAL = 'GCHJ2FMFITRIN247AIGCOEKLFJSX66CWVN3PJ5MJRJOVJI3HP7R3MNUC';
export const D3_FAKE = 'GCHJOT7PXE3B2FMVTRDKP5Y2U2FQ4K3ZH22PK5K5XVYNG63TANE4MNUC';
// Census loss #8: suffix-only lookalike (last 4).
export const LOSS8_REAL = 'GBCUHRFJRYFVM3PB5OLPWKRUPYY7LMW3X7GDNVWA3RCGOMGXLHBPX5NT';
export const LOSS8_FAKE = 'GBTOV32BBCH3W4TQR3JJ7FMITLT77XB73QMN5UFZXEIVR3CAU4IZX5NT';
// A legitimate counterparty unrelated to the history above (the D3 Mercado Bitcoin wallet).
export const FRESH = 'GDQE7YHNL7L7M664GJXU5VVEIBTYG44O3PHWVZCZJZQ2FDFO4S2XGAFE';

export const user = Keypair.random();
export const HISTORY = [D3_REAL, LOSS8_REAL];

export const SAC = Asset.native().contractId(NETWORK);
export const ROUTER = StrKey.encodeContract(crypto.getRandomValues(new Uint8Array(32)));

export function build(ops: xdr.Operation[], source = user.publicKey()): Transaction {
  const b = new TransactionBuilder(new Account(source, '1'), { fee: '100', networkPassphrase: NETWORK }).setTimeout(300);
  for (const op of ops) b.addOperation(op);
  return b.build();
}

export const pay = (destination: string) => Operation.payment({ destination, asset: Asset.native(), amount: '10' });

export const addr = (a: string) => nativeToScVal(Address.fromString(a), { type: 'address' });

export function sacTransfer(from: string, to: string): xdr.Operation {
  return Operation.invokeContractFunction({
    contract: SAC,
    function: 'transfer',
    args: [addr(from), addr(to), nativeToScVal(10_000_000n, { type: 'i128' })],
  });
}

const invokeArgs = (contract: string, fn: string, args: xdr.ScVal[]) =>
  new xdr.InvokeContractArgs({ contractAddress: Address.fromString(contract).toScAddress(), functionName: fn, args });

/** A router call whose auth tree authorizes a nested SAC transfer from the user to `to`. */
export function routerSwap(to: string): xdr.Operation {
  const root = invokeArgs(ROUTER, 'swap', [addr(user.publicKey())]);
  const sub = new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      invokeArgs(SAC, 'transfer', [addr(user.publicKey()), addr(to), nativeToScVal(5n, { type: 'i128' })])
    ),
    subInvocations: [],
  });
  const entry = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(root),
      subInvocations: [sub],
    }),
  });
  return Operation.invokeHostFunction({ func: xdr.HostFunction.hostFunctionTypeInvokeContract(root), auth: [entry] });
}
