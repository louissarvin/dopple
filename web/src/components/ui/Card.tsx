import type { ComponentProps } from 'react'
import type { IconName } from '@/components/ui/Icon'
import Glow from '@/components/fx/Glow'
import Icon from '@/components/ui/Icon'
import { cnm } from '@/utils/style'

interface CardProps extends ComponentProps<'div'> {
  /** Airbrush icon in the top right, with a breathing glow behind the card. */
  icon?: IconName
  glow?: boolean
}

/** The one card surface: hairline ring, radius 28, optional airbrush glow and icon. */
export default function Card({
  children,
  className,
  icon,
  glow = true,
  ...rest
}: CardProps) {
  return (
    <div
      className={cnm(
        'hair group relative isolate overflow-hidden rounded-[24px] bg-surface p-6 md:p-8',
        className,
      )}
      {...rest}
    >
      {glow ? <Glow at="tr" /> : null}
      {icon ? (
        <Icon
          name={icon}
          size={56}
          float
          className="absolute top-5 right-5 md:top-6 md:right-6"
        />
      ) : null}
      {children}
    </div>
  )
}
