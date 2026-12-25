import fs from 'node:fs'
import path from 'node:path'
import { app, nativeImage } from 'electron'
import type { Asset, AssetKind, Job, Project, PromptHistoryEntry } from '@shared/types'
import { resolveOutputDir } from './outputDir'

const crypto = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4)

const sleepSync = (ms: number): void => {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  } catch {
    const end = Date.now() + ms
    while (Date.now() < end) {
      /* 兜底忙等 */
    }
  }
}

/**
 * 落盘重试。Windows 上 jobs.json / canvas.json 可能被外部进程短暂持有（杀软扫描、同步盘、备份工具、
 * 其它进程以 FileShare.Read 打开），此时 writeFileSync 抛 EPERM/EBUSY/EACCES，整次提交会被打回失败。
 * 这类锁都是瞬时的：短退避重试；磁盘满、路径非法等非锁错误照旧立刻抛。
 */
function writeTextRetry(file: string, text: string, attempts = 6): void {
  let lastErr: unknown
  for (let i = 0; i < attempts; i += 1) {
    try {
      fs.writeFileSync(file, text, 'utf8')
      return
    } catch (e) {
      lastErr = e
      const code = (e as NodeJS.ErrnoException).code
      if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') throw e
      sleepSync(25 * (i + 1))
    }
  }
  throw lastErr
}

export class Repo {
  root: string
  private projectsFile: string
  private jobsFile: string
  private projects: Project[]
  private jobs: Job[]

  constructor(private readonly assetRootResolver?: () => string | undefined) {
    this.root = app.getPath('userData')
    fs.mkdirSync(path.join(this.root, 'projects'), { recursive: true })
    this.projectsFile = path.join(this.root, 'projects.json')
    this.jobsFile = path.join(this.root, 'jobs.json')
    this.projects = this.readJson<Project[]>(this.projectsFile, [])
    this.jobs = this.readJson<Job[]>(this.jobsFile, [])
  }

  private readJson<T>(file: string, fallback: T): T {
    try {
      if (!fs.existsSync(file)) return fallback
      return JSON.parse(fs.readFileSync(file, 'utf8')) as T
    } catch {
      return fallback
    }
  }

  private writeJson(file: string, data: unknown): void {
    // 覆盖前留一份 .bak：canvas.json 唯一且无版本，误删/回退就彻底没救
    try {
      if (fs.existsSync(file)) fs.copyFileSync(file, file + '.bak')
    } catch {
      // 备份失败不挡主写入
    }
    writeTextRetry(file, JSON.stringify(data, null, 2))
  }

  projectDir(id: string): string {
    const dir = path.join(this.root, 'projects', id)
    fs.mkdirSync(path.join(dir, 'assets'), { recursive: true })
    return dir
  }

  /**
   * 媒体资产目录可重定向到用户设置的输出盘；项目 JSON 仍留在 userData。
   * 旧资产的 filePath 是绝对路径，迁移前的项目无需移动即可继续显示。
   */
  private assetsDir(id: string): string {
    const configured = this.assetRootResolver?.()?.trim()
    if (configured) {
      const dir = path.join(resolveOutputDir(configured), 'canvas', 'projects', id, 'assets')
      fs.mkdirSync(dir, { recursive: true })
      return dir
    }
    return path.join(this.projectDir(id), 'assets')
  }

  // ---------- 项目 ----------
  listProjects(): Project[] {
    return [...this.projects].sort((a, b) => b.updatedAt - a.updatedAt)
  }

  createProject(name: string): Project {
    const now = Date.now()
    const p: Project = { id: `p_${crypto()}`, name: name || '未命名项目', createdAt: now, updatedAt: now }
    this.projects.push(p)
    this.projectDir(p.id)
    this.writeJson(this.projectsFile, this.projects)
    return p
  }

  updateProject(id: string, patch: Partial<Project>): Project | null {
    const idx = this.projects.findIndex((p) => p.id === id)
    if (idx < 0) return null
    this.projects[idx] = { ...this.projects[idx], ...patch, id, updatedAt: Date.now() }
    this.writeJson(this.projectsFile, this.projects)
    return this.projects[idx]
  }

