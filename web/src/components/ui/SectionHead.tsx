import type { ReactNode } from 'react'
import Reveal from '@/components/fx/Reveal'
import { cnm } from '@/utils/style'

interface SectionHeadProps {
  eyebrow: string
  title: string
  lead?: ReactNode
  align?: 'left' | 'center'
  /** Inline node after the last word, e.g. the twin mark. */
  glyph?: ReactNode
  className?: string
}

/** The shared section header: eyebrow, word-reveal heading, lead. */
export default function SectionHead({
  eyebrow,
  title,
  lead,
  align = 'left',
  glyph,
  className,
}: SectionHeadProps) {
  return (
    <div
      className={cnm(
        align === 'center' && 'mx-auto text-center',
        'max-w-[760px]',
        className,
      )}
    >
      <p className="t-eyebrow mb-4">{eyebrow}</p>
      <Reveal className="t-h2" text={title} glyph={glyph} />
      {lead ? (
        <p className={cnm('t-lead mt-5', align === 'center' && 'mx-auto')}>
          {lead}
        </p>
      ) : null}
    </div>
  )
}
