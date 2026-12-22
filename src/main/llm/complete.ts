import fs from 'node:fs'
import path from 'node:path'
import { nativeImage } from 'electron'
import { apiRoot } from './openai'
import { request, requestJson } from '../http'
import type { LlmCompleteArgs, LlmConfig, LlmResult } from '@shared/types'

/** 画布自带 LLM 通道：OpenAI 兼容 /chat/completions，支持本地图片直传（data URI） */

const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.gif': 'image/gif'
}

function headers(cfg: LlmConfig): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' }
  if (cfg.apiKey) h.Authorization = `Bearer ${cfg.apiKey}`
  return h
}

function ensure(cfg: LlmConfig): LlmConfig {
  const baseUrl = (cfg.baseUrl ?? '').trim()
  if (!baseUrl) throw new Error('未配置模型 API 地址（设置 → 模型 API）')
  if (!(cfg.model ?? '').trim()) throw new Error('未配置模型名称（设置 → 模型 API）')
  return { ...cfg, baseUrl }
}

/** 只校验地址：拉模型列表时还没有模型名，不能卡在这一步 */
function ensureBase(cfg: LlmConfig): LlmConfig {
  const baseUrl = (cfg.baseUrl ?? '').trim()
  if (!baseUrl) throw new Error('未配置模型 API 地址（设置 → 模型 API）')
  return { ...cfg, baseUrl }
}

