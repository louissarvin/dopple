import type { ReactNode } from 'react'
import { cnm } from '@/utils/style'

type Tone = 'light' | 'dark' | 'mist'

interface PanelProps {
  tone?: Tone
  id?: string
  className?: string
  children: ReactNode
  /** Rendered behind the content, e.g. a GradientBand. */
  backdrop?: ReactNode
  ariaLabel?: string
  /** Page background theme while this panel crosses the viewport middle. */
  pageTheme?: 'light' | 'dark' | 'accent'
}

const surface: Record<Tone, string> = {
  light: 'bg-white',
  mist: 'bg-[color-mix(in_srgb,var(--color-mist)_55%,white)]',
  dark: 'bg-ink',
}

/** Inset rounded panel. Wrapper keeps the 24px gutter, mobile 8px. */
export default function Panel({
  tone = 'light',
  id,
  className,
  children,
  backdrop,
  ariaLabel,
  pageTheme = 'light',
}: PanelProps) {
  return (
    <section
      id={id}
      aria-label={ariaLabel}
      data-panel
      data-page-theme={pageTheme}
      data-tone={tone === 'dark' ? 'dark' : 'light'}
      className="px-2 pb-2 md:px-6 md:pb-6"
    >
      <div className={cnm('panel', surface[tone], className)}>
        {backdrop}
        {children}
      </div>
    </section>
  )
}

export function Container({
  className,
  children,
}: {
  className?: string
  children: ReactNode
}) {
  return (
    <div
      className={cnm('mx-auto w-full max-w-[1082px] px-5 md:px-12', className)}
    >
      {children}
    </div>
  )
}
