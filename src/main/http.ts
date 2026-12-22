import http from 'node:http'
import https from 'node:https'
import { dohAgentFor, explainNetError, isLoopbackHost, proxyAgentFor } from './net/proxy'

export interface HttpResponse {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: Buffer
}

const agentKeepAlive = {
  http: new http.Agent({ keepAlive: true, maxSockets: 16 }),
  https: new https.Agent({ keepAlive: true, maxSockets: 16 })
}

export interface RequestOptions {
  method?: string
  headers?: Record<string, string>
  body?: Buffer | string
  timeoutMs?: number
  /**
   * 走哪条网络通道。
   * - auto（默认）：有系统代理就优先走代理，没有就直连 + DoH
   * - direct：忽略代理，强制直连（hosts 被改写 / 代理节点无网时用）
   * - proxy：强制走代理，本机没有可用代理就立刻报错，而不是悄悄退回直连
   */
  channel?: 'auto' | 'direct' | 'proxy'
}

/** 统一的轻量 HTTP 客户端：不依赖全局 fetch，便于控制超时与大响应（视频/图片下载）。 */
export async function request(url: string, options: RequestOptions = {}): Promise<HttpResponse> {
  const u = new URL(url)
  const isHttps = u.protocol === 'https:'
  const lib = isHttps ? https : http
  const timeout = options.timeoutMs ?? 120_000
  const body = options.body
    ? Buffer.isBuffer(options.body)
      ? options.body
      : Buffer.from(options.body, 'utf8')
    : undefined

  const headers: Record<string, string> = {
    'User-Agent': 'H3-Canvas/1.0 (+local)',
    ...(options.headers ?? {})
  }
  if (body) headers['Content-Length'] = String(body.length)

  // 走系统代理（有代理才建隧道，没有就是普通直连）
  const channel = options.channel ?? 'auto'
  let tunnelAgent: https.Agent | null = null
  if (isHttps && channel !== 'direct') {
    tunnelAgent = await proxyAgentFor(url)
    if (channel === 'proxy' && !tunnelAgent) {
      throw new Error(`本机没有可用代理，强制代理通道无法访问 ${u.hostname}（检查 Clash / v2ray 是否在运行）`)
    }
  }

  /** 直连失败（DNS 被污染 / 黑洞 IP）时的第二跳：用 DoH 拿真实 IP，IP 直连 + SNI */
  const directOnly = isHttps && !tunnelAgent && !isLoopbackHost(u.hostname)
  const needsDohRetry = (e: unknown): boolean => {
    if (!directOnly) return false
    const code = (e as NodeJS.ErrnoException)?.code
    if (code === 'ENOTFOUND' || code === 'ETIMEDOUT' || code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'EAI_AGAIN') {
      return true
    }
    return /请求超时|timeout|socket hang up/i.test(String((e as Error)?.message ?? ''))
  }

  const attempt = (agent: http.Agent | https.Agent | undefined, limit: number): Promise<HttpResponse> =>
    new Promise<HttpResponse>((resolve, reject) => {
      const req = lib.request(
        {
          protocol: u.protocol,
          hostname: u.hostname,
          port: u.port || (isHttps ? 443 : 80),
          path: u.pathname + u.search,
          method: options.method ?? 'GET',
          headers,
          agent
        },
        (res) => {
          const chunks: Buffer[] = []
          res.on('data', (c: Buffer) => chunks.push(c))
          res.on('end', () =>
            resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) })
          )
          res.on('error', reject)
        }
      )
      req.setTimeout(limit, () => {
        req.destroy(new Error(`请求超时 (${limit}ms): ${url}`))
      })
      req.on('error', (e) => reject(e))
      if (body) req.write(body)
      req.end()
    })

  // 只有 GitHub 系域名需要「8 秒首跳 + DoH 兜底」防 DNS 污染。
  // 不能对所有直连 HTTPS 都用 8 秒：DeepSeek 等大模型是非流式请求，首字节要等整段推理完成，
  // 8 秒会被误判超时，然后整条请求再走 DoH 重试一次——每次调用白等 8 秒且重复计算，特别慢。
  const githubDirect = directOnly && /(^|\.)(github\.com|githubusercontent\.com|githubassets\.com|ghcr\.io)$/i.test(u.hostname)
  const firstHop = githubDirect ? Math.min(timeout, 8000) : timeout

  // GitHub 系域名在国内常年被 DNS 污染：getaddrinfo 会卡到 socket 超时都不触发，
  // 所以这类域名不等失败，直接用 DoH 解析出的真实 IP + SNI 连。
  if (githubDirect) {
    const doh = await dohAgentFor(url)
    if (doh) {
      try {
        return await attempt(doh, timeout)
      } catch (e) {
        console.log(`[http] doh-direct fail ${url} ${(e as Error)?.message?.slice(0, 100)}`)
      }
    }
  }

  try {
    return await attempt(tunnelAgent ?? (isHttps ? agentKeepAlive.https : agentKeepAlive.http), firstHop)
  } catch (e) {
    console.log(`[http] fail ${url} code=${(e as NodeJS.ErrnoException)?.code ?? '-'} msg=${(e as Error)?.message?.slice(0, 120)}`)
    if (needsDohRetry(e)) {
      const doh = await dohAgentFor(url)
      console.log(`[http] doh retry ${url} -> ${doh ? 'ok' : 'no-ip'}`)
      if (doh) {
        try {
          return await attempt(doh, timeout)
        } catch (e2) {
          throw explainNetError(e2, url)
        }
      }
    }
    throw explainNetError(e, url)
  }
}

