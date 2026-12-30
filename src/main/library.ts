import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { app, nativeImage } from 'electron'
import type { AssetKind, LibraryItem } from '@shared/types'
import { ensureOutputLayout, resolveOutputDir } from './outputDir'

const newId = (): string => `lib_${crypto.randomBytes(6).toString('hex')}${Date.now().toString(36).slice(-4)}`

function kindOf(filePath: string): AssetKind {
  const ext = path.extname(filePath).toLowerCase()
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.avif'].includes(ext)) return 'image'
  if (['.mp4', '.mov', '.webm', '.mkv', '.h265', '.avi'].includes(ext)) return 'video'
  if (['.mp3', '.wav', '.flac', '.m4a', '.ogg'].includes(ext)) return 'audio'
  if (['.txt', '.md', '.json'].includes(ext)) return 'text'
  return 'other'
}

function normalize(p: string): string {
  try {
    return path.resolve(p).toLowerCase()
  } catch {
    return String(p || '').toLowerCase()
  }
}

/**
 * 跨项目全局素材库。
 * 索引放在 userData（体积小、路径为绝对路径），托管副本放在用户设置的输出目录 library/files。
 * 删除条目时只删除全局库自己的副本，不删除用户原始文件或项目 assets。
 */
export class LibraryStore {
  private readonly indexFile: string
  private items: LibraryItem[]

  constructor(private readonly outputDirResolver?: () => string | undefined) {
    this.indexFile = path.join(app.getPath('userData'), 'library.json')
    this.items = this.readIndex()
  }

  private readIndex(): LibraryItem[] {
    try {
      const raw = fs.readFileSync(this.indexFile, 'utf8')
      const parsed = JSON.parse(raw) as LibraryItem[]
      return Array.isArray(parsed) ? parsed.filter((x) => x && x.id && x.filePath) : []
    } catch {
      return []
    }
  }

  private writeIndex(): void {
    fs.mkdirSync(path.dirname(this.indexFile), { recursive: true })
    const tmp = `${this.indexFile}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(this.items, null, 2), 'utf8')
    fs.renameSync(tmp, this.indexFile)
  }

  private filesDir(): string {
    const root = resolveOutputDir(this.outputDirResolver?.())
    ensureOutputLayout(root)
    const dir = path.join(root, 'library', 'files')
    fs.mkdirSync(dir, { recursive: true })
    return dir
  }

  list(): LibraryItem[] {
    return [...this.items].sort((a, b) => b.createdAt - a.createdAt)
  }

  importPaths(paths: string[], sourceProjectId?: string): { items: LibraryItem[]; added: LibraryItem[]; skipped: number } {
    const added: LibraryItem[] = []
    const items: LibraryItem[] = []
    let skipped = 0
    const knownSource = new Map(
      this.items
        .filter((x) => x.sourcePath)
        .map((x) => [normalize(x.sourcePath!), x] as const)
    )

    for (const source of paths) {
      const sourcePath = String(source || '').trim()
      if (!sourcePath || !fs.existsSync(sourcePath) || !fs.statSync(sourcePath).isFile()) {
        skipped++
        continue
      }

      const stat = fs.statSync(sourcePath)
      const existing = knownSource.get(normalize(sourcePath))
      if (existing && existing.size === stat.size && fs.existsSync(existing.filePath)) {
        skipped++
        items.push(existing)
        continue
      }

      const ext = path.extname(sourcePath) || '.bin'
      const id = newId()
      const fileName = `${id}${ext}`
      const targetPath = path.join(this.filesDir(), fileName)
      fs.copyFileSync(sourcePath, targetPath)

      let width: number | undefined
      let height: number | undefined
      if (kindOf(sourcePath) === 'image') {
        try {
          const size = nativeImage.createFromPath(targetPath).getSize()
          if (size.width > 0 && size.height > 0) {
            width = size.width
            height = size.height
          }
        } catch {
          /* 尺寸探测失败不影响入库 */
        }
      }

      const item: LibraryItem = {
        id,
        kind: kindOf(sourcePath),
        filePath: targetPath,
        fileName: path.basename(sourcePath),
        size: stat.size,
        createdAt: Date.now(),
        sourcePath: path.resolve(sourcePath),
        sourceProjectId,
        width,
        height
      }
      this.items.push(item)
      knownSource.set(normalize(sourcePath), item)
      added.push(item)
      items.push(item)
    }

    if (added.length) this.writeIndex()
    return { items, added, skipped }
  }

  /** 移除全局素材库中托管文件已不存在的残留记录（不触碰用户的源文件） */
  pruneMissing(): { removed: number } {
    const before = this.items.length
    this.items = this.items.filter((item) => !!item.filePath && fs.existsSync(item.filePath))
    const removed = before - this.items.length
    if (removed > 0) this.writeIndex()
    return { removed }
  }

  delete(ids: string[], deleteFiles = true): { removed: number; failed: Array<{ id: string; error: string }> } {
    const idSet = new Set(ids)
    const targets = this.items.filter((x) => idSet.has(x.id))
    const failed: Array<{ id: string; error: string }> = []
    const removedIds = new Set<string>()

    for (const item of targets) {
      try {
        // 只删除由全局库复制进去的托管副本；sourcePath 指向的原始/项目文件永不删除。
        // 同步管理本地资产关闭时只移除索引，保留本地副本。
        if (deleteFiles && item.filePath && fs.existsSync(item.filePath)) {
          fs.rmSync(item.filePath, { force: true })
        }
        removedIds.add(item.id)
      } catch (e) {
        failed.push({ id: item.id, error: e instanceof Error ? e.message : String(e) })
      }
    }

    if (removedIds.size) {
      this.items = this.items.filter((x) => !removedIds.has(x.id))
      this.writeIndex()
    }
    return { removed: removedIds.size, failed }
  }
}
