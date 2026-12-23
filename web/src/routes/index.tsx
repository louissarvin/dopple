import { createFileRoute } from '@tanstack/react-router'
import Developers from '@/components/landing/Developers'
import Faq from '@/components/landing/Faq'
import Hero from '@/components/landing/Hero'
import Integrations from '@/components/landing/Integrations'
import Layers from '@/components/landing/Layers'
import Numbers from '@/components/landing/Numbers'
import PoisonDemo from '@/components/landing/PoisonDemo'

export const Route = createFileRoute('/')({ component: Landing })

function Landing() {
  return (
    <main>
      <div className="pt-16 min-[980px]:pt-[82px]">
        <Hero />
      </div>
      <Integrations />
      <PoisonDemo />
      <Layers />
      <Numbers />
      <Developers />
      <Faq />
    </main>
  )
}
