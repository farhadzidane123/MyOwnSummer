import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: true, // allow phone on same network to reach dev server for early testing
    proxy: {
      // Dev proxy: /api/* hits the Cloudflare Pages Function locally.
      // Run `wrangler pages dev` (serving dist/ + functions/) on port 8788.
      '/api': {
        target: process.env.ANCHOR_DEV_API ?? 'http://localhost:8788',
        changeOrigin: true,
      },
    },
  },
});
