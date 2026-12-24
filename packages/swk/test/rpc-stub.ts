import { Address, Networks, TransactionBuilder, type Transaction } from '@stellar/stellar-sdk';
import { readFileSync } from 'node:fs';
import { TESTNET_REGISTRY } from '@doppel/check/errors';

// Replays raw testnet simulateTransaction answers for is_listed (scripts/capture-registry.ts).
const sim = JSON.parse(readFileSync(new URL('./registry-sim.json', import.meta.url), 'utf8')) as {
  listed: { address: string; response: unknown };
  unlisted: { response: unknown };
};
export const LISTED = sim.listed.address;
export const rpcHits: string[] = [];
let down = false;
export const setRpcDown = (v: boolean) => {
  down = v;
};

export const RPC = Bun.serve({
  port: 0,
  async fetch(req) {
    if (down) return new Response('unavailable', { status: 503 });
    const body = (await req.json()) as { method: string; params: { transaction: string } };
    if (body.method !== 'simulateTransaction') return Response.json({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'method not found' } });
    const tx = TransactionBuilder.fromXDR(body.params.transaction, Networks.TESTNET) as Transaction;
    const op = tx.operations[0];
    if (op?.type !== 'invokeHostFunction' || op.func.type !== 'hostFunctionTypeInvokeContract') throw new Error('unexpected op');
    const arg = op.func.invokeContract.args[0];
    if (arg?.type !== 'scvAddress' || op.func.invokeContract.functionName.toString() !== 'is_listed') throw new Error('unexpected call');
    const addr = Address.fromScAddress(arg.address).toString();
    rpcHits.push(addr);
    return Response.json(addr === LISTED ? sim.listed.response : sim.unlisted.response);
  },
});

export const REG = { contractId: TESTNET_REGISTRY, rpcUrl: `http://localhost:${RPC.port}` };
