const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ['day', 86_400],
  ['hour', 3_600],
  ['minute', 60],
  ['second', 1],
]
const rtf = new Intl.RelativeTimeFormat('en', {
  numeric: 'auto',
  style: 'short',
})

/** "5 min. ago" style label from an ISO date. Empty string for unparsable input. */
export function timeAgo(iso: string, now = Date.now()): string {
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return ''
  const diff = Math.round((t - now) / 1000)
  for (const [unit, secs] of units) {
    if (Math.abs(diff) >= secs || unit === 'second')
      return rtf.format(Math.round(diff / secs), unit)
  }
  return ''
}

const date = new Intl.DateTimeFormat('en', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
})
export function formatDate(iso: string): string {
  const t = Date.parse(iso)
  return Number.isNaN(t) ? '' : date.format(t)
}

const int = new Intl.NumberFormat('en-US')
export const formatInt = (n: number) => int.format(n)
