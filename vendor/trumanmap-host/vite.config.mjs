import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

const resolveLocal = (relativePath) => fileURLToPath(new URL(relativePath, import.meta.url));

export default defineConfig({
  base: './',
  plugins: [vue()],
  resolve: {
    alias: [
      { find: '@toonflow/i18n/vue', replacement: resolveLocal('./src/shims/i18n-vue.js') },
      { find: '@toonflow/nodes-scaffold/runtime', replacement: resolveLocal('./src/shims/nodes-runtime.js') },
      { find: '@toonflow/nodes-scaffold/nodeFetch', replacement: resolveLocal('./src/shims/node-fetch.js') },
      { find: '@toonflow/nodes-scaffold/nodeAi', replacement: resolveLocal('./src/shims/node-ai.js') },
      { find: '@toonflow/node-shared/groupNodeModels', replacement: resolveLocal('./src/shims/group-node-models.js') },
      { find: '@toonflow/node-shared/modelLabel', replacement: resolveLocal('./src/shims/model-label.js') },
    ],
  },
  server: {
    host: '127.0.0.1',
    port: 4181,
    strictPort: true,
    fs: {
      allow: ['E:/H3-Canvas'],
    },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 8000,
  },
});
