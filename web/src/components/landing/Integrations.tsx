import Marquee from '@/components/ui/Marquee'
import { Container } from '@/components/ui/Panel'

const ITEMS = [
  'Stellar Wallets Kit',
  'Smart Account Kit',
  'OpenZeppelin smart accounts',
  'Soroban',
  'x402 payments',
  'Machine Payments Protocol',
  'Stellar CLI',
  'Horizon',
]

export default function Integrations() {
  return (
    <section aria-label="Works with" className="pt-6 pb-14 md:pt-10 md:pb-20">
      <Container>
        <p className="mb-5 text-center text-[14px] text-fg-3">
          Built to plug into the Stellar stack you already use
        </p>
      </Container>
      <Marquee items={ITEMS} />
    </section>
  )
}
