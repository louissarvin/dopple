import { Link } from '@tanstack/react-router'
import type { IconName } from '@/components/ui/Icon'
import Wordmark from '@/components/brand/Wordmark'
import GradientBand from '@/components/fx/GradientBand'
import Reveal from '@/components/fx/Reveal'
import StatusPill from '@/components/layout/StatusPill'
import { ButtonLink } from '@/components/ui/Button'
import Icon from '@/components/ui/Icon'
import Panel, { Container } from '@/components/ui/Panel'
import { contractUrl, deployments } from '@/lib/deployments'

const external =
  'text-fg-2 transition-colors [@media(hover:hover)]:hover:text-fg-1'

export default function Footer() {
  return (
    <Panel
      pageTheme="accent"
      tone="dark"
      backdrop={<GradientBand tone="dark" origin={[0.5, 0]} />}
    >
      <Container className="pt-24 pb-10 md:pt-32">
        <div className="flex flex-col items-center text-center">
          <Reveal
            as="h2"
            className="t-display max-w-[16ch]"
            text="Check before you send."
          />
          <p className="t-lead mt-5 max-w-[46ch]">
            Paste the address you are about to pay. Doppel tells you if it is
            imitating someone you already trust.
          </p>
          <div className="mt-8 flex flex-col gap-3 sm:flex-row">
            <ButtonLink to="/check">Check an address</ButtonLink>
            <ButtonLink to="/protect" variant="soft">
              Try the wallet guard
            </ButtonLink>
          </div>
        </div>

        <div className="mt-24 grid gap-10 border-t border-line pt-10 md:grid-cols-[1.4fr_1fr_1fr_1fr]">
          <div className="flex flex-col items-start gap-4">
            <Wordmark />
            <p className="max-w-[28ch] text-[14px] text-fg-3">
              An address poisoning firewall for Stellar. Mainnet data, testnet
              registry live.
            </p>
            <StatusPill />
          </div>
          <FooterCol title="Product" icon="check">
            <Link to="/check" className={external}>
              Check
            </Link>
            <Link to="/radar" className={external}>
              Radar
            </Link>
            <Link to="/protect" className={external}>
              Protect
            </Link>
          </FooterCol>
          <FooterCol title="Build" icon="cli">
            <Link to="/" hash="developers" className={external}>
              Wallets Kit guard
            </Link>
            <Link to="/" hash="developers" className={external}>
              Stellar CLI plugin
            </Link>
            <Link to="/" hash="developers" className={external}>
              Agent payments
            </Link>
          </FooterCol>
          <FooterCol title="On chain (testnet)" icon="registry">
            <a
              href={contractUrl(deployments.registry.id)}
              target="_blank"
              rel="noopener noreferrer"
              className={external}
            >
              Threat registry
            </a>
            <a
              href={contractUrl(deployments.policy.id)}
              target="_blank"
              rel="noopener noreferrer"
              className={external}
            >
              Smart account policy
            </a>
          </FooterCol>
        </div>

        <p className="mt-12 text-[13px] text-fg-4">
          Doppel flags likely address poisoning from public ledger data. It can
          be wrong, so read the evidence before you decide.
        </p>
      </Container>
    </Panel>
  )
}

function FooterCol({
  title,
  icon,
  children,
}: {
  title: string
  icon: IconName
  children: React.ReactNode
}) {
  return (
    <div className="group flex flex-col items-start gap-3 text-[14px]">
      <p className="flex items-center gap-2 font-[450] text-accent-text">
        <Icon name={icon} size={28} />
        {title}
      </p>
      {children}
    </div>
  )
}
