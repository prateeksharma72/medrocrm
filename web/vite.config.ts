import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

/**
 * The SPA is served same-origin with the API in every environment: the Vite dev
 * server proxies `/api` to the NestJS web tier, and production puts both behind
 * one CloudFront/ALB origin. Same-origin means no CORS preflight on every call
 * and no token in a cross-site request.
 */
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: process.env.API_ORIGIN ?? 'http://127.0.0.1:8080', changeOrigin: false },
    },
  },
  preview: {
    port: 4173,
    proxy: {
      '/api': { target: process.env.API_ORIGIN ?? 'http://127.0.0.1:8080', changeOrigin: false },
    },
  },
  build: {
    target: 'es2022',
    sourcemap: true,
    rollupOptions: {
      output: {
        // Stable vendor chunks cache across deploys; route chunks stay small.
        // Vendors are chunked by package rather than by name so the split holds
        // for workspace dependencies too (tiptap and recharts arrive through
        // @medro/design-system, not through this package.json).
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (/[\/]react(-dom)?[\/]/.test(id)) return 'react';
          if (id.includes('@tanstack')) return 'tanstack';
          if (id.includes('recharts') || id.includes('d3-') || id.includes('victory-vendor')) return 'charts';
          if (id.includes('@dnd-kit')) return 'dnd';
          if (id.includes('@tiptap') || id.includes('prosemirror')) return 'editor';
          return undefined;
        },
      },
    },
  },
});
