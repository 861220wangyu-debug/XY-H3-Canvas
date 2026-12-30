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

/** 项目目录名直接跟随画布内的项目名称，仅清理 Windows 非法文件名字符，保留中文 */
function sanitizeProjectFolderName(name: string): string {
  let s = String(name ?? '').trim()
  s = s.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim()
  s = s.replace(/[. ]+$/g, '')
  if (!s) s = '未命名项目'
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(s)) s = `_${s}`
  if (s.length > 80) s = s.slice(0, 80).trim() || '未命名项目'
  return s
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
    try {
      const migrated = this.migrateStorageLayout()
      if (migrated.renamed || migrated.moved || migrated.rewritten || migrated.failed) {
        console.log('[assets] storage layout migration:', JSON.stringify(migrated))
      }
      // 迁移会重写项目/任务/素材索引里的旧绝对路径，内存缓存必须重新读取
      this.projects = this.readJson<Project[]>(this.projectsFile, [])
      this.jobs = this.readJson<Job[]>(this.jobsFile, [])
    } catch (e) {
      console.warn('[assets] storage layout migration failed:', e instanceof Error ? e.message : e)
    }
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

  /** 项目物理目录名：跟随项目名（中文可见），内部 id 仍用于任务/素材引用 */
  private folderName(id: string): string {
    const p = this.projects.find((x) => x.id === id)
    return p?.dir?.trim() || p?.id || id
  }

  projectDir(id: string): string {
    const dir = path.join(this.root, 'projects', this.folderName(id))
    fs.mkdirSync(dir, { recursive: true })
    return dir
  }

  /** 统一输出根目录：默认画布目录 outputs（或用户自定义），媒体资产不再落 C 盘 userData */
  private outputRoot(): string {
    return resolveOutputDir(this.assetRootResolver?.()?.trim())
  }

  /** 项目素材目录跟随项目名，与画布内项目命名保持一致 */
  private assetsDir(id: string): string {
    const dir = path.join(this.outputRoot(), 'canvas', 'projects', this.folderName(id), 'assets')
    fs.mkdirSync(dir, { recursive: true })
    return dir
  }

  private projectFolderOccupied(candidate: string, selfId: string | null, oldDirs: string[]): boolean {
    const low = candidate.toLowerCase()
    if (oldDirs.some((d) => d.toLowerCase() === low)) return false
    for (const p of this.projects) {
      if (selfId && p.id === selfId) continue
      if ((p.dir || '').toLowerCase() === low) return true
    }
    return (
      fs.existsSync(path.join(this.root, 'projects', candidate)) ||
      fs.existsSync(path.join(this.outputRoot(), 'canvas', 'projects', candidate))
    )
  }

  private allocateProjectDir(name: string, selfId: string | null, oldDirs: string[] = []): string {
    const base = sanitizeProjectFolderName(name)
    let candidate = base
    let n = 2
    while (this.projectFolderOccupied(candidate, selfId, oldDirs)) {
      candidate = `${base} (${n})`
      n++
    }
    return candidate
  }

  private moveFileSync(src: string, dst: string): void {
    fs.mkdirSync(path.dirname(dst), { recursive: true })
    try {
      fs.renameSync(src, dst)
      return
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (code !== 'EXDEV' && code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') throw e
    }
    const dstExisted = fs.existsSync(dst)
    try {
      fs.copyFileSync(src, dst)
      if (fs.statSync(dst).size !== fs.statSync(src).size) throw new Error(`copy size mismatch: ${src}`)
      fs.unlinkSync(src)
    } catch (e) {
      if (!dstExisted) {
        try {
          fs.rmSync(dst, { force: true })
        } catch {
          /* 清理半成品失败不掩盖原错误 */
        }
      }
      throw e
    }
  }

  private walkFiles(dir: string, out: string[] = []): string[] {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return out
    }
    for (const entry of entries) {
      const p = path.join(dir, entry.name)
      if (entry.isDirectory()) this.walkFiles(p, out)
      else if (entry.isFile()) out.push(p)
    }
    return out
  }

  private removeEmptyDirs(dir: string): void {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) if (e.isDirectory()) this.removeEmptyDirs(path.join(dir, e.name))
    try {
      if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir)
    } catch {
      /* 目录被占用或非空，下次启动再试 */
    }
  }