  deleteProject(id: string): void {
    this.projects = this.projects.filter((p) => p.id !== id)
    this.writeJson(this.projectsFile, this.projects)
    fs.rmSync(path.join(this.root, 'projects', id), { recursive: true, force: true })
    const configured = this.assetRootResolver?.()?.trim()
    if (configured) {
      const externalDir = path.join(resolveOutputDir(configured), 'canvas', 'projects', id)
      fs.rmSync(externalDir, { recursive: true, force: true })
    }
  }

  saveCanvas(id: string, canvas: unknown): void {
    const dir = this.projectDir(id)
    this.writeJson(path.join(dir, 'canvas.json'), canvas)
    this.updateProject(id, {})
  }

  loadCanvas(id: string): unknown {
    return this.readJson<unknown>(path.join(this.projectDir(id), 'canvas.json'), null)
  }

  saveTimeline(id: string, timeline: unknown): void {
    const dir = this.projectDir(id)
    this.writeJson(path.join(dir, 'timeline.json'), timeline)
    this.updateProject(id, {})
  }

  loadTimeline(id: string): unknown {
    return this.readJson<unknown>(path.join(this.projectDir(id), 'timeline.json'), null)
  }

  /** Agent 附件（剧本）按项目记录：data 传 null 即删除 */
  saveAgentAttach(id: string, data: unknown | null): void {
    const file = path.join(this.projectDir(id), 'agent-attach.json')
    if (data == null) {
      fs.rmSync(file, { force: true })
      return
    }
    this.writeJson(file, data)
    this.updateProject(id, {})
  }

  loadAgentAttach(id: string): unknown {
    return this.readJson<unknown>(path.join(this.projectDir(id), 'agent-attach.json'), null)
  }

  // ---------- 提示词历史（视频 / 图片各一套，互不混） ----------
  private historyFile(id: string, kind?: string): string {
    const k = kind === 'video' ? 'video' : 'image'
    return path.join(this.projectDir(id), `prompt-history-${k}.json`)
  }

  listPromptHistory(id: string, kind: string): PromptHistoryEntry[] {
    return this.readJson<PromptHistoryEntry[]>(this.historyFile(id, kind), [])
  }

  /** 按项目 + media kind 留一份历史：同一段文本只保留最新一条，每个文件上限 9999 */
  addPromptHistory(id: string, entry: { text: string; nodeId?: string; kind?: string }): PromptHistoryEntry[] {
    const kind = entry.kind === 'video' ? 'video' : 'image'
    const text = String(entry.text ?? '').trim()
    if (!text) return this.listPromptHistory(id, kind)
    const list = this.listPromptHistory(id, kind).filter((e) => e.text !== text)
    list.unshift({ id: `h_${crypto()}`, text, at: Date.now(), nodeId: entry.nodeId, kind })
    const trimmed = list.slice(0, 9999)
    this.writeJson(this.historyFile(id, kind), trimmed)
    return trimmed
  }

  removePromptHistory(id: string, kind: string, ids: string[]): PromptHistoryEntry[] {
    const drop = new Set(ids)
    const list = this.listPromptHistory(id, kind).filter((e) => !drop.has(e.id))
    this.writeJson(this.historyFile(id, kind), list)
    return list
  }

  clearPromptHistory(id: string, kind: string): PromptHistoryEntry[] {
    this.writeJson(this.historyFile(id, kind), [])
    return []
  }

  // ---------- 资产 ----------
  private assetsIndex(id: string): Asset[] {
    return this.readJson<Asset[]>(path.join(this.projectDir(id), 'assets.json'), [])
  }

  private writeAssets(id: string, list: Asset[]): void {
    this.writeJson(path.join(this.projectDir(id), 'assets.json'), list)
  }

  listAssets(projectId: string): Asset[] {
    return this.assetsIndex(projectId).sort((a, b) => b.createdAt - a.createdAt)
  }

  getAsset(projectId: string, assetId: string): Asset | undefined {
    return this.assetsIndex(projectId).find((a) => a.id === assetId)
  }

  private kindOf(ext: string): AssetKind {
    const e = ext.toLowerCase()
    if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.avif'].includes(e)) return 'image'
    if (['.mp4', '.mov', '.webm', '.mkv', '.h265', '.avi'].includes(e)) return 'video'
    if (['.mp3', '.wav', '.flac', '.m4a', '.ogg'].includes(e)) return 'audio'
    if (['.txt', '.md', '.json'].includes(e)) return 'text'
    return 'other'
  }

