/** Registry `variant` bit flags, as defined by the attestor (backend/src/services/attestation.ts). */
const FLAGS: ReadonlyArray<readonly [number, string]> = [
  [1, 'Strong lookalike (first 4 and last 4 match)'],
  [2, 'Suffix lookalike (last 4 match)'],
  [4, 'Muxed lookalike'],
  [8, 'Copied memo'],
]

export function variantLabels(variant: number): Array<string> {
  return FLAGS.filter(([bit]) => (variant & bit) !== 0).map(
    ([, label]) => label,
  )
}
