const PUBLIC = 'https://stellar.expert/explorer/public'

/** Stellar Expert links for mainnet evidence. Inputs are strkeys and hex hashes, encoded anyway. */
export const publicTxUrl = (hash: string) =>
  `${PUBLIC}/tx/${encodeURIComponent(hash)}`
export const publicAccountUrl = (address: string) =>
  `${PUBLIC}/account/${encodeURIComponent(address)}`
