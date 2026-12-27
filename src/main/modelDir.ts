import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { app } from 'electron'

/**
 * 画布默认模型根目录：始终跟随应用目录，避免默认落到 C 盘、ComfyUI 或旧 Tela 安装目录。
 * - 绿色版：<H3-Canvas.exe 所在目录>/models
 * - 开发模式：<工程根>/models
 */
export function defaultModelsDir(): string {
  try {
    if (app.isPackaged) return path.join(path.dirname(app.getPath('exe')), 'models')
  } catch {
    /* app 尚未就绪时走 appPath 兜底 */
  }
  return path.join(app.getAppPath(), 'models')
}

/** 用户手动指定了目录就用它，否则统一使用应用目录下的 models。 */
export function resolveModelsDir(configured?: string | null): string {
  const value = String(configured ?? '').trim()
  return value ? path.resolve(value) : defaultModelsDir()
}

/** 附加模型目录规范化：去空、去重、排除主模型目录本身 */
export function resolveExtraModelsDirs(primary?: string | null, extra?: string[] | null): string[] {
  const main = String(primary ?? '').trim()
  const mainKey = main ? path.resolve(main).toLowerCase() : ''
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of extra ?? []) {
    const t = String(raw ?? '').trim()
    if (!t) continue
    const abs = path.resolve(t)
    const key = abs.toLowerCase()
    if (key === mainKey || seen.has(key)) continue
    seen.add(key)
    out.push(abs)
  }
  return out
}

const MIRROR_SKIP_DIRS = new Set(['node_modules', '.git', '__pycache__', 'outputs', 'uploads', '_studio_dl_tmp'])
const MIRROR_FILE_RE = /\.(safetensors|gguf|pt|pth|bin)$/i

/**
 * Tela 引擎本身只认 TELA_MODELS（主根目录）+ COMFYUI_MODELS（只读回退根目录），不认多路径列表。
 * 这里有附加模型目录时，在应用数据目录里建一个「只读映射根」：把附加目录里的权重文件按相对路径
 * 硬链接/软链接过去（不复制、不占双份磁盘），再通过 COMFYUI_MODELS 交给 tela 引擎读取。
 * 同一批目录复用同一映射目录（目录名带目录列表哈希），新增文件增量补链。
 */
export function syncTelaModelMirror(
  baseDir: string,
  extras: string[]
): { dir: string; created: number; linked: number; failed: number; skipped: number } {
  const roots = extras.map((r) => path.resolve(r)).filter((r) => {
    try {
      return fs.statSync(r).isDirectory()
    } catch {
      return false
    }
  })
  if (!baseDir || !roots.length) return { dir: '', created: 0, linked: 0, failed: 0, skipped: 0 }
  const sig = crypto
    .createHash('sha1')
    .update(roots.map((r) => r.toLowerCase()).sort().join('|'))
    .digest('hex')
    .slice(0, 10)
  const dir = path.join(baseDir, `map-${sig}`)
  const isNew = !fs.existsSync(dir)
  fs.mkdirSync(dir, { recursive: true })
  // 清掉其它批次的旧映射目录，避免残留占位
  try {
    for (const ent of fs.readdirSync(baseDir, { withFileTypes: true })) {
      if (ent.isDirectory() && ent.name.startsWith('map-') && path.join(baseDir, ent.name) !== dir) {
        fs.rmSync(path.join(baseDir, ent.name), { recursive: true, force: true })
      }
    }
  } catch {
    /* 清理失败不影响本次映射 */
  }
  let linked = 0
  let failed = 0
  for (const root of roots) {
    const walk = (cur: string, depth: number, prefix: string): void => {
      if (depth > 5) return
      let entries: fs.Dirent[]
      try {
        entries = fs.readdirSync(cur, { withFileTypes: true })
      } catch {
        return
      }
      for (const ent of entries) {
        if (ent.name.startsWith('.') || MIRROR_SKIP_DIRS.has(ent.name.toLowerCase())) continue
        const src = path.join(cur, ent.name)
        const rel = prefix ? `${prefix}/${ent.name}` : ent.name
        if (ent.isDirectory()) {
          walk(src, depth + 1, rel)
          continue
        }
        if (!ent.isFile() || !MIRROR_FILE_RE.test(ent.name)) continue
        const dst = path.join(dir, rel)
        try {
          if (fs.existsSync(dst)) continue
          fs.mkdirSync(path.dirname(dst), { recursive: true })
          try {
            fs.linkSync(src, dst)
          } catch {
            fs.symlinkSync(src, dst, 'file')
          }
          linked += 1
        } catch {
          failed += 1
        }
      }
    }
    walk(root, 0, '')
  }
  return { dir, created: isNew ? 1 : 0, linked, failed, skipped: roots.length ? 0 : 1 }
}

/** 建好标准子目录，避免首次启动时模型列表为空又找不到该往哪里放。 */
export function ensureModelsLayout(dir = defaultModelsDir()): string {
  for (const name of ['diffusion_models', 'text_encoders', 'vae', 'loras']) {
    fs.mkdirSync(path.join(dir, name), { recursive: true })
  }
  return dir
}