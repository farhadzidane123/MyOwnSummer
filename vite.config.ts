import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: true, // allow phone on same network to reach dev server for early testing
    proxy: {
      // Optional UI-only dev convenience: proxy /api to a separately
      // running `vercel dev` instance. The normal full-stack command is
      // `npm run dev:full` (vercel dev serves UI + /api together on :3000).
      '/api': {
        target: process.env.ANCHOR_DEV_API ?? 'http://localhost:3000',
        changeOrigin: true,
      },
    },
  },
});
