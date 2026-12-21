import fs from 'node:fs'
import path from 'node:path'
import type { Plugin } from 'vite'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

const shared = path.resolve(__dirname, 'src/shared')
const trumanDist = path.resolve(__dirname, 'vendor/trumanmap-host/dist')
const trumanMime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.glb': 'model/gltf-binary',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf'
}

/** TrumanMap 是独立 Vue/three 岛：开发时挂载静态 dist，打包时复制到 renderer/trumanmap。 */
function trumanStaticPlugin(): Plugin {
  return {
    name: 'h3-truman-static',
    configureServer(server) {
      server.middlewares.use('/trumanmap', (req, res, next) => {
        try {
          const pathname = decodeURIComponent((req.url || '/').split('?')[0] || '/')
          const relative = pathname === '/' ? '/index.html' : pathname
          const file = path.resolve(trumanDist, `.${relative}`)
          if (!file.startsWith(`${trumanDist}${path.sep}`) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
            next()
            return
          }
          res.setHeader('Cache-Control', 'no-cache')
          res.setHeader('Content-Type', trumanMime[path.extname(file).toLowerCase()] ?? 'application/octet-stream')
          fs.createReadStream(file).pipe(res)
        } catch {
          next()
        }
      })
    },
    closeBundle() {
      const out = path.resolve(__dirname, 'out/renderer/trumanmap')
      if (fs.existsSync(trumanDist)) fs.cpSync(trumanDist, out, { recursive: true })
    }
  }
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: { alias: { '@shared': shared } }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: { alias: { '@shared': shared } }
  },
  renderer: {
    resolve: {
      alias: {
        '@shared': shared,
        '@': path.resolve(__dirname, 'src/renderer/src')
      }
    },
    plugins: [react(), trumanStaticPlugin()]
  }
})
