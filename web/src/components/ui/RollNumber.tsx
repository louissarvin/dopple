import { useEffect, useState } from 'react'
import { formatInt } from '@/utils/time'
import { cnm } from '@/utils/style'

const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]

/** Integer with a slot-machine roll per digit. Rolls in from zero on mount, then on every change. */
export default function RollNumber({
  value,
  className,
}: {
  value: number
  className?: string
}) {
  const [shown, setShown] = useState(0)
  useEffect(() => {
    const id = requestAnimationFrame(() => setShown(value))
    return () => cancelAnimationFrame(id)
  }, [value])

  const text = formatInt(shown)
  return (
    <span className={cnm('inline-flex tabular', className)}>
      <span className="sr-only">{formatInt(value)}</span>
      <span aria-hidden className="inline-flex">
        {[...text].map((ch, i) =>
          /\d/.test(ch) ? (
            <span
              key={`${text.length - i}`}
              className="relative inline-block h-[1.15em] w-[0.6em] overflow-hidden leading-[1.15]"
            >
              <span
                className="absolute inset-x-0 top-0 flex flex-col text-center transition-transform duration-(--dur-roll) ease-(--ease-cubic)"
                style={{ transform: `translateY(${-Number(ch) * 1.15}em)` }}
              >
                {DIGITS.map((d) => (
                  <span key={d} className="h-[1.15em]">
                    {d}
                  </span>
                ))}
              </span>
            </span>
          ) : (
            <span
              key={`${text.length - i}`}
              className="inline-block leading-[1.15]"
            >
              {ch}
            </span>
          ),
        )}
      </span>
    </span>
  )
}
