import { createFileRoute } from '@tanstack/react-router'
import PageShell from '@/components/layout/PageShell'
import PolicyStory from '@/components/protect/PolicyStory'
import Tryit from '@/components/protect/Tryit'
import PasskeyTryit from '@/components/data/PasskeyTryit'

export const Route = createFileRoute('/protect')({
  head: () => ({ meta: [{ title: 'Protect | Doppel' }] }),
  component: ProtectPage,
})

function ProtectPage() {
  return (
    <>
      <PageShell
        eyebrow="Protect"
        title="Watch it stop a bad payment."
        lead="Connect a testnet wallet wrapped with the Doppel guard and try to pay a real listed poisoner. The block happens before your wallet is asked to sign."
      >
        <Tryit />
        <div className="mt-6">
          <PasskeyTryit />
        </div>
      </PageShell>
      <PolicyStory />
    </>
  )
}
