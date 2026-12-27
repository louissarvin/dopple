import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query'
import {
  getCampaignFn,
  getCampaignsFn,
  getEventsFn,
  getEvidenceFn,
  getHealthFn,
  getPoisonerFn,
  getPoisonersFn,
  getStatsFn,
} from './api.functions'
import {
  getIsListedFn,
  getPolicyStoryFn,
  getProtectTargetsFn,
  getReportsFn,
  getThreatFn,
} from './chain.functions'
import { getAgentProofsFn } from './agentProofs.functions'
import { run } from './result'
import type { CampaignsInput, EventsInput, PoisonersInput } from './inputs'

type Filters<T> = Omit<T, 'cursor'>

const SECOND = 1000

// Stats refresh server side every minute; polling faster only hits the cached snapshot.
export const statsQuery = () =>
  queryOptions({
    queryKey: ['doppel', 'stats'],
    queryFn: async () => run(getStatsFn()),
    staleTime: 15 * SECOND,
    refetchInterval: 30 * SECOND,
  })

export const healthQuery = () =>
  queryOptions({
    queryKey: ['doppel', 'health'],
    queryFn: async () => run(getHealthFn()),
    staleTime: 15 * SECOND,
    refetchInterval: 30 * SECOND,
    retry: 1,
  })

export const eventsQuery = (filters: Filters<EventsInput> = {}) =>
  infiniteQueryOptions({
    queryKey: ['doppel', 'events', filters],
    queryFn: async ({ pageParam }) =>
      run(
        getEventsFn({
          data: { ...filters, ...(pageParam ? { cursor: pageParam } : {}) },
        }),
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: 10 * SECOND,
    refetchInterval: 20 * SECOND,
    maxPages: 10,
  })

export const poisonersQuery = (filters: Filters<PoisonersInput> = {}) =>
  infiniteQueryOptions({
    queryKey: ['doppel', 'poisoners', filters],
    queryFn: async ({ pageParam }) =>
      run(
        getPoisonersFn({
          data: { ...filters, ...(pageParam ? { cursor: pageParam } : {}) },
        }),
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: 30 * SECOND,
    refetchInterval: 60 * SECOND,
    maxPages: 10,
  })

export const campaignsQuery = (filters: Filters<CampaignsInput> = {}) =>
  infiniteQueryOptions({
    queryKey: ['doppel', 'campaigns', filters],
    queryFn: async ({ pageParam }) =>
      run(
        getCampaignsFn({
          data: { ...filters, ...(pageParam ? { cursor: pageParam } : {}) },
        }),
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: 60 * SECOND,
    refetchInterval: 120 * SECOND,
  })

export const poisonerQuery = (address: string) =>
  queryOptions({
    queryKey: ['doppel', 'poisoner', address],
    queryFn: async () => run(getPoisonerFn({ data: { address } })),
    staleTime: 30 * SECOND,
    refetchInterval: 60 * SECOND,
  })

export const campaignQuery = (id: string) =>
  queryOptions({
    queryKey: ['doppel', 'campaign', id],
    queryFn: async () => run(getCampaignFn({ data: { id } })),
    staleTime: 60 * SECOND,
    refetchInterval: 120 * SECOND,
  })

export const evidenceQuery = (tx: string) =>
  queryOptions({
    queryKey: ['doppel', 'evidence', tx],
    queryFn: async () => run(getEvidenceFn({ data: { tx } })),
    staleTime: Infinity,
  })

export const isListedQuery = (address: string) =>
  queryOptions({
    queryKey: ['doppel', 'is-listed', address],
    queryFn: async () => run(getIsListedFn({ data: { address } })),
    staleTime: 60 * SECOND,
  })

export const protectTargetsQuery = () =>
  queryOptions({
    queryKey: ['doppel', 'protect-targets'],
    queryFn: async () => run(getProtectTargetsFn()),
    staleTime: 60 * SECOND,
  })

export const threatQuery = (address: string) =>
  queryOptions({
    queryKey: ['doppel', 'threat', address],
    queryFn: async () => run(getThreatFn({ data: { address } })),
    staleTime: 60 * SECOND,
  })

export const reportsQuery = () =>
  queryOptions({
    queryKey: ['doppel', 'reports'],
    queryFn: async () => run(getReportsFn()),
    staleTime: 15 * SECOND,
    refetchInterval: 30 * SECOND,
  })

export const policyStoryQuery = () =>
  queryOptions({
    queryKey: ['doppel', 'policy-story'],
    queryFn: async () => run(getPolicyStoryFn()),
    staleTime: 60 * SECOND,
  })

export const agentProofsQuery = () =>
  queryOptions({
    queryKey: ['doppel', 'agent-proofs'],
    queryFn: async () => run(getAgentProofsFn()),
    staleTime: 5 * 60 * SECOND,
    retry: 1,
  })
