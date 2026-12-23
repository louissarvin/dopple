import { cnm } from '@/utils/style'

interface AddressProps {
  value: string
  /** Characters to highlight at each edge. Poisoners imitate the first and last 4. */
  pre?: number
  suf?: number
  /** Show only the highlighted edges with an ellipsis. */
  short?: boolean
  /** Lights the edge characters: glow and a 1.5px lift, 0 to 1 over .2s. */
  lit?: boolean
  className?: string
}

/** Mono address with the first and last characters emphasised, the part a lookalike copies. */
export default function Address({
  value,
  pre = 4,
  suf = 4,
  short,
  lit,
  className,
}: AddressProps) {
  const head = Math.max(0, Math.min(pre, value.length))
  const tail = Math.max(0, Math.min(suf, value.length - head))
  const mid = value.slice(head, value.length - tail)
  return (
    <span
      className={cnm(
        'font-mono text-[0.92em] tracking-normal break-all',
        className,
      )}
      translate="no"
    >
      <span
        className={cnm(
          'inline-block rounded-[4px] bg-accent-soft px-[1px] font-[560] text-accent-text transition-[text-shadow,transform] duration-(--dur-base) ease-out',
          lit &&
            '-translate-y-[1.5px] [text-shadow:0_0_6px_color-mix(in_srgb,var(--accent-text)_70%,transparent),0_0_14px_color-mix(in_srgb,var(--accent-text)_45%,transparent),0_0_28px_color-mix(in_srgb,var(--accent-text)_25%,transparent)]',
        )}
      >
        {value.slice(0, head)}
      </span>
      {short ? (
        <span className="px-0.5 text-fg-4">{'\u2026'}</span>
      ) : (
        <span className="text-fg-3">{mid}</span>
      )}
      <span
        className={cnm(
          'inline-block rounded-[4px] bg-accent-soft px-[1px] font-[560] text-accent-text transition-[text-shadow,transform] duration-(--dur-base) ease-out',
          lit &&
            '-translate-y-[1.5px] [text-shadow:0_0_6px_color-mix(in_srgb,var(--accent-text)_70%,transparent),0_0_14px_color-mix(in_srgb,var(--accent-text)_45%,transparent),0_0_28px_color-mix(in_srgb,var(--accent-text)_25%,transparent)]',
        )}
      >
        {value.slice(value.length - tail)}
      </span>
    </span>
  )
}
