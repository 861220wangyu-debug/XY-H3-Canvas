import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { request } from '../http'

/**
 * GitHub 读取层：三件事
 *  1. 免限额优先。api.github.com 的匿名额度只有 60 次/小时，而且按出口 IP 计——
 *     挂上共享节点代理后，额度常常被别人打满，403 一出现更新卡片就整块报错。
 *     能走 Atom feed / 直连 download 的场景一律不走 API。
 *  2. 必须走 API 的场景（Release 资产清单要 digest 才能校验）加本地缓存，
 *     同一份数据 10 分钟内只打一次，避免点几下就把额度烧完。
 *  3. 403 / 429 / 5xx 时自动换通道重试（代理 ↔ 直连+DoH），并把英文报错转成中文说明，
 *     不让 "API rate limit exceeded for IP ..." 原样贴到界面上。
 */

interface CacheEntry {
  at: number
  body: string
}

const CACHE_TTL_MS = 10 * 60_000
/** 一次检查最多换三条通道：系统代理 → 直连(DoH) → 强制代理 */
const CHANNELS = ['auto', 'direct', 'proxy'] as const

/**
 * 最后一跳：公共 GitHub 加速前缀（前面三条都不通时用）。
 * 只做转发，内容仍来自 github.com；两个前缀都挂会依次轮一遍。
 */
const MIRROR_PREFIXES = ['https://gh-proxy.org/', 'https://hk.gh-proxy.com/']

/** 最近一次成功的镜像前缀，给「打开发布页」复用 */
let lastGoodMirror = ''

type Channel = (typeof CHANNELS)[number] | 'mirror'

/** 把 github.com 链接套到最近可用的镜像前缀上；没成功过镜像就原样返回 */
export function mirrorUrl(url: string): string {
  if (!lastGoodMirror || !/^https:\/\/github\.com\//i.test(url)) return url
  return lastGoodMirror + url
}

function cacheFile(): string {
  try {
    return path.join(app.getPath('userData'), 'github-cache.json')
  } catch {
    return ''
  }
}

function readCache(): Record<string, CacheEntry> {
  const f = cacheFile()
  if (!f) return {}
  try {
    const raw = JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, CacheEntry>
    return raw && typeof raw === 'object' ? raw : {}
  } catch {
    return {}
  }
}

function writeCache(map: Record<string, CacheEntry>): void {
  const f = cacheFile()
  if (!f) return
  try {
    // 只留最近 40 条，别把文件越滚越大
    const entries = Object.entries(map)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, 40)
    fs.writeFileSync(f, JSON.stringify(Object.fromEntries(entries)), 'utf8')
  } catch {
    /* 缓存写失败不影响主流程 */
  }
}

/** 把 GitHub 的英文错误翻译成能照着做的中文 */
export function explainGitHubFailure(status: number, body: string, url: string): string {
  const text = body.slice(0, 400)
  if ((status === 403 || status === 429) && /rate limit/i.test(text)) {
    return 'GitHub 匿名接口限额已满（每个出口 IP 每小时 60 次，共享代理节点的额度常被别人用完）。画布会自动换通道重试；仍失败就等几分钟再点检查，或换一个代理节点。'
  }
  if (status === 403) return `GitHub 拒绝访问（403）：${text.slice(0, 120)}`
  if (status === 404) return `GitHub 上找不到这个地址（404）：${url}`
  if (status === 401) return 'GitHub 认证失败（401）：token 失效或没带 token'
  if (status >= 500) return `GitHub 服务暂时不可用（${status}），过一会儿再试`
  return `GitHub 返回 ${status}：${text.slice(0, 120)}`
}

/** 从错误里认出"限额"这种可重试的情况 */
function isRateLimited(e: unknown): boolean {
  const msg = String((e as Error)?.message ?? '')
  return /限额|rate limit|HTTP 40[3]|HTTP 429/i.test(msg)
}

export interface GhTextResult {
  body: string
  channel: Channel | 'cache'
  cached: boolean
}

/**
 * 抓一段文本（XML / JSON），带缓存与通道重试。
 * 403/429/5xx/网络错误 → 换下一条通道；其余 4xx 直接抛（重试也没意义）。
 */
