import path from 'node:path'
import fs from 'node:fs'
import { app, BrowserWindow, dialog, ipcMain, safeStorage, screen, type IpcMainInvokeEvent } from 'electron'

import { request } from './http'

import { IPC } from '@shared/ipc'
import type { Repo } from './repo'

/**
 * 3D 导演台宿主（导演台本体移植自术术画布 1.4.7 的 director-desk bundle）
 *
 * 接口契约统一到 TWY 画布自己的 IPC 表：
 * - 主窗口 → 宿主：IPC.directorOpen / directorQueryState / directorCloseByMain
 * - 宿主 → 主窗口：IPC.directorState / directorImageExported / directorVideoExported
 * - 导演台窗口 preload → 宿主：IPC.directorHost*（内部通道）
 * 导演台 bundle 只认 window.api.director，不认 Electron，也不认宿主私有桥。
 *
 * 存储落到 TWY 自己的项目目录：
 *   项目.json      <projectDir>/导演台/项目.json
 *   场景/<id>.json <projectDir>/导演台/场景/<id>.json
 *   场景索引.json  <projectDir>/导演台/场景索引.json
 *   资产库/<分区>/ <projectDir>/导演台/资产库/<collections|models|characters|presets>/<id>.json
 *   通用设置       <userData>/director-desk/设置.json
 *   窗口位置       <userData>/director-desk/director-desk-window-state.json
 *
 * 与原版的差异（有意为之）：
 * - 没有「只能从画布上的 3D 导演台节点打开」限制：nodeId 可选，缺省即项目级导演台。
 * - 导出图片 / 视频都先落项目 assets 目录拿到 assetId，再把事件推给主窗口，
 *   由渲染层决定在哪个节点右侧建节点（nodeId 为空就放在画布视口）。
 */

const DESK_FOLDER = '导演台'
const DESK_PROJECT_FILE = '项目.json'
const DESK_SCENES_FOLDER = '场景'
const DESK_SCENE_INDEX_FILE = '场景索引.json'
const DESK_LIBRARY_FOLDER = '资产库'
const LIBRARY_STORES = ['collections', 'models', 'characters', 'presets'] as const
/** 单次写入上限：3D 场景含内嵌几何，正常几 MB，给到 64 MB 兜住异常提交 */
const WRITE_MAX_BYTES = 64 * 1024 * 1024
const GLOBAL_SETTINGS_DIR = 'director-desk'
const WINDOW_STATE_FILE = 'director-desk-window-state.json'
/** AI 接口配置单独一个文件：导演台 bundle 保存自己的 prefs 时不会覆盖它 */
const AI_CONFIG_FILE = 'director-desk-ai.json'
/** 比 bundle 自己的 180 秒上限短，先一步返回错误，避免界面挂着等 */
const AI_TIMEOUT_MS = 175_000

export type DirectorAiConfig = {
  url: string
  model: string
  key: string
  /** auto：按网址判断；responses / chat：强制协议 */
  protocol: 'auto' | 'responses' | 'chat'
}

type DeskContext = {
  projectId: string
  projectPath: string
  projectName: string
  nodeId?: string
  nodeNo?: number
  nodeTitle?: string
  parentNo?: number
  /** 一次性标记：下次载入时强制重新同步上级数据 */
  forceInherit?: boolean
  /** 一次性标记：下次载入时要导入的场景代码 */
  importCode?: string
}

type DeskWindowState = { width?: number; height?: number; x?: number; y?: number }
type JsonRecord = Record<string, unknown>

const isRecord = (value: unknown): value is JsonRecord =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/* ---------------- 导演台 AI：自定义接口 ---------------- */

export function normalizeAiConfig(input: unknown): DirectorAiConfig {
  const raw = isRecord(input) ? input : {}
  const protocol = String(raw.protocol ?? 'auto').trim()
  return {
    url: String(raw.url ?? '').trim(),
    model: String(raw.model ?? '').trim(),
    key: String(raw.key ?? '').trim(),
    protocol: protocol === 'responses' || protocol === 'chat' ? protocol : 'auto'
  }
}

