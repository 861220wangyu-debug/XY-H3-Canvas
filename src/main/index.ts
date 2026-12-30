import './console-guard'
import path from 'node:path'
import fs from 'node:fs'
import crypto from 'node:crypto'
import { Readable } from 'node:stream'
import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  net,
  nativeImage,
  protocol,
  shell
} from 'electron'
import {
  IPC,
  type ChatEvent,
  type ComfyEvent,
  type TelaEvent,
  type TelaGenerateArgs,
  type TrumanExportBundleArgs,
  type TrumanSaveSceneArgs
} from '@shared/ipc'
import type { Asset, AppConfig, ChatRequest, GenerationImageRequest, LlmCompleteArgs, Provider } from '@shared/types'
import type { TelaSettingsBody } from '@shared/tela'
import { Store } from './store'
import { Repo } from './repo'
import { LibraryStore } from './library'
import { ComfyClient } from './comfy/client'
import { ComfyService } from './comfy/service'
import { TelaClient } from './tela/client'
import { TelaService } from './tela/service'
import { TelaLauncher } from './tela/launcher'
import { playCompletionSound } from './tela/completionSound'
import { runtimeIntegrity, verifyOnline } from './tela/integrity'
import { checkEngine, updateEngine, type EngineProgress } from './tela/engine'
import { cancelFastDownload, getFastState, resolveDownloader, runFastDownload } from './tela/downloader'
import { chatStream, generateImages, listModels, type StreamHandle } from './llm/openai'
import { llmComplete, llmModels, llmTest } from './llm/complete'
import { request } from './http'
import { applyPreparedAppUpdate, checkAppUpdate, downloadAppUpdate, installAppUpdate } from './appUpdate'
import { defaultOutputDir, ensureOutputLayout, resolveOutputDir } from './outputDir'
import { defaultModelsDir, ensureModelsLayout, resolveModelsDir } from './modelDir'

app.setName('H3-Canvas')
// 旧版把 userData 放在 %APPDATA%\TWY画布 下（中文目录，顺带让引擎读不了素材路径）。
// 首次以新名字启动时整目录搬过去；搬不动就退回旧目录，宁可名字旧也不能丢项目。
{
  const oldDir = path.join(app.getPath('appData'), 'TWY画布')
  const newDir = path.join(app.getPath('appData'), 'H3-Canvas')
  try {
    if (!fs.existsSync(newDir) && fs.existsSync(oldDir)) {
      fs.renameSync(oldDir, newDir)
      console.log('[app] userData 迁移完成:', oldDir, '->', newDir)
    }
  } catch (e) {
    console.error('[app] userData 迁移失败，继续使用旧目录:', e)
    if (fs.existsSync(oldDir)) app.setPath('userData', oldDir)
  }
}
protocol.registerSchemesAsPrivileged([
  { scheme: 'twyasset', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true } }
])

const isDev = !app.isPackaged
let win: BrowserWindow | null = null
let store: Store
let repo: Repo
let library: LibraryStore
let comfyService: ComfyService
let comfyClient: ComfyClient
let telaClient: TelaClient
let telaService: TelaService
let telaLauncher: TelaLauncher
const streams = new Map<string, StreamHandle>()

function emitComfy(e: ComfyEvent): void {
  win?.webContents.send(IPC.comfyEvent, e)
}

function emitTela(e: TelaEvent): void {
  if (e.type === 'succeeded') playCompletionSound()
  win?.webContents.send(IPC.telaEvent, e)
}

/** 主进程给界面的一句提示（不绑任务/节点）：完整性自愈、405 之类的运维结果都用它 */
function notifyTela(text: string, level: 'ok' | 'error' = 'ok'): void {
  if (!text) return
  win?.webContents.send(IPC.telaNotice, { text, level })
}

/**
 * 找可用的 FFmpeg：
 * 1. 设置页显式选择且文件仍存在；
 * 2. 安装包随附的 tela/tools/ffmpeg 或历史运行时目录；
 * 3. Tela /api/status 报告的路径（可能是 Tela 自动下载到 tela/bin 的完整版）；
 * 4. PATH 中的 ffmpeg。
 */
/** 已解析到的 ffmpeg 路径（进程内缓存，避免每条视频封面都去问 Tela） */
let ffmpegResolved: string | null = null

function bundledFfmpegCandidates(): string[] {
  const exeDir = path.dirname(process.execPath)
  const roots = app.isPackaged
    ? [exeDir]
    : [process.cwd(), app.getAppPath(), path.resolve(__dirname, '../..')]
  const rels = [
    path.join('tela', 'tools', 'ffmpeg', 'bin', 'ffmpeg.exe'),
    path.join('tela', 'bin', 'ffmpeg.exe'),
    path.join('resources', 'media-runtime', 'bin', 'ffmpeg.exe')
  ]
  return Array.from(new Set(roots.flatMap((root) => rels.map((rel) => path.join(root, rel)))))
}

async function resolveFfmpeg(): Promise<string> {
  const configured = String(store?.all()?.ffmpegPath ?? '').trim()
  if (configured && fs.existsSync(configured)) return configured

  // 更新覆盖安装后旧缓存路径可能已被镜像删除，不能继续复用。
  if (ffmpegResolved && ffmpegResolved !== 'ffmpeg' && fs.existsSync(ffmpegResolved)) return ffmpegResolved

  for (const candidate of bundledFfmpegCandidates()) {
    if (fs.existsSync(candidate)) {
      ffmpegResolved = candidate
      return candidate
    }
  }

  try {
    const st = await telaClient.status()
    const p = String(st.env?.ffmpeg_path ?? '').trim()
    if (p && fs.existsSync(p)) {
      ffmpegResolved = p
      return p
    }
  } catch {
    /* Tela 不在线就用 PATH */
  }
  ffmpegResolved = 'ffmpeg'
  return 'ffmpeg'
}

/** Tela 引擎自更新进度（下载 / 校验 / 解压 / 替换） */
function emitEngine(p: EngineProgress): void {
  win?.webContents.send(IPC.telaEngineEvent, p)
}

const MIME_MAP: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg'
}

/**
 * 本地文件 → Response，支持 HTTP Range（206）。
 * 视频要能拖动进度条/被 <video> 正常解码，必须回 Accept-Ranges 与 Content-Range；
 * 原来用 net.fetch(file://) 只会回 200 全量，seek 失败、部分编码器直接不播。
 */
/**
 * 内置静态资源根目录（effects 缩略图 / motions 预览视频 / icon）。
 * 打包后资源随 asar 一起走（app.asar/resources/*），app.getAppPath() 指向 app.asar 本身，
 * Electron 的 asar 层会把它当普通目录读；开发态 app.getAppPath() 就是工程根。
 * 保留 <安装目录>/resources/* 作为回退，兼容把资源外置的打包方式。
 */
function builtinResourceDir(): string {
  const packed = path.join(app.getAppPath(), 'resources')
  if (fs.existsSync(packed)) return packed
  return process.resourcesPath
}