private mergeMoveDir(src: string, dst: string, result: { moved: number; failed: number }): void {
    if (!fs.existsSync(src)) return
    if (!fs.existsSync(dst)) {
      fs.mkdirSync(path.dirname(dst), { recursive: true })
      try {
        fs.renameSync(src, dst)
        result.moved++
        return
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code
        if (code !== 'EXDEV' && code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') throw e
      }
    }
    let entries: fs.Dirent[] = []
    try {
      entries = fs.readdirSync(src, { withFileTypes: true })
    } catch {
      return
    }
    fs.mkdirSync(dst, { recursive: true })
    for (const entry of entries) {
      const s = path.join(src, entry.name)
      const d = path.join(dst, entry.name)
      if (entry.isDirectory()) {
        this.mergeMoveDir(s, d, result)
      } else if (entry.isFile()) {
        try {
          if (fs.existsSync(d)) {
            if (fs.statSync(d).size === fs.statSync(s).size) {
              fs.unlinkSync(s)
              result.moved++
              continue
            }
            const ext = path.extname(d)
            const stem = d.slice(0, d.length - ext.length)
            let n = 1
            let alt = ''
            do {
              alt = `${stem}.from-legacy-${n}${ext}`
              n++
            } while (fs.existsSync(alt))
            this.moveFileSync(s, alt)
            result.moved++
          } else {
            this.moveFileSync(s, d)
            result.moved++
          }
        } catch (e) {
          result.failed++
          console.warn('[assets] move dir file failed:', s, e instanceof Error ? e.message : e)
        }
      }
    }
    try {
      if (fs.existsSync(src) && fs.readdirSync(src).length === 0) fs.rmdirSync(src)
    } catch {
      /* 目录被占用或还有残留，下次启动再试 */
    }
  }

  private moveLegacyAssetFiles(
    oldDir: string,
    newDir: string,
    result: { moved: number; failed: number },
    exact: Map<string, string>,
  ): void {
    for (const src of this.walkFiles(oldDir)) {
      try {
        const rel = path.relative(oldDir, src)
        let dst = path.join(newDir, rel)
        if (fs.existsSync(dst)) {
          if (fs.statSync(dst).size === fs.statSync(src).size) {
            fs.unlinkSync(src)
            result.moved++
            continue
          }
          const ext = path.extname(dst)
          const stem = dst.slice(0, dst.length - ext.length)
          let n = 1
          let alt = ''
          do {
            alt = `${stem}.from-legacy-${n}${ext}`
            n++
          } while (fs.existsSync(alt))
          dst = alt
          exact.set(src.toLowerCase(), dst)
        }
        this.moveFileSync(src, dst)
        result.moved++
      } catch (e) {
        result.failed++
        console.warn('[assets] migrate file failed:', src, e instanceof Error ? e.message : e)
      }
    }
  }

  private rewriteJsonPaths(
    files: string[],
    replacements: Array<[string, string]>,
    exact: Map<string, string>,
    result: { rewritten: number; failed: number },
  ): void {
    const rewriteString = (value: string): string => {
      const hit = exact.get(value.toLowerCase())
      if (hit) return hit
      for (const [from, to] of replacements) {
        if (!value || value.length < from.length) continue
        if (value.slice(0, from.length).toLowerCase() !== from.toLowerCase()) continue
        const next = value.charAt(from.length)
        if (next === '' || next === '\\' || next === '/') return to + value.slice(from.length)
      }
      return value
    }
    const rewriteDeep = (value: unknown): { value: unknown; changed: boolean } => {
      if (typeof value === 'string') {
        const next = rewriteString(value)
        return { value: next, changed: next !== value }
      }
      if (Array.isArray(value)) {
        let changed = false
        const out = value.map((v) => {
          const r = rewriteDeep(v)
          if (r.changed) changed = true
          return r.value
        })
        return { value: out, changed }
      }
      if (value && typeof value === 'object') {
        let changed = false
        const out: Record<string, unknown> = {}
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
          const r = rewriteDeep(v)
          if (r.changed) changed = true
          out[k] = r.value
        }
        return { value: out, changed }
      }
      return { value, changed: false }
    }
    for (const file of files) {
      if (!fs.existsSync(file)) continue
      try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
        const r = rewriteDeep(parsed)
        if (!r.changed) continue
        writeTextRetry(file, JSON.stringify(r.value, null, 2))
        result.rewritten++
      } catch (e) {
        result.failed++
        console.warn('[assets] rewrite path failed:', file, e instanceof Error ? e.message : e)
      }
    }
  }

  /**
   * 一次启动迁移：
   * 1) 旧版 C 盘 userData/projects/<id>/assets 搬到输出根；
   * 2) 项目 JSON 目录与输出项目目录从内部 ID 改为跟随画布项目名（中文可见，重名加序号）；
   * 3) 同步重写项目 JSON、jobs.json、library.json 的绝对路径。
   */
  private migrateStorageLayout(): { renamed: number; moved: number; rewritten: number; failed: number } {
    const result = { renamed: 0, moved: 0, rewritten: 0, failed: 0 }
    const userProjectsRoot = path.join(this.root, 'projects')
    const outProjectsRoot = path.join(this.outputRoot(), 'canvas', 'projects')
    fs.mkdirSync(userProjectsRoot, { recursive: true })
    fs.mkdirSync(outProjectsRoot, { recursive: true })

    let projectsChanged = false
    const reserved = new Set<string>()
    for (const p of this.projects) {
      if (!p.dir?.trim()) continue
      p.dir = p.dir.trim()
      reserved.add(p.dir.toLowerCase())
    }
    for (const p of this.projects) {
      if (p.dir?.trim()) continue
      const base = sanitizeProjectFolderName(p.name)
      let candidate = base
      let n = 2
      while (reserved.has(candidate.toLowerCase()) || this.projectFolderOccupied(candidate, p.id, [])) {
        candidate = `${base} (${n})`
        n++
      }
      p.dir = candidate
      reserved.add(candidate.toLowerCase())
      projectsChanged = true
    }
    if (projectsChanged) this.writeJson(this.projectsFile, this.projects)

    const replacements: Array<[string, string]> = []
    const exact = new Map<string, string>()
    const addReplacement = (from: string, to: string): void => {
      if (!from || !to) return
      if (path.resolve(from).toLowerCase() === path.resolve(to).toLowerCase()) return
      replacements.push([from, to])
    }

    for (const p of this.projects) {
      const folder = p.dir || p.id
      const userOld = path.join(userProjectsRoot, p.id)
      const userNew = path.join(userProjectsRoot, folder)
      const outOld = path.join(outProjectsRoot, p.id)
      const outNew = path.join(outProjectsRoot, folder)
      const newAssets = path.join(outNew, 'assets')

      const legacyAssetDirs: string[] = [path.join(userOld, 'assets')]
      if (userNew.toLowerCase() !== userOld.toLowerCase()) legacyAssetDirs.push(path.join(userNew, 'assets'))
      for (const oldAssets of legacyAssetDirs) {
        if (!fs.existsSync(oldAssets)) continue
        if (path.resolve(oldAssets).toLowerCase() === path.resolve(newAssets).toLowerCase()) continue
        addReplacement(oldAssets, newAssets)
        this.moveLegacyAssetFiles(oldAssets, newAssets, result, exact)
        this.removeEmptyDirs(oldAssets)
      }

      if (userOld.toLowerCase() !== userNew.toLowerCase() && fs.existsSync(userOld)) {
        addReplacement(userOld, userNew)
        this.mergeMoveDir(userOld, userNew, result)
        result.renamed++
      }
      if (outOld.toLowerCase() !== outNew.toLowerCase() && fs.existsSync(outOld)) {
        addReplacement(outOld, outNew)
        this.mergeMoveDir(outOld, outNew, result)
        result.renamed++
      }
      fs.mkdirSync(userNew, { recursive: true })
    }

    if (replacements.length || exact.size) {
      const jsonFiles: string[] = []
      for (const p of this.projects) {
        const userNew = path.join(userProjectsRoot, p.dir || p.id)
        for (const file of this.walkFiles(userNew)) {
          if (file.toLowerCase().endsWith('.json')) jsonFiles.push(file)
        }
      }
      jsonFiles.push(this.jobsFile, path.join(this.root, 'library.json'))
      this.rewriteJsonPaths(jsonFiles, replacements, exact, result)
    }
    return result
  }

  /**
   * 项目改名时同步重命名两个物理目录（项目 JSON 目录 + 输出素材目录），并重写所有绝对路径。
   * 目标是原子目录改名；失败时回滚并返回 false，调用方保留旧目录。
   */
  private renameProjectFolders(oldFolder: string, newFolder: string): boolean {
    if (oldFolder.toLowerCase() === newFolder.toLowerCase()) return true
    const userRoot = path.join(this.root, 'projects')
    const outRoot = path.join(this.outputRoot(), 'canvas', 'projects')
    const oldUser = path.join(userRoot, oldFolder)
    const newUser = path.join(userRoot, newFolder)
    const oldOut = path.join(outRoot, oldFolder)
    const newOut = path.join(outRoot, newFolder)
    const done: Array<[string, string]> = []
    try {
      for (const [src, dst] of [
        [oldUser, newUser],
        [oldOut, newOut],
      ] as Array<[string, string]>) {
        if (!fs.existsSync(src)) continue
        if (fs.existsSync(dst)) throw new Error(`rename target exists: ${dst}`)
        fs.mkdirSync(path.dirname(dst), { recursive: true })
        fs.renameSync(src, dst)
        done.push([src, dst])
      }
    } catch (e) {
      console.warn('[assets] rename project dir failed:', e instanceof Error ? e.message : e)
      for (const [src, dst] of done.reverse()) {
        try {
          fs.renameSync(dst, src)
        } catch {
          /* 回滚失败会由下次启动迁移修正 */
        }
      }
      return false
    }

    const result = { moved: 0, rewritten: 0, failed: 0 }
    const replacements: Array<[string, string]> = []
    const exact = new Map<string, string>()
    const addReplacement = (from: string, to: string): void => {
      if (!from || !to) return
      if (path.resolve(from).toLowerCase() === path.resolve(to).toLowerCase()) return
      replacements.push([from, to])
    }
    const newAssets = path.join(newOut, 'assets')
    const movedLegacyAssets = path.join(newUser, 'assets')
    addReplacement(path.join(oldUser, 'assets'), newAssets)
    if (fs.existsSync(movedLegacyAssets)) {
      this.moveLegacyAssetFiles(movedLegacyAssets, newAssets, result, exact)
      this.removeEmptyDirs(movedLegacyAssets)
    }
    addReplacement(oldOut, newOut)
    addReplacement(oldUser, newUser)
    const jsonFiles = this.walkFiles(newUser).filter((f) => f.toLowerCase().endsWith('.json'))
    jsonFiles.push(this.jobsFile, path.join(this.root, 'library.json'))
    this.rewriteJsonPaths(jsonFiles, replacements, exact, result)
    if (result.rewritten || result.failed || result.moved) {
      console.log('[assets] rename project paths:', oldFolder, '→', newFolder, JSON.stringify(result))
    }
    this.jobs = this.readJson<Job[]>(this.jobsFile, [])
    return true
  }

  // ---------- 项目 ----------
  listProjects(): Project[] {
    return [...this.projects].sort((a, b) => b.updatedAt - a.updatedAt)
  }

  createProject(name: string): Project {
    const now = Date.now()
    const displayName = String(name ?? '').trim() || '未命名项目'
    const id = `p_${crypto()}`
    const p: Project = {
      id,
      name: displayName,
      dir: this.allocateProjectDir(displayName, id),
      createdAt: now,
      updatedAt: now,
    }
    this.projects.push(p)
    this.projectDir(p.id)
    this.writeJson(this.projectsFile, this.projects)
    return p
  }

  updateProject(id: string, patch: Partial<Project>): Project | null {
    const idx = this.projects.findIndex((p) => p.id === id)
    if (idx < 0) return null
    const prev = this.projects[idx]
    const next: Project = { ...prev, ...patch, id, updatedAt: Date.now() }
    if (typeof patch.name === 'string' && patch.name.trim() && patch.name.trim() !== prev.name) {
      const nextName = patch.name.trim()
      const oldFolder = prev.dir?.trim() || prev.id
      const newFolder = this.allocateProjectDir(nextName, id, [oldFolder])
      next.name = nextName
      if (newFolder !== oldFolder) {
        next.dir = this.renameProjectFolders(oldFolder, newFolder) ? newFolder : oldFolder
      } else {
        next.dir = oldFolder
      }
    }
    this.projects[idx] = next
    this.writeJson(this.projectsFile, this.projects)
    return next
  }

  deleteProject(id: string): void {
    const target = this.projects.find((p) => p.id === id)
    const folders = new Set<string>([id])
    if (target?.dir?.trim()) folders.add(target.dir.trim())
    this.projects = this.projects.filter((p) => p.id !== id)
    this.writeJson(this.projectsFile, this.projects)
    for (const folder of folders) {
      fs.rmSync(path.join(this.root, 'projects', folder), { recursive: true, force: true })
      fs.rmSync(path.join(this.outputRoot(), 'canvas', 'projects', folder), { recursive: true, force: true })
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

  private looksLikeAssetPath(value: string): boolean {
    if (!value || value.length < 4 || /\n/.test(value)) return false
    if (!/\.(png|jpe?g|webp|gif|bmp|avif|mp4|mov|webm|mkv|h265|avi|mp3|wav|flac|m4a|ogg)$/i.test(value)) return false
    if (!path.isAbsolute(value)) return false
    try {
      const rel = path.relative(this.outputRoot(), value)
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return true
    } catch {
      /* ignore */
    }
    return /[\\/]assets[\\/]/i.test(value) || /[\\/]library[\\/]files[\\/]/i.test(value)
  }

  /**
   * 识别原始文件已不存在的项目资产：
   * - cleanup=true 时，从项目 assets.json 资产库中移除失效记录（绝不改 canvas.json / timeline.json 的节点、连线与分镜结构）；
   * - 同时扫描画布与多分镜时间线中引用的路径，返回缺失清单供前端提示“资产已删除，需要替换或重新生成”。
   */
  pruneMissingAssets(projectId: string, cleanup = true): { removed: number; missing: string[] } {
    const list = this.assetsIndex(projectId)
    const missingMap = new Map<string, string>()
    const addMissing = (p: unknown): void => {
      if (typeof p !== 'string' || !p.trim()) return
      const key = p.toLowerCase()
      if (!missingMap.has(key)) missingMap.set(key, p)
    }
    let kept = list
    for (const a of list) {
      if (!a.filePath || !fs.existsSync(a.filePath)) addMissing(a.filePath)
    }
    if (cleanup) {
      kept = list.filter((a) => !!a.filePath && fs.existsSync(a.filePath))
      if (kept.length !== list.length) {
        this.writeAssets(projectId, kept)
        this.updateProject(projectId, {})
      }
    }
    const scan = (value: unknown): void => {
      if (typeof value === 'string') {
        if (this.looksLikeAssetPath(value) && !fs.existsSync(value)) addMissing(value)
        return
      }
      if (Array.isArray(value)) {
        for (const v of value) scan(v)
        return
      }
      if (value && typeof value === 'object') {
        for (const v of Object.values(value as Record<string, unknown>)) scan(v)
      }
    }
    scan(list)
    scan(this.loadCanvas(projectId))
    scan(this.loadTimeline(projectId))
    return { removed: list.length - kept.length, missing: Array.from(missingMap.values()) }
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
