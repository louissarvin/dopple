import { Link } from '@tanstack/react-router'
import { motion } from 'motion/react'
import { useState } from 'react'
import GradientBand from '@/components/fx/GradientBand'
import Rise from '@/components/fx/Rise'
import Code from '@/components/ui/Code'
import SectionHead from '@/components/ui/SectionHead'
import Panel, { Container } from '@/components/ui/Panel'
import { spring } from '@/config/motion'
import { cnm } from '@/utils/style'

const TABS = [
  {
    id: 'swk',
    label: 'Wallets Kit',
    blurb:
      'One wrapper per module. BLOCK throws before the wallet opens, WARN asks your onWarn callback.',
    file: 'wallet.ts',
    code: `import { StellarWalletsKit } from '@creit.tech/stellar-wallets-kit';
import { defaultModules } from '@creit.tech/stellar-wallets-kit/modules/utils';
import { withDoppel } from '@doppel/swk';

StellarWalletsKit.init({
  modules: defaultModules().map((m) => withDoppel(m)),
});`,
    foot: 'Decodes payments, path payments, account merges and token transfers, including muxed recipients.',
  },
  {
    id: 'cli',
    label: 'Stellar CLI',
    blurb:
      'A plugin that agents and scripts can gate on. The exit code is the verdict.',
    file: 'terminal',
    code: `stellar doppel check <destination> --from <G|C|alias> --network testnet

# exit 0   GO
# exit 10  WARN
# exit 20  BLOCK
# exit 1   the check could not run, never treated as GO

stellar doppel transfer <stellar token transfer args>`,
    foot: 'transfer refuses BLOCK always, and WARN unless you pass --confirm-warn.',
  },
  {
    id: 'agent',
    label: 'x402 and MPP',
    blurb:
      'Agents pay machines. The guard aborts before a signer is ever called.',
    file: 'agent.ts',
    code: `import { x402Client, wrapFetchWithPayment } from '@x402/fetch';
import { ExactStellarScheme } from '@x402/stellar/exact/client';
import { doppelX402 } from '@doppel/agent/x402';

const client = new x402Client()
  .register('stellar:*', new ExactStellarScheme(signer))
  .onBeforePaymentCreation(doppelX402({ payer: signer.address }));

const pay = wrapFetchWithPayment(fetch, client);`,
    foot: 'doppelMpp wraps @stellar/mpp charge and channel methods the same way.',
  },
] as const

export default function Developers() {
  const [active, setActive] = useState<(typeof TABS)[number]['id']>('swk')
  const tab = TABS.find((t) => t.id === active) ?? TABS[0]

  return (
    <Panel
      id="developers"
      tone="dark"
      backdrop={<GradientBand tone="dark" origin={[0.15, 0]} />}
    >
      <Container className="grid gap-12 py-24 md:py-32 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] lg:gap-16">
        <div>
          <SectionHead
            eyebrow="For developers"
            title="Drop it into a wallet, a script or an agent."
            lead="Doppel is a set of small packages over one shared matcher, so the wallet, the CLI and your agent always agree on the verdict."
          />
          <div
            role="tablist"
            aria-label="Integration"
            className="mt-10 flex flex-col gap-2"
          >
            {TABS.map((t) => {
              const on = t.id === active
              return (
                <button
                  key={t.id}
                  role="tab"
                  id={`tab-${t.id}`}
                  aria-selected={on}
                  aria-controls="dev-panel"
                  type="button"
                  onClick={() => setActive(t.id)}
                  className={cnm(
                    'relative rounded-2xl px-5 py-4 text-left ring-1 transition-[background-color,box-shadow] duration-(--dur-base)',
                    on
                      ? 'ring-line-strong'
                      : 'ring-line [@media(hover:hover)]:hover:bg-sunken',
                  )}
                >
                  {on ? (
                    <motion.span
                      layoutId="dev-tab"
                      transition={spring.ui}
                      className="absolute inset-0 rounded-2xl bg-accent-soft"
                    />
                  ) : null}
                  <span className="relative block text-[17px] font-[480] tracking-[-0.02em] text-fg-1">
                    {t.label}
                  </span>
                  <span className="relative mt-0.5 block text-[14px] text-fg-2">
                    {t.blurb}
                  </span>
                </button>
              )
            })}
          </div>
        </div>

        <Rise delay={0.1} className="lg:pt-2">
          <div id="dev-panel" role="tabpanel" aria-labelledby={`tab-${tab.id}`}>
            <div key={tab.id} className="pop-in">
              <Code code={tab.code} file={tab.file} />
            </div>
            <p className="mt-4 px-1 text-[14px] text-fg-3">{tab.foot}</p>
            {tab.id === 'agent' ? (
              <p className="mt-2 px-1 text-[14px]">
                <Link
                  to="/agents"
                  className="text-accent-text underline-offset-4 [@media(hover:hover)]:hover:underline"
                >
                  Watch an agent wallet run on testnet
                </Link>
              </p>
            ) : null}
          </div>
        </Rise>
      </Container>
    </Panel>
  )
}
