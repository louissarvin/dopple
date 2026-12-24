import { Asset, Keypair, Operation, StrKey } from '@stellar/stellar-sdk';
import { OZ, PATHS, XLM_SAC } from './config.ts';
import { invoke } from './chain.ts';
import { deploy, instanceKey, readEntry, upload } from './ledger.ts';
import { log } from './log.ts';

/**
 * Local network only: recreates the shared testnet dependencies from the same wasm bytes
 * (OZ account, Ed25519 verifier, simple threshold) and the native SAC.
 */
export async function bootstrapLocal(payer: Keypair): Promise<void> {
  const account = await upload(payer, PATHS.ozAccountWasm, 'local: upload OZ account wasm');
  const verifierWasm = await upload(payer, PATHS.verifierWasm, 'local: upload Ed25519 verifier wasm');
  const thresholdWasm = await upload(payer, PATHS.thresholdWasm, 'local: upload OZ threshold wasm');
  for (const [name, got, want] of [
    ['account', account.wasmHash, OZ.accountWasm],
    ['verifier', verifierWasm.wasmHash, OZ.verifierWasm],
    ['threshold', thresholdWasm.wasmHash, OZ.thresholdWasm],
  ] as const) {
    if (got.toString('hex') !== want) throw new Error(`local ${name} wasm ${got.toString('hex')} differs from testnet ${want}`);
  }
  OZ.verifier = (await deploy(payer, verifierWasm.wasmHash, [], 'local: deploy Ed25519 verifier')).id;
  OZ.threshold = (await deploy(payer, thresholdWasm.wasmHash, [], 'local: deploy OZ threshold policy')).id;
  if (!(await readEntry(instanceKey(XLM_SAC)))) {
    await invoke(payer, Operation.createStellarAssetContract({ asset: Asset.native() }), 'local: deploy native SAC');
  }
  if (!StrKey.isValidContract(OZ.verifier) || !StrKey.isValidContract(OZ.threshold)) throw new Error('local bootstrap returned bad ids');
  log('local.bootstrap', { verifier: OZ.verifier, threshold: OZ.threshold, xlmSac: XLM_SAC });
}
