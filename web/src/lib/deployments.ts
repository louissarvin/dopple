import { TESTNET_REGISTRY } from '@doppel/check'
import testnet from '../../../deployments/testnet.json'

const EXPERT = 'https://stellar.expert/explorer/testnet'

export const deployments = {
  network: 'testnet',
  passphrase: testnet.passphrase,
  rpcUrl: 'https://soroban-testnet.stellar.org',
  horizonUrl: 'https://horizon-testnet.stellar.org',
  registry: {
    id: TESTNET_REGISTRY,
    delayLedgers: testnet.contracts.registry.delayLedgers,
    binver: testnet.contracts.registry.binver,
  },
  allowlist: { id: testnet.contracts.allowlist.id },
  policy: {
    id: testnet.contracts.policy.id,
    upgradeDelayLedgers: testnet.contracts.policy.upgradeDelayLedgers,
    binver: testnet.contracts.policy.binver,
  },
  /** Funded testnet account used as the safe recipient in the try-it. */
  safeRecipient: testnet.roles.admin,
  deployedAt: testnet.deployedAt,
  /** Shared OpenZeppelin testnet contracts the passkey wallet uses (smart-account-kit deployment set). */
  oz: {
    accountWasmHash:
      'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1',
    webauthnVerifier:
      'CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F',
    threshold: 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S',
  },
} as const

/** Stellar Registry names for the deployed contracts (testnet, unverified namespace). */
export const registryNames = {
  registry: 'unverified/doppel-registry',
  policy: 'unverified/doppel-policy',
} as const

export const registryPageUrl = (name: string) =>
  `https://testnet.rgstry.xyz/contracts/${name}`

export const resolveCommand = (name: string) =>
  `stellar registry fetch-contract-id ${name} --network testnet`

export const contractUrl = (id: string) => `${EXPERT}/contract/${id}`
export const accountUrl = (id: string) => `${EXPERT}/account/${id}`
export const txUrl = (hash: string) => `${EXPERT}/tx/${hash}`

/** A real FAILED testnet tx where the Doppel policy refused a listed poisoner (error 3903), landed by the e2e proof on 2026-12-24. */
export const policyRefusalProof =
  'd3851c2577b6feda7766b4fb587a1bac59f4791cce2ff34cc3d306dc5157feae'
