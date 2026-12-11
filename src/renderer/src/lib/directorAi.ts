/**
 * 3D 导演台 AI 调用（照抄 87e77ee 重构之前的独立接口实现）
 *
 * 与画布 llm 通道完全解耦：
 * - 配置存 userData/director-desk/director-desk-ai.json，密钥由主进程 safeStorage 加密
 * - 请求统一使用 Responses 结构，主进程按配置的 protocol 自动转 Chat Completions
 * - 非 2xx 把服务商返回的原文带出来，方便判断是密钥、模型名还是协议的问题
 */

export type DirectorAiConfig = {
  url: string
  model: string
  key: string
  protocol: 'auto' | 'responses' | 'chat'
}

export const EMPTY_AI_CONFIG: DirectorAiConfig = { url: '', model: '', key: '', protocol: 'auto' }

/** 接口是否可用（只查网址 + 模型，密钥有些本机接口不需要） */
export const directorAiReady = (cfg: DirectorAiConfig): boolean => Boolean(cfg.url.trim() && cfg.model.trim())

export const directorAiMissingHint = (): string =>
  '导演台还没配模型接口：点「接口设置」填接口网址、模型名和密钥（会存在本地，下次打开不用重填）'

export async function loadDirectorAiConfig(): Promise<DirectorAiConfig> {
  const raw = (await window.api.directorAi.config.load()) as DirectorAiConfig
  return {
    url: String(raw?.url ?? ''),
    model: String(raw?.model ?? ''),
    key: String(raw?.key ?? ''),
    protocol: raw?.protocol === 'responses' || raw?.protocol === 'chat' ? raw.protocol : 'auto'
  }
}

export async function saveDirectorAiConfig(cfg: DirectorAiConfig): Promise<void> {
  await window.api.directorAi.config.save(cfg)
}

/** 拉取该接口可用的模型列表（GET /models） */
export async function listDirectorAiModels(): Promise<string[]> {
  const cfg = await loadDirectorAiConfig()
  if (!cfg.url.trim()) throw new Error('请先填接口网址')
  // 拉列表要用当前输入框里的值：先存一次，保证和界面一致
  const res = await window.api.directorAi.models({ url: cfg.url, key: cfg.key })
  return res.models
}

export const fetchDirectorAiModels = async (url: string, key: string): Promise<string[]> => {
  if (!url.trim()) throw new Error('请先填接口网址')
  const res = await window.api.directorAi.models({ url: url.trim(), key: key.trim() })
  return res.models
}

/** Responses 响应 → 纯文本（output[].content[].output_text） */
function responsesText(raw: string): string {
  const json = JSON.parse(raw) as Record<string, unknown>
  const output = Array.isArray(json.output) ? json.output : []
  const parts: string[] = []
  for (const item of output) {
    if (!item || typeof item !== 'object') continue
    const content = (item as Record<string, unknown>).content
    if (!Array.isArray(content)) continue
    for (const part of content) {
      if (!part || typeof part !== 'object') continue
      const rec = part as Record<string, unknown>
      if (rec.type === 'output_text' && typeof rec.text === 'string') parts.push(rec.text)
    }
  }
  return parts.join('')
}

export type DirectorAiArgs = {
  system: string
  user: string
  /** 本地绝对路径或 http(s) 地址；本地路径由主进程读成 data URI */
  images?: string[]
  json?: boolean
  temperature?: number
  maxTokens?: number
}

export async function callDirectorAi(args: DirectorAiArgs, cfgIn?: DirectorAiConfig): Promise<{ text: string }> {
  const cfg = cfgIn ?? (await loadDirectorAiConfig())
  if (!cfg.url.trim()) throw new Error('接口网址为空，先在「接口设置」里填好')
  if (!cfg.model.trim()) throw new Error('模型名为空，先在「接口设置」里填好')

  const userContent: Array<Record<string, unknown>> = [{ type: 'input_text', text: args.user }]
  for (const img of args.images ?? []) {
    if (img) userContent.push({ type: 'input_image', image_url: img })
  }
  const body: Record<string, unknown> = {
    model: cfg.model,
    input: [
      { role: 'system', content: [{ type: 'input_text', text: args.system }] },
      { role: 'user', content: userContent }
    ]
  }
  if (Number.isFinite(args.maxTokens) && (args.maxTokens ?? 0) > 0) body.max_output_tokens = args.maxTokens
  if (typeof args.temperature === 'number') body.temperature = args.temperature
  if (args.json) body.text = { format: { type: 'json_object' } }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (cfg.key.trim()) headers.Authorization = `Bearer ${cfg.key.trim()}`

  const res = await window.api.directorAi.request({ url: cfg.url.trim(), body: JSON.stringify(body), headers })
  if (res.status < 200 || res.status >= 300) {
    const brief = String(res.text ?? '').replace(/\s+/g, ' ').slice(0, 300)
    throw new Error(`接口返回 HTTP ${res.status}${brief ? `：${brief}` : ''}`)
  }
  let text = ''
  try {
    text = responsesText(res.text)
  } catch {
    throw new Error(`响应不是 JSON：${String(res.text ?? '').slice(0, 200)}`)
  }
  if (!text) throw new Error(`响应结构无效（没有 output_text）：${String(res.text ?? '').slice(0, 300)}`)
  return { text }
}

export function extractDirectorJson(text: string): unknown {
  const trimmed = String(text ?? '').trim()
  try {
    return JSON.parse(trimmed)
  } catch {
    /* 落到下面剥代码块 */
  }
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence) {
    try {
      return JSON.parse(fence[1].trim())
    } catch {
      /* ignore */
    }
  }
  const start = trimmed.indexOf('{')
  const end = trimmed.lastIndexOf('}')
  if (start >= 0 && end > start) return JSON.parse(trimmed.slice(start, end + 1))
  throw new Error('模型没有返回合法 JSON')
}