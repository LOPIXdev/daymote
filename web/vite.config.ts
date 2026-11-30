import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const backend = process.env.DAYMOTE_API_PROXY_TARGET || 'http://127.0.0.1:18470'

export default defineConfig({
  plugins: [react()],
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
