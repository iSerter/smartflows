import { defineConfig } from 'vitest/config'

/** Real server, real UI build and a real browser. Run with `pnpm test:browser`. */
export default defineConfig({
  test: {
    include: ['web/e2e/**/*.e2e.ts'],
    environment: 'node',
    testTimeout: 45_000,
    hookTimeout: 45_000,
    // Every worker runs its own browser and servers.
    pool: 'forks',
    poolOptions: { forks: { maxForks: 4 } }
  }
})
