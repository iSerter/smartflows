import { fileURLToPath } from 'node:url'
import { defineConfig } from 'tsup'
import { computeBuildId } from './src/buildInfo'

const buildId = computeBuildId(fileURLToPath(new URL('./src', import.meta.url)))

export default defineConfig([
  {
    entry: {
      index: 'src/index.ts',
      'cli/bin': 'src/cli/bin.ts'
    },
    format: ['esm'],
    target: 'node22',
    define: { __SMARTFLOWS_BUILD_ID__: JSON.stringify(buildId) },
    dts: true,
    sourcemap: true,
    clean: false,
    splitting: false
  },
  {
    // Mounted alone into sandbox guests, so each file must carry its dependencies.
    entry: {
      'sandbox/guest-runner': 'src/sandbox/guest/runner.ts',
      'sandbox/egress-proxy': 'src/sandbox/egressProxy.ts'
    },
    format: ['esm'],
    target: 'node22',
    outExtension: () => ({ js: '.mjs' }),
    noExternal: [/.*/],
    dts: false,
    sourcemap: false,
    clean: false,
    splitting: false
  }
])