export async function githubText(
  url: string,
  opts: { ttlMs?: number; timeoutMs?: number; accept?: string } = {}
): Promise<GhTextResult> {
  const ttl = opts.ttlMs ?? CACHE_TTL_MS
  const cache = readCache()
  const hit = cache[url]
  if (hit && Date.now() - hit.at < ttl) return { body: hit.body, channel: 'cache', cached: true }

  let rateLimitErr: Error | null = null
  let lastErr: Error | null = null

  for (const channel of CHANNELS) {
    try {
      const res = await request(url, {
        channel,
        headers: { Accept: opts.accept ?? 'application/vnd.github+json, application/atom+xml' },
        timeoutMs: opts.timeoutMs ?? 20_000
      })
      if (res.status >= 200 && res.status < 300) {
        const body = res.body.toString('utf8')
        cache[url] = { at: Date.now(), body }
        writeCache(cache)
        return { body, channel, cached: false }
      }
      const text = res.body.toString('utf8')
      const err = new Error(explainGitHubFailure(res.status, text, url))
      lastErr = err
      if (res.status === 403 || res.status === 429) {
        if (/rate limit/i.test(text)) rateLimitErr = err
        continue
      }
      if (res.status >= 500) continue
      throw err
    } catch (e) {
      // request() 抛的是 explainNetError 处理过的中文网络错误
      lastErr = e instanceof Error ? e : new Error(String(e))
      if (isRateLimited(lastErr)) rateLimitErr = lastErr
    }
  }

  // 三条常规通道都失败：套公共加速前缀再试。没装代理、hosts 被改、代理节点无网
  // 这几种情况下只有这条能读出来，否则界面只能报「读取 GitHub 失败」。
  for (const prefix of MIRROR_PREFIXES) {
    try {
      const res = await request(prefix + url, {
        channel: 'auto',
        headers: { Accept: opts.accept ?? 'application/vnd.github+json, application/atom+xml' },
        timeoutMs: opts.timeoutMs ?? 20_000
      })
      if (res.status >= 200 && res.status < 300) {
        const body = res.body.toString('utf8')
        // 缓存仍按原始 url 记，避免镜像/直连各存一份
        cache[url] = { at: Date.now(), body }
        writeCache(cache)
        lastGoodMirror = prefix
        return { body, channel: 'mirror', cached: false }
      }
      lastErr = new Error(explainGitHubFailure(res.status, res.body.toString('utf8'), prefix + url))
    } catch (e) {
      lastErr = e instanceof Error ? e : new Error(String(e))
    }
  }

  throw rateLimitErr ?? lastErr ?? new Error(`读取 GitHub 失败：${url}`)
}

export async function githubJson<T>(
  url: string,
  opts: { ttlMs?: number; timeoutMs?: number } = {}
): Promise<T> {
  const r = await githubText(url, opts)
  try {
    return JSON.parse(r.body) as T
  } catch {
    throw new Error(`GitHub 返回的不是 JSON：${url}`)
  }
}

/** 最近一次请求走的是代理、直连、镜像还是缓存（给界面提示用） */
export function channelLabel(c: Channel | 'cache'): string {
  return c === 'proxy'
    ? '代理'
    : c === 'direct'
      ? '直连/DoH'
      : c === 'mirror'
        ? '镜像加速'
        : c === 'auto'
          ? '自动通道'
          : '本地缓存'
}

function decodeXml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .trim()
}

function firstEntry(xml: string): string {
  const m = /<entry>([\s\S]*?)<\/entry>/.exec(xml)
  return m?.[1] ?? ''
}

function tagText(entry: string, name: string): string {
  const m = new RegExp(`<${name}(?:[^>]*)>([\\s\\S]*?)</${name}>`).exec(entry)
  return m ? decodeXml(m[1]) : ''
}

export interface AtomCommit {
  sha: string
  message: string
  date: string
  url: string
  channel: Channel | 'cache'
}

/**
 * 用 commits.atom 读分支最新提交——这是 GitHub 的 Atom feed，不计入 API 限额，
 * 挂什么代理都能读，正好替掉原来那个一 403 就整块报错的 api.github.com 调用。
 */
export async function latestCommitFromAtom(repo: string, branch = 'main'): Promise<AtomCommit> {
  const url = `https://github.com/${repo}/commits/${branch}.atom`
  const r = await githubText(url, { accept: 'application/atom+xml', timeoutMs: 20_000 })
  const entry = firstEntry(r.body)
  if (!entry) throw new Error(`提交列表是空的：${repo}/${branch}（分支可能不存在）`)
  const href = /<link[^>]*href="([^"]+)"/.exec(entry)?.[1] ?? ''
  const sha =
    (/\/commit\/([0-9a-f]{7,40})/i.exec(href)?.[1] ?? /Grit::Commit\/([0-9a-f]{7,40})/i.exec(entry)?.[1] ?? '').trim()
  if (!sha) throw new Error(`提交 feed 里没解析出 sha：${repo}/${branch}`)
  return {
    sha,
    message: tagText(entry, 'title').split('\n')[0],
    date: tagText(entry, 'updated'),
    url: href || `https://github.com/${repo}/commit/${sha}`,
    channel: r.channel
  }
}

export interface AtomRelease {
  tag: string
  url: string
  publishedAt: string
  channel: Channel | 'cache'
}

/** 用 releases.atom 读最新 tag（同样不计限额），拿不到资产清单时至少能报出版本号 */
export async function latestReleaseFromAtom(repo: string): Promise<AtomRelease> {
  const url = `https://github.com/${repo}/releases.atom`
  const r = await githubText(url, { accept: 'application/atom+xml', timeoutMs: 20_000 })
  const entry = firstEntry(r.body)
  if (!entry) throw new Error(`${repo} 没有任何 Release`)
  const href = /<link[^>]*href="([^"]+)"/.exec(entry)?.[1] ?? ''
  const tag = (/\/releases\/tag\/([^/?#]+)/.exec(href)?.[1] ?? tagText(entry, 'title')).trim()
  if (!tag) throw new Error(`${repo} 的 release feed 里没解析出 tag`)
  return {
    tag,
    url: href || `https://github.com/${repo}/releases/tag/${tag}`,
    publishedAt: tagText(entry, 'updated'),
    channel: r.channel
  }
}
