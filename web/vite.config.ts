import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

// index.html ships a strict CSP. The dev server injects inline scripts and styles, so relax those two in dev only.
const devCsp: Plugin = {
  name: 'dev-csp', apply: 'serve',
  transformIndexHtml: (html) => html.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'").replace("style-src 'self'", "style-src 'self' 'unsafe-inline'"),
};
const node = process.env.P2P_NODE ?? '127.0.0.1:8545';

export default defineConfig({
  plugins: [react(), devCsp],
  // Lets two dev servers run side by side without sharing the dependency cache.
  ...(process.env.P2P_VITE_CACHE ? { cacheDir: process.env.P2P_VITE_CACHE } : {}),
  build: {
    target: 'es2022', chunkSizeWarningLimit: 4000,
    rollupOptions: { input: { main: resolve(import.meta.dirname, 'index.html') } },
  },
  server: { proxy: { '/api': `http://${node}`, '/ws': { target: `ws://${node}`, ws: true } } },
});