  saveBuffer(
    projectId: string,
    buffer: Buffer,
    ext: string,
    meta: Partial<Asset> & { fileNameHint?: string }
  ): Asset {
    const dir = this.assetsDir(projectId)
    const assetId = `a_${crypto()}`
    const fileName = `${assetId}${ext.startsWith('.') ? ext : '.' + ext}`
    const abs = path.join(dir, fileName)
    fs.writeFileSync(abs, buffer)
    const asset: Asset = {
      id: assetId,
      projectId,
      kind: this.kindOf(ext),
      filePath: abs,
      fileName: meta.fileNameHint || fileName,
      relPath: `assets/${fileName}`,
      size: buffer.length,
      source: meta.source ?? 'external',
      createdAt: Date.now(),
      prompt: meta.prompt,
      negativePrompt: meta.negativePrompt,
      model: meta.model,
      seed: meta.seed,
      width: meta.width,
      height: meta.height,
      duration: meta.duration,
      meta: meta.meta
    }
    const list = this.assetsIndex(projectId)
    list.push(asset)
    this.writeAssets(projectId, list)
    this.updateProject(projectId, {})
    return asset
  }

  importFile(projectId: string, sourcePath: string): Asset {
    const ext = path.extname(sourcePath) || '.bin'
    const buf = fs.readFileSync(sourcePath)
    // 探测图片宽高，节点用它在画布上按原始比例自动缩放
    let width: number | undefined
    let height: number | undefined
    if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.avif'].includes(ext.toLowerCase())) {
      try {
        const size = nativeImage.createFromPath(sourcePath).getSize()
        if (size.width > 0 && size.height > 0) {
          width = size.width
          height = size.height
        }
      } catch {
        /* 探测失败保持 undefined，节点走默认比例 */
      }
    }
    return this.saveBuffer(projectId, buf, ext, {
      source: 'upload',
      fileNameHint: path.basename(sourcePath),
      width,
      height
    })
  }

  updateAsset(projectId: string, assetId: string, patch: Partial<Asset>): Asset | null {
    const list = this.assetsIndex(projectId)
    const idx = list.findIndex((a) => a.id === assetId)
    if (idx < 0) return null
    list[idx] = { ...list[idx], ...patch, id: assetId }
    this.writeAssets(projectId, list)
    return list[idx]
  }

  deleteAsset(projectId: string, assetId: string, deleteFile = true): void {
    this.deleteAssets(projectId, [assetId], deleteFile)
  }

  /** 批量移除项目资产；deleteFile=false 时仅移除资产库索引，保留本地文件 */
  deleteAssets(projectId: string, assetIds: string[], deleteFile = true): { removed: number; failed: Array<{ id: string; error: string }> } {
    const ids = new Set(assetIds)
    const list = this.assetsIndex(projectId)
    const targets = list.filter((a) => ids.has(a.id))
    const failed: Array<{ id: string; error: string }> = []
    const removedIds = new Set<string>()
    for (const target of targets) {
      try {
        if (deleteFile && target.filePath && fs.existsSync(target.filePath)) {
          const st = fs.statSync(target.filePath)
          if (st.isFile()) fs.rmSync(target.filePath, { force: true })
        }
        removedIds.add(target.id)
      } catch (e) {
        failed.push({ id: target.id, error: e instanceof Error ? e.message : String(e) })
      }
    }
    if (removedIds.size) {
      this.writeAssets(projectId, list.filter((a) => !removedIds.has(a.id)))
      this.updateProject(projectId, {})
    }
    return { removed: removedIds.size, failed }
  }

  // ---------- 任务 ----------
  listJobs(projectId?: string): Job[] {
    const list = projectId ? this.jobs.filter((j) => j.projectId === projectId) : this.jobs
    return [...list].sort((a, b) => b.createdAt - a.createdAt).slice(0, 200)
  }

  createJob(job: Job): Job {
    this.jobs.push(job)
    this.writeJson(this.jobsFile, this.jobs)
    return job
  }

  updateJob(id: string, patch: Partial<Job>): Job | null {
    const idx = this.jobs.findIndex((j) => j.id === id)
    if (idx < 0) return null
    this.jobs[idx] = { ...this.jobs[idx], ...patch, updatedAt: Date.now() }
    this.writeJson(this.jobsFile, this.jobs)
    return this.jobs[idx]
  }
}
