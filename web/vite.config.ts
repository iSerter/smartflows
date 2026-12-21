import path from 'node:path'
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const webRoot = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  root: webRoot,
  plugins: [react(), tailwindcss()],
  build: {
    outDir: path.resolve(webRoot, '../dist/web'),
    emptyOutDir: true
  },
  server: {
    port: 5173,
    fs: {
      allow: [path.resolve(webRoot, '..')]
    },
    proxy: {
      '/api': 'http://127.0.0.1:4317'
    }
  }
})
