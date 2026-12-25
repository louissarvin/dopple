import { createClientOnlyFn } from '@tanstack/react-start'
import { useCallback, useEffect, useRef, useState } from 'react'
import type * as WalletLib from '@/lib/wallet.client'
import type { FindingInfo, SendInput, SendOutcome } from '@/lib/send'
import { messageOf } from '@/lib/result'

// Client only: the Start compiler removes this body on the server, so the wallet module never enters the server bundle.
const loadWalletLib = createClientOnlyFn(() => import('@/lib/wallet.client'))

type WalletModule = typeof WalletLib

export interface ProtectWallet {
  address: string | null
  connecting: boolean
  sending: boolean
  funding: boolean
  /** Last send result; cleared by the next send. */
  outcome: SendOutcome | null
  /** Set while a WARN waits for the user. Answer with answerWarning. */
  pendingWarning: FindingInfo | null
  error: string | null
  connect: () => Promise<void>
  disconnect: () => Promise<void>
  /** Funds the connected account from the testnet faucet. */
  fund: () => Promise<boolean>
  send: (input: SendInput) => Promise<SendOutcome | null>
  answerWarning: (proceed: boolean) => void
}

/** Wallet try-it for /protect on testnet. Wallet code loads on first use, so SSR never touches it. */
export function useProtectWallet(): ProtectWallet {
  const mod = useRef<WalletModule | null>(null)
  const warning = useRef<((proceed: boolean) => void) | null>(null)
  const [address, setAddress] = useState<string | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [sending, setSending] = useState(false)
  const [funding, setFunding] = useState(false)
  const [outcome, setOutcome] = useState<SendOutcome | null>(null)
  const [pendingWarning, setPendingWarning] = useState<FindingInfo | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(
    () => () => {
      warning.current?.(false)
    },
    [],
  )

  const load = useCallback(async () => {
    mod.current ??= await loadWalletLib()
    mod.current.setWarnHandler(
      (f) =>
        new Promise<boolean>((resolve) => {
          warning.current = (proceed) => {
            warning.current = null
            setPendingWarning(null)
            resolve(proceed)
          }
          setPendingWarning(f)
        }),
    )
    return mod.current
  }, [])

  const connect = useCallback(async () => {
    setConnecting(true)
    setError(null)
    try {
      setAddress(await (await load()).connect())
    } catch (err) {
      setError(messageOf(err, 'Could not connect the wallet.'))
    } finally {
      setConnecting(false)
    }
  }, [load])

  const disconnect = useCallback(async () => {
    await (await load()).disconnect()
    setAddress(null)
    setOutcome(null)
  }, [load])

  const fund = useCallback(async () => {
    if (!address) return false
    setFunding(true)
    setError(null)
    try {
      const ok = await (await load()).fundWithFriendbot(address)
      if (!ok)
        setError(
          'The testnet faucet did not fund this account. It may already be funded.',
        )
      return ok
    } catch {
      setError('Could not reach the testnet faucet.')
      return false
    } finally {
      setFunding(false)
    }
  }, [address, load])

  const send = useCallback(
    async (input: SendInput) => {
      if (!address) return null
      setSending(true)
      setOutcome(null)
      try {
        const result = await (await load()).sendPayment(address, input)
        setOutcome(result)
        return result
      } finally {
        setSending(false)
      }
    },
    [address, load],
  )

  const answerWarning = useCallback(
    (proceed: boolean) => warning.current?.(proceed),
    [],
  )

  return {
    address,
    connecting,
    sending,
    funding,
    outcome,
    pendingWarning,
    error,
    connect,
    disconnect,
    fund,
    send,
    answerWarning,
  }
}
