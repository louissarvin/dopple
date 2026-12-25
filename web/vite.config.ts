import { defineConfig } from 'vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import viteReact from '@vitejs/plugin-react'
import viteTsConfigPaths from 'vite-tsconfig-paths'
import tailwindcss from '@tailwindcss/vite'
import { nitro } from 'nitro/vite'

const config = defineConfig({
  // Pre-bundle at startup so a cold dev server never re-optimizes (and reloads) mid page load.
  optimizeDeps: {
    // Nested form: these are transitive deps, not resolvable from web/ under bun's isolated install.
    include: [
      '@tanstack/react-router > @tanstack/router-core',
      '@tanstack/react-router > @tanstack/router-core/ssr/client',
      '@tanstack/react-router > @tanstack/history',
      '@tanstack/react-router > @tanstack/router-core > seroval',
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
