import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Dev: app on 5177, API proxied to the one Psyche daemon on 8899.
// Prod: server/ serves app/dist and there is no proxy.
export default defineConfig({
  plugins: [react()],
  // assets/ (the butterfly mark) is copied into dist root — /psyche.ico for the app
  // window's favicon, in dev and prod alike.
  publicDir: '../assets',
  server: {
    port: 5177,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8899',
        changeOrigin: true,
        ws: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});