/** 读配置：密钥若已用系统凭据加密则解密，解不开（换机器/换账户）就当没存 */
function readAiConfig(file: string): DirectorAiConfig {
  const raw = readJsonIfExists<unknown>(file)
  const cfg = normalizeAiConfig(raw)
  const rec = isRecord(raw) ? raw : {}
  if (typeof rec.keyEnc === 'string' && rec.keyEnc && safeStorage.isEncryptionAvailable()) {
    try {
      cfg.key = safeStorage.decryptString(Buffer.from(rec.keyEnc, 'base64'))
    } catch {
      cfg.key = ''
    }
  }
  return cfg
}

/** 写配置：密钥交给系统凭据加密（Windows 上绑定当前账户），不落明文 */
function writeAiConfig(file: string, cfg: DirectorAiConfig): void {
  const out: Record<string, unknown> = { url: cfg.url, model: cfg.model, protocol: cfg.protocol }
  if (cfg.key) {
    if (safeStorage.isEncryptionAvailable()) {
      out.keyEnc = safeStorage.encryptString(cfg.key).toString('base64')
    } else {
      out.key = cfg.key
    }
  } else {
    // 这次没带密钥就沿用文件里已有的，避免一次空保存把存好的密钥抹掉
    const prev = readJsonIfExists<Record<string, unknown>>(file)
    if (prev && typeof prev.keyEnc === 'string') out.keyEnc = prev.keyEnc
    else if (prev && typeof prev.key === 'string') out.key = prev.key
  }
  writeJsonChecked(file, out)
}

/** 按协议补全接口路径；已经带 /responses 或 /chat/completions 就原样用 */
function aiTargetUrl(raw: string, protocol: 'responses' | 'chat'): string {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error('接口网址格式不对，要写成 https://域名/路径 或 http://127.0.0.1:端口/路径')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('只支持 http / https 接口')
  }
  const tail = parsed.pathname.replace(/\/+$/, '')
  if (/\/chat\/completions$/i.test(tail)) {
    if (protocol === 'chat') return parsed.href
    parsed.pathname = tail.replace(/\/chat\/completions$/i, '/responses')
    return parsed.href
  }
  if (/\/responses$/i.test(tail)) {
    if (protocol === 'responses') return parsed.href
    parsed.pathname = tail.replace(/\/responses$/i, '/chat/completions')
    return parsed.href
  }
  parsed.pathname = protocol === 'chat' ? `${tail}/chat/completions` : `${tail}/responses`
  return parsed.href
}

/** 模型列表地址：把 /responses、/chat/completions 去掉后拼 /models */
function modelsUrl(raw: string): string {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error('接口网址格式不对，要写成 https://域名/路径')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('只支持 http / https 接口')
  }
  let tail = parsed.pathname.replace(/\/+$/, '')
  tail = tail.replace(/\/responses$/i, '').replace(/\/chat\/completions$/i, '')
  if (!/\/models$/i.test(tail)) tail = `${tail}/models`
  parsed.pathname = tail || '/models'
  parsed.search = ''
  parsed.hash = ''
  return parsed.href
}

/** 从各家 /models 返回里挑出模型 id（data[] / models[] / list[] / 纯数组都认） */
function extractModelIds(json: unknown): string[] {
  const list = Array.isArray(json)
    ? json
    : isRecord(json) && Array.isArray(json.data)
      ? json.data
      : isRecord(json) && Array.isArray(json.models)
        ? json.models
        : isRecord(json) && Array.isArray(json.list)
          ? json.list
          : []
  const ids = list
    .map((item) => {
      if (typeof item === 'string') return item
      if (!isRecord(item)) return ''
      const raw = item.id ?? item.name ?? item.model
      return typeof raw === 'string' ? raw : ''
    })
    .filter((id) => id.length > 0)
  return Array.from(new Set(ids)).slice(0, 500)
}

const asText = (content: unknown): string => {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((part) => {
      if (typeof part === 'string') return part
      if (isRecord(part) && typeof part.text === 'string') return part.text
      return ''
    })
    .join('')
}

