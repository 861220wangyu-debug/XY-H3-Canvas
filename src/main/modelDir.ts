import fs from 'node:fs'
import path from 'node:path'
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

/** 建好标准子目录，避免首次启动时模型列表为空又找不到该往哪里放。 */
export function ensureModelsLayout(dir = defaultModelsDir()): string {
  for (const name of ['diffusion_models', 'text_encoders', 'vae', 'loras']) {
    fs.mkdirSync(path.join(dir, name), { recursive: true })
  }
  return dir
}