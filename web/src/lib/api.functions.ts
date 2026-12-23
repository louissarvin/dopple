import { createServerFn } from '@tanstack/react-start'
import {
  addressInputSchema,
  campaignIdInputSchema,
  campaignsInputSchema,
  checkInputSchema,
  eventsInputSchema,
  poisonersInputSchema,
  txInputSchema,
} from './inputs'
import {
  campaignDetailSchema,
  campaignItemSchema,
  checkResponseSchema,
  eventSchema,
  evidenceSchema,
  healthSchema,
  pageSchema,
  poisonerDetailSchema,
  poisonerItemSchema,
  statsSchema,
} from './schemas'
import { SLOW_TIMEOUT_MS, callApi } from './api.server'
import type { z } from 'zod'
import { env } from '@/env'

const base = () => env.DOPPEL_API_URL
const get = <TSchema extends z.ZodType>(
  path: string,
  schema: TSchema,
  query?: Record<string, string | number | undefined>,
  timeoutMs?: number,
) => callApi({ baseUrl: base(), path, schema, query, timeoutMs })

export const getStatsFn = createServerFn({ method: 'GET' }).handler(() =>
  get('/v1/stats', statsSchema, undefined, SLOW_TIMEOUT_MS),
)

// Mounted at the root of the backend, not under /v1.
export const getHealthFn = createServerFn({ method: 'GET' }).handler(() =>
  get('/healthz', healthSchema, undefined, SLOW_TIMEOUT_MS),
)

export const getEventsFn = createServerFn({ method: 'GET' })
  .inputValidator(eventsInputSchema)
  .handler(({ data }) => get('/v1/events', pageSchema(eventSchema), data))

export const getPoisonersFn = createServerFn({ method: 'GET' })
  .inputValidator(poisonersInputSchema)
  .handler(({ data }) =>
    get('/v1/poisoners', pageSchema(poisonerItemSchema), data),
  )

export const getPoisonerFn = createServerFn({ method: 'GET' })
  .inputValidator(addressInputSchema)
  .handler(({ data }) =>
    get(`/v1/poisoners/${data.address}`, poisonerDetailSchema),
  )

export const getCampaignsFn = createServerFn({ method: 'GET' })
  .inputValidator(campaignsInputSchema)
  .handler(({ data }) =>
    get('/v1/campaigns', pageSchema(campaignItemSchema), data),
  )

export const getCampaignFn = createServerFn({ method: 'GET' })
  .inputValidator(campaignIdInputSchema)
  .handler(({ data }) => get(`/v1/campaigns/${data.id}`, campaignDetailSchema))

export const getEvidenceFn = createServerFn({ method: 'GET' })
  .inputValidator(txInputSchema)
  .handler(({ data }) => get(`/v1/evidence/${data.tx}`, evidenceSchema))

export const postCheckFn = createServerFn({ method: 'POST' })
  .inputValidator(checkInputSchema)
  .handler(({ data }) =>
    callApi({
      baseUrl: base(),
      path: '/v1/check',
      schema: checkResponseSchema,
      body: data,
      timeoutMs: SLOW_TIMEOUT_MS,
    }),
  )