/** Responses 请求体 → Chat Completions 请求体（图片、多段文本都保留） */
export function responsesToChat(raw: string): string {
  const body = JSON.parse(raw) as JsonRecord
  const messages: JsonRecord[] = []
  const input = Array.isArray(body.input) ? body.input : []
  for (const item of input) {
    if (!isRecord(item)) continue
    const role = String(item.role ?? 'user') === 'assistant' ? 'assistant' : String(item.role ?? 'user') === 'system' ? 'system' : 'user'
    const parts = Array.isArray(item.content) ? item.content : []
    const hasImage = parts.some((p) => isRecord(p) && p.type === 'input_image')
    if (!hasImage) {
      messages.push({ role, content: asText(parts) })
      continue
    }
    messages.push({
      role,
      content: parts.map((p) => {
        if (isRecord(p) && p.type === 'input_image') {
          return { type: 'image_url', image_url: { url: String(p.image_url ?? '') } }
        }
        return { type: 'text', text: isRecord(p) && typeof p.text === 'string' ? p.text : '' }
      })
    })
  }
  const out: JsonRecord = { model: body.model, messages, stream: false }
  const maxTokens = Number(body.max_output_tokens)
  if (Number.isFinite(maxTokens) && maxTokens > 0) out.max_tokens = maxTokens
  if (isRecord(body.text) && isRecord(body.text.format) && body.text.format.type === 'json_object') {
    out.response_format = { type: 'json_object' }
  }
  if (typeof body.temperature === 'number') out.temperature = body.temperature
  return JSON.stringify(out)
}

/** Chat Completions 响应 → Responses 响应（导演台只认后者） */
export function chatToResponses(raw: string): string {
  const json = JSON.parse(raw) as JsonRecord
  const choices = Array.isArray(json.choices) ? json.choices : []
  const first = isRecord(choices[0]) ? choices[0] : {}
  const message = isRecord(first.message) ? first.message : {}
  const text = asText(message.content)
  const finish = String(first.finish_reason ?? '')
  return JSON.stringify({
    status: finish === 'length' ? 'incomplete' : 'completed',
    ...(finish === 'length' ? { incomplete_details: { reason: 'max_output_tokens' } } : {}),
    output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }]
  })
}

/**
 * 复用主进程统一的 HTTP 客户端：它会读系统代理建隧道。
 * 直接用 Node 的 http/https 是裸连，很多中转站域名被污染后会一直卡到超时。
 */
function requestText(
  method: 'GET' | 'POST',
  url: string,
  headers: Record<string, string>,
  body: string,
  timeoutMs: number
): Promise<{ status: number; statusText: string; text: string }> {
  return request(url, {
    method,
    headers,
    body: body || undefined,
    timeoutMs
  }).then((res) => ({
    status: res.status,
    statusText: '',
    text: res.body.toString('utf8')
  }))
}

function postJson(
  url: string,
  headers: Record<string, string>,
  body: string,
  timeoutMs: number
): Promise<{ status: number; statusText: string; text: string }> {
  return requestText('POST', url, headers, body, timeoutMs)
}

/** GET 一个 JSON 接口（拉模型列表用），非 2xx 不抛错，交给调用方判断 */
function getJson(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number
): Promise<{ status: number; text: string }> {
  try {
    new URL(url)
  } catch {
    return Promise.reject(new Error('接口网址格式不对'))
  }
  return requestText('GET', url, headers, '', timeoutMs)
}

function requireRecordId(value: unknown, label: string): string {
  const id = String(value ?? '').trim()
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw new Error(`${label}无效`)
  return id
}

function readJsonIfExists<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T
  } catch {
    return null
  }
}

