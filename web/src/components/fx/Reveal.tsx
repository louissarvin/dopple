import { useEffect, useRef } from 'react'
import type { CSSProperties, ElementType, ReactNode } from 'react'
import { stagger } from '@/config/motion'

interface RevealProps {
  text: string
  as?: ElementType
  className?: string
  /** Inline node after the last word, e.g. the animated mark. */
  glyph?: ReactNode
  /** Seconds before the first word starts. */
  delay?: number
  /** Start at first paint from the server HTML, with no hydration needed. For above-the-fold headings. */
  immediate?: boolean
}

/**
 * Word-by-word heading reveal, driven by CSS. Full text stays readable for assistive tech and no-JS.
 * Below the fold it starts once the heading is 40% visible.
 */
export default function Reveal({
  text,
  as: Tag = 'h2',
  className,
  glyph,
  delay = stagger.wordStart,
  immediate = false,
}: RevealProps) {
  const ref = useRef<HTMLElement>(null)
  const words = text.split(' ')

  useEffect(() => {
    const el = ref.current
    if (!el || immediate) return
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          el.dataset.in = ''
          io.disconnect()
        }
      },
      { threshold: 0.4 },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [immediate])

  const word = (i: number): CSSProperties => ({ '--i': i }) as CSSProperties

  return (
    <Tag
      ref={ref}
      data-in={immediate ? '' : undefined}
      className={className}
      style={
        { perspective: '600px', '--rw-start': `${delay}s` } as CSSProperties
      }
    >
      <span className="sr-only">{text}</span>
      <span aria-hidden>
        {words.map((w, i) => (
          <span key={`${w}-${i}`}>
            <span className="rw" style={word(i)}>
              {w}
            </span>
            {i < words.length - 1 ? ' ' : null}
          </span>
        ))}
        {glyph ? (
          <span className="rw" style={word(words.length)}>
            {' '}
            {glyph}
          </span>
        ) : null}
      </span>
    </Tag>
  )
}
