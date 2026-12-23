import ExternalLink from '@/components/ui/ExternalLink'
import { usePolicyStory } from '@/hooks/useDoppelData'
import { accountUrl, contractUrl } from '@/lib/deployments'
import { shortAddress } from '@/utils/address'
import { formatInt, timeAgo } from '@/utils/time'

const Row = ({
  label,
  children,
}: {
  label: string
  children: React.ReactNode
}) => (
  <div className="flex items-baseline justify-between gap-4 py-2">
    <dt className="text-fg-3">{label}</dt>
    <dd className="text-right text-fg-1">{children}</dd>
  </div>
)

const yn = (v: boolean) => (v ? 'on' : 'off')

/** Live reads of the policy and registry settings, simulated on testnet. */
export default function PolicyLive() {
  const q = usePolicyStory()
  return (
    <div className="rounded-[24px] bg-surface p-6 ring-1 ring-line">
      <h3 className="text-[18px] font-[480] tracking-[-0.02em] text-fg-1">
        Live contract settings
      </h3>
      <p className="mt-1 text-[13px] text-fg-3">
        {q.data
          ? `Read from testnet ${timeAgo(q.data.readAt)}, ledger ${formatInt(q.data.ledger)}.`
          : 'Read from testnet just now.'}
      </p>
      {q.isPending ? (
        <p className="mt-4 text-[14px] text-fg-3">Reading contracts</p>
      ) : q.isError ? (
        <p className="mt-4 text-[14px] text-warn">
          Stellar testnet RPC is not reachable right now, so live settings are
          unavailable.
        </p>
      ) : (
        <dl className="mt-3 divide-y divide-line text-[14px]">
          <Row label="Policy upgrade delay">
            {formatInt(q.data.policy.upgradeDelay)} ledgers
          </Row>
          <Row label="Policy reads registry">
            <ExternalLink href={contractUrl(q.data.policy.registry)}>
              {shortAddress(q.data.policy.registry, 5)}
            </ExternalLink>
          </Row>
          <Row label="Registry paused">
            {q.data.registry.isPaused ? 'Yes' : 'No'}
          </Row>
          <Row label="Registry delay">
            {formatInt(q.data.registry.delay)} ledgers
          </Row>
          <Row label="Registry attestor">
            <ExternalLink href={accountUrl(q.data.registry.attestor)}>
              {shortAddress(q.data.registry.attestor, 5)}
            </ExternalLink>
          </Row>
          {q.data.policy.sample ? (
            <Row label="Example wallet">
              <ExternalLink href={contractUrl(q.data.policy.sample.account)}>
                {shortAddress(q.data.policy.sample.account, 5)}
              </ExternalLink>
            </Row>
          ) : null}
          {q.data.policy.sample?.params ? (
            <Row label="Its policy params">
              registry {yn(q.data.policy.sample.params.use_registry)}, suffix
              rule {yn(q.data.policy.sample.params.suffix_rule)}, strict{' '}
              {yn(q.data.policy.sample.params.strict)}, all signers{' '}
              {yn(q.data.policy.sample.params.require_all_signers)}
            </Row>
          ) : null}
        </dl>
      )}
    </div>
  )
}
