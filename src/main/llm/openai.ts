import http from 'node:http'
import https from 'node:https'
import { requestJson } from '../http'
import { proxyAgentFor } from '../net/proxy'
import type { ChatMessage, ModelInfo, Provider } from '@shared/types'

export function apiRoot(baseUrl: string): string {
  let base = (baseUrl || '').trim().replace(/\/+$/, '')
  if (!base) throw new Error('API 地址为空')
  if (!/^https?:\/\//i.test(base)) base = 'https://' + base
  if (/\/v\d+$/.test(base)) return base
  if (/\/(chat|images)\/completions$/.test(base)) return base.replace(/\/(chat|images)\/completions$/, '')
  return base + '/v1'
}

function authHeaders(p: Provider): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (p.apiKey) headers.Authorization = `Bearer ${p.apiKey}`
  return { ...headers, ...(p.headers ?? {}) }
}

export async function listModels(p: Provider): Promise<ModelInfo[]> {
  const url = `${apiRoot(p.baseUrl)}/models`
  const res = await requestJson<{ data?: ModelInfo[] } | ModelInfo[]>(url, {
    headers: authHeaders(p),
    timeoutMs: 30_000
  })
  const arr = Array.isArray(res) ? res : (res.data ?? [])
  return arr
    .filter((m) => m && typeof m.id === 'string')
    .map((m) => ({ id: m.id, owned_by: m.owned_by, created: m.created }))
    .sort((a, b) => a.id.localeCompare(b.id))
}

export interface StreamHandle {
  abort: () => void
}

export function chatStream(
  p: Provider,
  model: string,
  messages: ChatMessage[],
  onDelta: (text: string) => void,
  onDone: (full: string) => void,
  onError: (err: string) => void,
  extra: Record<string, unknown> = {}
): StreamHandle {
  const url = new URL(`${apiRoot(p.baseUrl)}/chat/completions`)
  const lib = url.protocol === 'https:' ? https : http
  const payload = JSON.stringify({
    model,
    messages: messages.map((m) => ({ role: m.role, content: m.content })),
    stream: true,
    ...extra
  })
  let full = ''
  let aborted = false
  let req: http.ClientRequest | null = null

  const send = (agent: https.Agent | null): void => {
    if (aborted) return
    req = lib.request(
      {
        method: 'POST',
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: url.pathname + url.search,
        headers: { ...authHeaders(p), 'Content-Length': Buffer.byteLength(payload), Accept: 'text/event-stream' },
        agent: agent ?? undefined
      },
      (res) => {
      if ((res.statusCode ?? 0) >= 400) {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => onError(`HTTP ${res.statusCode}: ${Buffer.concat(chunks).toString('utf8').slice(0, 500)}`))
        return
      }
      let buf = ''
      res.setEncoding('utf8')
      res.on('data', (chunk: string) => {
        buf += chunk
        const parts = buf.split('\n')
        buf = parts.pop() ?? ''
        for (const line of parts) {
          const trimmed = line.trim()
          if (!trimmed || trimmed.startsWith(':')) continue
          if (!trimmed.startsWith('data:')) continue
          const data = trimmed.slice(5).trim()
          if (data === '[DONE]') {
            onDone(full)
            return
          }
          try {
            const json = JSON.parse(data) as {
              choices?: Array<{ delta?: { content?: string; reasoning_content?: string } }>
              error?: { message?: string }
            }
            if (json.error?.message) {
              onError(json.error.message)
              return
            }
            const delta = json.choices?.[0]?.delta?.content
            if (delta) {
              full += delta
              onDelta(delta)
            }
          } catch {
            /* 忽略非 JSON 心跳 */
          }
        }
      })
      res.on('end', () => {
        if (!aborted) onDone(full)
      })
      res.on('error', (e) => onError(e.message))
    }
  )
    req.on('error', (e) => {
      if (!aborted) onError(e.message)
    })
    req.setTimeout(180_000, () => req?.destroy(new Error('对话请求超时')))
    req.write(payload)
    req.end()
  }

  // 走系统代理建隧道：中转站域名常被污染，裸连会一直挂到超时
  void (async () => {
    let agent: https.Agent | null = null
    if (url.protocol === 'https:') {
      try {
        agent = await proxyAgentFor(url.href)
      } catch {
        agent = null
      }
    }
    send(agent)
  })()

  return {
    abort: () => {
      aborted = true
      req?.destroy()
    }
  }
}

export interface ImageGenResult {
  /** 远程 URL（需要再下载） */
  url?: string
  b64?: string
  revisedPrompt?: string
}

export async function generateImages(
  p: Provider,
  args: { model: string; prompt: string; size?: string; n?: number }
): Promise<ImageGenResult[]> {
  const url = `${apiRoot(p.baseUrl)}/images/generations`
  const body = JSON.stringify({
    model: args.model,
    prompt: args.prompt,
    n: args.n ?? 1,
    size: args.size || '1024x1024'
  })
  const res = await requestJson<{ data?: Array<{ url?: string; b64_json?: string; revised_prompt?: string }> }>(url, {
    method: 'POST',
    headers: authHeaders(p),
    body,
    timeoutMs: 300_000
  })
  return (res.data ?? []).map((d) => ({ url: d.url, b64: d.b64_json, revisedPrompt: d.revised_prompt }))
}
