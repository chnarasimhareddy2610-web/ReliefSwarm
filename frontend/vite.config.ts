import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  // One .env at the repo root. Vite only exposes variables prefixed with VITE_
  // to browser code, so server secrets in the same file never reach the bundle.
  envDir: '..',
  server: {
    port: 5173,
    strictPort: true,
    proxy: { '/api': { target: 'http://127.0.0.1:8080' }, '/health': { target: 'http://127.0.0.1:8080' } },
  },
  // The only chunk over 500 kB is the 3D map engine (MapLibre GL), which is lazy-loaded
  // when a 3D map is shown; the app shell stays ~105 kB gzipped.
  build: { sourcemap: false, target: 'es2022', chunkSizeWarningLimit: 1100 },
  test: {
    environment: 'jsdom',
    include: ['tests/**/*.test.{ts,tsx}'],
    setupFiles: ['tests/setup.ts'],
    restoreMocks: true,
  },
});
