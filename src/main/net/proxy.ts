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

/** 用 CONNECT 试能否建到目标的隧道；443 还要再过一次 TLS 握手，才算真的能出网 */
function canTunnel(proxy: ProxyEndpoint, host: string, port: number, timeoutMs = 1800): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let done = false
    const timer = setTimeout(() => fin(false), timeoutMs)
    function fin(v: boolean): void {
      if (done) return
      done = true
      clearTimeout(timer)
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
      // 欠费/挂掉的代理常常也能回 200 CONNECT，只是流量不出网。
      // 443 再握一次手的代价很小，能握上就说明真的通了。
      if (res.statusCode !== 200) {
        socket.destroy()
        fin(false)
        return
      }
      if (port !== 443) {
        socket.destroy()
        fin(true)
        return
      }
      const t = tls.connect({ socket, servername: host }, () => {
        t.destroy()
        fin(true)
      })
      t.on('error', () => {
        t.destroy()
        fin(false)
      })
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

/** 给可能永挂的 promise 加个上限，超时用兜底值继续 */
function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const t = setTimeout(() => resolve(fallback), ms)
    p.then(
      (v) => {
        clearTimeout(t)
        resolve(v)
      },
      () => {
        clearTimeout(t)
        resolve(fallback)
      }
    )
  })
}

/** 回环地址：本地服务（Tela 后端等）必须直连，绝不能塞进代理隧道 */
export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '0.0.0.0' || h.endsWith('.localhost')
}

/**
 * 国内端点 / 私有网段：无论系统代理、环境变量还是本机代理都**直接出网**。
 *
 * 用户把模型 API 换成火山方舟、通义、DeepSeek、智谱这些国内网关时，
 * 代理再多绕一跳只有两种下场：慢，或者被机场规则直接打死。
 * 名单与 Tela 侧 sitecustomize.py 保持同一份口径，加端点两边一起加。
 */
const CN_SUFFIXES = [
  '.cn',
  'volces.com', 'volcengine.com',
  'aliyuncs.com', 'aliyun.com',
  'deepseek.com',
  'bigmodel.cn', 'zhipuai.cn',
  'moonshot.cn', 'moonshotai.com',
  'baichuan-ai.com',
  'sensenova.com', 'sensetime.com',
  'hunyuan.tencent.com', 'tencentcloudapi.com',
  'baidubce.com', 'bcebos.com',
  'xf-yun.com', 'iflytek.com',
  'siliconflow.cn', 'siliconflow.com',
  'modelscope.cn', 'modelscope.com',
  'minimaxi.com', 'minimax.io',
  'dashscope.com',
  '.lan'
]
const PRIVATE_PREFIXES = [
  '10.', '192.168.', '169.254.',
  '172.16.', '172.17.', '172.18.', '172.19.', '172.20.', '172.21.', '172.22.', '172.23.',
  '172.24.', '172.25.', '172.26.', '172.27.', '172.28.', '172.29.', '172.30.', '172.31.'
]

export function isDirectHost(hostname: string): boolean {
  const h = (hostname || '').replace(/^\[|\]$/g, '').toLowerCase()
  if (!h) return true
  if (PRIVATE_PREFIXES.some((p) => h.startsWith(p))) return true
  return CN_SUFFIXES.some((s) => (s.startsWith('.') ? h.endsWith(s) : h === s || h.endsWith('.' + s) || h.endsWith(s)))
}

/** 从 URL 取目标 host/port，取不到就当 443 */
function targetOf(url: string): { host: string; port: number } | null {
  try {
    const u = new URL(url)
    return { host: u.hostname, port: Number(u.port || (u.protocol === 'https:' ? 443 : 80)) }
  } catch {
    return null
  }
}

