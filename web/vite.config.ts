import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

export default defineConfig({
  plugins: [react()],
  build: {
    target: 'es2022', chunkSizeWarningLimit: 4000,
    rollupOptions: { input: { main: resolve(__dirname, 'index.html') } },
  },
  server: { proxy: { '/api': 'http://127.0.0.1:8545', '/ws': { target: 'ws://127.0.0.1:8545', ws: true } } },
});
