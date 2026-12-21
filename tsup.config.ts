import { defineConfig } from 'tsup'

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    'cli/bin': 'src/cli/bin.ts'
  },
  format: ['esm'],
  target: 'node22',
  dts: true,
  sourcemap: true,
  clean: false,
  splitting: false
})
