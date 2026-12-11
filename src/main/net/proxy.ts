import { session } from 'electron'
import http from 'node:http'
import https from 'node:https'
import tls from 'node:tls'
import type { Socket } from 'node:net'
import type { Duplex } from 'node:stream'

/**
 * 主进程出网走系统代理（Clash / v2ray 之类）。
 * Chromium 自己有代理，Node 的 http/https 没有，所以这里读系统代理配置手动建 CONNECT 隧道。
 */

export interface ProxyEndpoint {
  host: string
  port: number
}

const TTL = 5 * 60_000
const NEGATIVE_TTL = 30_000
const memo = new Map<string, { at: number; value: ProxyEndpoint | null }>()

/** 本机常见代理端口：Clash / Clash Verge / v2rayN / sing-box */
const LOCAL_PORTS = [7890, 7891, 7897, 10809, 10808, 1080, 8888, 8889, 2080]
let lastGoodPort = 0

/** 用 CONNECT 试能否建到目标的隧道；能建说明这个端口是可用代理 */
function canTunnel(proxy: ProxyEndpoint, host: string, port: number, timeoutMs = 1800): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let done = false
    const fin = (v: boolean): void => {
      if (done) return
      done = true
      resolve(v)
    }
    const req = http.request({
      host: proxy.host,
      port: proxy.port,
      method: 'CONNECT',
      path: `${host}:${port}`,
      headers: { Host: `${host}:${port}` },
      timeout: timeoutMs
    })
    req.on('connect', (res, socket) => {
      socket.destroy()
      fin(res.statusCode === 200)
    })
    req.on('timeout', () => {
      req.destroy()
      fin(false)
    })
    req.on('error', () => fin(false))
    req.end()
  })
}

/** 系统代理没开时，探测本机常驻的代理程序（用户不必打开"系统代理"开关） */
async function probeLocal(host: string, port: number): Promise<ProxyEndpoint | null> {
  const order = lastGoodPort ? [lastGoodPort, ...LOCAL_PORTS.filter((p) => p !== lastGoodPort)] : LOCAL_PORTS
  const hits = await Promise.all(
    order.map((p) => canTunnel({ host: '127.0.0.1', port: p }, host, port).then((ok) => (ok ? p : 0)))
  )
  const found = hits.find((p) => p > 0)
  if (!found) return null
  lastGoodPort = found
  return { host: '127.0.0.1', port: found }
}

function fromEnv(): ProxyEndpoint | null {
  const raw =
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.ALL_PROXY ||
    process.env.all_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy
  if (!raw) return null
  try {
    const u = new URL(raw.includes('://') ? raw : `http://${raw}`)
    if (u.protocol === 'socks5:' || u.protocol === 'socks4:') return null // 只支持 http 代理
    return { host: u.hostname, port: Number(u.port || 80) }
  } catch {
    return null
  }
}

/** 解析某个 URL 该走哪个代理；返回 null 表示直连 */
export async function proxyFor(url: string): Promise<ProxyEndpoint | null> {
  const env = fromEnv()
  if (env) return env
  const host = (() => {
    try {
      return new URL(url).host
    } catch {
      return url
    }
  })()
  const hit = memo.get(host)
  if (hit && Date.now() - hit.at < (hit.value ? TTL : NEGATIVE_TTL)) return hit.value

  let value: ProxyEndpoint | null = null
  try {
    // Chromium 的解析结果：'PROXY 127.0.0.1:7890' / 'DIRECT' / 'SOCKS5 ...'
    const pac = (await session.defaultSession.resolveProxy(url)).trim()
    const m = /^(PROXY|HTTPS)\s+\[?([^\]]+?)\]?:(\d+)/i.exec(pac)
    if (m) value = { host: m[2], port: Number(m[3]) }
  } catch {
    value = null
  }

  // 系统代理没配：自己找本机在跑的代理进程，不用用户去开"系统代理"
  if (!value) {
    try {
      const u = new URL(url)
      const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80))
      value = await probeLocal(u.hostname, port)
    } catch {
      value = null
    }
  }

  memo.set(host, { at: Date.now(), value })
  return value
}

function tunnel(proxy: ProxyEndpoint, host: string, port: number): Promise<Socket> {
  return new Promise<Socket>((resolve, reject) => {
    const req = http.request({
      host: proxy.host,
      port: proxy.port,
      method: 'CONNECT',
      path: `${host}:${port}`,
      headers: { Host: `${host}:${port}` },
      timeout: 15_000
    })
    req.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy()
        reject(new Error(`代理拒绝建立隧道（HTTP ${res.statusCode}）`))
        return
      }
      resolve(socket)
    })
    req.on('timeout', () => req.destroy(new Error(`连代理超时：${proxy.host}:${proxy.port}`)))
    req.on('error', (e) => reject(new Error(`连不上代理 ${proxy.host}:${proxy.port}（${e.message}）`)))
    req.end()
  })
}

class TunnelAgent extends https.Agent {
  constructor(
    private readonly proxy: ProxyEndpoint,
    private readonly target: { host: string; port: number }
  ) {
    super({ keepAlive: true, maxSockets: 8 })
  }

  // 每次新建连接时先过代理隧道，再做目标站 TLS 握手
  createConnection(_options: unknown, callback?: (err: Error | null, stream: Duplex) => void): undefined {
    const cb = (err: Error | null, socket?: Socket): void => {
      if (callback) callback(err, socket as unknown as Duplex)
    }
    tunnel(this.proxy, this.target.host, this.target.port).then(
      (raw) => {
        const t = tls.connect({ socket: raw, servername: this.target.host }, () => cb(null, t))
        t.on('error', (e) => cb(e as Error))
      },
      (e) => cb(e as Error)
    )
    return undefined
  }
}

const agents = new Map<string, { at: number; agent: https.Agent }>()

/** https 请求要用的 agent；直连返回 null */
export async function proxyAgentFor(url: string): Promise<https.Agent | null> {
  const proxy = await proxyFor(url)
  if (!proxy) return null
  const u = new URL(url)
  const port = Number(u.port || 443)
  const key = `${proxy.host}:${proxy.port}>${u.hostname}:${port}`
  const hit = agents.get(key)
  if (hit && Date.now() - hit.at < TTL) return hit.agent
  const agent = new TunnelAgent(proxy, { host: u.hostname, port })
  agents.set(key, { at: Date.now(), agent })
  return agent
}

/** 把底层网络错误翻译成能看懂的提示 */
export function explainNetError(e: unknown, url: string): Error {
  const err = e instanceof Error ? e : new Error(String(e))
  const code = (err as NodeJS.ErrnoException).code
  const host = (() => {
    try {
      return new URL(url).host
    } catch {
      return url
    }
  })()
  if (err.name === 'AggregateError' || code === 'ECONNREFUSED' || code === 'ENETUNREACH' || code === 'ETIMEDOUT') {
    const detail = code || err.message || '无可用地址'
    return new Error(
      `连不上 ${host}：本机没有检测到可用代理（Clash / v2ray 等未运行），或该站点被当前网络阻断（${detail}）`
    )
  }
  if (code === 'ENOTFOUND') return new Error(`域名解析失败：${host}`)
  return err
}