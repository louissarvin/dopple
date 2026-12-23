import Mark from '@/components/brand/Mark'

/** Route pending state. The mark runs its loop while data loads. */
export default function Loader({ label = 'Loading' }: { label?: string }) {
  return (
    <div
      role="status"
      className="grid min-h-[50vh] place-items-center"
      data-tone="light"
    >
      <div className="flex flex-col items-center gap-4 text-fg-3">
        <Mark mode="loop" className="h-12 w-[60px]" />
        <span className="text-[14px]">{label}</span>
      </div>
    </div>
  )
}
