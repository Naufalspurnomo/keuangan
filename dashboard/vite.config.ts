import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react-swc'
import { presensiPreview } from './presensiPreview.ts'

export default defineConfig({
  base: process.env.VITE_PUBLIC_BASE || '/',
  plugins: [react(), presensiPreview()],
  build: {
    outDir: process.env.VITE_BUILD_OUT_DIR || 'dist',
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 900,
  },
  test: { environment: 'jsdom', globals: true, setupFiles: ['./src/test-setup.ts'], fileParallelism: false, maxWorkers: 1, testTimeout: 15_000 },
  server: {
    proxy: {
      '/api/dashboard': 'http://127.0.0.1:5000',
    },
  },
})