/**
 * 把后端错误体压成一句人能读的话。
 * Studio 的 4xx 有三种形状：
 *   {detail:{code,message,...}}  —— 统一错误（含正版校验 integrity 明细）
 *   {detail:[{loc,msg}]}         —— FastAPI 参数校验
 *   {error|message} / 纯文本      —— 兜底
 * 以前整段 JSON 塞进节点 error，界面上根本看不清真正的原因。
 */
export function describeErrorBody(raw: string): string {
  const t = raw.trim()
  if (!t) return '（后端返回空响应）'
  try {
    const j = JSON.parse(t) as Record<string, unknown>
    const d = (j.detail ?? j.error ?? j) as unknown
    if (typeof d === 'string') return d
    if (Array.isArray(d)) {
      const parts = d.slice(0, 8).map((x) => {
        const it = x as { loc?: unknown[]; msg?: string }
        if (Array.isArray(it?.loc)) return `${it.loc.slice(1).join('.')}: ${it.msg ?? ''}`.trim()
        return typeof it === 'string' ? it : JSON.stringify(x)
      })
      return parts.join('；') || t.slice(0, 400)
    }
    if (d && typeof d === 'object') {
      const o = d as { code?: string; message?: string; tampered_files?: unknown; integrity?: { tampered_files?: unknown } }
      const msg = typeof o.message === 'string' ? o.message : ''
      if (msg) {
        const code = o.code ? ` [${o.code}]` : ''
        // 正版校验把明细挂在 detail.integrity 里，不在 detail 顶层
        const list = Array.isArray(o.tampered_files)
          ? o.tampered_files
          : Array.isArray(o.integrity?.tampered_files)
            ? o.integrity!.tampered_files
            : []
        const bad = list.length ? `（异常文件：${(list as unknown[]).join('、')}）` : ''
        return `${msg}${code}${bad}`
      }
    }
  } catch {
    /* 不是 JSON，按原文截断 */
  }
  return t.slice(0, 400)
}

export async function requestJson<T>(
  url: string,
  options: Parameters<typeof request>[1] = {}
): Promise<T> {
  const res = await request(url, options)
  const text = res.body.toString('utf8')
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`HTTP ${res.status} ${url.split('?')[0]}\n${describeErrorBody(text)}`)
  }
  try {
    return JSON.parse(text) as T
  } catch {
    throw new Error(`响应不是 JSON: ${url.split('?')[0]}\n${text.slice(0, 300)}`)
  }
}
