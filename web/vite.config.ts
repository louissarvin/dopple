import { defineConfig } from 'vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import viteReact from '@vitejs/plugin-react'
import viteTsConfigPaths from 'vite-tsconfig-paths'
import tailwindcss from '@tailwindcss/vite'
import { nitro } from 'nitro/vite'

const config = defineConfig({
  // Pre-bundle at startup so a cold dev server never re-optimizes (and reloads) mid page load.
  optimizeDeps: {
    include: [
      '@tanstack/router-core',
      '@tanstack/router-core/ssr/client',
      '@tanstack/history',
      'tiny-warning',
      'tiny-invariant',
      'seroval',
    ],
  },
  plugins: [
    // this is the plugin that enables path aliases
    viteTsConfigPaths({
      projects: ['./tsconfig.json'],
    }),
    tailwindcss(),
    tanstackStart(),
    nitro(),
    viteReact(),
  ],
})

export default config
