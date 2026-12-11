import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The UI is served by the board core's own HTTP server, so every API call is same-origin.
export default defineConfig({
  root: 'src/ui',
  base: './',
  plugins: [react()],
  build: {
    outDir: '../../dist/ui',
    emptyOutDir: true,
  },
});
