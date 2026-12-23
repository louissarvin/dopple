import { useInViewport } from '@/components/fx/useInViewport'
import { cnm } from '@/utils/style'

const corner = {
  tl: '-top-16 -left-16',
  tr: '-top-16 -right-16',
  bl: '-bottom-16 -left-16',
  br: '-bottom-16 -right-16',
} as const

/** Soft airbrush spray that breathes from a card corner. Pauses offscreen. */
export default function Glow({
  at = 'tr',
  className,
}: {
  at?: keyof typeof corner
  className?: string
}) {
  const { ref, visible } = useInViewport<HTMLSpanElement>('80px')
  return (
    <span
      ref={ref}
      aria-hidden
      data-paused={visible ? undefined : ''}
      className={cnm(
        'glow pointer-events-none absolute -z-10 size-56 rounded-full opacity-45 blur-3xl transition-[filter] duration-(--dur-med) [background:radial-gradient(closest-side,var(--color-lilac),var(--color-violet)_60%,transparent)] group-hover:brightness-125',
        corner[at],
        className,
      )}
    />
  )
}
