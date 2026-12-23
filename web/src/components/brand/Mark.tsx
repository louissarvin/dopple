import { useState } from 'react'
import { cnm } from '@/utils/style'

interface MarkProps {
  className?: string
  /** loop: full attack sequence, once: draw and settle on mount, static: final frame */
  mode?: 'loop' | 'once' | 'static'
  title?: string
}

/** Solid pill and its hollow lookalike twin. Colors come from the surrounding data-tone. */
export default function Mark({ className, mode = 'static', title }: MarkProps) {
  const [replay, setReplay] = useState(0)
  return (
    <span
      className={cnm('mark inline-block', className)}
      data-mode={mode}
      onPointerEnter={
        mode === 'once' ? () => setReplay((n) => n + 1) : undefined
      }
      key={replay}
    >
      <svg
        viewBox="0 0 120 96"
        fill="none"
        className="block h-full w-full"
        role={title ? 'img' : undefined}
        aria-label={title}
        aria-hidden={title ? undefined : true}
      >
        <g className="m-pill">
          <rect
            x="8"
            y="8"
            width="44"
            height="80"
            rx="22"
            fill="var(--mark-solid)"
          />
          <rect
            x="21"
            y="23"
            width="18"
            height="50"
            rx="9"
            fill="var(--mark-core)"
          />
        </g>
        <rect
          className="m-twin"
          x="64"
          y="10"
          width="40"
          height="76"
          rx="20"
          strokeWidth="4"
          pathLength={1}
        />
        <rect
          className="m-twin m-twin-in"
          x="77"
          y="25"
          width="14"
          height="46"
          rx="7"
          strokeWidth="4"
          pathLength={1}
        />
        <rect
          className="m-scan"
          x="54"
          y="0"
          width="3"
          height="96"
          rx="1.5"
          fill="var(--block)"
        />
      </svg>
    </span>
  )
}