function fileToDataUri(filePath: string, maxEdge = 1536): string {
  if (/^data:image\//i.test(filePath)) return filePath
  if (!fs.existsSync(filePath)) throw new Error(`参考图不存在：${filePath}`)
  const ext = path.extname(filePath).toLowerCase()
  let mime = MIME[ext] ?? 'image/png'
  let buf: Buffer = fs.readFileSync(filePath)
  // 原始图过大（4K 立绘常见 20MB+）先压，直接 base64 上去会被网关拒绝
  if (buf.length > MAX_BYTES) {
    const shrunk = shrinkImage(buf, maxEdge)
    if (shrunk) {
      buf = shrunk.buf
      mime = shrunk.mime
    }
  }
  if (buf.length > 8 * 1024 * 1024) {
    throw new Error(`参考图过大且压不下来（${(buf.length / 1048576).toFixed(1)}MB）：${path.basename(filePath)}`)
  }
  return `data:${mime};base64,${buf.toString('base64')}`
}

const MAX_BYTES = 5 * 1024 * 1024

/**
 * 用 Electron 自带的 nativeImage 缩图：长边压到 maxEdge，先试 PNG（保留透明），
 * 还超标就转 JPEG，再超标就继续降边长。
 */
function shrinkImage(buf: Buffer, maxEdge: number): { buf: Buffer; mime: string } | null {
  const img = nativeImage.createFromBuffer(buf)
  if (img.isEmpty()) return null
  let cur = img
  for (const edge of [maxEdge, 1152, 896, 640]) {
    const size = cur.getSize()
    const scale = Math.min(1, edge / Math.max(size.width, size.height))
    if (scale < 1) cur = cur.resize({ width: Math.round(size.width * scale), height: Math.round(size.height * scale), quality: 'best' })
    const png = cur.toPNG()
    if (png.length <= MAX_BYTES) return { buf: png, mime: 'image/png' }
    const jpg = cur.toJPEG(82)
    if (jpg.length <= MAX_BYTES) return { buf: jpg, mime: 'image/jpeg' }
  }
  return { buf: cur.toJPEG(75), mime: 'image/jpeg' }
}

export interface ChatResult {
  text: string
  model: string
}

/** 纯文本 / 带图调用，非流式（Agent 指令必须完整 JSON，流式解析反而容易误执行半截指令） */
export async function chatOnce(
  cfg: LlmConfig,
  args: LlmCompleteArgs,
  opts: { retryWithoutJson?: boolean; tokenGrowthRetries?: number; maxTokenFallback?: boolean } = {}
): Promise<ChatResult> {
  const conf = ensure(cfg)
  const withImages = (args.images ?? []).length > 0
  const model = (args.model ?? '').trim() || (withImages ? conf.visionModel || conf.model : conf.model)
  // 有些网关（如 DeepSeek）启用 response_format=json_object 时要求提示里出现 “json” 字样；
  // 自动补一句，避免短剧工厂等纯结构化任务因为提示词措辞被 400 拒绝。
  const systemText = args.json && !/json/i.test(`${args.system}\n${args.user}`) ? `${args.system}\n\n请只输出合法 JSON。` : args.system
  // 图多的时候整体缩小一点，避免一次请求几十 MB 被网关直接掐断
  const imgCount = (args.images ?? []).length
  const maxEdge = imgCount <= 1 ? 1536 : imgCount <= 3 ? 1280 : 1024
  const userContent: unknown = withImages
    ? [
        { type: 'text', text: args.user },
        ...(args.images ?? []).map((p) => ({ type: 'image_url', image_url: { url: fileToDataUri(p, maxEdge) } }))
      ]
    : args.user
  const body = JSON.stringify({
    model,
    messages: [
      { role: 'system', content: systemText },
      { role: 'user', content: userContent }
    ],
    temperature: args.temperature ?? conf.temperature ?? 0.35,
    ...(args.maxTokens ? { max_tokens: args.maxTokens } : {}),
    ...(args.json ? { response_format: { type: 'json_object' } } : {})
  })
  const url = `${apiRoot(conf.baseUrl)}/chat/completions`
  const configuredTimeout = conf.timeoutMs || 120_000
  // 短剧分镜/剧本等 JSON 单批可能连续输出上万 token，120 秒会在长输出末尾被 abort，
  // 随后又触发校验重试，表面上就是“生成异常缓慢”。长输出请求给足 10 分钟。
  const longJsonRequest = Boolean(args.json && args.maxTokens && args.maxTokens >= 5000)
  const timeoutMs = longJsonRequest ? Math.max(configuredTimeout, 600_000) : configuredTimeout
  const res = await request(url, {
    method: 'POST',
    headers: headers(conf),
    body,
    timeoutMs
  })
  const text = res.body.toString('utf8')
  if (res.status < 200 || res.status >= 300) {
    /**
     * 最常见的填错：把图像**生成**模型填进「视觉模型」。
     * 服务端只会回一句英文 "is an image model. Use /v1/images/generations"，用户看不懂；
     * 而且这种 400 和 response_format 无关，以前还会白跑一次去掉 json 的重试。
     */
    if (/is an image model|images\/generations/iu.test(text)) {
      throw new Error(
        `模型选错了：${model} 是图像生成模型，聊天补全接口不收它。到「设置 → AI 通道」把「视觉模型」清空（留空会回落主模型 ${conf.model}），或换成支持看图的对话模型。`
      )
    }
    const lowerErr = text.toLowerCase()
    // 有些渠道对 max_tokens 有更低上限（例如只允许 4096/8192）。短剧工厂请求预算较大时，
    // 先按安全上限重试，而不是直接让整个阶段失败。
    if (
      (res.status === 400 || res.status === 422) &&
      args.maxTokens &&
      args.maxTokens > 8192 &&
      /max_tokens|max tokens|max_output|max output|maximum.{0,30}tokens|too many tokens|token.{0,20}limit/.test(lowerErr) &&
      opts.maxTokenFallback !== false
    ) {
      return chatOnce(cfg, { ...args, maxTokens: 8192 }, { ...opts, maxTokenFallback: false })
    }
    // 部分网关不认 response_format：去掉重试一次（DeepSeek 的 “requires json word” 也走这里自动降级）
    if (args.json && opts.retryWithoutJson !== false && (res.status === 400 || res.status === 422)) {
      return chatOnce(cfg, { ...args, json: false }, { ...opts, retryWithoutJson: false })
    }
    throw new Error(`模型接口返回 ${res.status}：${text.slice(0, 400)}`)
  }
  let data: {
    model?: string
    choices?: Array<{
      message?: { content?: string | Array<{ text?: string }>; reasoning_content?: string }
      finish_reason?: string
    }>
    error?: { message?: string }
  }
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error(`模型返回不是 JSON：${text.slice(0, 200)}`)
  }
  if (data.error?.message) throw new Error(`模型报错：${data.error.message}`)
  const choice = data.choices?.[0]
  const raw = choice?.message?.content
  const out = Array.isArray(raw) ? raw.map((p) => p.text ?? '').join('') : raw ?? ''
  const finish = String(choice?.finish_reason ?? '').toLowerCase()
  /**
   * 短剧工厂要长 JSON；推理模型（如 deepseek-flash）会先花几千 token 输出 reasoning_content，
   * max_tokens 同时限制思考和正文。之前 6000/12000 的预算会被思考吃掉导致正文截断；
   * 这里检测到 finish_reason=length 且 JSON 不完整时，自动扩大预算重试（最多 2 次，上限 64000）。
   */
  const jsonComplete = (): boolean => {
    if (!out.trim()) return false
    try {
      const cleaned = out.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim()
      JSON.parse(cleaned)
      return true
    } catch {
      return false
    }
  }
  if (finish === 'length' && (!args.json || !jsonComplete())) {
    const retries = opts.tokenGrowthRetries ?? 0
    const current = Number(args.maxTokens || 0)
    if (retries < 2 && current > 0) {
      const grown = Math.min(64000, Math.max(current + 4096, Math.ceil(current * 1.8)))
      if (grown > current) {
        return chatOnce(cfg, { ...args, maxTokens: grown }, { ...opts, tokenGrowthRetries: retries + 1 })
      }
    }
    throw new Error(`模型输出被截断（finish_reason=length，max_tokens=${current || '默认'}）：推理模型的思考内容占用了输出预算，请调大模型输出上限或换非推理模型`)
  }
  if (!out.trim()) {
    // 推理模型（agnes-2.5 / deepseek-r1 之类）会先把额度花在 reasoning_content 上，
    // 上限给小了就是 content 空、finish_reason=length，这种情况要说清楚而不是笼统报空
    if (finish === 'length') {
      throw new Error('模型输出被截断：推理内容占满了 max_tokens，请调大上限或换非推理模型')
    }
    if (choice?.message?.reasoning_content) {
      throw new Error('模型只返回了思考过程、没给正文（推理模型常见，调大 max_tokens 或换模型）')
    }
    throw new Error('模型返回空内容（可能被内容审核拦截，或模型名不支持）')
  }
  return { text: out, model: data.model ?? model }
}

