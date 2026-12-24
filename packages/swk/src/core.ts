// Wallet-kit-free entry: the CLI and agent guards use this without smart-account-kit or SWK.
export {
  createAssessor,
  createGuard,
  createRecipientGuard,
  enforce,
  type AssessContext,
  type Assessment,
  type CheckOptions,
  type DoppelOptions,
} from './assess.ts';
export {
  DoppelError,
  DoppelBlockedError,
  DoppelWarningDeclinedError,
  DoppelCheckError,
  type DoppelErrorCode,
  type DoppelFinding,
} from './errors.ts';
export { horizonHistory, type HistoryProvider, type HistoryContext, type HorizonHistoryOptions, type ApiOptions } from './sources.ts';
export { registryLookup, simulateView, TESTNET_RPC, type RegistryOptions, type ListedLookup, type ViewCall } from './registry.ts';
export { decodeTransfers, type Transfer, type TransferKind, type DecodedTransfers } from './transfers.ts';
