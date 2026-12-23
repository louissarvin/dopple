import Mark from '@/components/brand/Mark'
import { cnm } from '@/utils/style'

export default function Wordmark({
  className,
  animate = false,
}: {
  className?: string
  animate?: boolean
}) {
  return (
    <span className={cnm('inline-flex items-center gap-2.5', className)}>
      <Mark mode={animate ? 'once' : 'static'} className="h-6 w-[30px]" />
      <span className="text-[19px] font-[560] tracking-[-0.04em]">doppel</span>
    </span>
  )
}