/** 统一入口：带耗时，供渲染层直接展示 */
export async function llmComplete(cfg: LlmConfig, args: LlmCompleteArgs): Promise<LlmResult> {
  const t0 = Date.now()
  const r = await chatOnce(cfg, args)
  return { text: r.text, model: r.model, elapsedMs: Date.now() - t0 }
}

/** 拉模型列表（GET /models） */
export async function llmModels(cfg: LlmConfig): Promise<string[]> {
  const conf = ensureBase(cfg)
  const res = await requestJson<{ data?: Array<{ id?: string }> } | Array<{ id?: string }>>(`${apiRoot(conf.baseUrl)}/models`, {
    headers: headers(conf),
    timeoutMs: 30_000
  })
  const arr = Array.isArray(res) ? res : (res.data ?? [])
  return arr
    .map((m) => (typeof m?.id === 'string' ? m.id : ''))
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b))
}

/** 从模型列表里挑一个适合文本任务的（跳过图像/视频/向量类） */
export function preferTextModel(list: string[]): string {
  const bad = /(image|video|embed|rerank|tts|whisper|asr|vision-ocr)/i
  return list.find((m) => !bad.test(m)) ?? list[0] ?? ''
}

/** 连通性测试：一次极短对话；没填模型名就先拉列表挑一个 */
export async function llmTest(cfg: LlmConfig, model?: string): Promise<{ ok: boolean; model?: string; reply?: string; latencyMs?: number; error?: string }> {
  const t0 = Date.now()
  try {
    let use = (model ?? cfg.model ?? '').trim()
    if (!use) use = preferTextModel(await llmModels(cfg))
    if (!use) throw new Error('接口返回的模型列表为空，请手动填写模型名')
    // 短剧工厂强依赖严格 JSON 输出：连通性测试直接验证 JSON 模式，避免普通聊天能通但工厂阶段全部失败
    const r = await chatOnce({ ...cfg, model: use }, {
      system: 'Connectivity probe. Output only a valid JSON object, no markdown.',
      user: 'Return JSON: {"ok":true}',
      json: true,
      maxTokens: 256,
      temperature: 0
    })
    const cleaned = r.text.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim()
    try {
      JSON.parse(cleaned)
    } catch {
      return { ok: false, model: r.model, reply: r.text.slice(0, 80), error: '普通对话可返回内容，但 JSON 输出测试未通过（短剧工厂需要严格 JSON 对象）', latencyMs: Date.now() - t0 }
    }
    return { ok: true, model: r.model, reply: r.text.slice(0, 60), latencyMs: Date.now() - t0 }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}