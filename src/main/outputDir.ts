import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'

/**
 * 生成资产根目录：
 * - 绿色发行版默认放在 H3-Canvas.exe 同级 outputs，避免写入 C 盘用户目录；
 * - 开发模式仍落在工程根目录，便于检查和清理。
 *
 * 注意：画布的项目 JSON / 任务索引仍在 userData；这里只放体积较大的媒体资产，
 * 以及通过目录联接暴露给 Tela 的原始 outputs。
 */
export function defaultOutputDir(): string {
  try {
    if (app.isPackaged) return path.join(path.dirname(app.getPath('exe')), 'outputs')
  } catch {
    /* app 尚未就绪时走 appPath 兜底 */
  }
  return path.join(app.getAppPath(), 'outputs')
}

export function resolveOutputDir(configured?: string | null): string {
  const value = String(configured ?? '').trim()
  return value ? path.resolve(value) : defaultOutputDir()
}

export function ensureOutputLayout(outputDir: string): void {
  fs.mkdirSync(path.join(outputDir, 'canvas', 'projects'), { recursive: true })
}

function samePath(a: string, b: string): boolean {
  try {
    return fs.realpathSync(a).toLowerCase() === fs.realpathSync(b).toLowerCase()
  } catch {
    return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
  }
}

export interface TelaOutputLinkResult {
  outputDir: string
  /** true 表示 Tela 的 outputs 已指向目标目录；false 表示因旧目录有数据而继续使用旧目录 */
  linked: boolean
  warning?: string
}

/**
 * Tela Studio 不支持自定义 OUTPUT_DIR，固定使用 <telaRoot>/outputs。
 * 这里在启动前把该目录做成 Windows junction（目录联接），不改 Studio 源码和签名清单。
 *
 * 旧的真实 outputs 不自动跨盘搬运，避免启动时长时间复制或误删用户产物；
 * 仅在默认目录迁移且目标不存在时做同盘 rename。
 */
export function prepareTelaOutputLink(telaRoot: string, configuredOutputDir?: string | null): TelaOutputLinkResult {
  const outputDir = resolveOutputDir(configuredOutputDir)
  ensureOutputLayout(outputDir)

  const linkPath = path.join(telaRoot, 'outputs')
  if (samePath(linkPath, outputDir)) return { outputDir, linked: true }

  let stat: fs.Stats | null = null
  try {
    stat = fs.lstatSync(linkPath)
  } catch {
    stat = null
  }

  if (stat?.isSymbolicLink()) {
    let currentTarget = ''
    try {
      currentTarget = fs.readlinkSync(linkPath)
    } catch {
      currentTarget = ''
    }
    const resolvedTarget = currentTarget
      ? path.resolve(path.dirname(linkPath), currentTarget)
      : ''
    if (resolvedTarget && samePath(resolvedTarget, outputDir)) {
      return { outputDir, linked: true }
    }
    // junction 用 unlink 只删除联接点，不会删除目标目录内容。
    fs.unlinkSync(linkPath)
    fs.symlinkSync(outputDir, linkPath, 'junction')
    return { outputDir, linked: true }
  }

  if (stat?.isDirectory()) {
    const entries = fs.readdirSync(linkPath)
    if (entries.length === 0) {
      fs.rmdirSync(linkPath)
      fs.symlinkSync(outputDir, linkPath, 'junction')
      return { outputDir, linked: true }
    }

    const explicit = String(configuredOutputDir ?? '').trim()
    if (!explicit) {
      let targetEmpty = false
      try {
        targetEmpty = fs.readdirSync(outputDir).length === 0
      } catch {
        targetEmpty = false
      }
      // 仅同盘默认迁移：目标不存在或为空时，rename 是元数据操作，不复制文件。
      if (!fs.existsSync(outputDir) || targetEmpty) {
        if (targetEmpty && fs.existsSync(outputDir)) fs.rmdirSync(outputDir)
        fs.renameSync(linkPath, outputDir)
        fs.symlinkSync(outputDir, linkPath, 'junction')
        return { outputDir, linked: true }
      }
    }

    return {
      outputDir: linkPath,
      linked: false,
      warning: `Tela 原输出目录已有文件，为避免覆盖未自动迁移，本次继续使用 ${linkPath}`
    }
  }

  if (stat) {
    const backup = `${linkPath}.file-backup-${Date.now()}`
    fs.renameSync(linkPath, backup)
  }
  fs.symlinkSync(outputDir, linkPath, 'junction')
  return { outputDir, linked: true }
}
