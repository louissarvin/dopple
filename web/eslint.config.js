//  @ts-check

import { tanstackConfig } from '@tanstack/eslint-config'

export default [
  {
    ignores: [
      '.output/**',
      '.vercel/**',
      '.nitro/**',
      '.tanstack/**',
      'eslint.config.js',
      'prettier.config.js',
      'playwright-report/**',
      'test-results/**',
    ],
  },
  ...tanstackConfig,
]
