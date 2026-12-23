import type { PoisonEvent } from './schemas'

export interface EventGroup {
  key: string
  target: string
  imitates: string
  pre: number
  suf: number
  count: number
  /** ISO times of the oldest and newest event in the group. */
  first: string
  last: string
  variants: Array<string>
  /** Newest event's mainnet tx, as a sample. */
  txHash: string
}

/** Collapses events that hit the same target with the same twin, newest group first. */
export function groupEvents(
  events: ReadonlyArray<PoisonEvent>,
): Array<EventGroup> {
  const groups = new Map<string, EventGroup>()
  for (const e of events) {
    const key = `${e.target}|${e.imitates}`
    const g = groups.get(key)
    if (!g) {
      groups.set(key, {
        key,
        target: e.target,
        imitates: e.imitates,
        pre: e.pre,
        suf: e.suf,
        count: 1,
        first: e.ts,
        last: e.ts,
        variants: [e.variant],
        txHash: e.txHash,
      })
      continue
    }
    g.count += 1
    if (Date.parse(e.ts) < Date.parse(g.first)) g.first = e.ts
    if (Date.parse(e.ts) > Date.parse(g.last)) {
      g.last = e.ts
      g.txHash = e.txHash
    }
    if (!g.variants.includes(e.variant)) g.variants.push(e.variant)
  }
  return [...groups.values()].sort(
    (a, b) => Date.parse(b.last) - Date.parse(a.last),
  )
}