/** 解析某个 URL 该走哪个代理；返回 null 表示直连 */
export async function proxyFor(url: string): Promise<ProxyEndpoint | null> {
  let hostname = ''
  try {
    hostname = new URL(url).hostname
  } catch {
    return null
  }
  // 本地服务硬直连：既不查系统代理，也不探测本机代理端口。
  // 之前 127.0.0.1:17860（Tela）连不上时，错误被解释成「没有可用代理」，把人带偏了。
  if (isLoopbackHost(hostname)) return null
  // 国内端点同样不碰代理：换 API 到国内网关后不必再去伺候机场规则
  if (isDirectHost(hostname)) return null

  const target = targetOf(url)
  if (!target) return null

  // 环境变量优先，但必须验活：代理软件关了变量还在，直接用会把每条请求吊到超时
  const env = fromEnv()
  if (env) {
    const alive = await withTimeout(canTunnel(env, target.host, target.port, 2500), 3000, false)
    if (alive) return env
    console.log(`[proxy] 环境变量代理 ${env.host}:${env.port} 实测不通，改走自动探测`)
  }

  console.log(`[proxy] resolve ${target.host}`)
  const hit = memo.get(target.host)
  if (hit && Date.now() - hit.at < (hit.value ? TTL : NEGATIVE_TTL)) return hit.value

  let value: ProxyEndpoint | null = null
  try {
    // Chromium 的解析结果：'PROXY 127.0.0.1:7890' / 'DIRECT' / 'SOCKS5 ...'
    // 代理软件欠费/被杀掉时 Chromium 的解析会长时间不返回，把整条请求链吊死，这里限时 2.5s
    const pac = (await withTimeout(session.defaultSession.resolveProxy(url), 2500, 'DIRECT')).trim()
    const m = /^(PROXY|HTTPS)\s+\[?([^\]]+?)\]?:(\d+)/i.exec(pac)
    if (m) {
      // 系统代理可能开着但已欠费 / 被别的程序占着端口：连接能建、流量不出网。
      // 不实测就直接用，会把每个请求吊到超时（GitHub 检查、推送全废）。能出网才用。
      const cand: ProxyEndpoint = { host: m[2], port: Number(m[3]) }
      const usable = await withTimeout(canTunnel(cand, target.host, target.port, 3000), 3500, false)
      if (usable) value = cand
      else console.log(`[proxy] 系统代理 ${cand.host}:${cand.port} 实测不通，改直连`)
    }
  } catch {
    value = null
  }

  // 系统代理没配：自己找本机在跑的代理进程，不用用户去开"系统代理"
  if (!value) {
    try {
      value = await probeLocal(target.host, target.port)
    } catch {
      value = null
    }
  }
  console.log(`[proxy] ${target.host} -> ${value ? `${value.host}:${value.port}` : 'direct'}`)

  memo.set(target.host, { at: Date.now(), value })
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

/* ─────────────── DoH 直连兜底 ───────────────
 * 本机系统 DNS 被污染时（github.com 被解析到 20.247.x 之类黑洞地址），
 * 无代理就彻底连不上 GitHub。这里用国内可达的 DoH（doh.pub）拿真实 IP，
 * 再用「IP 连接 + 原域名 SNI」直连，证书校验照旧，不依赖代理。 */
const DOH_ENDPOINT = 'https://doh.pub/dns-query'
const dohMemo = new Map<string, { at: number; ip: string | null }>()

function dohQuery(host: string): Promise<string | null> {
  return new Promise<string | null>((resolve) => {
    const req = https.get(
      `${DOH_ENDPOINT}?name=${encodeURIComponent(host)}&type=A`,
      { headers: { accept: 'application/dns-json' }, timeout: 4000 },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => {
          try {
            const j = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
              Answer?: Array<{ type: number; data: string }>
            }
            const ip = (j.Answer ?? []).filter((a) => a.type === 1).map((a) => a.data)[0]
            resolve(ip && /^\d+\.\d+\.\d+\.\d+$/.test(ip) ? ip : null)
          } catch {
            resolve(null)
          }
        })
        res.on('error', () => resolve(null))
      }
    )
    req.on('timeout', () => {
      req.destroy()
      resolve(null)
    })
    req.on('error', () => resolve(null))
  })
}

