import { useState } from 'react'
import { Fingerprint } from 'lucide-react'
import type { PasskeyOutcome } from '@/lib/passkey.client'
import Card from '@/components/ui/Card'
import { Button } from '@/components/ui/Button'
import ExternalLink from '@/components/ui/ExternalLink'
import { useProtectTargets } from '@/hooks/useDoppelData'
import { usePasskeyWallet } from '@/hooks/usePasskeyWallet'
import { contractUrl, deployments, policyRefusalProof, txUrl } from '@/lib/deployments'
import { shortAddress } from '@/utils/address'

type Pick = 'poisoner' | 'safe'

/** Passkey smart account with the Doppel policy installed. A bad recipient is rejected by the contract, not by this page. */
export default function PasskeyTryit() {
  const wallet = usePasskeyWallet()
  const targets = useProtectTargets()
  const [pick, setPick] = useState<Pick>('poisoner')
  const poisoner = targets.data?.poisoner ?? null
  const safe = targets.data?.safe ?? null
  const recipient = pick === 'poisoner' ? poisoner : safe

  return (
    <Card icon="policy">
      <section aria-label="Passkey smart account" className="flex flex-col gap-5">
        <div>
          <h2 className="t-h3 mb-1 pr-16">Or use a passkey smart account</h2>
          <p className="text-[14px] leading-[1.55] text-fg-3">
            This creates a testnet smart account secured by a passkey on this
            device, with the{' '}
            <ExternalLink href={contractUrl(deployments.policy.id)}>
              Doppel policy
            </ExternalLink>{' '}
            installed next to the OpenZeppelin threshold policy. No browser
            extension needed. The contract itself refuses a poisoned recipient,
            so even a compromised page cannot send one through. Fees are paid by
            our relay.
          </p>
        </div>

        {wallet.contractId ? (
          <div className="flex flex-wrap items-center gap-3">
            <ExternalLink href={contractUrl(wallet.contractId)}>
              <span className="font-mono text-[13px]">
                {shortAddress(wallet.contractId, 6)}
              </span>
            </ExternalLink>
            <Button variant="ghost" size="sm" onClick={() => void wallet.disconnect()}>
              Forget this wallet
            </Button>
          </div>
        ) : (
          <div>
            <Button
              onClick={() => void wallet.create()}
              disabled={wallet.creating || wallet.restoring}
            >
              <Fingerprint className="size-4" aria-hidden />
              {wallet.creating ? 'Creating the wallet' : 'Create a passkey wallet'}
            </Button>
            {wallet.creating ? (
              <p role="status" className="mt-3 text-[13px] text-fg-3">
                Confirm the passkey prompt, then the account deploys on testnet.
                This takes a few seconds.
              </p>
            ) : null}
          </div>
        )}
        {wallet.error ? (
          <p role="alert" className="text-[13px] text-block">
            {wallet.error}
          </p>
        ) : null}

        {wallet.contractId ? (
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault()
              if (recipient) void wallet.pay({ recipient, amountXlm: '1' })
            }}
          >
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-[13px] text-fg-3">Pay 1 testnet XLM to</legend>
              <Choice
                label="A listed poisoner"
                address={poisoner}
                checked={pick === 'poisoner'}
                onSelect={() => setPick('poisoner')}
              />
              <Choice
                label="A safe account"
                address={safe}
                checked={pick === 'safe'}
                onSelect={() => setPick('safe')}
              />
            </fieldset>
            <div>
              <Button type="submit" disabled={!recipient || wallet.paying}>
                {wallet.paying ? 'Waiting for the passkey' : 'Pay with passkey'}
              </Button>
            </div>
          </form>
        ) : null}

        <Result outcome={wallet.outcome} />
      </section>
    </Card>
  )
}

function Choice({
  label,
  address,
  checked,
  onSelect,
}: {
  label: string
  address: string | null
  checked: boolean
  onSelect: () => void
}) {
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-2xl bg-surface p-3 ring-1 ring-line has-[:checked]:ring-2 has-[:checked]:ring-accent">
      <input
        type="radio"
        name="passkey-recipient"
        checked={checked}
        disabled={!address}
        onChange={onSelect}
        aria-label={label}
        className="mt-1"
      />
      <span className="min-w-0">
        <span className="block text-[14px] text-fg-1">{label}</span>
        <span className="block font-mono text-[12.5px] break-all text-fg-3" translate="no">
          {address ?? 'Loading'}
        </span>
      </span>
    </label>
  )
}

function Result({ outcome }: { outcome: PasskeyOutcome | null }) {
  if (!outcome) return null
  if (outcome.status === 'submitted') {
    return (
      <div role="status" className="rounded-2xl bg-go-bg p-4 text-[14px] text-go">
        <p className="font-[550]">The contract allowed it.</p>
        <p className="mt-1">
          Confirmed on testnet:{' '}
          <ExternalLink href={outcome.explorer}>{shortAddress(outcome.hash, 6)}</ExternalLink>
        </p>
      </div>
    )
  }
  if (outcome.status === 'blocked') {
    return (
      <div role="alert" className="rounded-2xl bg-block-bg p-4 text-[14px] text-block">
        <p className="font-[550]">
          Refused by the Doppel policy
          {outcome.name ? `: ${outcome.name}${outcome.code ? ` (#${outcome.code})` : ''}` : ''}
        </p>
        <p className="mt-1">{outcome.reason}</p>
        <p className="mt-1 text-[13px] opacity-80">
          The wallet contract refused the payment while checking its authorization. Nothing was sent. The same refusal,
          forced onto the chain:{' '}
          <ExternalLink href={txUrl(policyRefusalProof)}>failed tx {shortAddress(policyRefusalProof, 6)}</ExternalLink>
        </p>
      </div>
    )
  }
  return (
    <p role="alert" className="text-[13px] text-block">
      {outcome.message}
    </p>
  )
}