function writeJsonChecked(filePath: string, value: unknown): void {
  const text = JSON.stringify(value)
  if (Buffer.byteLength(text, 'utf8') > WRITE_MAX_BYTES) {
    throw new Error('单次写入超过 64 MB 上限')
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  // 先写临时文件再改名，避免写一半崩溃把场景写坏
  const tmp = `${filePath}.${process.pid}.tmp`
  fs.writeFileSync(tmp, text, 'utf8')
  fs.renameSync(tmp, filePath)
}

export function createDirectorDeskHost(deps: {
  getRepo: () => Repo
  getMainWindow: () => BrowserWindow | null
}) {
  let deskWindow: BrowserWindow | null = null
  let context: DeskContext | null = null

  const deskDir = (): string => {
    if (!context) throw new Error('导演台尚未绑定项目')
    return path.join(context.projectPath, DESK_FOLDER)
  }
  const projectFilePath = (): string => path.join(deskDir(), DESK_PROJECT_FILE)
  const scenesDir = (): string => path.join(deskDir(), DESK_SCENES_FOLDER)
  const scenesIndexPath = (): string => path.join(deskDir(), DESK_SCENE_INDEX_FILE)
  const libraryRoot = (): string => path.join(deskDir(), DESK_LIBRARY_FOLDER)
  const settingsDir = (): string => path.join(app.getPath('userData'), GLOBAL_SETTINGS_DIR)
  const settingsPath = (): string => path.join(settingsDir(), '设置.json')
  const windowStatePath = (): string => path.join(settingsDir(), WINDOW_STATE_FILE)
  const aiConfigPath = (): string => path.join(settingsDir(), AI_CONFIG_FILE)

  function assertDeskSender(event: IpcMainInvokeEvent): void {
    if (deskWindow && !deskWindow.isDestroyed() && event.sender !== deskWindow.webContents) {
      throw new Error('非法的导演台调用来源')
    }
  }

  // 写入时带上「载入时所属的项目路径」，期间切过项目就拒绝，避免写错目录
  function assertContextPath(projectPath: unknown): void {
    if (!context) throw new Error('导演台尚未绑定项目')
    const given = String(projectPath ?? '').trim()
    if (given && given !== context.projectPath) {
      const error = new Error('项目已切换，请重新载入导演台')
      ;(error as Error & { stale?: boolean }).stale = true
      throw error
    }
  }

  function currentProject(): DeskContext {
    if (!context) throw new Error('导演台尚未绑定项目')
    return context
  }

  function libraryStoreDir(name: unknown): string {
    const key = String(name ?? '').trim()
    if (!(LIBRARY_STORES as readonly string[]).includes(key)) {
      throw new Error(`未知的资产库分区：${key}`)
    }
    return path.join(libraryRoot(), key)
  }

  function handleScenes(payload: JsonRecord): unknown {
    const op = String(payload.op ?? '').trim()
    if (op === 'index-read') return readJsonIfExists<unknown>(scenesIndexPath())
    if (op === 'index-write') {
      assertContextPath(payload.projectPath)
      const index = payload.index
      if (!isRecord(index)) throw new Error('场景索引内容无效')
      writeJsonChecked(scenesIndexPath(), index)
      return { ok: true }
    }
    if (op === 'list') {
      const entries = fs.existsSync(scenesDir()) ? fs.readdirSync(scenesDir()) : []
      return entries.filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -5))
    }
    const id = requireRecordId(payload.id, '场景 ID')
    const filePath = path.join(scenesDir(), `${id}.json`)
    if (op === 'read') return readJsonIfExists<unknown>(filePath)
    if (op === 'del') {
      assertContextPath(payload.projectPath)
      fs.rmSync(filePath, { force: true })
      return { ok: true }
    }
    if (op === 'write') {
      assertContextPath(payload.projectPath)
      const project = payload.project
      if (!isRecord(project)) throw new Error('场景内容无效')
      writeJsonChecked(filePath, project)
      return { ok: true }
    }
    throw new Error(`未知的场景操作：${op || '(空)'}`)
  }

  function deskEntryPath(): string {
    // resources/director-desk 在 app.asar 内，Electron 的 asar 层会按目录读；
    // 开发态 app.getAppPath() 就是工程根。
    return path.join(app.getAppPath(), 'resources', 'director-desk', 'index.html')
  }

  function openWindow(input: unknown): void {
    const data = typeof input === 'string' ? { projectId: input } : isRecord(input) ? input : {}
    const id = String(data.projectId ?? '').trim()
    if (!id) throw new Error('缺少项目 ID')
    const project = deps
      .getRepo()
      .listProjects()
      .find((p) => p.id === id)
    if (!project) throw new Error('项目不存在，无法打开导演台')
    const folder = deps.getRepo().projectDir(id)
    const nodeId = String(data.nodeId ?? '').trim() || undefined
    const rawNo = Number(data.nodeNo)
    const nodeNo = Number.isInteger(rawNo) && rawNo > 0 ? rawNo : undefined
    const nodeTitle = String(data.nodeTitle ?? '').trim() || undefined
    const rawParent = Number(data.parentNo)
    const parentNo = Number.isInteger(rawParent) && rawParent > 0 ? rawParent : undefined
    const refresh = data.refresh === true
    const importCode =
      typeof data.importCode === 'string' && data.importCode.trim() ? data.importCode : undefined
    const nextContext: DeskContext = {
      projectId: id,
      projectPath: folder,
      projectName: project.name || path.basename(folder),
      nodeId,
      nodeNo,
      nodeTitle,
      parentNo,
      forceInherit: refresh,
      importCode
    }
    const switched =
      Boolean(context) &&
      (context!.projectPath !== nextContext.projectPath ||
        context!.nodeId !== nextContext.nodeId ||
        context!.parentNo !== nextContext.parentNo)
    context = nextContext
    if (deskWindow && !deskWindow.isDestroyed()) {
      if (switched || refresh || importCode) deskWindow.webContents.send(IPC.directorHostProjectChanged)
      if (deskWindow.isMinimized()) deskWindow.restore()
      deskWindow.show()
      deskWindow.focus()
      notifyState()
      return
    }

    const entryPath = deskEntryPath()
    if (!fs.existsSync(entryPath)) {
      throw new Error(`导演台入口缺失：${entryPath}`)
    }
    const saved = readJsonIfExists<DeskWindowState>(windowStatePath()) ?? {}
    const work = screen.getPrimaryDisplay().workAreaSize

    deskWindow = new BrowserWindow({
      width: Math.min(Number(saved.width) || 1440, work.width),
      height: Math.min(Number(saved.height) || 900, work.height),
      x: Number.isFinite(Number(saved.x)) ? Number(saved.x) : undefined,
      y: Number.isFinite(Number(saved.y)) ? Number(saved.y) : undefined,
      minWidth: 1240,
      minHeight: 720,
      backgroundColor: '#121215',
      title: 'H3-Canvas · 3D导演台',
      titleBarStyle: 'hidden',
      titleBarOverlay: {
        color: '#121215',
        symbolColor: '#e9e9f0',
        height: 64
      },
      autoHideMenuBar: true,
      show: false,
      webPreferences: {
        preload: path.join(__dirname, '../preload/director-desk-preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false
      }
    })

    const saveBounds = (): void => {
      if (!deskWindow || deskWindow.isDestroyed()) return
      try {
        writeJsonChecked(windowStatePath(), deskWindow.getBounds())
      } catch {
        /* 窗口位置保存失败不影响使用 */
      }
    }
    deskWindow.on('close', saveBounds)
    deskWindow.on('closed', () => {
      deskWindow = null
      context = null
      notifyState()
    })
    notifyState()
    deskWindow.once('ready-to-show', () => {
      if (deskWindow && !deskWindow.isDestroyed()) deskWindow.show()
    })
    deskWindow.webContents.on('render-process-gone', (_e, details) => {
      console.error('[director-desk] renderer gone:', details.reason)
    })
    deskWindow.webContents.on('did-fail-load', (_e, code, desc) => {
      console.error('[director-desk] did-fail-load', code, desc)
    })
    void deskWindow.loadFile(entryPath)
  }

  // 通知主窗口：导演台当前打开的节点（null = 已关闭），用于节点按钮高亮
  function notifyState(): void {
    const main = deps.getMainWindow()
    if (!main || main.isDestroyed()) return
    main.webContents.send(IPC.directorState, { nodeId: context?.nodeId ?? null })
  }

  function closeWindow(): void {
    if (deskWindow && !deskWindow.isDestroyed()) deskWindow.close()
    deskWindow = null
    context = null
  }

  function registerIpc(): void {
    ipcMain.handle(IPC.directorOpen, (event, input: unknown) => {
      const main = deps.getMainWindow()
      if (!main || event.sender !== main.webContents) {
        throw new Error('只能从主窗口打开导演台')
      }
      openWindow(input)
      return { ok: true }
    })

    ipcMain.handle(IPC.directorQueryState, () => ({
      nodeId: context?.nodeId ?? null
    }))

    ipcMain.handle(IPC.directorHostAiConfig, (event, payload: unknown) => {
      assertDeskSender(event)
      const data = isRecord(payload) ? payload : {}
      if (String(data.op ?? '') === 'load') return readAiConfig(aiConfigPath())
      const next = normalizeAiConfig(data.value)
      writeAiConfig(aiConfigPath(), next)
      return { ok: true, ...next }
    })

    // 拉取接口支持的模型列表，点模型输入框时用来给候选
    ipcMain.handle(IPC.directorHostAiModels, async (event, payload: unknown) => {
      assertDeskSender(event)
      const data = isRecord(payload) ? payload : {}
      const rawUrl = String(data.url ?? '').trim()
      if (!rawUrl) throw new Error('请先填接口网址')
      const key = String(data.key ?? '').trim()
      const headers: Record<string, string> = { Accept: 'application/json' }
      if (key) headers.Authorization = `Bearer ${key}`
      const target = modelsUrl(rawUrl)
      const res = await getJson(target, headers, 25_000)
      if (res.status < 200 || res.status >= 300) {
        const brief = res.text.replace(/\s+/g, ' ').slice(0, 160)
        throw new Error(`HTTP ${res.status}${brief ? `：${brief}` : ''}`)
      }
      let json: unknown
      try {
        json = JSON.parse(res.text)
      } catch {
        throw new Error('返回的不是 JSON，可能不是 OpenAI 兼容接口')
      }
      const models = extractModelIds(json)
      if (!models.length) throw new Error('接口没有返回可用模型')
      return { models }
    })

    // AI 请求由主进程发出：file:// 页面直连会被 CORS 拦，本机接口还会被浏览器拦内网地址
    ipcMain.handle(IPC.directorHostAi, async (event, payload: unknown) => {
      assertDeskSender(event)
      const data = isRecord(payload) ? payload : {}
      const rawUrl = String(data.url ?? '').trim()
      if (!rawUrl) throw new Error('接口网址为空')
      const bodyText = String(data.body ?? '')
      if (!bodyText) throw new Error('请求内容为空')
      const cfg = readAiConfig(aiConfigPath())
      const forcedChat = cfg.protocol === 'chat'
      const autoChat =
        cfg.protocol === 'auto' && /\/chat\/completions\/?$/i.test((() => {
          try {
            return new URL(rawUrl).pathname
          } catch {
            return ''
          }
        })())
      const useChat = forcedChat || autoChat
      const target = aiTargetUrl(rawUrl, useChat ? 'chat' : 'responses')

      const headers: Record<string, string> = { 'Content-Type': 'application/json' }
      const incoming = isRecord(data.headers) ? data.headers : {}
      for (const [key, value] of Object.entries(incoming)) {
        if (typeof value === 'string' && key) headers[key] = value
      }

      const sendBody = useChat ? responsesToChat(bodyText) : bodyText
      const res = await postJson(target, headers, sendBody, AI_TIMEOUT_MS)

      // 很多中转站只支持 Chat Completions：Responses 被拒时自动换一种协议再试一次
      if (!useChat && [400, 404, 405, 415, 422].includes(res.status)) {
        try {
          const alt = await postJson(
            aiTargetUrl(rawUrl, 'chat'),
            headers,
            responsesToChat(bodyText),
            AI_TIMEOUT_MS
          )
          if (alt.status >= 200 && alt.status < 300) {
            let altText = alt.text
            try {
              altText = chatToResponses(altText)
            } catch {
              /* 转换失败原样回 */
            }
            return { status: alt.status, statusText: alt.statusText, text: altText }
          }
        } catch {
          /* 回退失败就返回第一次的错误，界面能看到原文 */
        }
      }

      let text = res.text
      if (useChat && res.status >= 200 && res.status < 300) {
        try {
          text = chatToResponses(text)
        } catch {
          /* 转换失败就原样回，界面会报“响应结构无效”并带上原文 */
        }
      }
      return { status: res.status, statusText: res.statusText, text }
    })

    ipcMain.handle(IPC.directorHostProjectInfo, (event) => {
      assertDeskSender(event)
      const info = currentProject()
      return {
        ok: true,
        projectId: info.projectId,
        projectPath: info.projectPath,
        projectName: info.projectName,
        nodeId: info.nodeId ?? null,
        nodeNo: info.nodeNo ?? null,
        nodeTitle: info.nodeTitle ?? null,
        parentNo: info.parentNo ?? null
      }
    })

    ipcMain.handle(IPC.directorHostProjectLoad, (event) => {
      assertDeskSender(event)
      const info = currentProject()
      const forceInherit = info.forceInherit === true
      const importCode = info.importCode
      if (context) {
        context.forceInherit = false
        context.importCode = undefined
      }
      return {
        ok: true,
        project: readJsonIfExists<unknown>(projectFilePath()),
        projectPath: info.projectPath,
        projectName: info.projectName,
        nodeId: info.nodeId ?? null,
        nodeNo: info.nodeNo ?? null,
        nodeTitle: info.nodeTitle ?? null,
        parentNo: info.parentNo ?? null,
        forceInherit,
        importCode: importCode ?? null
      }
    })

    ipcMain.handle(IPC.directorHostProjectSave, (event, payload: unknown) => {
      assertDeskSender(event)
      const data = isRecord(payload) ? payload : {}
      assertContextPath(data.projectPath)
      const project = data.project
      if (!isRecord(project)) throw new Error('项目内容无效')
      writeJsonChecked(projectFilePath(), project)
      return { ok: true }
    })

    ipcMain.handle(IPC.directorHostLibrary, (event, payload: unknown) => {
      assertDeskSender(event)
      const data = isRecord(payload) ? payload : {}
      const op = String(data.op ?? '').trim()
      const dir = libraryStoreDir(data.name)
      if (op === 'all') {
        const entries = fs.existsSync(dir) ? fs.readdirSync(dir) : []
        return entries
          .filter((name) => name.endsWith('.json'))
          .map((name) => readJsonIfExists<unknown>(path.join(dir, name)))
          .filter(Boolean)
      }
      const key = requireRecordId(data.key, '资产 ID')
      const filePath = path.join(dir, `${key}.json`)
      if (op === 'get') return readJsonIfExists<unknown>(filePath)
      if (op === 'put') {
        writeJsonChecked(filePath, data.value)
        return { ok: true }
      }
      if (op === 'del') {
        fs.rmSync(filePath, { force: true })
        return { ok: true }
      }
      if (op === 'clear') {
        fs.rmSync(dir, { recursive: true, force: true })
        return { ok: true }
      }
      throw new Error(`未知的资产库操作：${op || '(空)'}`)
    })

    ipcMain.handle(IPC.directorHostScenes, (event, payload: unknown) => {
      assertDeskSender(event)
      return handleScenes(isRecord(payload) ? payload : {})
    })

    ipcMain.handle(IPC.directorHostUiLoad, (event) => {
      assertDeskSender(event)
      return readJsonIfExists<unknown>(settingsPath()) ?? {}
    })

    ipcMain.handle(IPC.directorHostUiSave, (event, payload: unknown) => {
      assertDeskSender(event)
      const data = isRecord(payload) ? payload : {}
      const prefs = data.prefs
      if (!isRecord(prefs)) throw new Error('设置内容无效')
      writeJsonChecked(settingsPath(), prefs)
      return { ok: true }
    })

    ipcMain.handle(IPC.directorHostSaveFile, async (event, payload: unknown) => {
      assertDeskSender(event)
      const data = isRecord(payload) ? payload : {}
      const suggested = path.basename(String(data.name ?? '').trim()) || '导演台导出'
      const target = deskWindow
      if (!target) return { saved: false }
      const picked = await dialog.showSaveDialog(target, { defaultPath: suggested })
      if (picked.canceled || !picked.filePath) return { saved: false }
      const bytes = data.bytes
      if (!(bytes instanceof Uint8Array)) throw new Error('导出内容无效')
      fs.writeFileSync(picked.filePath, Buffer.from(bytes))
      return { saved: true, path: picked.filePath }
    })

    // 导出图片到画布：PNG 先落项目 assets 目录，再把 asset 回传给主窗口建图片节点
    ipcMain.handle(IPC.directorHostExportImage, (event, payload: unknown) => {
      assertDeskSender(event)
      const data = isRecord(payload) ? payload : {}
      const info = currentProject()
      const bytes = data.bytes
      if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
        throw new Error('导出图片数据无效')
      }
      const name = path.basename(String(data.name ?? '').trim()) || '导演台画面.png'
      const width = Math.max(0, Number(data.width) || 0)
      const height = Math.max(0, Number(data.height) || 0)
      const asset = deps.getRepo().saveBuffer(info.projectId, Buffer.from(bytes), '.png', {
        source: 'canvas',
        fileNameHint: name,
        width: width || undefined,
        height: height || undefined
      })
      const main = deps.getMainWindow()
      if (!main) throw new Error('画布窗口不存在')
      main.webContents.send(IPC.directorImageExported, {
        nodeId: info.nodeId ?? null,
        projectId: info.projectId,
        assetId: asset.id,
        filePath: asset.filePath,
        name,
        width,
        height
      })
      return { ok: true, filePath: asset.filePath, assetId: asset.id }
    })

    // 导出视频到画布：写入项目 assets 目录，再通知主窗口建视频节点
    ipcMain.handle(IPC.directorHostExportVideo, (event, payload: unknown) => {
      assertDeskSender(event)
      const data = isRecord(payload) ? payload : {}
      const info = currentProject()
      const bytes = data.bytes
      if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
        throw new Error('导出视频数据无效')
      }
      const ext = String(data.ext ?? 'mp4').toLowerCase() === 'webm' ? 'webm' : 'mp4'
      const seconds = Math.max(0, Number(data.seconds) || 0)
      const asset = deps.getRepo().saveBuffer(info.projectId, Buffer.from(bytes), `.${ext}`, {
        source: 'canvas',
        fileNameHint: path.basename(String(data.name ?? '').trim() || `导演台视频.${ext}`),
        width: Math.max(0, Number(data.width) || 0) || undefined,
        height: Math.max(0, Number(data.height) || 0) || undefined,
        duration: seconds || undefined
      })
      const main = deps.getMainWindow()
      if (!main) throw new Error('画布窗口不存在')
      main.webContents.send(IPC.directorVideoExported, {
        nodeId: info.nodeId ?? null,
        projectId: info.projectId,
        assetId: asset.id,
        filePath: asset.filePath,
        name: asset.fileName,
        width: asset.width ?? 0,
        height: asset.height ?? 0,
        seconds
      })
      return { ok: true, filePath: asset.filePath, assetId: asset.id }
    })

    ipcMain.handle(IPC.directorHostWindow, (event, payload: unknown) => {
      assertDeskSender(event)
      const data = isRecord(payload) ? payload : {}
      const action = String(data.action ?? '').trim()
      if (!deskWindow || deskWindow.isDestroyed()) return { ok: false }
      if (action === 'close') deskWindow.close()
      else if (action === 'minimize') deskWindow.minimize()
      else if (action === 'toggle-maximize') {
        if (deskWindow.isMaximized()) deskWindow.unmaximize()
        else deskWindow.maximize()
      }
      return { ok: true }
    })

    // 画布关闭项目 / 返回项目库时，同步关闭导演台窗口
    ipcMain.handle(IPC.directorCloseByMain, (event) => {
      const main = deps.getMainWindow()
      if (!main || event.sender !== main.webContents) {
        throw new Error('只能从主窗口关闭导演台')
      }
      closeWindow()
      return { ok: true }
    })
  }

  return { registerIpc, openWindow, closeWindow }
}