class DohDirectAgent extends https.Agent {
  constructor(
    private readonly ip: string,
    private readonly sni: string,
    private readonly port: number
  ) {
    super({ keepAlive: true, maxSockets: 8 })
  }

  createConnection(_options: unknown, callback?: (err: Error | null, stream: Duplex) => void): undefined {
    const cb = (err: Error | null, socket?: Socket): void => {
      if (callback) callback(err, socket as unknown as Duplex)
    }
    const s = tls.connect({ host: this.ip, port: this.port, servername: this.sni }, () => cb(null, s))
    s.on('error', (e) => cb(e as Error))
    return undefined
  }
}

/** 用 DoH 解析出的真实 IP 直连；解析不到就返回 null（交给系统 DNS） */
export async function dohAgentFor(url: string): Promise<https.Agent | null> {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return null
  }
  if (u.protocol !== 'https:' || isLoopbackHost(u.hostname)) return null
  const hit = dohMemo.get(u.hostname)
  let ip = hit && Date.now() - hit.at < TTL ? hit.ip : null
  if (ip === null && !(hit && Date.now() - hit.at < NEGATIVE_TTL)) {
    ip = await dohQuery(u.hostname)
    dohMemo.set(u.hostname, { at: Date.now(), ip })
  }
  if (!ip) return null
  console.log(`[doh] ${u.hostname} -> ${ip}`)
  const port = Number(u.port || 443)
  return new DohDirectAgent(ip, u.hostname, port)
}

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

/**
 * 只使用用户显式开启的代理：环境变量或系统代理。
 * 不扫描常见本地端口，不做 DoH 兜底；用于画布自更新包下载，避免替用户决定加速通道。
 */
export async function explicitProxyAgentFor(url: string): Promise<https.Agent | null> {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return null
  }
  if (u.protocol !== 'https:' || isLoopbackHost(u.hostname) || isDirectHost(u.hostname)) return null

  const port = Number(u.port || 443)
  const target = { host: u.hostname, port }
  let proxy: ProxyEndpoint | null = null

  const env = fromEnv()
  if (env && (await withTimeout(canTunnel(env, target.host, target.port, 2500), 3000, false))) {
    proxy = env
  }

  if (!proxy) {
    try {
      const pac = (await withTimeout(session.defaultSession.resolveProxy(url), 2500, 'DIRECT')).trim()
      const m = /^(PROXY|HTTPS)\s+\[?([^\]]+?)\]?:(\d+)/i.exec(pac)
      if (m) {
        const sysProxy = { host: m[2], port: Number(m[3]) }
        if (await withTimeout(canTunnel(sysProxy, target.host, target.port, 3000), 3500, false)) {
          proxy = sysProxy
        }
      }
    } catch {
      proxy = null
    }
  }

  if (!proxy) return null

  const key = `explicit:${proxy.host}:${proxy.port}>${u.hostname}:${port}`
  const hit = agents.get(key)
  if (hit && Date.now() - hit.at < TTL) return hit.agent
  const agent = new TunnelAgent(proxy, target)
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
  // 本地服务失败的病因是「后端没起来」，与代理无关，不能甩代理文案
  const loopback = (() => {
    try {
      return isLoopbackHost(new URL(url).hostname)
    } catch {
      return false
    }
  })()
  if (loopback) {
    if (code === 'ECONNREFUSED') {
      return new Error(`本地服务未启动：${host} 拒绝连接。请先启动 Tela 后端（设置 → Tela 后端），再重试。`)
    }
    return new Error(`连不上本地服务 ${host}（${code || err.message || '无响应'}）`)
  }
  if (err.name === 'AggregateError' || code === 'ECONNREFUSED' || code === 'ENETUNREACH' || code === 'ETIMEDOUT') {
    const detail = code || err.message || '无可用地址'
    return new Error(
      `连不上 ${host}：本机没有检测到可用代理（Clash / v2ray 等未运行），或该站点被当前网络阻断（${detail}）`
    )
  }
  if (code === 'ENOTFOUND') return new Error(`域名解析失败：${host}`)
  return err
}