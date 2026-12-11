import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The UI is served by the board core's own HTTP server, so every API call is same-origin.
// `npm run dev:ui` proxies /api to a running Janko for fast UI iteration.
export default defineConfig({
  root: 'src/ui',
  base: './',
  plugins: [react()],
  build: {
    outDir: '../../dist/ui',
    emptyOutDir: true,
  },
  server: {
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${process.env.JANKO_PORT ?? '4317'}`,
        ws: true,
      },
    },
  },
});
