import { motion, useScroll, useTransform } from 'motion/react'
import { useRef } from 'react'
import { ArrowRight } from 'lucide-react'
import { usePrefersReducedMotion } from '@/components/fx/useInViewport'
import Mark from '@/components/brand/Mark'
import GradientBand from '@/components/fx/GradientBand'
import Reveal from '@/components/fx/Reveal'
import { ButtonLink } from '@/components/ui/Button'
import Panel, { Container } from '@/components/ui/Panel'
import HeroStats from '@/components/landing/HeroStats'

export default function Hero() {
  const ref = useRef<HTMLDivElement>(null)
  const reduced = usePrefersReducedMotion()
  // Aave-style slow drift: the haze and the art move less than the page as it scrolls away.
  const { scrollYProgress } = useScroll({
    target: ref,
    offset: ['start start', 'end start'],
  })
  const bandY = useTransform(scrollYProgress, [0, 1], [0, reduced ? 0 : 90])
  const artY = useTransform(scrollYProgress, [0, 1], [0, reduced ? 0 : 60])
  return (
    <Panel
      tone="dark"
      className="min-h-[720px] md:min-h-[800px]"
      backdrop={
        <div ref={ref} aria-hidden className="absolute inset-0 -z-10">
          <motion.div
            style={{ y: bandY, scale: 1.12 }}
            className="absolute inset-0"
          >
            <GradientBand tone="dark" origin={[0.8, 0]} />
          </motion.div>
        </div>
      }
    >
      <motion.div
        style={{ y: artY }}
        className="pointer-events-none absolute inset-0 -z-10"
      >
        <img
          src="/brand/art/hero.webp"
          alt=""
          width={2400}
          height={1357}
          fetchPriority="high"
          decoding="async"
          className="art-in pointer-events-none absolute right-[-4%] bottom-[190px] h-[min(66%,44vw)] w-auto max-w-none opacity-90 [mask-image:linear-gradient(to_right,transparent_0%,transparent_40%,#000_62%),linear-gradient(to_bottom,transparent_0%,#000_30%,#000_84%,transparent_100%)] [mask-composite:intersect] [-webkit-mask-composite:source-in] max-md:right-[-45%] max-md:h-[55%] max-md:opacity-35"
        />
      </motion.div>
      <Container className="relative flex min-h-[inherit] flex-col justify-between pt-20 pb-10 md:pt-24">
        <div className="max-w-[640px]">
          <div className="hero-badge mb-6 inline-flex items-center gap-2.5 rounded-full bg-accent-soft py-1.5 pr-4 pl-2 text-[14px] text-fg-1 ring-1 ring-line">
            <Mark mode="once" className="h-5 w-[25px]" />
            Address poisoning firewall for Stellar
          </div>
          <Reveal
            as="h1"
            className="t-display max-w-[9.5em]"
            text="The address looked right. It wasn't."
            delay={0}
            immediate
            glyph={
              <Mark
                mode="loop"
                className="ml-[0.1em] h-[0.78em] w-[0.98em] align-[-0.05em]"
              />
            }
          />
          <p className="t-lead hero-lead mt-6 max-w-[42ch]">
            Poisoners plant a lookalike in your history that matches the first
            and last four characters. Doppel checks every recipient against your
            real counterparties and a live threat feed before you sign.
          </p>
          <div className="hero-cta mt-9 flex flex-col gap-3 sm:flex-row">
            <ButtonLink to="/check">
              Check an address
              <ArrowRight className="size-4" aria-hidden />
            </ButtonLink>
            <ButtonLink to="/radar" variant="soft">
              Watch the live radar
            </ButtonLink>
          </div>
        </div>
        <div className="hero-stats mt-20">
          <HeroStats />
        </div>
      </Container>
    </Panel>
  )
}
