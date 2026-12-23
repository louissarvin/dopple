import GradientBand from '@/components/fx/GradientBand'
import Rise from '@/components/fx/Rise'
import Card from '@/components/ui/Card'
import ExternalLink from '@/components/ui/ExternalLink'
import SectionHead from '@/components/ui/SectionHead'
import Panel, { Container } from '@/components/ui/Panel'
import { POLICY_REJECTS } from '@/data/policyErrors'
import CopyButton from '@/components/ui/CopyButton'
import PolicyLive from '@/components/data/PolicyLive'
import {
  contractUrl,
  deployments,
  registryNames,
  registryPageUrl,
  resolveCommand,
} from '@/lib/deployments'

export default function PolicyStory() {
  const rows = [
    {
      icon: 'registry' as const,
      name: 'Threat registry',
      id: deployments.registry.id,
      regName: registryNames.registry,
      note: `Read with is_listed. Listings have a ${deployments.registry.delayLedgers.toLocaleString('en-US')} ledger admin delay.`,
    },
    {
      icon: 'policy' as const,
      name: 'Smart account policy',
      id: deployments.policy.id,
      regName: registryNames.policy,
      note: 'An OpenZeppelin smart account policy. Installs next to the threshold policy and can only block.',
    },
  ]
  return (
    <Panel
      id="policy"
      tone="mist"
      backdrop={<GradientBand tone="light" origin={[0.85, 0]} />}
    >
      <Container className="grid gap-12 py-24 md:py-32 lg:grid-cols-2 lg:gap-16">
        <div>
          <SectionHead
            eyebrow="On-chain policy"
            title="When the front end cannot be trusted, the account says no."
            lead="The wallet guard lives in the app. The policy lives in the account, so a swapped recipient fails on chain even if the app was compromised."
          />
          <ul className="mt-8 flex flex-col gap-2">
            {POLICY_REJECTS.map((r) => (
              <li
                key={r.code}
                className="flex items-baseline gap-3 rounded-2xl bg-surface px-4 py-3 ring-1 ring-line"
              >
                <span className="font-mono text-[13px] text-block">
                  #{r.code}
                </span>
                <span className="text-[15px] text-fg-1">{r.name}</span>
                <span className="text-[14px] text-fg-3">{r.note}</span>
              </li>
            ))}
          </ul>
        </div>
        <Rise delay={0.1} className="flex flex-col gap-4">
          {rows.map((r) => (
            <Card
              key={r.id}
              icon={r.icon}
              className="rounded-[24px] p-6 md:p-6"
            >
              <p className="text-[13px] text-fg-3">Stellar testnet</p>
              <h3 className="mt-1 text-[20px] font-[480] tracking-[-0.025em] text-fg-1">
                {r.name}
              </h3>
              <p className="mt-3 font-mono text-[12.5px] break-all text-fg-2">
                {r.id}
              </p>
              <p className="mt-3 text-[14px] text-fg-3">{r.note}</p>
              <div className="mt-4 flex items-center justify-between gap-3 rounded-2xl bg-sunken py-1.5 pr-1.5 pl-4">
                <code className="min-w-0 py-1.5 text-[12px] leading-[1.5] break-all text-fg-2">
                  {resolveCommand(r.regName)}
                </code>
                <CopyButton
                  value={resolveCommand(r.regName)}
                  label="Copy resolve command"
                />
              </div>
              <p className="mt-3 text-[13px] text-fg-3">
                Stellar Registry name{' '}
                <ExternalLink href={registryPageUrl(r.regName)}>
                  {r.regName}
                </ExternalLink>
              </p>
              <div className="mt-3">
                <ExternalLink href={contractUrl(r.id)}>
                  View on Stellar Expert
                </ExternalLink>
              </div>
            </Card>
          ))}
          <PolicyLive />
          <p className="px-1 text-[14px] leading-[1.55] text-fg-3">
            This page tries the wallet layer in your browser. The policy is
            exercised on testnet by the repo demo:{' '}
            <code className="text-fg-2">bun run demo</code> installs it on a
            smart account and lands blocked transactions, and{' '}
            <code className="text-fg-2">bun run verify</code> rechecks the
            results without any keys.
          </p>
        </Rise>
      </Container>
    </Panel>
  )
}
