import Mark from '@/components/brand/Mark'
import PageShell from '@/components/layout/PageShell'
import { ButtonLink } from '@/components/ui/Button'

export default function NotFound() {
  return (
    <PageShell
      eyebrow="404"
      title="That page is a lookalike."
      lead="It looks like a page here, but nothing lives at this address."
    >
      <div className="flex items-center gap-6">
        <Mark mode="loop" className="h-14 w-[70px]" />
        <ButtonLink to="/">Back home</ButtonLink>
      </div>
    </PageShell>
  )
}