async function fileResponse(filePath: string, req: Request): Promise<Response> {
  const stat = await fs.promises.stat(filePath)
  if (!stat.isFile()) return new Response('Not Found', { status: 404 })
  const headers: Record<string, string> = {
    'Content-Type': MIME_MAP[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache'
  }
  const range = req.headers.get('range')
  if (!range) {
    headers['Content-Length'] = String(stat.size)
    return new Response(Readable.toWeb(fs.createReadStream(filePath)) as ReadableStream, { status: 200, headers })
  }
  const m = /bytes=(\d*)-(\d*)/.exec(range)
  const start = m && m[1] ? Number(m[1]) : 0
  const rawEnd = m && m[2] ? Number(m[2]) : stat.size - 1
  const end = Math.min(Math.max(rawEnd, start), stat.size - 1)
  if (start >= stat.size) {
    return new Response('Range Not Satisfiable', {
      status: 416,
      headers: { 'Content-Range': `bytes */${stat.size}` }
    })
  }
  headers['Content-Length'] = String(end - start + 1)
  headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`
  return new Response(Readable.toWeb(fs.createReadStream(filePath, { start, end })) as ReadableStream, {
    status: 206,
    headers
  })
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1560,
    height: 980,
    minWidth: 1180,
    minHeight: 720,
    show: false,
    backgroundColor: '#08080c',
    frame: false,
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 12, y: 12 },
    icon: path.join(__dirname, '../../resources/icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true
    }
  })

  Menu.setApplicationMenu(null)

  win.once('ready-to-show', () => {
    win?.maximize()
    win?.show()
  })

  if (isDev && process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'))
  }

  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })
}

const TRUMAN_ID_RE = /^[A-Za-z0-9_-]{1,120}$/

function trumanShotDir(projectId: string, shotId: string): string {
  if (!TRUMAN_ID_RE.test(projectId) || !TRUMAN_ID_RE.test(shotId)) {
    throw new Error('非法的 H3 项目或镜头 id')
  }
  const dir = path.join(repo.projectDir(projectId), 'truman', shotId)
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true })
  return dir
}

function writeTrumanSceneDocument(projectId: string, shotId: string, document: unknown): void {
  if (!document || typeof document !== 'object') throw new Error('场景数据为空')
  const dir = trumanShotDir(projectId, shotId)
  const sceneFile = path.join(dir, 'scene.json')
  if (fs.existsSync(sceneFile)) fs.copyFileSync(sceneFile, `${sceneFile}.bak`)
  fs.writeFileSync(sceneFile, JSON.stringify(document, null, 2), 'utf8')
}

function safeRelativePath(root: string, relativePath: string, assetsOnly = false): string {
  const normalized = path.normalize(String(relativePath || '').replace(/\\/g, '/'))
  if (!normalized || normalized === '.' || path.isAbsolute(normalized) || normalized === '..' || normalized.startsWith(`..${path.sep}`)) {
    throw new Error('非法的 TrumanMap 文件路径')
  }
  if (assetsOnly && !normalized.startsWith(`assets${path.sep}`)) {
    throw new Error('TrumanMap 模型必须位于 assets/ 目录')
  }
  const abs = path.resolve(root, normalized)
  if (abs !== root && !abs.startsWith(`${root}${path.sep}`)) throw new Error('TrumanMap 文件路径越界')
  return abs
}

function ipcBuffer(data: ArrayBuffer | Uint8Array): Buffer {
  if (data instanceof Uint8Array) return Buffer.from(data)
  return Buffer.from(new Uint8Array(data))
}

function registerIpc(): void {
  // ---------- 配置 ----------
  ipcMain.handle(IPC.configGet, () => store.all())
  ipcMain.handle(IPC.configPatch, (_e, patch: Partial<AppConfig>) => {
    if (patch.outputDir !== undefined) {
      ensureOutputLayout(resolveOutputDir(patch.outputDir))
    }
    const before = store.all().comfy?.baseUrl
    const saved = store.patch(patch)
    // P0-3：ComfyUI 地址改动即时生效（之前只有 setProvider 才会切 baseUrl）
    if (patch.comfy?.baseUrl && patch.comfy.baseUrl !== before) comfyClient.setBaseUrl(patch.comfy.baseUrl)
    if (patch.tela?.baseUrl) telaClient.setBaseUrl(patch.tela.baseUrl)
    return saved
  })
  ipcMain.handle(IPC.configSetProvider, (_e, p: Provider) => {
    const saved = store.upsertProvider(p)
    if (p.baseUrl) comfyClient.setBaseUrl(store.all().comfy.baseUrl)
    return saved
  })
  ipcMain.handle(IPC.configRemoveProvider, (_e, id: string) => {
    store.removeProvider(id)
    return store.all()
  })

  // ---------- 提供商 ----------
  ipcMain.handle(IPC.providerTest, async (_e, p: Provider) => {
    try {
      const models = await listModels(p)
      return { ok: true, count: models.length, sample: models.slice(0, 8).map((m) => m.id) }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  })

  ipcMain.handle(IPC.providerModels, async (_e, p: Provider) => {
    const models = await listModels(p)
    const list = models.map((m) => m.id)
    const existing = store.all().providers.find((x) => x.id === p.id)
    if (existing) {
      store.upsertProvider({ ...existing, models: list, modelsFetchedAt: Date.now() })
    }
    return list
  })

  ipcMain.handle(IPC.chatStart, async (_e, req: ChatRequest) => {
    const provider = store.all().providers.find((p) => p.id === req.providerId)
    if (!provider) throw new Error('未找到 API 提供商，请先在设置中添加')
    const handle: StreamHandle = chatStream(
      provider,
      req.model,
      req.messages,
      (text) => win?.webContents.send(IPC.chatEvent, { streamId: req.streamId, type: 'delta', text } as ChatEvent),
      () => {
        win?.webContents.send(IPC.chatEvent, { streamId: req.streamId, type: 'done' } as ChatEvent)
        streams.delete(req.streamId)
      },
      (error) => {
        win?.webContents.send(IPC.chatEvent, { streamId: req.streamId, type: 'error', error } as ChatEvent)
        streams.delete(req.streamId)
      },
      req.temperature != null ? { temperature: req.temperature } : {}
    )
    streams.set(req.streamId, handle)
    return true
  })

  ipcMain.handle(IPC.chatAbort, (_e, streamId: string) => {
    streams.get(streamId)?.abort()
    streams.delete(streamId)
    return true
  })

  // ---------- 画布自带 LLM ----------
  ipcMain.handle(IPC.llmComplete, (_e, args: LlmCompleteArgs) => llmComplete(store.all().llm, args))
  ipcMain.handle(IPC.llmModels, () => llmModels(store.all().llm))
  ipcMain.handle(IPC.llmTest, (_e, model?: string) => llmTest(store.all().llm, model))

  /**
   * 内置 Agent 技能库：resources/skills 下一层/两层目录各算一个技能。
   * 渲染层只能按 id + 相对文件名读，读不到目录外的东西。
   */
  // 技能的可读文件类型：Markdown 说明 + 短剧工厂附带的脚本 / 结构化示例（只暴露白名单内的纯文本）
  const SKILL_TEXT_EXT = /^\S+\.(md|markdown|txt|py|mjs|json)$/i
  const skillBase = (): string => path.join(app.getAppPath(), 'resources', 'skills')

  const skillMeta = (md: string, fallback: string): { title: string; desc: string } => {
    const fm = /^---([\s\S]*?)---/.exec(md)?.[1] ?? ''
    const title = /^name:\s*["']?(.+?)["']?\s*$/m.exec(fm)?.[1]?.trim() || fallback
    const line = /^description:\s*(.*)$/m.exec(fm)
    let desc = ''
    if (line) {
      const first = line[1].trim()
      if (/^[>|][-+]?$/.test(first)) {
        // YAML 折叠/字面块：把后面的缩进行收起来
        const rest = fm.slice((line.index ?? 0) + line[0].length).split('\n')
        const parts: string[] = []
        for (const raw of rest) {
          if (!raw.trim()) {
            if (parts.length) break
            continue
          }
          if (!/^\s+/.test(raw)) break
          parts.push(raw.trim())
        }
        desc = parts.join(' ')
      } else {
        desc = first.replace(/^[>|][-+]?\s*/, '').replace(/^["']|["']$/g, '')
      }
    }
    return { title, desc: desc.replace(/\s+/g, ' ').trim().slice(0, 260) }
  }

  /** 扫技能库：SKILL.md 所在目录即一个技能；无 SKILL.md 的目录（如 library）继续下钻一层 */
  const scanSkills = (dir: string, idPrefix: string, depth: number): Array<{
    id: string
    title: string
    desc: string
    files: string[]
  }> => {
    const out: Array<{ id: string; title: string; desc: string; files: string[] }> = []
    let subs: fs.Dirent[] = []
    try {
      subs = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory())
    } catch {
      return out
    }
    for (const sub of subs) {
      const abs = path.join(dir, sub.name)
      const id = idPrefix ? `${idPrefix}/${sub.name}` : sub.name
      let md = ''
      try {
        md = fs.readFileSync(path.join(abs, 'SKILL.md'), 'utf8')
      } catch {
        md = ''
      }
      if (!md.trim()) {
        if (depth > 0) out.push(...scanSkills(abs, id, depth - 1))
        continue
      }
      const files: string[] = []
      const walk = (d: string, pre: string, left: number): void => {
        let items: fs.Dirent[] = []
        try {
          items = fs.readdirSync(d, { withFileTypes: true })
        } catch {
          return
        }
        for (const it of items) {
          if (files.length >= 240) return
          const rel = pre ? `${pre}/${it.name}` : it.name
          if (it.isDirectory()) {
            if (left > 0) walk(path.join(d, it.name), rel, left - 1)
          } else if (SKILL_TEXT_EXT.test(rel)) {
            files.push(rel)
          }
        }
      }
      walk(abs, '', 3)
      files.sort()
      const meta = skillMeta(md, sub.name)
      out.push({ id, title: meta.title, desc: meta.desc, files })
    }
    return out
  }

  ipcMain.handle(
    IPC.agentSkill,
    (
      _e,
      req?: { list?: boolean; id?: string; file?: string; maxChars?: number }
    ): { ok: boolean; base: string; skills: Array<{ id: string; title: string; desc: string; files: string[] }>; text?: string; file?: string } => {
      const base = skillBase()
      const skills = scanSkills(base, '', 1)
      if (req?.list || !req?.id) return { ok: skills.length > 0, base, skills }
      const hit = skills.find((s) => s.id === req.id)
      if (!hit) return { ok: false, base, skills }
      const file = (req.file ?? 'SKILL.md').replace(/\\/g, '/').replace(/^\/+/, '')
      if (!hit.files.includes(file)) return { ok: false, base, skills }
      try {
        let text = fs.readFileSync(path.join(base, hit.id, file), 'utf8')
        const cap = Math.min(Math.max(req.maxChars ?? 9000, 800), 60000)
        if (text.length > cap) text = `${text.slice(0, cap)}\n…（已截断，原文 ${text.length} 字）`
        return { ok: true, base, skills, text, file: `${hit.id}/${file}` }
      } catch {
        return { ok: false, base, skills }
      }
    }
  )

  ipcMain.handle(IPC.imageGenerate, async (_e, req: GenerationImageRequest) => {
    const provider = store.all().providers.find((p) => p.id === req.providerId)
    if (!provider) throw new Error('未找到 API 提供商')
    const results = await generateImages(provider, {
      model: req.model,
      prompt: req.prompt,
      size: req.size,
      n: req.n ?? 1
    })
    const assets: Asset[] = []
    for (const r of results) {
      if (r.b64) {
        assets.push(
          repo.saveBuffer(req.projectId, Buffer.from(r.b64, 'base64'), '.png', {
            source: 'external',
            prompt: req.prompt,
            model: req.model,
            meta: { revisedPrompt: r.revisedPrompt }
          })
        )
      } else if (r.url) {
        const res = await request(r.url, { timeoutMs: 180_000 })
        const ext = path.extname(new URL(r.url).pathname) || '.png'
        assets.push(
          repo.saveBuffer(req.projectId, res.body, ext, {
            source: 'external',
            prompt: req.prompt,
            model: req.model,
            meta: { url: r.url, revisedPrompt: r.revisedPrompt }
          })
        )
      }
    }
    return assets
  })

  // ---------- ComfyUI ----------
  ipcMain.handle(IPC.comfyStatus, async () => comfyClient.status())
  ipcMain.handle(IPC.comfyOptions, async (_e, force?: boolean) => comfyClient.options(force))
  ipcMain.handle(IPC.comfyFiles, async (_e, node: string, key: string, force?: boolean) =>
    comfyClient.modelsForNode(node, key, force)
  )
  ipcMain.handle(IPC.comfyQueue, async (_e, args: { kind: 'h3' | 'moss' | 'custom'; projectId: string; params: never }) => {
    if (args.kind === 'h3') return comfyService.runH3({ projectId: args.projectId, params: args.params })
    if (args.kind === 'moss') return comfyService.runMoss({ projectId: args.projectId, params: args.params })
    return comfyService.runCustom(args.params)
  })
  ipcMain.handle(IPC.comfyCancel, async (_e, jobId: string) => {
    const job = repo.listJobs().find((j) => j.id === jobId)
    if (job?.promptId) await comfyClient.cancelPrompt(job.promptId)
    repo.updateJob(jobId, { status: 'canceled' })
    return true
  })
  ipcMain.handle(IPC.comfyInterrupt, async () => {
    await comfyClient.interrupt()
    return true
  })
  ipcMain.handle(IPC.comfyUpload, async (_e, filePath: string) => comfyClient.uploadImage(filePath))

  // ---------- Tela 后端（生成模型 / 工作流接口）----------
  ipcMain.handle(IPC.telaStatus, async () => telaService.status())
  ipcMain.handle(IPC.telaRecipes, async () => telaService.recipes())
  ipcMain.handle(IPC.telaRecipeSave, async (_e, body: { name: string; params: Record<string, unknown>; desc?: string; id?: string }) =>
    telaClient.saveRecipe(body)
  )
  ipcMain.handle(IPC.telaQueue, async () => telaClient.queue())
  ipcMain.handle(IPC.telaGenerate, async (_e, args: TelaGenerateArgs) => telaService.submit(args))
  ipcMain.handle(IPC.telaCancel, async (_e, jobId: string) => telaService.cancel(jobId))
  ipcMain.handle(IPC.telaUpload, async (_e, filePath: string) => telaClient.upload(filePath))
  ipcMain.handle(IPC.telaSettings, async (_e, body: TelaSettingsBody) => {
    // 空的 models_dir 视为“恢复默认”：写回应用目录下的 models，并清掉画布里的手动覆盖。
    const rawModelsDir = body.models_dir
    const hasModelsDir = typeof rawModelsDir === 'string'
    const explicitModelsDir = hasModelsDir ? rawModelsDir.trim() : undefined
    const rawExtra = (body as Record<string, unknown>).extra_models_dirs
    const hasExtra = Array.isArray(rawExtra)
    const extras = hasExtra
      ? (rawExtra as unknown[]).map((x) => String(x || '').trim()).filter(Boolean)
      : undefined
    const nextBody = {
      ...body,
      ...(hasModelsDir ? { models_dir: resolveModelsDir(explicitModelsDir) } : {}),
      ...(hasExtra ? { extra_models_dirs: extras } : {})
    }
    await telaClient.saveSettings(nextBody)
    if (hasModelsDir) {
      if (explicitModelsDir) ensureModelsLayout(explicitModelsDir)
      store.patch({ tela: { ...store.all().tela, modelsDir: explicitModelsDir ?? '' } })
    }
    if (hasExtra) {
      store.patch({ tela: { ...store.all().tela, extraModelsDirs: extras ?? [] } })
    }
    // 改了模型目录/附加目录后，旧的扫描缓存立即作废，后续下拉清单必须按新目录重扫
    if (hasModelsDir || hasExtra) telaClient.invalidateModelsCache()
    return telaService.status()
  })
  ipcMain.handle(IPC.telaLaunch, async () => {
    const r = await telaLauncher.start()
    // 启动失败原因同时推一条 toast：设置页会自己 toast 返回的 message，但画布页看不到
    if (!r.ok) notifyTela(r.message, 'error')
    return { ...r, lifecycle: telaLauncher.statusText() }
  })
  ipcMain.handle(IPC.telaLifecycle, async () => ({ ...telaLauncher.statusText(), baseUrl: store.all().tela.baseUrl }))
  ipcMain.handle(IPC.telaWorkbench, async () => {
    // Tela 工作台不作为独立前端暴露：只作为画布生成方案（引擎由服务方式内嵌运行）
    return false
  })
  // 第二个参数 force：只有用户点「刷新清单」才重扫，平时走 TelaClient 内部缓存
  ipcMain.handle(IPC.telaModels, async (_e, force?: boolean) => {
    const scan = await telaClient.models(!!force)
    // fork 引擎的三族（MOSS-Image / Qwen-Image 2.1 / Krea 2）Studio 扫不出来，按目录归类单独收进 scan.fork。
    // 关键：不再并进 available_* —— Studio 自己的扫描也会把这些文件扫进通用清单，
    // 一并列会把 H3 节点的底模/LoRA/VAE/编码器下拉搅混（moss底模、krea2_* LoRA、qwen_image_2.1_vae 混在 H3 里）。
    const fork = await telaService.forkModelFiles()
    // H3 侧要清干净的三个家族（含跑不了的 repack / 第三方 merge，它们既不属于 H3 也不在 fork 清单里）
    const FORK_ANY = /moss|krea[_\s-]?2|qwen[_\s-]?image[_\s-]?2\.1|qwen21/i
    const FORK_LORA_ANY = /moss|krea[_\s-]?2|qwen[_\s-]?image|qwen21|qwen_?2\.1/i
    // fork 的 VAE 里 qwen_image_vae 是共用件（H3 侧的编辑链路也会用），只从 H3 清单里摘掉 fork 独占的那几个
    const forkVae = fork.vaes.filter((n) => !/^qwen_image_vae\.safetensors$/i.test(n))
    const dropList = (list: string[] | undefined, extra: string[], re?: RegExp): string[] => {
      const s = new Set(extra)
      return (list ?? []).filter((n) => !s.has(n) && !(re && re.test(n)))
    }
    scan.available_dit = dropList(scan.available_dit, fork.checkpoints, FORK_ANY)
    scan.available_loras = dropList(scan.available_loras, fork.loras, FORK_LORA_ANY)
    scan.available_image_vaes = dropList(scan.available_image_vaes, forkVae)
    scan.available_text_encoders = dropList(scan.available_text_encoders, fork.textEncoders)
    if (scan.available_loras_detail?.length) {
      scan.available_loras_detail = scan.available_loras_detail.filter(
        (d) => !fork.loras.includes(d.filename) && !FORK_LORA_ANY.test(d.filename)
      )
    }
    scan.fork = fork
    return scan
  })
  ipcMain.handle(IPC.telaDownloadModels, async (_e, ids: string[]) => telaClient.downloadModels(ids))
  ipcMain.handle(
    IPC.telaDownloadBundle,
    async (_e, body: { path?: string; precision?: 'auto' | 'nvfp4' | 'int4' | 'int8'; playstyles?: Array<'swap' | 'image' | 'video'> }) =>
      telaClient.downloadBundle(body)
  )
  ipcMain.handle(IPC.telaTask, async () => telaClient.taskState())
  ipcMain.handle(IPC.telaDownloadProgress, async () => telaClient.downloadProgress())
  ipcMain.handle(IPC.telaTaskCancel, async () => telaClient.cancelCurrentTask())
  // 三个辅助接口（Tela v0.4.12+）：切镜检测 / 看片写词 / 分镜无损拼接
  // Tela 只认「自己上传过或自己产出过」的文件；画布里的项目素材它没见过，必须先送上去换它的路径。
  // 同一个文件短时间内反复点工具时走缓存，避免每次重复上传几十兆。
  const telaPathCache = new Map<string, { p: string; ts: number }>()
  const ensureTelaPath = async (p: string, force = false): Promise<string> => {
    if (!p) return p
    if (!force && !/[^\x00-\x7F]/.test(p)) return p
    const hit = telaPathCache.get(p)
    if (hit && Date.now() - hit.ts < 30 * 60_000) return hit.p
    try {
      const up = await telaClient.upload(p)
      if (up.path) {
        telaPathCache.set(p, { p: up.path, ts: Date.now() })
        return up.path
      }
      return p
    } catch {
      return p
    }
  }
  ipcMain.handle(IPC.telaDetectCuts, async (_e, args: { videoPath: string; threshold?: number }) => {
    const p = await ensureTelaPath(args.videoPath, true)
    return telaClient.detectCuts(p, args.threshold ?? 0.3)
  })
  ipcMain.handle(
    IPC.telaWatchPrompt,
    async (
      _e,
      args: {
        videoPath: string
        roleImage?: string
        swapEngine?: string
        extraImages?: string[]
        extraRoles?: string[]
        sceneNote?: string
        promptStyle?: string
        keepBg?: boolean
        blurMode?: string
        seconds?: number
        notes?: string
      }
    ) => {
      const video = await ensureTelaPath(args.videoPath, true)
      const role = args.roleImage ? await ensureTelaPath(args.roleImage, true) : ''
      // 额外参考图同样要过一遍路径规整：中文路径引擎读不到
      const extras: string[] = []
      for (const p of (args.extraImages ?? []).slice(0, 8)) {
        if (p) extras.push(await ensureTelaPath(p, true))
      }
      return telaClient.watchPrompt({
        guide_video: video,
        role_image: role,
        extra_images: extras,
        extra_ref_roles: args.extraRoles ?? [],
        swap_scene_note: args.sceneNote ?? '',
        swap_engine: args.swapEngine ?? 'ref2va',
        prompt_style: args.promptStyle ?? 'h3_6section',
        keep_bg: args.keepBg !== false,
        keep_audio: true,
        blur_mode: args.blurMode ?? 'none',
        seconds: args.seconds,
        notes: args.notes ?? ''
      })
    }
  )
  ipcMain.handle(IPC.telaConcat, async (_e, args: { clips: string[]; outName?: string; reencode?: boolean; projectId?: string }) => {
    const clips: string[] = []
    for (const c of args.clips ?? []) clips.push(await ensureTelaPath(c, true))
    const res = await telaClient.concat(clips, args.outName ?? '', !!args.reencode)
    // 拼接产物落在 Tela 的 outputs 里，画布这边要变成项目资产才能真正用起来
    const url = res.url || res.output_url || ''
    if (!args.projectId || !url) return { ...res, assetPath: '' }
    try {
      const buf = await telaClient.downloadOutput(url)
      const asset = repo.saveBuffer(args.projectId, buf, '.mp4', {
        kind: 'video',
        source: 'tela',
        fileNameHint: `storyboard_concat_${Date.now()}.mp4`,
        meta: { clips: args.clips }
      })
      return { ...res, assetPath: asset.filePath, assetId: asset.id }
    } catch (e) {
      return { ...res, assetPath: '', saveError: e instanceof Error ? e.message : String(e) }
    }
  })
  // 极速下载：多线程分段，不走 Tela 队列（单连接实测只有 0.85 MB/s）
  ipcMain.handle(IPC.telaFastDownload, async (_e, args: { ids: string[]; modelsDir?: string }) => {
    const aria = resolveDownloader(app.getAppPath())
    if (!aria) throw new Error('没有找到下载器（应为 tools/downloader/downloader.exe）')
    const scan = await telaClient.models()
    const ids = args.ids || []
    const items = (scan.catalog || []).filter((m) => ids.includes(m.id))
    if (!items.length) throw new Error('没有选中有效模型')
    const dir = args.modelsDir || scan.models_dir
    if (!dir) throw new Error('模型目录为空')
    void runFastDownload(items, dir, aria)
    return { ok: true, total: items.length }
  })
  ipcMain.handle(IPC.telaFastDownloadState, async () => getFastState(app.getAppPath()))
  ipcMain.handle(IPC.telaFastDownloadCancel, async () => {
    cancelFastDownload()
    return { ok: true }
  })
  // 队列控制：画布这边排的队，用户要能暂停 / 调序 / 清空
  ipcMain.handle(IPC.telaQueuePause, async (_e, paused: boolean) => telaClient.queuePause(!!paused))
  ipcMain.handle(IPC.telaQueueReorder, async (_e, taskId: string, direction: 'up' | 'down' | 'top') =>
    telaClient.queueReorder(taskId, direction)
  )
  ipcMain.handle(IPC.telaQueueCancel, async (_e, taskId: string) => {
    const id = String(taskId || '').trim()
    if (!id) return { ok: false, reason: '缺少任务 ID' }
    return telaClient.cancel(id)
  })
  ipcMain.handle(IPC.telaQueueClear, async () => telaClient.queueClear())
  // 抽尾帧：Tela 的 /api/extract-last-frame 只认它自己 outputs 里的文件，画布产物在项目目录，
  // 所以这里直接用 FFmpeg 抽，落成项目资产再回给节点
  // 局部重绘遮罩：渲染层把涂抹结果导成 PNG dataURL，这里落成项目内文件，
  // 生成时由主进程作为 mask_path 上传给 Tela
  // ── 缩略图 ──
  // 素材广场、节点缩略图这类网格一律走这里：原图动辄几十 MB，直接丢给渲染层解码会把主线程压死。
  // 结果按「路径 + 修改时间 + 目标尺寸」缓存到临时目录，同一张图只解码一次。
  const thumbDir = path.join(app.getPath('temp'), 'twy_thumbs')
  // 解码并发上限 2：网格一次挂几十张大图时，同时解码会把 CPU 打满、界面发卡；
  // 同一张图并发请求也合并成一次（inflight 去重）。
  const THUMB_CONCURRENCY = 2
  let thumbActive = 0
  const thumbWaiters: (() => void)[] = []
  const thumbLock = async (): Promise<void> => {
    if (thumbActive < THUMB_CONCURRENCY) {
      thumbActive++
      return
    }
    await new Promise<void>((resolve) => thumbWaiters.push(resolve))
    thumbActive++
  }
  const thumbUnlock = (): void => {
    thumbActive--
    const next = thumbWaiters.shift()
    if (next) next()
  }
  const thumbInflight = new Map<string, Promise<string>>()

  const buildThumb = async (file: string, size: number, out: string): Promise<string> => {
    await thumbLock()
    try {
      if (fs.existsSync(out)) return out
      // 视频：抽首帧当封面。绝不能让网格里挂几十个 <video>，每个都要建解码器，滚动必卡。
      if (/\.(mp4|mov|webm|mkv|avi)$/i.test(file)) return await videoPoster(file, size, out)
      // 优先用系统级缩略图（异步、不占主线程解码），失败再退回 nativeImage
      let img: Electron.NativeImage | null = await nativeImage
        .createThumbnailFromPath(file, { width: size, height: size })
        .catch(() => null)
      if (!img || img.isEmpty()) {
        const src = nativeImage.createFromPath(file)
        img = src.isEmpty() ? null : src.resize({ width: size, quality: 'good' })
      }
      if (!img || img.isEmpty()) return file
      fs.mkdirSync(thumbDir, { recursive: true })
      fs.writeFileSync(out, img.toJPEG(82))
      return out
    } finally {
      thumbUnlock()
    }
  }

  /** 视频首帧封面：失败就返回空串，调用方回退到占位 */
  async function videoPoster(file: string, size: number, out: string): Promise<string> {
    try {
      const ff = await resolveFfmpeg()
      fs.mkdirSync(thumbDir, { recursive: true })
      await new Promise<void>((resolve) => {
        const p = spawn(
          ff,
          ['-ss', '0', '-i', file, '-frames:v', '1', '-vf', `scale=${size}:-2`, '-q:v', '4', '-y', out],
          { windowsHide: true }
        )
        let done = false
        const end = (): void => {
          if (done) return
          done = true
          resolve()
        }
        p.on('error', end)
        p.on('exit', end)
        setTimeout(end, 15000)
      })
      return fs.existsSync(out) ? out : ''
    } catch {
      return ''
    }
  }

  ipcMain.handle(IPC.thumbGet, async (_e, args: { path: string; size?: number }) => {
    const file = String(args?.path ?? '')
    const size = Math.max(64, Math.min(1024, Number(args?.size) || 256))
    try {
      if (!file || !fs.existsSync(file)) return { ok: false, path: '' }
      const st = fs.statSync(file)
      const key = crypto.createHash('sha1').update(`${file}|${st.mtimeMs}|${size}`).digest('hex').slice(0, 16)
      const out = path.join(thumbDir, `${key}.jpg`)
      if (fs.existsSync(out)) return { ok: true, path: out }
      let task = thumbInflight.get(key)
      if (!task) {
        task = buildThumb(file, size, out).finally(() => thumbInflight.delete(key))
        thumbInflight.set(key, task)
      }
      return { ok: true, path: await task }
    } catch {
      return { ok: true, path: file }
    }
  })

  ipcMain.handle(IPC.telaSaveMask, async (_e, args: { projectId: string; dataUrl: string }) => {
    const m = /^data:image\/(png|jpeg);base64,(.+)$/i.exec(args.dataUrl || '')
    if (!m) throw new Error('遮罩数据无效')
    const buf = Buffer.from(m[2], 'base64')
    const asset = repo.saveBuffer(args.projectId, buf, '.png', { source: 'canvas', fileNameHint: 'mask.png' })
    return { ok: true, path: asset.filePath }
  })

  ipcMain.handle(IPC.telaLastFrame, async (_e, args: { projectId: string; videoPath: string }) => {
    const ff = await resolveFfmpeg()
    const tmpDir = fs.mkdtempSync(path.join(app.getPath('temp'), 'twy_lf_'))
    const out = path.join(tmpDir, 'last.png')
    const run = (argv: string[]): Promise<number> =>
      new Promise<number>((resolve) => {
        const p = spawn(ff, argv, { windowsHide: true })
        let err = ''
        p.stderr.on('data', (d) => (err += String(d)))
        p.on('error', () => resolve(-1))
        p.on('close', (code) => resolve(code ?? -1))
      })
    const base = ['-y', '-hide_banner', '-loglevel', 'error']
    try {
      let code = await run([...base, '-sseof', '-1.0', '-i', args.videoPath, '-vf', 'reverse', '-frames:v', '1', out])
      if (code !== 0 || !fs.existsSync(out)) {
        // 短片或 seek 失败时退回全片反转抽帧
        code = await run([...base, '-i', args.videoPath, '-vf', 'reverse', '-frames:v', '1', out])
      }
      if (code !== 0 || !fs.existsSync(out)) throw new Error('抽帧失败：FFmpeg 不可用或该文件不含视频轨')
      const buf = fs.readFileSync(out)
      const asset = repo.saveBuffer(args.projectId, buf, '.png', {
        source: 'canvas',
        fileNameHint: 'lastframe.png'
      })
      return { ok: true, path: asset.filePath, assetId: asset.id, width: asset.width, height: asset.height }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
  /** 抽取上一镜最后 22/5 帧为裁剪片段（只作为 Tela 原生 --extend 的输入 clip，不再作为普通参考视频混入首尾帧模式） */
  ipcMain.handle(IPC.telaTailFrames, async (_e, args: { projectId: string; videoPath: string; frames: 5 | 22 }) => {
    const frames = args.frames === 5 ? 5 : 22
    const ff = await resolveFfmpeg()
    const tmpDir = fs.mkdtempSync(path.join(app.getPath('temp'), 'twy_tail_'))
    const out = path.join(tmpDir, `tail_${frames}f.mp4`)
    const run = (argv: string[]): Promise<number> =>
      new Promise<number>((resolve) => {
        const p = spawn(ff, argv, { windowsHide: true })
        p.on('error', () => resolve(-1))
        p.on('close', (code) => resolve(code ?? -1))
      })
    const base = ['-y', '-hide_banner', '-loglevel', 'error']
    const vf = `reverse,trim=end_frame=${frames},reverse`
    const tailArgs = ['-i', args.videoPath, '-vf', vf, '-frames:v', String(frames), '-an', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '20', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out]
    try {
      const seekSec = (frames / 24 + 1.5).toFixed(2)
      let code = await run([...base, '-sseof', `-${seekSec}`, ...tailArgs])
      if (code !== 0 || !fs.existsSync(out) || fs.statSync(out).size < 200) code = await run([...base, ...tailArgs])
      if (code !== 0 || !fs.existsSync(out)) throw new Error('尾段视频裁剪失败：FFmpeg 不可用或该文件不含视频轨')
      const buf = fs.readFileSync(out)
      const asset = repo.saveBuffer(args.projectId, buf, '.mp4', {
        kind: 'video',
        source: 'canvas',
        fileNameHint: `tail_${frames}f.mp4`,
        meta: { chainTailFrames: frames }
      })
      return { ok: true, path: asset.filePath, assetId: asset.id, frames }
    } catch (e) {
      return { ok: false, path: '', frames, error: e instanceof Error ? e.message : String(e) }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
  ipcMain.handle(IPC.telaLogsFull, async () => {
    const base = await telaClient.logsFull().catch(() => ({ lines: [] as string[] }))
    const forkLines = telaService.recentForkLogs()
    if (!forkLines.length) return base
    return { ...base, lines: [...(base.lines ?? []), ...forkLines].slice(-900) }
  })
  ipcMain.handle(IPC.telaLogsStart, async () => {
    telaService.startLogs()
    return true
  })
  ipcMain.handle(IPC.telaLogsStop, async () => {
    telaService.stopLogs()
    return true
  })
  ipcMain.handle(IPC.telaUpdateStatus, async () => {
    const s = await telaClient.updateStatus()
    // Tela 自报的 supervised 只看环境变量：上次应用退出把 supervisor 杀掉后，
    // 留下的 worker 仍然自称 supervised，点「重启并应用」就会把自己弄死且没人应用更新。
    // 这里用「这个进程是不是我们拉起的」覆盖它，界面才不会骗人。
    const owned = telaLauncher.owns()
    return { ...s, supervised_reported: s.supervised, supervised: s.supervised && owned, owned }
  })
  ipcMain.handle(IPC.telaUpdateCheck, async (_e, force?: boolean) => telaClient.updateCheck(!!force))
  ipcMain.handle(IPC.telaUpdatePrepare, async (_e, mirror?: string) => telaClient.updatePrepare(mirror))
  /**
   * 应用 Studio 更新并重启：更新由 Studio 自己的 updater 完成，画布不写它目录里的任何文件。
   * 完成后只读复核一次完整性；不通过就提示用官方完整包修复。
   */
  const applyUpdateWithVerify = async (): Promise<unknown> => {
    const r = await telaLauncher.applyStudioUpdate()
    try {
      const done = r as { ok?: boolean }
      if (done.ok) {
        const v = await verifyOnline(store.all().tela.baseUrl)
        if (!v.ok && v.tampered.length) {
          notifyTela(`后端完整性校验未通过：${v.tampered.join('、')}。画布不会改 Studio 文件，请用官方完整包修复。`, 'error')
        }
      }
    } catch (e) {
      notifyTela(`更新后完整性检查异常：${(e as Error).message}`, 'error')
    }
    return r
  }
  ipcMain.handle(IPC.telaUpdateRestart, async () => applyUpdateWithVerify())
  ipcMain.handle(IPC.telaUpdateRollback, async (_e, backupName?: string) => {
    // 不传就从备份列表里取最新的一个：Studio 的 /api/update/rollback 必须带文件名，
    // 界面以前不带，按钮点了只会收到「备份文件名无效」。
    let name = backupName
    if (!name) {
      const s = await telaClient.updateStatus().catch(() => null)
      const cur = s?.current_version ?? ''
      // Studio 返回的备份是 {name, version, created_at} 对象数组，不是文件名
      const list = (s?.backups ?? [])
        .map((b) => (typeof b === 'string' ? { name: b, version: '' } : b))
        .filter((b) => b && b.name)
        .sort((a, b) => a.name.localeCompare(b.name))
      // 取「最新一个、版本号不等于当前版本」的备份，否则可能回滚到同一版
      const pick = [...list].reverse().find((b) => {
        const m = /backup_v([0-9]+\.[0-9]+\.[0-9]+)_/.exec(b.name)
        return m && m[1] !== cur
      })
      name = pick?.name || (list.length ? list[list.length - 1].name : '')
      if (!name) throw new Error('还没有可回滚的历史版本备份')
    }
    const r = (await telaClient.updateRollback(name)) as Record<string, unknown>
    if (r && r['ok'] === false) throw new Error(String(r['error'] || '准备回滚包失败'))
    // 回滚和更新一样只是「把包暂存好」，必须再走一次应用+重启，否则界面说重启了其实什么都没发生
    return await applyUpdateWithVerify()
  })
  ipcMain.handle(IPC.telaUpdateSkip, async (_e, version: string) => telaClient.updateSkip(version))

  // Tela 引擎（后端 tela.exe + dll）自更新：Tela 自己的 /api/update 只管 studio，管不了引擎
  ipcMain.handle(IPC.telaEngineCheck, async () => {
    const root = telaLauncher.resolveRoot()
    if (!root) {
      return {
        ok: false,
        current: '',
        latest: '',
        updateAvailable: false,
        assetName: '',
        assetSize: 0,
        sha256: '',
        binDir: '',
        error: '找不到 Tela 运行时目录（tela\\run_tela.py）'
      }
    }
    return await Promise.race([
      checkEngine(root),
      new Promise((resolve) =>
        setTimeout(
          () =>
            resolve({
              ok: false,
              current: '',
              latest: '',
              updateAvailable: false,
              assetName: '',
              assetUrl: '',
              assetSize: 0,
              sha256: '',
              binDir: '',
              error: '检查超时（30s）：GitHub 没响应。已尝试 DoH 直连，仍失败请检查本机网络。'
            }),
          30_000
        )
      )
    ])
  })
  ipcMain.handle(IPC.telaEngineUpdate, async (_e, mirror?: string) => {
    const root = telaLauncher.resolveRoot()
    if (!root) throw new Error('找不到 Tela 运行时目录（tela\\run_tela.py）')
    // 先问队列：有任务在跑就别动 dll，替换会把正在渲染的任务弄崩
    const q = await telaClient.queue().catch(() => null)
    if (q && (q.active || (q.pending_count ?? 0) > 0)) {
      throw new Error('Tela 还有生成任务在跑，等它跑完再更新引擎（此时替换 dll 会打断渲染）')
    }
    // 运行中的服务会用 bin\\tela.exe 和 dll：到替换那一步才停服（下载几分钟到几十分钟，别提前下线）
    const wasOnline = !!(await telaLauncher.currentVersion())
    try {
      const r = await updateEngine(root, store.all().tela.baseUrl, emitEngine, {
        beforeSwap: wasOnline ? () => telaLauncher.stopForMaintenance() : undefined,
        mirror: String(mirror ?? '')
      })
      return { ...r, status: await telaService.status() }
    } finally {
      if (wasOnline) {
        const started = await telaLauncher.start()
        if (!started.ok) emitEngine({ phase: 'error', pct: 100, text: `引擎已替换，但服务没起来：${started.message}` })
      }
    }
  })

  // ---------- 项目 / 资产 ----------
  ipcMain.handle(IPC.projectList, () => {
    const list = repo.listProjects()
    return list.map((p) => ({ ...p, canvas: undefined, timeline: undefined }))
  })
  ipcMain.handle(IPC.projectCreate, (_e, name: string) => repo.createProject(name))
  ipcMain.handle(IPC.projectUpdate, (_e, id: string, patch: Record<string, unknown>) => repo.updateProject(id, patch))
  ipcMain.handle(IPC.projectDelete, (_e, id: string) => {
    repo.deleteProject(id)
    return true
  })
  ipcMain.handle(IPC.projectSaveCanvas, (_e, id: string, canvas: unknown) => {
    repo.saveCanvas(id, canvas)
    return true
  })
  ipcMain.handle(IPC.projectLoadCanvas, (_e, id: string) => repo.loadCanvas(id))
  /** Agent 附件（剧本）按项目记：不传 data 就是读，传 null 就是清掉 */
  ipcMain.handle(IPC.projectAgentAttach, (_e, id: string, data?: unknown) => {
    if (data === undefined) return repo.loadAgentAttach(id)
    repo.saveAgentAttach(id, data as unknown | null)
    return true
  })
  ipcMain.handle(IPC.projectLoadTimeline, (_e, id: string) => repo.loadTimeline(id))
  ipcMain.handle(IPC.projectSaveTimeline, (_e, id: string, timeline: unknown) => {
    repo.saveTimeline(id, timeline)
    return true
  })
  ipcMain.handle(IPC.assetList, (_e, projectId: string) => {
    repo.pruneMissingAssets(projectId, store.all().autoCleanMissingAssets !== false)
    return repo.listAssets(projectId)
  })
  ipcMain.handle(IPC.assetPruneMissing, (_e, projectId: string) =>
    repo.pruneMissingAssets(projectId, store.all().autoCleanMissingAssets !== false)
  )
  ipcMain.handle(IPC.assetImport, async (_e, projectId: string, filePath: string) => repo.importFile(projectId, filePath))
  ipcMain.handle(IPC.assetDelete, (_e, projectId: string, assetId: string) => {
    repo.deleteAsset(projectId, assetId, store.all().syncLocalAssets === true)
    return true
  })
  ipcMain.handle(IPC.assetDeleteMany, (_e, projectId: string, assetIds: string[]) =>
    repo.deleteAssets(projectId, Array.isArray(assetIds) ? assetIds : [], store.all().syncLocalAssets === true)
  )
  ipcMain.handle(IPC.libraryList, () => {
    if (store.all().autoCleanMissingAssets !== false) library.pruneMissing()
    return library.list()
  })
  ipcMain.handle(IPC.libraryImportPaths, (_e, paths: string[], sourceProjectId?: string) =>
    library.importPaths(Array.isArray(paths) ? paths : [], sourceProjectId)
  )
  ipcMain.handle(IPC.libraryDelete, (_e, ids: string[]) =>
    library.delete(Array.isArray(ids) ? ids : [], store.all().syncLocalAssets === true)
  )
  ipcMain.handle(IPC.jobList, (_e, projectId?: string) => repo.listJobs(projectId))

  // 提示词历史（视频 / 图片各一套，均上限 9999）
  ipcMain.handle(IPC.promptHistoryList, (_e, projectId: string, kind: string) => repo.listPromptHistory(projectId, kind))
  ipcMain.handle(IPC.promptHistoryAdd, (_e, projectId: string, entry: { text: string; nodeId?: string; kind?: string }) =>
    repo.addPromptHistory(projectId, entry)
  )
  ipcMain.handle(IPC.promptHistoryRemove, (_e, projectId: string, kind: string, ids: string[]) =>
    repo.removePromptHistory(projectId, kind, ids)
  )
  ipcMain.handle(IPC.promptHistoryClear, (_e, projectId: string, kind: string) => repo.clearPromptHistory(projectId, kind))

  // ---------- 系统 ----------
  ipcMain.handle(IPC.shellOpen, async (_e, target: string) => {
    await shell.openPath(target)
    return true
  })
  ipcMain.handle(IPC.shellShowItem, (_e, target: string) => {
    shell.showItemInFolder(target)
    return true
  })
  ipcMain.handle(IPC.dialogOpenFile, async (_e, opts: { filters?: Electron.FileFilter[]; multi?: boolean; defaultPath?: string }) => {
    const res = await dialog.showOpenDialog(win!, {
      properties: opts?.multi ? ['openFile', 'multiSelections'] : ['openFile'],
      filters: opts?.filters,
      ...(opts?.defaultPath ? { defaultPath: opts.defaultPath } : {})
    })
    return res.canceled ? [] : res.filePaths
  })
  /** 短剧工厂分镜 JSON 的默认导出 / 导入目录：文档\H3-Canvas\storyboards */
  ipcMain.handle(IPC.storyboardDir, () => {
    const dir = path.join(app.getPath('documents'), 'H3-Canvas', 'storyboards')
    fs.mkdirSync(dir, { recursive: true })
    return dir
  })
  ipcMain.handle(IPC.fileWriteText, async (_e, filePath: string, text: string) => {
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true })
    await fs.promises.writeFile(filePath, String(text ?? ''), 'utf8')
    return true
  })
  /** 3D 导演台 360 全景图保存：dataURL PNG → 项目素材库 */
  ipcMain.handle(IPC.directorSavePanorama, async (_e, args: { projectId: string; fileName?: string; dataUrl: string }) => {
    try {
      if (!args?.projectId) return { ok: false, error: '缺少项目 id' }
      const raw = String(args.dataUrl || '')
      const comma = raw.indexOf(',')
      const base64 = comma >= 0 ? raw.slice(comma + 1) : raw
      const buf = Buffer.from(base64, 'base64')
      if (!buf.length) return { ok: false, error: '全景图为空' }
      const asset = repo.saveBuffer(args.projectId, buf, '.png', {
        kind: 'image',
        source: 'canvas',
        fileNameHint: args.fileName || `panorama_${Date.now()}.png`,
        meta: { directorPanorama: true }
      })
      return { ok: true, path: asset.filePath, assetId: asset.id }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  })
  /** 3D 白模预演导出：WebM(base64) → ffmpeg 转 MP4 → 存入项目素材库 */
  ipcMain.handle(IPC.directorExport, async (_e, args: { projectId: string; fileName?: string; webmBase64: string }) => {
    if (!args?.projectId) return { ok: false, error: '缺少项目 id' }
    const tmp = fs.mkdtempSync(path.join(app.getPath('temp'), 'h3previz_'))
    try {
      const webm = path.join(tmp, 'previz.webm')
      fs.writeFileSync(webm, Buffer.from(String(args.webmBase64 || ''), 'base64'))
      const mp4 = path.join(tmp, 'previz.mp4')
      const ff = await resolveFfmpeg()
      const code = await new Promise<number>((resolve) => {
        const p = spawn(
          ff,
          ['-y', '-hide_banner', '-loglevel', 'error', '-i', webm, '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-r', '24', mp4],
          { windowsHide: true }
        )
        p.on('error', () => resolve(-1))
        p.on('close', (c) => resolve(c ?? -1))
      })
      if (code !== 0 || !fs.existsSync(mp4)) return { ok: false, error: `ffmpeg 转码失败 (${code})` }
      const asset = repo.saveBuffer(args.projectId, fs.readFileSync(mp4), '.mp4', {
        kind: 'video',
        source: 'canvas',
        fileNameHint: args.fileName || `previs_${Date.now()}.mp4`,
        meta: { directorPreviz: true }
      })
      return { ok: true, path: asset.filePath, assetId: asset.id }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    } finally {
      try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* ignore */ }
    }
  })
  // ---------- TrumanMap 分镜预演台 ----------
  ipcMain.handle(IPC.trumanLoadScene, async (_e, projectId: string, shotId: string) => {
    try {
      const dir = trumanShotDir(projectId, shotId)
      const file = path.join(dir, 'scene.json')
      if (!fs.existsSync(file)) return { ok: true, document: null }
      return { ok: true, document: JSON.parse(fs.readFileSync(file, 'utf8')) }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e), document: null }
    }
  })

  ipcMain.handle(
    IPC.trumanSaveScene,
    async (_e, projectId: string, shotId: string, args: TrumanSaveSceneArgs) => {
      try {
        const dir = trumanShotDir(projectId, shotId)
        writeTrumanSceneDocument(projectId, shotId, args.document)

        let fileCount = 0
        for (const item of args.files ?? []) {
          if (!item?.path || !item.data) continue
          if (!/\.glb$/i.test(item.path)) throw new Error('TrumanMap 持久化模型仅支持 GLB')
          const abs = safeRelativePath(dir, item.path, true)
          fs.mkdirSync(path.dirname(abs), { recursive: true })
          fs.writeFileSync(abs, ipcBuffer(item.data))
          fileCount += 1
        }
        repo.updateProject(projectId, {})
        return { ok: true, fileCount }
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) }
      }
    }
  )

  ipcMain.on(IPC.trumanSaveSceneSync, (event, projectId: string, shotId: string, args: TrumanSaveSceneArgs) => {
    try {
      writeTrumanSceneDocument(projectId, shotId, args.document)
      event.returnValue = { ok: true }
    } catch (e) {
      event.returnValue = { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  })

  ipcMain.handle(IPC.trumanReadAsset, async (_e, projectId: string, shotId: string, relativePath: string) => {
    try {
      const dir = trumanShotDir(projectId, shotId)
      const abs = safeRelativePath(dir, relativePath, true)
      if (!/\.glb$/i.test(abs) || !fs.existsSync(abs)) throw new Error('模型文件不存在')
      const data = fs.readFileSync(abs)
      return { ok: true, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  })

  ipcMain.handle(
    IPC.trumanExportBundle,
    async (_e, projectId: string, shotId: string, args: TrumanExportBundleArgs) => {
      try {
        if (!Array.isArray(args?.files) || args.files.length === 0) throw new Error('没有可导出的文件')
        const dir = trumanShotDir(projectId, shotId)
        const exportDir = path.join(dir, 'exports', String(Date.now()))
        fs.mkdirSync(exportDir, { recursive: true })

        let videoPath: string | undefined
        let assetId: string | undefined
        let fileCount = 0
        let videoSaved = false

        for (const item of args.files) {
          if (!item?.path || !item.data) continue
          const abs = safeRelativePath(exportDir, item.path, false)
          fs.mkdirSync(path.dirname(abs), { recursive: true })
          const buffer = ipcBuffer(item.data)

          if (!videoSaved && /\.mp4$/i.test(item.path)) {
            const asset = repo.saveBuffer(projectId, buffer, '.mp4', {
              kind: 'video',
              source: 'canvas',
              fileNameHint: `truman_${shotId}_${Date.now()}.mp4`,
              meta: { trumanPreviz: true, shotId }
            })
            videoPath = asset.filePath
            assetId = asset.id
            videoSaved = true
          } else {
            fs.writeFileSync(abs, buffer)
          }
          fileCount += 1
        }

        return { ok: true, folder: exportDir, videoPath, assetId, fileCount }
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) }
      }
    }
  )

  ipcMain.handle(IPC.dialogSaveFile, async (_e, opts: { defaultPath?: string; filters?: Electron.FileFilter[] }) => {
    const res = await dialog.showSaveDialog(win!, { defaultPath: opts?.defaultPath, filters: opts?.filters })
    return res.canceled ? null : res.filePath
  })
  ipcMain.handle(IPC.dialogDirectory, async () => {
    const res = await dialog.showOpenDialog(win!, { properties: ['openDirectory', 'createDirectory'] })
    return res.canceled ? null : res.filePaths[0]
  })
  ipcMain.handle(IPC.appInfo, () => ({
    name: 'H3-Canvas',
    version: app.getVersion(),
    userData: app.getPath('userData'),
    dataRoot: repo.root,
    defaultOutputDir: defaultOutputDir(),
    defaultModelsDir: defaultModelsDir(),
    outputDir: resolveOutputDir(store.all().outputDir),
    tela: store.all().tela.baseUrl,
    isDev,
    electron: process.versions.electron,
    node: process.versions.node
  }))
  ipcMain.handle(IPC.appUpdateCheck, () => checkAppUpdate())
  const sendUpdateProgress = (p: { phase: string; pct: number; text: string }): void => {
    try {
      win?.webContents.send(IPC.appUpdateProgress, p)
    } catch {
      /* 窗口关闭中，忽略进度推送 */
    }
  }
  ipcMain.handle(IPC.appUpdateInstall, () => installAppUpdate(sendUpdateProgress))
  ipcMain.handle(IPC.appUpdateDownload, () => downloadAppUpdate(sendUpdateProgress))
  ipcMain.handle(IPC.appUpdateApply, () => applyPreparedAppUpdate(sendUpdateProgress))
  ipcMain.handle(IPC.windowControl, (_e, action: 'minimize' | 'maximize' | 'close') => {
    if (!win) return
    if (action === 'minimize') win.minimize()
    else if (action === 'maximize') win.isMaximized() ? win.unmaximize() : win.maximize()
    else win.close()
  })

  ipcMain.handle(IPC.fileReadText, async (_e, filePath: string) => {
    return fs.promises.readFile(filePath, 'utf8')
  })

  ipcMain.handle(IPC.fileProbe, async (_e, filePath: string) => {
    const stat = await fs.promises.stat(filePath)
    if (/\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(filePath)) {
      const img = nativeImage.createFromPath(filePath)
      const size = img.getSize()
      return { kind: 'image', width: size.width, height: size.height, size: stat.size }
    }
    return { kind: 'other', size: stat.size }
  })

  ipcMain.handle(
    IPC.editorExport,
    async (_e, args: { ffmpeg: string; args: string[]; output: string }) => {
      await fs.promises.mkdir(path.dirname(args.output), { recursive: true })
      const requestedFfmpeg = String(args.ffmpeg || '').trim()
      const ffmpegExe = requestedFfmpeg && fs.existsSync(requestedFfmpeg) ? requestedFfmpeg : await resolveFfmpeg()
      return new Promise<{ ok: boolean; log: string }>((resolve) => {
        const p = spawn(ffmpegExe, args.args, { windowsHide: true })
        let log = ''
        p.stdout.on('data', (d) => (log += d.toString()))
        p.stderr.on('data', (d) => (log += d.toString()))
        p.on('close', (code) => resolve({ ok: code === 0, log: log.slice(-4000) }))
        p.on('error', (err) => resolve({ ok: false, log: err.message }))
      })
    }
  )
}

app.whenReady().then(() => {
  store = new Store()
  repo = new Repo(() => store.all().outputDir)
  library = new LibraryStore(() => store.all().outputDir)
  try {
    ensureOutputLayout(resolveOutputDir(store.all().outputDir))
  } catch (e) {
    console.warn('[output] create output layout failed:', e)
  }
  // 启动时按开关清理所有项目/全局素材库的失效残留（只删资产库记录，不改动画布节点、连线与分镜结构）
  if (store.all().autoCleanMissingAssets !== false) {
    try {
      for (const p of repo.listProjects()) repo.pruneMissingAssets(p.id, true)
      library.pruneMissing()
    } catch (e) {
      console.warn('[assets] startup prune failed:', e)
    }
  }
  try {
    ensureModelsLayout(resolveModelsDir(store.all().tela.modelsDir))
  } catch (e) {
    console.warn('[models] create model layout failed:', e)
  }
  comfyClient = new ComfyClient(store.all().comfy.baseUrl)
  comfyService = new ComfyService(comfyClient, repo, emitComfy, () => store.all().comfy.timeoutMs)
  telaClient = new TelaClient(store.all().tela.baseUrl)
  telaLauncher = new TelaLauncher(
    () => store.all().tela.baseUrl,
    () => store.all().tela.modelsDir,
    (dir) => {
      const current = store.all().tela.modelsDir
      if (current !== dir) store.patch({ tela: { ...store.all().tela, modelsDir: dir } })
    },
    () => store.all().outputDir,
    () => ({
      qkvChunk: store.all().tela.engineQkvChunk,
      preloadCodecs: store.all().tela.enginePreloadCodecs
    }),
    () => store.all().tela.extraModelsDirs ?? []
  )
  telaService = new TelaService(telaClient, repo, emitTela, () => ({
    autoUploadRefs: store.all().tela.autoUploadRefs,
    pollMs: store.all().tela.pollMs,
    timeoutMs: store.all().tela.timeoutMs,
    // fork 引擎（MOSS-Image / Qwen-Image 2.1 / Krea 2）与模型目录：直连引擎时自己拼 CLI
    // fork 与官方 Studio 是两个安装目录（随包 tela 里没有 fork\），所以单独按“带 fork 引擎”找
    forkRoot: () => telaLauncher.resolveForkRoot(),
    modelsDir: () => store.all().tela.modelsDir || '',
    extraModelsDirs: () => store.all().tela.extraModelsDirs ?? [],
    ffmpegPath: () => resolveFfmpeg(),
    engineCli: {
      qkvChunk: store.all().tela.engineQkvChunk,
      preloadCodecs: store.all().tela.enginePreloadCodecs
    }
  }), notifyTela)
  // 启动对账：应用意外退出后，把 repo 残留的 queued/running 任务和后端真实状态对齐。
  // 延迟 3.5s：给后端拉起/探活留时间；失败静默（下次启动再对账）。
  setTimeout(() => {
    void telaService.reconcileRunning().catch(() => undefined)
  }, 3500)
  if (store.all().tela.launchOnStart) {
    void telaLauncher.start().then((r) => {
      if (!r.ok) {
        emitTela({ jobId: '', nodeId: '', type: 'log', message: r.message })
        notifyTela(r.message, 'error')
      }
    })
  }

  protocol.handle('twyasset', async (req) => {
    try {
      // twyasset://fx/<id>.jpg → 内置 resources/effects/<id>.jpg（素材广场缩略图）
      if (/^twyasset:\/\/fx\//i.test(req.url)) {
        const name = decodeURIComponent(req.url.replace(/^twyasset:\/\/fx\//i, '').split('?')[0])
        return await fileResponse(path.join(builtinResourceDir(), 'effects', name), req)
      }
      // twyasset://motion/<file>.mp4 → 内置 resources/motions/<file>.mp4（运镜预设预览）
      if (/^twyasset:\/\/motion\//i.test(req.url)) {
        const name = decodeURIComponent(req.url.replace(/^twyasset:\/\/motion\//i, '').split('?')[0])
        return await fileResponse(path.join(builtinResourceDir(), 'motions', name), req)
      }
      const raw = req.url.replace(/^twyasset:\/\/(local\/)?/i, '')
      const filePath = decodeURIComponent(raw.split('?')[0])
      if (!path.isAbsolute(filePath)) return new Response('Bad path', { status: 400 })
      return await fileResponse(filePath, req)
    } catch (e) {
      return new Response(e instanceof Error ? e.message : 'Not Found', { status: 404 })
    }
  })

  registerIpc()
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  comfyService?.dispose()
  telaService?.dispose()
  telaLauncher?.dispose()
  if (process.platform !== 'darwin') app.quit()
})
