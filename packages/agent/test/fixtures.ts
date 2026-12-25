import { readFileSync } from 'node:fs';
import { Address, Networks, TransactionBuilder, nativeToScVal, type Transaction } from '@stellar/stellar-sdk';

// Live mainnet lookalike pairs (packages/check/test/check.test.ts).
export const D3_REAL = 'GCHJ2FMFITRIN247AIGCOEKLFJSX66CWVN3PJ5MJRJOVJI3HP7R3MNUC';
export const D3_FAKE = 'GCHJOT7PXE3B2FMVTRDKP5Y2U2FQ4K3ZH22PK5K5XVYNG63TANE4MNUC';
export const LOSS8_REAL = 'GBCUHRFJRYFVM3PB5OLPWKRUPYY7LMW3X7GDNVWA3RCGOMGXLHBPX5NT';
export const LOSS8_FAKE = 'GBTOV32BBCH3W4TQR3JJ7FMITLT77XB73QMN5UFZXEIVR3CAU4IZX5NT';
export const history = () => [D3_REAL, LOSS8_REAL];

// Soroban RPC stand-in: replays the recorded testnet is_listed answers and serves a channel's `to()`.
const sim = JSON.parse(readFileSync(new URL('../../swk/test/registry-sim.json', import.meta.url), 'utf8')) as {
  listed: { address: string; response: { result: Record<string, unknown> } };
  unlisted: { response: { result: Record<string, unknown> } };
};
export const LISTED = sim.listed.address;
export const channelRecipients = new Map<string, string>();
export const channelTokens = new Map<string, string>();
export const rpcCalls: string[] = [];
export const rpc = Bun.serve({
  port: 0,
  async fetch(req) {
    const body = (await req.json()) as { id: number; method: string; params: { transaction: string } };
    // This package runs @stellar/mpp's SDK 15, whose XDR accessors are methods.
    const tx = TransactionBuilder.fromXDR(body.params.transaction, Networks.TESTNET) as Transaction;
    const op = tx.operations[0];
    if (op?.type !== 'invokeHostFunction') throw new Error('unexpected op');
    const call = op.func.invokeContract();
    const fn = call.functionName().toString();
    const contract = Address.fromScAddress(call.contractAddress()).toString();
    rpcCalls.push(fn);
    if (fn === 'is_listed') {
      const arg = call.args()[0];
      const who = arg ? Address.fromScVal(arg).toString() : '';
      return Response.json(who === LISTED ? sim.listed.response : sim.unlisted.response);
    }
    const to = fn === 'to' ? channelRecipients.get(contract) : fn === 'token' ? channelTokens.get(contract) : undefined;
    if (to) {
      const retval = nativeToScVal(Address.fromString(to), { type: 'address' }).toXDR('base64');
      return Response.json({ jsonrpc: '2.0', id: body.id, result: { ...sim.unlisted.response.result, results: [{ auth: [], xdr: retval }] } });
    }
    return Response.json({ jsonrpc: '2.0', id: body.id, result: { error: `HostError: ${fn} not served by the test RPC`, latestLedger: 1 } });
  },
});
export const RPC = `http://localhost:${rpc.port}`;
export const registry = { rpcUrl: RPC };

