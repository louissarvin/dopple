import { useInViewport } from '@/components/fx/useInViewport'
import { cnm } from '@/utils/style'

export type IconName =
  | 'wallet'
  | 'policy'
  | 'registry'
  | 'cli'
  | 'agent'
  | 'check'
  | 'radar'
  | 'protect'
  | 'campaign'
  | 'poisoner'
  | 'dust'
  | 'memo'

interface IconProps {
  name: IconName
  /** Pixel size, square. */
  size?: number
  /** Gentle 3px bob. Pauses offscreen. */
  float?: boolean
  /** Greyscale until an ancestor with class "group" is hovered. On by default so every card icon behaves the same. */
  grey?: boolean
  className?: string
}

/** Airbrush icon render. Transparent webp in the brand palette, so it needs no tile behind it. */
export default function Icon({
  name,
  size = 40,
  float,
  grey = true,
  className,
}: IconProps) {
  const { ref, visible } = useInViewport<HTMLSpanElement>('80px')
  return (
    <span
      ref={ref}
      aria-hidden
      data-paused={visible ? undefined : ''}
      className={cnm(
        'inline-block shrink-0 transition-transform duration-(--dur-med) ease-(--ease-expo) motion-safe:group-hover:-translate-y-0.5 motion-safe:group-hover:scale-[1.06]',
        float && 'icon-float',
        className,
      )}
      style={{ width: size, height: size }}
    >
      <img
        src={`/brand/icons/${name}.webp`}
        alt=""
        width={size}
        height={size}
        loading="lazy"
        decoding="async"
        className={cnm(
          'size-full object-contain',
          grey &&
            'opacity-85 [filter:grayscale(1)_brightness(1.35)_contrast(.9)] transition-[filter,opacity] duration-(--dur-base) group-hover:opacity-100 group-hover:[filter:none]',
        )}
      />
    </span>
  )
}
