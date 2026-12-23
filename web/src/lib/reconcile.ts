import type { CheckResponse } from './schemas'

const LISTED = {
  code: 'KNOWN_POISONER',
  severity: 'BLOCK',
  message: 'Destination is listed in the Doppel threat registry on chain',
} as const

/**
 * The registry contract is the source of truth for "listed". When the on-chain read says listed, the feed
 * signal, the reasons and the verdict must agree with it; an off-chain WARN or "detected" never contradicts it.
 */
export function reconcileWithRegistry(r: CheckResponse, listedOnChain: boolean | undefined): CheckResponse {
  const server = r.signals.listedSource === 'registry' || r.signals.registry?.listed === true
  if (!listedOnChain && !server) return r
  const reasons = r.reasons.some((x) => x.code === 'KNOWN_POISONER') ? r.reasons : [LISTED, ...r.reasons]
  return { ...r, verdict: 'BLOCK', reasons, signals: { ...r.signals, listed: true, detected: false } }
}
