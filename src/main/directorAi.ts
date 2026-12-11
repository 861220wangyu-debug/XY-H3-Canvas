import path from 'node:path'
import fs from 'node:fs'
import { app, safeStorage, ipcMain } from 'electron'

import { request } from './http'

import { IPC } from '@shared/ipc'

/**
 * 3D 导演台：独立 AI 接口（照抄 87e77ee 重构之前的实现）
 *
 * 与画布自带 llm 通道完全解耦：
 * - 配置单独存 <userData>/director-desk/director-desk-ai.json（键 url / model / protocol）
 * - 密钥用 safeStorage 加密成 keyEnc（base64）落盘，解不开就当没存
 * - 协议 auto | responses | chat：auto 按网址判断，只支持 Chat 的中转站会自动回退重试一次
 * - 请求由主进程发出：走 http 模块的统一代理隧道，避免裸连被污染域名卡到超时
 * - modelsUrl 拼 /models 供界面拉取模型候选
 */

const GLOBAL_SETTINGS_DIR = 'director-desk'
/** 单次写入上限：3D 场景含内嵌几何，正常几 MB，给到 64 MB 兜住异常提交 */
const WRITE_MAX_BYTES = 64 * 1024 * 1024
/** AI 接口配置单独一个文件：导演台保存自己的 prefs 时不会覆盖它 */
const AI_CONFIG_FILE = 'director-desk-ai.json'
/** 比界面自己的上限短，先一步返回错误，避免界面挂着等 */
const AI_TIMEOUT_MS = 175_000

export type DirectorAiConfig = {
  url: string
  model: string
  key: string
  /** auto：按网址判断；responses / chat：强制协议 */
  protocol: 'auto' | 'responses' | 'chat'
}

type JsonRecord = Record<string, unknown>

const isRecord = (value: unknown): value is JsonRecord =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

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
  // 先写临时文件再改名，避免写一半崩溃把配置写坏
  const tmp = `${filePath}.${process.pid}.tmp`
  fs.writeFileSync(tmp, text, 'utf8')
  fs.renameSync(tmp, filePath)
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

/** Chat Completions 响应 → Responses 响应（界面只认后者） */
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

const aiConfigPath = (): string => path.join(app.getPath('userData'), GLOBAL_SETTINGS_DIR, AI_CONFIG_FILE)

/** 本地图片 → data URI（渲染层的 input_image 可能直接传的是磁盘路径） */
const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.gif': 'image/gif'
}

function inlineLocalImages(bodyText: string): string {
  let body: JsonRecord
  try {
    body = JSON.parse(bodyText) as JsonRecord
  } catch {
    return bodyText
  }
  const input = Array.isArray(body.input) ? body.input : []
  let changed = false
  for (const item of input) {
    if (!isRecord(item) || !Array.isArray(item.content)) continue
    for (const part of item.content) {
      if (!isRecord(part) || part.type !== 'input_image') continue
      const url = String(part.image_url ?? '')
      if (!url || /^(https?:|data:|blob:)/i.test(url)) continue
      try {
        if (!fs.existsSync(url)) continue
        const mime = IMAGE_MIME[path.extname(url).toLowerCase()] ?? 'image/png'
        part.image_url = `data:${mime};base64,${fs.readFileSync(url).toString('base64')}`
        changed = true
      } catch {
        /* 读不到就原样交给接口，让它报错 */
      }
    }
  }
  return changed ? JSON.stringify(body) : bodyText
}

/** 把三个 AI 通道挂到主进程：配置读写 / 拉模型 / 转发请求 */
export function registerDirectorAi(): void {
  ipcMain.handle(IPC.directorHostAiConfig, (_event, payload: unknown) => {
    const data = isRecord(payload) ? payload : {}
    if (String(data.op ?? '') === 'load') return readAiConfig(aiConfigPath())
    const next = normalizeAiConfig(data.value)
    writeAiConfig(aiConfigPath(), next)
    return { ok: true, ...next }
  })

  // 拉取接口支持的模型列表，点模型输入框时用来给候选
  ipcMain.handle(IPC.directorHostAiModels, async (_event, payload: unknown) => {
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

  // AI 请求由主进程发出：页面直连会被 CORS 拦，本机接口还会被浏览器拦内网地址
  ipcMain.handle(IPC.directorHostAi, async (_event, payload: unknown) => {
    const data = isRecord(payload) ? payload : {}
    const rawUrl = String(data.url ?? '').trim()
    if (!rawUrl) throw new Error('接口网址为空')
    const bodyText = inlineLocalImages(String(data.body ?? ''))
    if (!bodyText) throw new Error('请求内容为空')
    const cfg = readAiConfig(aiConfigPath())
    const forcedChat = cfg.protocol === 'chat'
    const autoChat =
      cfg.protocol === 'auto' &&
      /\/chat\/completions\/?$/i.test(
        (() => {
          try {
            return new URL(rawUrl).pathname
          } catch {
            return ''
          }
        })()
      )
    const useChat = forcedChat || autoChat
    const target = aiTargetUrl(rawUrl, useChat ? 'chat' : 'responses')

    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    const incoming = isRecord(data.headers) ? data.headers : {}
    for (const [key, value] of Object.entries(incoming)) {
      if (typeof value === 'string' && key) headers[key] = value
    }

    const sendBody = useChat ? responsesToChat(bodyText) : bodyText
    const res = await postJson(target, headers, sendBody, AI_TIMEOUT_MS)

    // 很多中转站只支持 Chat Completions：Responses 被拒（含 5xx，有的站对未实现的
    // /responses 直接抛 500）时自动换一种协议再试一次
    if (!useChat && [400, 404, 405, 415, 422, 500, 501, 502, 503, 504].includes(res.status)) {
      try {
        const alt = await postJson(aiTargetUrl(rawUrl, 'chat'), headers, responsesToChat(bodyText), AI_TIMEOUT_MS)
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
}