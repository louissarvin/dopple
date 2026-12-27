import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query'
import type { CheckInput } from '@/lib/inputs'
import { postCheckFn } from '@/lib/api.functions'
import {
  agentProofsQuery,
  campaignQuery,
  campaignsQuery,
  eventsQuery,
  evidenceQuery,
  healthQuery,
  isListedQuery,
  poisonerQuery,
  poisonersQuery,
  policyStoryQuery,
  protectTargetsQuery,
  reportsQuery,
  statsQuery,
  threatQuery,
} from '@/lib/queries'
import { run } from '@/lib/result'

export const useStats = () => useQuery(statsQuery())
export const useHealth = () => useQuery(healthQuery())

/** Infinite lists: `data.pages.flatMap((p) => p.items)`, `fetchNextPage`, `hasNextPage`. */
export const useEvents = (filters: Parameters<typeof eventsQuery>[0] = {}) =>
  useInfiniteQuery(eventsQuery(filters))
export const usePoisoners = (
  filters: Parameters<typeof poisonersQuery>[0] = {},
) => useInfiniteQuery(poisonersQuery(filters))
export const useCampaigns = (
  filters: Parameters<typeof campaignsQuery>[0] = {},
) => useInfiniteQuery(campaignsQuery(filters))

export const usePoisoner = (address: string) => useQuery(poisonerQuery(address))
export const useCampaign = (id: string) => useQuery(campaignQuery(id))
export const useEvidence = (tx: string) => useQuery(evidenceQuery(tx))

/** On-chain testnet registry `is_listed` for one address. Disabled while `address` is null. */
export const useIsListed = (address: string | null) =>
  useQuery({ ...isListedQuery(address ?? ''), enabled: address !== null })

/** A currently listed poisoner (confirmed on chain) and a safe funded recipient, for the /protect try-it. */
export const useProtectTargets = () => useQuery(protectTargetsQuery())

/** POST /v1/check. Call `mutate({ sender, destination, memo? })`; validate with `checkInputSchema` first. */
export const useCheck = () =>
  useMutation({
    mutationFn: async (input: CheckInput) => run(postCheckFn({ data: input })),
  })

/** Registry `threat(addr)`: expiry, first and last seen, variant. Disabled while `address` is null. */
export const useThreat = (address: string | null) =>
  useQuery({ ...threatQuery(address ?? ''), enabled: address !== null })

/** Recent registry report transactions read from Stellar RPC events. */
export const useReports = () => useQuery(reportsQuery())

/** Policy and registry settings read from testnet. */
export const usePolicyStory = () => useQuery(policyStoryQuery())

/** The 13 recorded agent wallet transactions, re-read from testnet on the server. */
export const useAgentProofs = () => useQuery(agentProofsQuery())
