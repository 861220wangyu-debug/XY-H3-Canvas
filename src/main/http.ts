import http from 'node:http'
import https from 'node:https'
import { explainNetError, proxyAgentFor } from './net/proxy'

export interface HttpResponse {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: Buffer
}

const agentKeepAlive = {
  http: new http.Agent({ keepAlive: true, maxSockets: 16 }),
  https: new https.Agent({ keepAlive: true, maxSockets: 16 })
}

/** 统一的轻量 HTTP 客户端：不依赖全局 fetch，便于控制超时与大响应（视频/图片下载）。 */
export async function request(
  url: string,
  options: {
    method?: string
    headers?: Record<string, string>
    body?: Buffer | string
    timeoutMs?: number
  } = {}
): Promise<HttpResponse> {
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
  const tunnelAgent = isHttps ? await proxyAgentFor(url) : null

  return new Promise<HttpResponse>((resolve, reject) => {
    const req = lib.request(
      {
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port || (isHttps ? 443 : 80),
        path: u.pathname + u.search,
        method: options.method ?? 'GET',
        headers,
        agent: tunnelAgent ?? (isHttps ? agentKeepAlive.https : agentKeepAlive.http)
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
    req.setTimeout(timeout, () => {
      req.destroy(new Error(`请求超时 (${timeout}ms): ${url}`))
    })
    req.on('error', (e) => reject(explainNetError(e, url)))
    if (body) req.write(body)
    req.end()
  })
}

export async function requestJson<T>(
  url: string,
  options: Parameters<typeof request>[1] = {}
): Promise<T> {
  const res = await request(url, options)
  const text = res.body.toString('utf8')
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`HTTP ${res.status} ${url}\n${text.slice(0, 600)}`)
  }
  try {
    return JSON.parse(text) as T
  } catch {
    throw new Error(`响应不是 JSON: ${url}\n${text.slice(0, 300)}`)
  }
}
