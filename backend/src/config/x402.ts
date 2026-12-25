import { StrKey } from '@stellar/stellar-sdk';

/** Settings for POST /v1/paid/check, sold over x402. */
export interface X402Config {
  /** G account or C contract that receives the payment. */
  payTo: string;
  network: 'stellar:testnet' | 'stellar:pubnet';
  /** `$0.001` (USDC, the scheme's default asset) or atomic units of `asset`. */
  price: string | { amount: string; asset: string };
  facilitatorUrl: string;
}

export const X402_DEFAULT_FACILITATOR = 'https://x402.org/facilitator';
const USD = /^\$(?:0|[1-9]\d{0,5})(?:\.\d{1,7})?$/;
const ATOMIC = /^[1-9]\d{0,18}$/;

/**
 * Off (null) unless X402_PAY_TO is set. Throws with the variable name on any invalid value,
 * so a typo never starts a paywall that pays the wrong address or charges the wrong amount.
 */
export function parseX402Config(env: Record<string, string | undefined>): X402Config | null {
  const payTo = env.X402_PAY_TO?.trim();
  if (!payTo) return null;
  if (!StrKey.isValidEd25519PublicKey(payTo) && !StrKey.isValidContract(payTo)) {
    throw new Error('X402_PAY_TO must be a G account or C contract address');
  }

  const network = (env.X402_NETWORK?.trim() || 'stellar:testnet') as X402Config['network'];
  if (network !== 'stellar:testnet' && network !== 'stellar:pubnet') {
    throw new Error('X402_NETWORK must be stellar:testnet or stellar:pubnet');
  }

  const asset = env.X402_ASSET?.trim();
  const rawPrice = env.X402_PRICE?.trim();
  let price: X402Config['price'];
  if (asset) {
    if (!StrKey.isValidContract(asset)) throw new Error('X402_ASSET must be a SEP-41 token contract (C...)');
    if (!rawPrice || !ATOMIC.test(rawPrice)) throw new Error('X402_PRICE must be a positive integer in atomic units when X402_ASSET is set');
    price = { amount: rawPrice, asset };
  } else {
    price = rawPrice || '$0.001';
    if (!USD.test(price) || Number(price.slice(1)) <= 0) throw new Error('X402_PRICE must look like $0.001 (USDC) when X402_ASSET is unset');
  }

  const facilitatorUrl = env.X402_FACILITATOR_URL?.trim() || X402_DEFAULT_FACILITATOR;
  let url: URL;
  try {
    url = new URL(facilitatorUrl);
  } catch {
    throw new Error('X402_FACILITATOR_URL must be a URL');
  }
  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new Error('X402_FACILITATOR_URL must be https (http only on loopback)');
  }

  return { payTo, network, price, facilitatorUrl: url.toString().replace(/\/$/, '') };
}
