import { Address, Networks, TransactionBuilder, nativeToScVal, xdr, type Transaction } from '@stellar/stellar-sdk';

// Live mainnet lookalike pair (packages/check/test/check.test.ts): FAKE shares the first and last 4 characters.
export const D3_REAL = 'GCHJ2FMFITRIN247AIGCOEKLFJSX66CWVN3PJ5MJRJOVJI3HP7R3MNUC';
export const D3_FAKE = 'GCHJOT7PXE3B2FMVTRDKP5Y2U2FQ4K3ZH22PK5K5XVYNG63TANE4MNUC';
/** A paying account whose history holds only D3_REAL. */
export const PAYER = 'GDQE7YHNL7L7M664GJXU5VVEIBTYG44O3PHWVZCZJZQ2FDFO4S2XGAFE';
export const history = () => [D3_REAL];

/** The address the recorded swk registry fixture lists (packages/swk/test/registry-sim.json). */
export const LISTED = 'GB2LGH2IPYP5ZTMIIUC2RTQ5XQRD5MZBLMNMBXQCB6RYZVODOEKI27UL';
export const THREAT = { expires: 6933413, first_seen: 6415013, last_seen: 6415013, variant: 1 };

/** Soroban RPC stand-in for the registry: answers is_listed and threat by simulation, as the real RPC does. */
export const rpcCalls: string[] = [];
const rpc = Bun.serve({
  port: 0,
  async fetch(req) {
    const body = (await req.json()) as { id: number; params: { transaction: string } };
    const tx = TransactionBuilder.fromXDR(body.params.transaction, Networks.TESTNET) as Transaction;
    const op = tx.operations[0];
    if (op?.type !== 'invokeHostFunction') throw new Error('unexpected op');
    if (op.func.type !== 'hostFunctionTypeInvokeContract') throw new Error('unexpected host function');
    const call = op.func.invokeContract;
    const fn = call.functionName.toString();
    const who = Address.fromScVal(call.args[0]!).toString();
    rpcCalls.push(fn);
    let ret: xdr.ScVal;
    if (fn === 'is_listed') ret = xdr.ScVal.scvBool(who === LISTED);
    else if (fn === 'threat') ret = who === LISTED ? nativeToScVal(THREAT, { type: { expires: ['symbol', 'u32'], first_seen: ['symbol', 'u32'], last_seen: ['symbol', 'u32'], variant: ['symbol', 'u32'] } }) : xdr.ScVal.scvVoid();
    else return Response.json({ jsonrpc: '2.0', id: body.id, result: { error: `HostError: ${fn} not served`, latestLedger: 1 } });
    return Response.json({ jsonrpc: '2.0', id: body.id, result: { results: [{ auth: [], xdr: ret.toXDR('base64') }], latestLedger: 1 } });
  },
});
export const RPC = `http://localhost:${rpc.port}`;
/** A port nothing listens on. */
export const DOWN = 'http://127.0.0.1:9';
