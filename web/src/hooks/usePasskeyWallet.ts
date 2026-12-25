import { createClientOnlyFn } from '@tanstack/react-start'
import { useCallback, useEffect, useRef, useState } from 'react'
import type * as PasskeyLib from '@/lib/passkey.client'
import type { PasskeyOutcome } from '@/lib/passkey.client'
import type { SendInput } from '@/lib/send'

// Client only: the Start compiler removes this body on the server, so the passkey module never enters the server bundle.
const loadPasskeyLib = createClientOnlyFn(() => import('@/lib/passkey.client'))

type Lib = typeof PasskeyLib

export interface PasskeyWallet {
  /** Smart account contract id, once created or restored. */
  contractId: string | null
  /** True while the stored session is being looked up on first render. */
  restoring: boolean
  creating: boolean
  paying: boolean
  outcome: PasskeyOutcome | null
  error: string | null
  create: () => Promise<void>
  pay: (input: SendInput) => Promise<PasskeyOutcome | null>
  disconnect: () => Promise<void>
}

/** Passkey smart account on testnet with the Doppel policy installed. Wallet code loads on first use, so SSR never touches it. */
export function usePasskeyWallet(): PasskeyWallet {
  const lib = useRef<Lib | null>(null)
  const [contractId, setContractId] = useState<string | null>(null)
  const [restoring, setRestoring] = useState(true)
  const [creating, setCreating] = useState(false)
  const [paying, setPaying] = useState(false)
  const [outcome, setOutcome] = useState<PasskeyOutcome | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    lib.current ??= await loadPasskeyLib()
    return lib.current
  }, [])

  useEffect(() => {
    let live = true
    load()
      .then((l) => l.restoreWallet())
      .then((id) => {
        if (live) setContractId(id)
      })
      .catch(() => undefined)
      .finally(() => {
        if (live) setRestoring(false)
      })
    return () => {
      live = false
    }
  }, [load])

  const create = useCallback(async () => {
    setCreating(true)
    setError(null)
    try {
      setContractId((await (await load()).createWallet()).contractId)
    } catch (err) {
      setError(
        err instanceof Error && err.name === 'PasskeyError'
          ? err.message
          : 'Could not create the wallet. Nothing was spent.',
      )
    } finally {
      setCreating(false)
    }
  }, [load])

  const pay = useCallback(
    async (input: SendInput) => {
      if (!contractId) return null
      setPaying(true)
      setOutcome(null)
      try {
        const r = await (await load()).payFromWallet(input)
        setOutcome(r)
        return r
      } finally {
        setPaying(false)
      }
    },
    [contractId, load],
  )

  const disconnect = useCallback(async () => {
    await (await load()).disconnectWallet()
    setContractId(null)
    setOutcome(null)
  }, [load])

  return {
    contractId,
    restoring,
    creating,
    paying,
    outcome,
    error,
    create,
    pay,
    disconnect,
  }
}
