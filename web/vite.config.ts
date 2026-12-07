import react from '@vitejs/plugin-react'
import { readdir, rm } from 'node:fs/promises'
import { defineConfig, type Plugin } from 'vite'

const backend = process.env.DAYMOTE_API_PROXY_TARGET || 'http://127.0.0.1:18470'

// public/assets holds the supplied full-resolution artwork. The app ships the optimized derivatives in
// src/diary/art, so the originals are removed from the build output instead of being deployed.
const withoutSourceArtwork = (): Plugin => ({
  name: 'daymote-without-source-artwork',
  apply: 'build',
  async closeBundle() {
    const dir = new URL('./dist/assets/', import.meta.url)
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      if (/\.png$/i.test(name)) await rm(new URL(name, dir), { force: true })
    }
  },
})

export default defineConfig({
  plugins: [react(), withoutSourceArtwork()],
  server: {
    host: '127.0.0.1',
    port: 18471,
    strictPort: true,
    proxy: {
      '^/health(?:\\?|$)': backend,
      '^/api/v1(?:/|\\?|$)': backend,
    },
  },
})
