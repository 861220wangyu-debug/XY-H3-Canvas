import path from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

const shared = path.resolve(__dirname, 'src/shared')

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: { alias: { '@shared': shared } }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: { alias: { '@shared': shared } },
    build: {
      rollupOptions: {
        // 双 preload：主窗口 index.js + 3D 导演台独立窗口 director-desk-preload.js
        input: {
          index: path.resolve(__dirname, 'src/preload/index.ts'),
          'director-desk-preload': path.resolve(__dirname, 'src/preload/director-desk-preload.ts')
        }
      }
    }
  },
  renderer: {
    resolve: {
      alias: {
        '@shared': shared,
        '@': path.resolve(__dirname, 'src/renderer/src')
      }
    },
    plugins: [react()]
  }
})
