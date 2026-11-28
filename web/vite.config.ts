import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));

// Vite root is web/. The production build goes to dist/web and is served by the Fastify server (server/src).
export default defineConfig({
  root,
  plugins: [react()],
  resolve: { alias: { '@shared': fileURLToPath(new URL('../shared', import.meta.url)) } },
  server: { port: 5173, proxy: { '/api': 'http://localhost:8787', '/verify': 'http://localhost:8787', '/health': 'http://localhost:8787' } },
  build: { outDir: '../dist/web', emptyOutDir: true, sourcemap: false, target: 'es2022' },
});
