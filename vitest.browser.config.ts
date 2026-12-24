import { defineConfig } from 'vitest/config'

/** Real server, real UI build and a real browser. Run with `pnpm test:browser`. */
export default defineConfig({
  test: {
    include: ['web/e2e/**/*.e2e.ts'],
    environment: 'node',
    testTimeout: 45_000,
    hookTimeout: 45_000,
    // Every worker runs its own browser and servers. More of them slow each other down, and
    // several tests check that a change shows within a second.
    pool: 'forks',
    poolOptions: { forks: { maxForks: 2 } }
  }
})
