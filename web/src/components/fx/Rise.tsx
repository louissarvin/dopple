import { useEffect, useRef } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { cnm } from '@/utils/style'

interface RiseProps {
  children: ReactNode
  className?: string
  /** Seconds. */
  delay?: number
}

/** Fade and rise once when scrolled into view. Pure CSS transition, so it cannot get stuck hidden. */
export default function Rise({ children, className, delay = 0 }: RiseProps) {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          el.dataset.rise = 'in'
          io.disconnect()
        }
      },
      { rootMargin: '0px 0px -6% 0px' },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [])

  return (
    <div
      ref={ref}
      data-rise=""
      style={{ '--rise-delay': `${delay}s` } as CSSProperties}
      className={cnm(className)}
    >
      {children}
    </div>
  )
}
