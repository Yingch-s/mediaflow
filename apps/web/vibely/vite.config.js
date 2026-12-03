import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@mediaflow': fileURLToPath(new URL('../src', import.meta.url)),
    },
    dedupe: ['react', 'react-dom', 'react-router', 'react-router-dom'],
  },
  plugins: [react(), tailwindcss()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: { '/api': process.env.MEDIAFLOW_DEV_API_URL ?? 'http://127.0.0.1:18100' },
  },
  build: { outDir: '../dist', emptyOutDir: true, chunkSizeWarningLimit: 600 },
  test: {
    environment: 'jsdom',
    setupFiles: './src/tests/setupTests.js',
    env: { VITE_LIVE_DATA_SOURCE: 'mock' },
  },
})
