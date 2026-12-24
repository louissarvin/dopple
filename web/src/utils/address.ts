export interface AddressParts {
  head: string
  middle: string
  tail: string
}

/** Split a strkey into the 4+4 characters poisoners imitate and the middle they ignore. */
export function splitAddress(address: string, edge = 4): AddressParts {
  if (address.length <= edge * 2) return { head: address, middle: '', tail: '' }
  return {
    head: address.slice(0, edge),
    middle: address.slice(edge, address.length - edge),
    tail: address.slice(address.length - edge),
  }
}

export function shortAddress(address: string, edge = 4): string {
  if (address.length <= edge * 2 + 1) return address
  return `${address.slice(0, edge)}\u2026${address.slice(-edge)}`
}

/** Count of shared leading and trailing characters between two strkeys. */
export function sharedEdges(
  a: string,
  b: string,
): { pre: number; suf: number } {
  const max = Math.min(a.length, b.length)
  let pre = 0
  while (pre < max && a[pre] === b[pre]) pre++
  let suf = 0
  while (suf < max - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf])
    suf++
  return { pre, suf }
}
