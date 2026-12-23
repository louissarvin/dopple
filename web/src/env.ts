import { createEnv } from '@t3-oss/env-core'
import { z } from 'zod'

export const env = createEnv({
  server: {
    DOPPEL_API_URL: z.string().url().default('http://127.0.0.1:3702'),
  },
  clientPrefix: 'VITE_',
  client: {
    VITE_APP_TITLE: z.string().min(1).optional(),
    // Public relay endpoint the passkey wallet posts to (the backend /wallet/relay; the key stays server side).
    VITE_DOPPEL_RELAY_URL: z.string().url().optional(),
  },
  // Server vars live in process.env; the guard keeps this module loadable in the browser bundle.
  runtimeEnv: {
    ...import.meta.env,
    ...(typeof process !== 'undefined' ? process.env : {}),
  },
  emptyStringAsUndefined: true,
})
