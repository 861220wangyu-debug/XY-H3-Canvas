import { app } from 'electron'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import https from 'node:https'
import { explicitProxyAgentFor } from './net/proxy'
import { latestCommitFromAtom, latestReleaseFromAtom, channelLabel, githubJson } from './net/github'

/** 画布本体（这个 Electron 应用）的更新通道：直接对着 GitHub 仓库走 */
const REPO = '861220wangyu-debug/XY-H3-Canvas'
const BRANCH = 'main'

export interface AppUpdateInfo {
  mode: 'source' | 'installed'
  root: string
  version: string
  localCommit: string
  remoteCommit: string
  /** 仓库最新 Release 的版本号（去掉前缀 v），分发版靠它比对 */
  remoteVersion: string
  /** 最新 Release 页面地址，分发版点「下载新版」直接打开 */
  releaseUrl: string
  remoteMessage: string
  remoteDate: string
  remoteUrl: string
  /** 这次是从哪条通道读到的（提交 feed / 接口缓存），界面用来解释"为什么现在能读到" */
  remoteChannel: string
  updateAvailable: boolean
  canAutoUpdate: boolean
  reason: string
}

/** 比较 "1.2.15" 这类版本号；任一侧解析不出数字时按 0 处理 */function cmpVersion(a: string, b: string): number {
  const pa = a.split('.').map((x) => Number.parseInt(x.replace(/[^\d]/g, ''), 10) || 0)
  const pb = b.split('.').map((x) => Number.parseInt(x.replace(/[^\d]/g, ''), 10) || 0)
  const n = Math.max(pa.length, pb.length)
  for (let i = 0; i < n; i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}

/** 最近一次检查拿到的 Release 页，供「下载新版」按钮直接打开 */
let releaseUrlCache = `https://github.com/${REPO}/releases/latest`

/** 分发版最新 Release 的 zip 直链与 tag（检查时刷新），供画布内自更新下载 */
let zipUrlCache = ''
let remoteTagCache = ''
let pendingInstalledUpdate: { installRoot: string; exePath: string; zipPath: string; version: string } | null = null

/** 本仓库的整包命名规则（与打包脚本一致） */
function zipUrlOf(tag: string): string {
  const ver = tag.replace(/^v/i, '').trim()
  return `https://github.com/${REPO}/releases/download/${tag}/H3-Canvas-v${ver}-windows-x64.zip`
}

/** 开发/源码模式返回仓库根目录；打包后返回安装目录 */
function projectRoot(): string {
  const p = app.getAppPath()
  return p.includes('app.asar') ? path.dirname(p) : p
}

function readJsonFile(file: string): unknown | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as unknown
  } catch {
    return null
  }
}

/** 更新脚本失败后会留下 last-result.json；设置页检查更新时把原因直接展示出来，避免静默回到旧版。 */
function lastUpdateFailureReason(): string {
  try {
    const file = path.join(app.getPath('userData'), 'updates', 'last-result.json')
    if (!fs.existsSync(file)) return ''
    const data = readJsonFile(file) as
      | { ok?: boolean; version?: string; error?: string; root?: string }
      | null
    if (
      data?.ok === false &&
      data.version &&
      cmpVersion(data.version, app.getVersion()) > 0 &&
      data.error
    ) {
      return `上次自动更新到 v${data.version} 未完成：${data.error}。请关闭仍在运行的画布进程或杀毒软件占用后重试；详细日志见 app-update.log。`
    }
  } catch {
    /* ignore */
  }
  return ''
}

function pendingUpdateFile(): string {
  return path.join(app.getPath('userData'), 'updates', 'pending-update.json')
}

function persistPendingUpdate(update: NonNullable<typeof pendingInstalledUpdate>): void {
  try {
    const file = pendingUpdateFile()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(update, null, 2), 'utf8')
    fs.renameSync(tmp, file)
  } catch {
    /* 内存态仍可用于本次运行；磁盘暂存只用于重启应用后的兜底。 */
  }
}

function isValidPendingUpdate(
  update: unknown
): update is NonNullable<typeof pendingInstalledUpdate> {
  if (!update || typeof update !== 'object') return false
  const p = update as Record<string, unknown>
  return (
    typeof p.installRoot === 'string' &&
    typeof p.exePath === 'string' &&
    typeof p.zipPath === 'string' &&
    typeof p.version === 'string' &&
    cmpVersion(p.version, app.getVersion()) > 0 &&
    fs.existsSync(p.zipPath) &&
    fs.existsSync(p.exePath) &&
    fs.existsSync(path.join(p.installRoot, 'resources', 'app.asar'))
  )
}

function readPendingUpdate(): NonNullable<typeof pendingInstalledUpdate> | null {
  const update = readJsonFile(pendingUpdateFile())
  return isValidPendingUpdate(update) ? update : null
}

function findGit(root: string): string {
  const cands = [
    path.join(path.dirname(root), 'Git', 'cmd', 'git.exe'),
    'C:\\Program Files\\Git\\cmd\\git.exe',
    'C:\\Program Files (x86)\\Git\\cmd\\git.exe',
    path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Git', 'cmd', 'git.exe'),
    'E:\\Git\\cmd\\git.exe'
  ]
  for (const c of cands) {
    try {
      if (c && fs.existsSync(c)) return c
    } catch {
      /* ignore */
    }
  }
  return 'git'
}

/** 直接读 .git 文件拿本地 HEAD，避免为一次检查去 spawn 进程 */
function localCommit(root: string): string {
  const gitDir = path.join(root, '.git')
  if (!fs.existsSync(gitDir)) return ''
  try {
    const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim()
    const m = /^ref:\s*(.+)$/.exec(head)
    if (!m) return head.slice(0, 7)
    const refFile = path.join(gitDir, m[1].replace(/\//g, path.sep))
    if (fs.existsSync(refFile)) return fs.readFileSync(refFile, 'utf8').trim().slice(0, 7)
    const packed = path.join(gitDir, 'packed-refs')
    if (fs.existsSync(packed)) {
      for (const line of fs.readFileSync(packed, 'utf8').split('\n')) {
        const [sha, ref] = line.trim().split(' ')
        if (ref === m[1]) return String(sha ?? '').slice(0, 7)
      }
    }
  } catch {
    /* ignore */
  }
  return ''
}

export async function checkAppUpdate(): Promise<AppUpdateInfo> {
  const root = projectRoot()
  const lc = localCommit(root)
  const isSource = fs.existsSync(path.join(root, 'node_modules', 'electron-vite'))
  const info: AppUpdateInfo = {
    mode: isSource && lc ? 'source' : 'installed',
    root,
    version: app.getVersion(),
    localCommit: lc,
    remoteCommit: '',
    remoteVersion: '',
    releaseUrl: releaseUrlCache,
    remoteMessage: '',
    remoteDate: '',
    remoteUrl: `https://github.com/${REPO}`,
    remoteChannel: '',
    updateAvailable: false,
    canAutoUpdate: isSource && Boolean(lc),
    reason: lastUpdateFailureReason()
  }

  // 分发版（zip 解压出来的目录）没有 .git，拿不到本地 commit，
  // 所以这里改用 Release 版本号比对，而不是硬要求本地有 git 记录
  if (info.mode === 'installed') {
    try {
      const rel = await latestReleaseFromAtom(REPO)
      info.remoteVersion = rel.tag.replace(/^v/i, '').trim()
      remoteTagCache = rel.tag
      zipUrlCache = zipUrlOf(rel.tag)
      info.releaseUrl = rel.url || info.releaseUrl
      info.remoteChannel = `发布 feed · ${channelLabel(rel.channel)}`
      info.remoteDate = rel.publishedAt
      info.updateAvailable = Boolean(info.remoteVersion && cmpVersion(info.remoteVersion, info.version) > 0)
      // 版本号相同就是最新；读不到版本才报原因，避免"没 git 记录"这种误报。
      // 若上次覆盖安装失败，保留失败原因，避免设置页只显示“有更新”却不知道重启后为什么仍是旧版。
      const feedReason = info.remoteVersion ? '' : '发布 feed 里没解析出版本号'
      info.reason = [feedReason, info.reason].filter(Boolean).join('；')
      releaseUrlCache = info.releaseUrl
      return info
    } catch (e) {
      info.reason = [`读取发布列表失败：${(e as Error).message}`, info.reason].filter(Boolean).join('；')
      return info
    }
  }

  try {
    // 先走 Atom feed：不计 API 限额，开不开代理都能读
    let sha = ''
    let message = ''
    let date = ''
    let url = ''
    let channel = ''
    try {
      const c = await latestCommitFromAtom(REPO, BRANCH)
      sha = c.sha
      message = c.message
      date = c.date
      url = c.url
      channel = `提交 feed · ${channelLabel(c.channel)}`
    } catch (atomErr) {
      // 兜底：feed 被拦时再试一次 JSON 接口（三步通道重试 + 缓存都在 githubJson 里）
      const r = await githubJson<{
        sha?: string
        html_url?: string
        commit?: { message?: string; author?: { date?: string } }
      }>(`https://api.github.com/repos/${REPO}/commits/${BRANCH}`, { timeoutMs: 20_000 })
      sha = String(r?.sha ?? '')
      message = String(r?.commit?.message ?? '')
      date = String(r?.commit?.author?.date ?? '')
      url = String(r?.html_url ?? '')
      channel = '接口（缓存 10 分钟）'
      if (!sha) throw atomErr
    }
    info.remoteChannel = channel
    info.remoteCommit = sha.slice(0, 7)
    info.remoteMessage = message.split('\n')[0]
    info.remoteDate = date
    info.remoteUrl = url || info.remoteUrl
    info.updateAvailable = Boolean(info.remoteCommit && lc && info.remoteCommit !== lc)
    if (!lc) info.reason = '本地没有 Git 记录，无法比对'
  } catch (e) {
    info.reason = `读取仓库失败：${(e as Error).message}`
  }
  return info
}

export interface AppUpdateProgress {
  phase: 'download' | 'verify' | 'install' | 'error'
  pct: number
  text: string
}

function msgOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function isZipFile(file: string): boolean {
  try {
    const fd = fs.openSync(file, 'r')
    const buf = Buffer.alloc(4)
    fs.readSync(fd, buf, 0, 4, 0)
    fs.closeSync(fd)
    return buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07)
  } catch {
    return false
  }
}

/** 清理其他版本留下的完整 ZIP、分片和断点信息；当前目标版本的下载断点保留。 */
function cleanupStaleUpdatePackages(updatesDir: string, currentZipPath: string): void {
  let names: string[]
  try {
    names = fs.readdirSync(updatesDir)
  } catch {
    return
  }

  const currentName = path.basename(currentZipPath).toLowerCase()
  for (const name of names) {
    const lower = name.toLowerCase()
    const isPackageFile = /^h3-canvas-v.+-windows-x64\.zip(?:\.part(?:\.resume\.json)?)?$/.test(lower)
    const isCurrentVersion = lower === currentName || lower.startsWith(`${currentName}.`)
    if (!isPackageFile || isCurrentVersion) continue
    try {
      fs.rmSync(path.join(updatesDir, name), { force: true })
    } catch {
      /* 文件被占用时留给更新成功后的安装脚本清理。 */
    }
  }
}

class RangeUnsupportedError extends Error {}

const UPDATE_PARTS = 6
const UPDATE_PART_RETRIES = 5
const UPDATE_CHUNK_MIN = 8 * 1024 * 1024

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function updateAgentFor(url: string, preferDirect: boolean): Promise<http.Agent | https.Agent | undefined> {
  if (preferDirect || !url.startsWith('https:')) return undefined
  try {
    return (await explicitProxyAgentFor(url)) ?? undefined
  } catch {
    return undefined
  }
}

interface OpenDownload {
  res: http.IncomingMessage
  finalUrl: string
}

/** 打开一个下载请求；Range 形如 bytes=0-1023。自动跟随 GitHub Release 302。 */
function openDownloadResponse(
  url: string,
  range: string,
  redirects = 0,
  preferDirect = false
): Promise<OpenDownload> {
  return new Promise((resolve, reject) => {
    if (redirects > 8) {
      reject(new Error('更新包下载重定向次数过多'))
      return
    }
    let u: URL
    try {
      u = new URL(url)
    } catch {
      reject(new Error(`无效的下载地址：${url}`))
      return
    }
    const isHttps = u.protocol === 'https:'
    const lib = isHttps ? https : http
    void updateAgentFor(url, preferDirect).then((agent) => {
      const req = lib.request(
        {
          protocol: u.protocol,
          hostname: u.hostname,
          port: u.port || (isHttps ? 443 : 80),
          path: u.pathname + u.search,
          method: 'GET',
          headers: {
            'User-Agent': 'H3-Canvas-Updater/1.0',
            Accept: 'application/octet-stream',
            Range: range
          },
          agent
        },
        (res) => {
          const status = res.statusCode ?? 0
          const loc = res.headers.location
          if ([301, 302, 303, 307, 308].includes(status) && loc) {
            const next = new URL(String(loc), url).toString()
            res.resume()
            openDownloadResponse(next, range, redirects + 1, preferDirect).then(resolve, reject)
            return
          }
          if (status !== 200 && status !== 206) {
            let errText = ''
            res.on('data', (d: Buffer) => {
              if (errText.length < 300) errText += d.toString('utf8')
            })
            res.on('end', () => {
              reject(
                new Error(
                  `下载地址返回 HTTP ${status}${errText ? `：${errText.replace(/\s+/g, ' ').slice(0, 120)}` : ''}`
                )
              )
            })
            return
          }
          resolve({ res, finalUrl: url })
        }
      )
      req.setTimeout(45_000, () => req.destroy(new Error('下载连接 45 秒无数据')))
      req.on('error', reject)
      req.end()
    })
  })
}

function totalFromContentRange(value: string | undefined): number | null {
  const m = /\/(\d+)\s*$/.exec(value ?? '')
  if (!m) return null
  const n = Number(m[1])
  return Number.isFinite(n) && n > 0 ? n : null
}

/** 单流下载：用于服务端不支持 Range，或分片下载失败后的兜底。 */
function downloadSingleStream(
  url: string,
  dest: string,
  onProgress: (got: number, total: number) => void,
  redirects = 0,
  preferDirect = false
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (redirects > 8) {
      reject(new Error('更新包下载重定向次数过多'))
      return
    }
    void (async () => {
      let u: URL
      try {
        u = new URL(url)
      } catch {
        reject(new Error(`无效的下载地址：${url}`))
        return
      }
      const isHttps = u.protocol === 'https:'
      const lib = isHttps ? https : http
      const agent = await updateAgentFor(url, preferDirect)
      let settled = false
      const fail = (e: unknown): void => {
        if (settled) return
        settled = true
        reject(e instanceof Error ? e : new Error(String(e)))
      }
      const req = lib.request(
        {
          protocol: u.protocol,
          hostname: u.hostname,
          port: u.port || (isHttps ? 443 : 80),
          path: u.pathname + u.search,
          method: 'GET',
          headers: { 'User-Agent': 'H3-Canvas-Updater/1.0', Accept: 'application/octet-stream' },
          agent
        },
        (res) => {
          const status = res.statusCode ?? 0
          const loc = res.headers.location
          if ([301, 302, 303, 307, 308].includes(status) && loc) {
            const next = new URL(String(loc), url).toString()
            res.resume()
            downloadSingleStream(next, dest, onProgress, redirects + 1, preferDirect).then(
              () => {
                if (!settled) {
                  settled = true
                  resolve()
                }
              },
              fail
            )
            return
          }
          if (status !== 200) {
            let errText = ''
            res.on('data', (d: Buffer) => {
              if (errText.length < 300) errText += d.toString('utf8')
            })
            res.on('end', () =>
              fail(new Error(`下载地址返回 HTTP ${status}${errText ? `：${errText.replace(/\s+/g, ' ').slice(0, 120)}` : ''}`))
            )
            res.on('error', fail)
            return
          }
          const total = Number(res.headers['content-length'] || 0)
          let got = 0
          const out = fs.createWriteStream(dest)
          res.on('data', (chunk: Buffer) => {
            got += chunk.length
            onProgress(got, total)
          })
          res.on('error', fail)
          out.on('error', fail)
          out.on('finish', () => {
            out.close(() => {
              if (total > 0 && got !== total) {
                fail(new Error(`更新包下载不完整（${got}/${total} 字节）`))
              } else if (!settled) {
                settled = true
                resolve()
              }
            })
          })
          res.pipe(out)
        }
      )
      req.setTimeout(45_000, () => req.destroy(new Error('下载更新包超时（45 秒无数据）')))
      req.on('error', fail)
      req.end()
    })()
  })
}

interface ResumeMeta {
  total: number
  chunkSize: number
  received: number[]
}

function readResumeMeta(metaPath: string, total: number, chunkSize: number, chunkCount: number): ResumeMeta | null {
  try {
    const raw = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as ResumeMeta
    if (
      raw.total !== total ||
      raw.chunkSize !== chunkSize ||
      !Array.isArray(raw.received) ||
      raw.received.length !== chunkCount
    ) {
      return null
    }
    for (let i = 0; i < chunkCount; i += 1) {
      const start = i * chunkSize
      const end = Math.min(total, start + chunkSize) - 1
      const len = end - start + 1
      const v = Number(raw.received[i])
      if (!Number.isFinite(v) || v < 0 || v > len) return null
    }
    return raw
  } catch {
    return null
  }
}

/**
 * 多分片并发下载到同一个预分配文件。
 * 每个分片的已写字节同时作为断点；失败重试只续传当前分片，不删除整个 700MB+ 文件。
 */
async function downloadParallel(
  url: string,
  dest: string,
  onProgress: (got: number, total: number) => void,
  preferDirect: boolean
): Promise<void> {
  const probe = await openDownloadResponse(url, 'bytes=0-0', 0, preferDirect)
  const total =
    totalFromContentRange(probe.res.headers['content-range']) ??
    Number(probe.res.headers['content-length'] || 0)
  probe.res.destroy()

  if (probe.res.statusCode !== 206 || !total || total < UPDATE_CHUNK_MIN * 2) {
    throw new RangeUnsupportedError('下载地址不支持 Range 分片')
  }

  const chunkSize = Math.max(UPDATE_CHUNK_MIN, Math.ceil(total / UPDATE_PARTS))
  const chunkCount = Math.ceil(total / chunkSize)
  const metaPath = `${dest}.resume.json`
  const fileReady = fs.existsSync(dest) && fs.statSync(dest).size === total
  let meta = fileReady ? readResumeMeta(metaPath, total, chunkSize, chunkCount) : null

  if (!meta) {
    meta = { total, chunkSize, received: new Array(chunkCount).fill(0) }
    if (fs.existsSync(dest)) fs.rmSync(dest, { force: true })
  }

  const fh = await fs.promises.open(dest, fs.existsSync(dest) ? 'r+' : 'w+')
  let closed = false
  const closeFile = async (): Promise<void> => {
    if (closed) return
    closed = true
    await fh.close().catch(() => undefined)
  }

  await fh.truncate(total)

  let downloaded = meta.received.reduce((a, b) => a + b, 0)
  onProgress(downloaded, total)
  let lastFlush = 0
  const flushMeta = async (force = false): Promise<void> => {
    const now = Date.now()
    if (!force && now - lastFlush < 1000) return
    lastFlush = now
    const tmp = `${metaPath}.${process.pid}.${Date.now()}.tmp`
    await fs.promises.writeFile(tmp, JSON.stringify(meta), 'utf8')
    await fs.promises.rename(tmp, metaPath)
  }

  // 持续低速时不要按“仍有数据流”傻等：交给外层切换显式代理/直连。
  const startedAt = Date.now()
  let windowStart = startedAt
  let windowBytes = 0
  let slowError: Error | null = null
  const speedTimer = setInterval(() => {
    const now = Date.now()
    const elapsed = now - windowStart
    if (elapsed < 15_000 || now - startedAt < 20_000) return
    const bps = (windowBytes / elapsed) * 1000
    windowStart = now
    windowBytes = 0
    if (bps < 100 * 1024) {
      slowError = new Error('下载速度持续低于 100KB/s，切换下载通道')
    }
  }, 5_000)
  speedTimer.unref?.()

  const downloadChunk = async (index: number): Promise<void> => {
    const segStart = index * chunkSize
    const segEnd = Math.min(total, segStart + chunkSize) - 1
    const segLen = segEnd - segStart + 1

    for (let attempt = 1; attempt <= UPDATE_PART_RETRIES; attempt += 1) {
      if (slowError) throw slowError
      let offset = segStart + meta!.received[index]
      try {
        if (offset > segEnd) return
        const { res } = await openDownloadResponse(
          url,
          `bytes=${offset}-${segEnd}`,
          0,
          preferDirect
        )
        if (res.statusCode !== 206) {
          res.resume()
          throw new RangeUnsupportedError('分片请求未返回 206')
        }

        await new Promise<void>((resolve, reject) => {
          res.on('data', (chunk: Buffer) => {
            res.pause()
            fh.write(chunk, 0, chunk.length, offset).then(
              async () => {
                offset += chunk.length
                meta!.received[index] += chunk.length
                downloaded += chunk.length
                windowBytes += chunk.length
                onProgress(downloaded, total)
                if (slowError) {
                  res.destroy()
                  reject(slowError)
                  return
                }
                await flushMeta()
                res.resume()
              },
              (e) => {
                res.destroy()
                reject(e instanceof Error ? e : new Error(String(e)))
              }
            ).catch((e: unknown) => {
              res.destroy()
              reject(e instanceof Error ? e : new Error(String(e)))
            })
          })
          res.on('end', () => resolve())
          res.on('error', (e) => reject(e instanceof Error ? e : new Error(String(e))))
        })

        if (meta!.received[index] !== segLen) {
          throw new Error(`分片 ${index + 1} 下载不完整（${meta!.received[index]}/${segLen}）`)
        }
        await flushMeta(true)
        return
      } catch (e) {
        await flushMeta(true).catch(() => undefined)
        if (e instanceof RangeUnsupportedError || slowError) throw e
        if (attempt >= UPDATE_PART_RETRIES) {
          throw new Error(`分片 ${index + 1} 重试 ${UPDATE_PART_RETRIES} 次后失败：${(e as Error).message}`)
        }
        await sleep(800 * attempt)
      }
    }
  }

  let nextIndex = 0
  const workerCount = Math.min(UPDATE_PARTS, chunkCount)
  const workers = Array.from({ length: workerCount }, async () => {
    while (nextIndex < chunkCount) {
      const i = nextIndex
      nextIndex += 1
      await downloadChunk(i)
    }
  })

  try {
    await Promise.all(workers)
    if (downloaded !== total) throw new Error(`更新包下载不完整（${downloaded}/${total}）`)
    await closeFile()
    fs.rmSync(metaPath, { force: true })
  } catch (e) {
    await flushMeta(true).catch(() => undefined)
    await closeFile()
    throw e
  } finally {
    clearInterval(speedTimer)
  }
}

/** 优先并发分片；服务端不支持 Range 时自动退回单流下载。 */
async function downloadOnce(
  url: string,
  dest: string,
  onProgress: (got: number, total: number) => void,
  _redirects = 0,
  preferDirect = false
): Promise<void> {
  try {
    await downloadParallel(url, dest, onProgress, preferDirect)
  } catch (e) {
    if (!(e instanceof RangeUnsupportedError)) throw e
    fs.rmSync(`${dest}.resume.json`, { force: true })
    await downloadSingleStream(url, dest, onProgress, 0, preferDirect)
  }
}

function psQuote(s: string): string {
  return `'${s.replace(/'/g, "''")}'`
}

/** 生成独立的更新脚本：主进程退出后解压新版 → 镜像替换程序文件（丢弃旧版无用文件，保留用户数据）→ 重启；不保存旧版、不回滚 */
export function buildInstalledUpdateScript(o: {
  installRoot: string
  exePath: string
  zipPath: string
  version: string
  userData: string
  pid: number
}): string {
  const stage = path.join(o.userData, 'updates', 'stage')
  const log = path.join(o.userData, 'app-update.log')
  const lines = [
    `$ErrorActionPreference = 'Stop'`,
    `$root = ${psQuote(o.installRoot)}`,
    `$exe = ${psQuote(o.exePath)}`,
    `$zip = ${psQuote(o.zipPath)}`,
    `$stage = ${psQuote(stage)}`,
    `$updatesDir = ${psQuote(path.join(o.userData, 'updates'))}`,
    `$ffPreserve = Join-Path $updatesDir 'ffmpeg-preserve'`,
    `$updateResult = Join-Path $updatesDir 'last-result.json'`,
    `$log = ${psQuote(log)}`,
    `function Write-UpdateLog($m) { try { "$((Get-Date).ToString('s')) $m" | Out-File -LiteralPath $log -Append -Encoding utf8 } catch {} }`,
    `function Write-UpdateResult($ok, $message) {`,
    `  try {`,
    `    $resultObj = [ordered]@{ ok = [bool]$ok; version = ${psQuote(o.version)}; root = $root; error = [string]$message; at = (Get-Date).ToString('s') }`,
    `    $resultObj | ConvertTo-Json | Out-File -LiteralPath $updateResult -Encoding utf8`,
    `  } catch {}`,
    `}`,
    `function Assert-FileHashEqual($srcFile, $dstFile, $label) {`,
    `  if (-not (Test-Path -LiteralPath $srcFile)) { throw "$label source missing: $srcFile" }`,
    `  if (-not (Test-Path -LiteralPath $dstFile)) { throw "$label target missing: $dstFile" }`,
    `  $srcHash = (Get-FileHash -LiteralPath $srcFile -Algorithm SHA256).Hash`,
    `  $dstHash = (Get-FileHash -LiteralPath $dstFile -Algorithm SHA256).Hash`,
    `  if ($srcHash -ne $dstHash) { throw "$label hash mismatch after robocopy" }`,
    `  Write-UpdateLog "$label hash verified"`,
    `}`,
    `Write-UpdateLog '=== canvas update to v${o.version} start ==='`,
    `try {`,
    `  $appPid = ${Math.round(o.pid)}`,
    `  $p = Get-Process -Id $appPid -ErrorAction SilentlyContinue`,
    `  if ($p) { [void]$p.WaitForExit(30000) }`,
    `  Start-Sleep -Milliseconds 800`,
    `  $killDeadline = (Get-Date).AddSeconds(15)`,
    `  do {`,
    `    $rootProcs = @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($root, [System.StringComparison]::OrdinalIgnoreCase) -and $_.ProcessId -ne $PID })`,
    `    if ($rootProcs.Count -eq 0) { break }`,
    `    Write-UpdateLog ("waiting for file locks, killing " + $rootProcs.Count + " process(es)")`,
    `    foreach ($proc in $rootProcs) { & taskkill /PID $proc.ProcessId /T /F 2>$null | Out-Null }`,
    `    Start-Sleep -Milliseconds 900`,
    `  } while ((Get-Date) -lt $killDeadline)`,
    `  if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }`,
    `  New-Item -ItemType Directory -Force -Path $stage | Out-Null`,
    `  Write-UpdateLog 'extracting zip'`,
    `  Add-Type -AssemblyName System.IO.Compression.FileSystem`,
    `  [System.IO.Compression.ZipFile]::ExtractToDirectory($zip, $stage)`,
    `  $src = $stage`,
    `  if (-not (Test-Path -LiteralPath (Join-Path $src 'H3-Canvas.exe'))) {`,
    `    $cand = Get-ChildItem -LiteralPath $stage -Directory | Select-Object -First 1`,
    `    if ($cand -and (Test-Path -LiteralPath (Join-Path $cand.FullName 'H3-Canvas.exe'))) { $src = $cand.FullName } else { throw 'H3-Canvas.exe not found in update package' }`,
    `  }`,
    `  Write-UpdateLog "extracted to $src"`,
    // Tela 会把自动下载的完整版 ffmpeg/ffprobe 放在 tela\\bin；镜像更新前先暂存，避免新包未带这些文件时被 /MIR 清掉。
    `  if (Test-Path -LiteralPath $ffPreserve) { Remove-Item -LiteralPath $ffPreserve -Recurse -Force }`,
    `  New-Item -ItemType Directory -Force -Path $ffPreserve | Out-Null`,
    `  $ffBin = Join-Path $root 'tela\\bin'`,
    `  foreach ($ffName in @('ffmpeg.exe', 'ffprobe.exe', 'ffplay.exe')) {`,
    `    $ffOld = Join-Path $ffBin $ffName`,
    `    if (Test-Path -LiteralPath $ffOld) { Copy-Item -LiteralPath $ffOld -Destination (Join-Path $ffPreserve $ffName) -Force }`,
    `  }`,
    // 新版直接替换整个程序目录（/MIR 镜像：旧版多余/无用文件一并丢弃）；
    // 排除模型、生成输出和 Studio 用户配置。%APPDATA% 下的画布项目/设置/素材不在安装目录，天然保留。
    `  $oldConfig = Join-Path $root 'tela\\studio_config.json'`,
    `  $canvasConfig = ${psQuote(path.join(o.userData, 'twy.config.json'))}`,
    `  $protectDirs = @(`,
    `    (Join-Path $root 'tela\\models'),`,
    `    (Join-Path $root 'models'),`,
    `    (Join-Path $root 'outputs'),`,
    `    (Join-Path $root 'tela\\outputs')`,
    `  )`,
    `  if (Test-Path -LiteralPath $oldConfig) {`,
    `    try {`,
    `      $oldTelaCfg = Get-Content -LiteralPath $oldConfig -Raw -Encoding UTF8 | ConvertFrom-Json`,
    `      $cfgModelPaths = @()`,
    `      if ($oldTelaCfg.models_dir) { $cfgModelPaths += [string]$oldTelaCfg.models_dir }`,
    `      if ($oldTelaCfg.extra_models_dirs) { $cfgModelPaths += @($oldTelaCfg.extra_models_dirs | ForEach-Object { [string]$_ }) }`,
    `      $rootFull = [IO.Path]::GetFullPath($root).TrimEnd('\\') + '\\'`,
    `      foreach ($modelRaw in ($cfgModelPaths | Where-Object { $_ } | Select-Object -Unique)) {`,
    `        try {`,
    `          if ([IO.Path]::IsPathRooted($modelRaw)) { $modelFull = [IO.Path]::GetFullPath($modelRaw) }`,
    `          else { $modelFull = [IO.Path]::GetFullPath((Join-Path $root $modelRaw)) }`,
    `          $modelFull = $modelFull.TrimEnd('\\')`,
    `          if ($modelFull.StartsWith($rootFull, [System.StringComparison]::OrdinalIgnoreCase)) { $protectDirs += $modelFull }`,
    `        } catch { Write-UpdateLog ("skip invalid model path: " + $modelRaw) }`,
    `      }`,
    `    } catch { Write-UpdateLog ('parse old studio_config failed: ' + $_.Exception.Message) }`,
    `  }`,
    `  if (Test-Path -LiteralPath $canvasConfig) {`,
    `    try {`,
    `      $canvasCfg = Get-Content -LiteralPath $canvasConfig -Raw -Encoding UTF8 | ConvertFrom-Json`,
    `      if ($canvasCfg.outputDir) {`,
    `        $outputRaw = [string]$canvasCfg.outputDir`,
    `        if ([IO.Path]::IsPathRooted($outputRaw)) { $outputFull = [IO.Path]::GetFullPath($outputRaw).TrimEnd('\\') }`,
    `        else { $outputFull = [IO.Path]::GetFullPath((Join-Path $root $outputRaw)).TrimEnd('\\') }`,
    `        $rootFull = [IO.Path]::GetFullPath($root).TrimEnd('\\') + '\\'`,
    `        if ($outputFull.StartsWith($rootFull, [System.StringComparison]::OrdinalIgnoreCase)) { $protectDirs += $outputFull }`,
    `      }`,
    `    } catch { Write-UpdateLog ('parse canvas outputDir failed: ' + $_.Exception.Message) }`,
    `  }`,
    `  $protectDirs = @($protectDirs | Where-Object { $_ } | Select-Object -Unique)`,
    `  Write-UpdateLog ("protect dirs: " + ($protectDirs -join '; '))`,
    `  $roboArgs = @($src, $root, '/MIR', '/R:3', '/W:2', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/XD') + $protectDirs`,
    `  if (Test-Path -LiteralPath $oldConfig) { $roboArgs += @('/XF', 'studio_config.json') }`,
    `  Write-UpdateLog 'replacing program files with robocopy /MIR (user data excluded)'`,
    `  $rc = 16`,
    `  for ($copyAttempt = 1; $copyAttempt -le 3; $copyAttempt += 1) {`,
    `    & robocopy @roboArgs | Out-Null`,
    `    $rc = $LASTEXITCODE`,
    `    Write-UpdateLog "robocopy attempt $copyAttempt exit $rc"`,
    `    if ($rc -lt 8) { break }`,
    `    if ($copyAttempt -lt 3) { Start-Sleep -Seconds 2 }`,
    `  }`,
    `  try {`,
    `    $newFfBin = Join-Path $root 'tela\\bin'`,
    `    $bundledFfBin = Join-Path $root 'tela\\tools\\ffmpeg\\bin'`,
    `    New-Item -ItemType Directory -Force -Path $newFfBin | Out-Null`,
    `    foreach ($ffName in @('ffmpeg.exe', 'ffprobe.exe', 'ffplay.exe')) {`,
    `      $ffDst = Join-Path $newFfBin $ffName`,
    `      if (Test-Path -LiteralPath $ffDst) { continue }`,
    `      $ffKeep = Join-Path $ffPreserve $ffName`,
    `      $ffBundled = Join-Path $bundledFfBin $ffName`,
    `      if (Test-Path -LiteralPath $ffKeep) {`,
    `        Copy-Item -LiteralPath $ffKeep -Destination $ffDst -Force`,
    `        Write-UpdateLog "restored preserved $ffName"`,
    `      } elseif (Test-Path -LiteralPath $ffBundled) {`,
    `        Copy-Item -LiteralPath $ffBundled -Destination $ffDst -Force`,
    `        Write-UpdateLog "seeded bundled $ffName"`,
    `      }`,
    `    }`,
    `  } catch { Write-UpdateLog ('restore ffmpeg failed: ' + $_.Exception.Message) }`,
    `  if ($rc -ge 8) { throw "robocopy failed after retries: $rc" }`,
    `  $srcAsar = Join-Path $src 'resources\\app.asar'`,
    `  $dstAsar = Join-Path $root 'resources\\app.asar'`,
    `  if (-not (Test-Path -LiteralPath $dstAsar)) { throw 'new app.asar missing after replace' }`,
    `  if (-not (Test-Path -LiteralPath $exe)) { throw 'new H3-Canvas.exe missing after replace' }`,
    `  Assert-FileHashEqual $srcAsar $dstAsar 'app.asar'`,
    `  Assert-FileHashEqual (Join-Path $src 'H3-Canvas.exe') $exe 'H3-Canvas.exe'`,
    `  Write-UpdateResult $true ''`,
    // 不保留旧版与安装包缓存：删除所有版本的 zip/分片、解压暂存、FFmpeg 暂存和旧备份目录。
    // 走到这里说明新版关键文件已校验通过，当前安装包也可以一并删除；失败分支不会执行到这里，仍保留 zip 供重试。
    `  Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue`,
    `  Remove-Item -LiteralPath $ffPreserve -Recurse -Force -ErrorAction SilentlyContinue`,
    `  Get-ChildItem -LiteralPath $updatesDir -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -like 'H3-Canvas-v*-windows-x64.zip*' } | Remove-Item -Force -ErrorAction SilentlyContinue`,
    `  Get-ChildItem -LiteralPath $updatesDir -Directory -Filter 'backup-*' -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue`,
    `  Start-Sleep -Milliseconds 400`,
    `  Write-UpdateLog "relaunch $exe"`,
    `  Start-Process -FilePath $exe -WorkingDirectory $root`,
    `  Write-UpdateLog '=== canvas update finished ==='`,
    `} catch {`,
    `  $failMessage = $_.Exception.Message`,
    `  Write-UpdateLog ('UPDATE FAILED: ' + $failMessage)`,
    `  Write-UpdateResult $false $failMessage`,
    // 不保存旧版、不回滚：记录明确失败结果，重新打开当前目录中的程序，并弹窗提示不是“更新成功”。
    `  if (Test-Path -LiteralPath $exe) { try { Start-Process -FilePath $exe -WorkingDirectory $root } catch {} }`,
    `  try {`,
    `    Add-Type -AssemblyName System.Windows.Forms | Out-Null`,
    `    $dialogLines = @('H3-Canvas 更新未完成，重启后仍可能是旧版本。', '', ('原因：' + $failMessage), '', ('请关闭画布、安全软件或占用安装目录的程序后重试；日志：' + $log))`,
    `    $dialogMessage = $dialogLines -join [Environment]::NewLine`,
    `    [System.Windows.Forms.MessageBox]::Show($dialogMessage, 'H3-Canvas 更新失败', [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::Warning, [System.Windows.Forms.MessageBoxDefaultButton]::Button1, [System.Windows.Forms.MessageBoxOptions]::ServiceNotification) | Out-Null`,
    `  } catch {}`,
    `}`,
    ''
  ]
  return lines.join('\r\n')
}

function writeInstalledUpdateScript(o: {
  installRoot: string
  exePath: string
  zipPath: string
  version: string
  userData: string
}): string {
  const scriptPath = path.join(o.userData, 'app-update.ps1')
  fs.writeFileSync(
    scriptPath,
    '\uFEFF' + buildInstalledUpdateScript({ ...o, pid: process.pid }),
    'utf8'
  )
  return scriptPath
}

function spawnInstallScript(scriptPath: string): void {
  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath],
    { detached: true, stdio: 'ignore', windowsHide: true }
  )
  child.unref()
}

/** 分发版（zip 解压目录）：在画布内下载新版 zip → 退出后自动覆盖安装 → 自动重启 */
async function installInstalledAppUpdate(
  root: string,
  onProgress?: (p: AppUpdateProgress) => void,
  options: { deferInstall?: boolean } = {}
): Promise<{ ok: boolean; message: string; readyToRestart?: boolean }> {
  const emit = (phase: AppUpdateProgress['phase'], pct: number, text: string): void => {
    try {
      onProgress?.({ phase, pct, text })
    } catch {
      /* 忽略进度回调异常 */
    }
  }
  try {
    const info = await checkAppUpdate()
    if (!info.remoteVersion) {
      const m = info.reason || '读取最新版本失败'
      emit('error', 0, m)
      return { ok: false, message: m }
    }
    if (!info.updateAvailable) {
      return { ok: false, message: `当前已是最新版本（v${info.version}）` }
    }
    const tag = remoteTagCache || `v${info.remoteVersion}`
    const zipUrl = zipUrlCache || zipUrlOf(tag)
    const userData = app.getPath('userData')
    const updatesDir = path.join(userData, 'updates')
    fs.mkdirSync(updatesDir, { recursive: true })
    const zipName = `H3-Canvas-v${info.remoteVersion}-windows-x64.zip`
    const zipPath = path.join(updatesDir, zipName)
    cleanupStaleUpdatePackages(updatesDir, zipPath)

    let ready = false
    try {
      ready = fs.existsSync(zipPath) && fs.statSync(zipPath).size > 50 * 1024 * 1024 && isZipFile(zipPath)
    } catch {
      ready = false
    }
    if (!ready) {
      // 自更新包只走 GitHub 原始 Release 链接；是否使用代理由用户的系统代理/VPN 决定。
      const candidates = [zipUrl]
      let lastErr = ''
      for (const cand of candidates) {
        const part = zipPath + '.part'
        try {
          emit('download', 0, `正在使用 ${UPDATE_PARTS} 个连接下载 v${info.remoteVersion} 更新包…`)
          let lastEmit = 0
          const onDl = (got: number, total: number): void => {
            const now = Date.now()
            if (now - lastEmit > 400 || (total > 0 && got === total)) {
              lastEmit = now
              const pct = total > 0 ? Math.min(99, Math.floor((got / total) * 100)) : 0
              emit(
                'download',
                pct,
                `正在下载 v${info.remoteVersion} 更新包：${(got / 1048576).toFixed(1)}${total > 0 ? ` / ${(total / 1048576).toFixed(1)}` : ''} MB`
              )
            }
          }
          try {
            await downloadOnce(cand, part, onDl, 0, false)
          } catch (firstErr) {
            // 显式代理失败后再尝试直连；保留 .part 与分片进度，不从头下载。
            lastEmit = 0
            try {
              await downloadOnce(cand, part, onDl, 0, true)
            } catch {
              throw firstErr
            }
          }
          const sz = fs.statSync(part).size
          if (sz < 50 * 1024 * 1024 || !isZipFile(part)) {
            fs.rmSync(part, { force: true })
            fs.rmSync(`${part}.resume.json`, { force: true })
            throw new Error('下载的更新包不是有效的 zip 文件')
          }
          fs.rmSync(`${part}.resume.json`, { force: true })
          fs.renameSync(part, zipPath)
          ready = true
          break
        } catch (e) {
          // 网络错误时保留分片断点，下一次重试可续传；只有坏包才清理。
          lastErr = msgOf(e)
        }
      }
      if (!ready) {
        const needProxyHint =
          !lastErr ||
          /HTTP (0|403|408|429|5\d\d)|超时|ECONN|ENOTFOUND|ETIMEDOUT|ECONNRESET|EPIPE|socket|下载速度/i.test(lastErr)
        const m = `下载更新包失败：${lastErr || '无法连接 GitHub'}${
          needProxyHint ? '。请自行开启系统代理、VPN 或 HTTPS_PROXY 后重试，已下载分片会保留。' : ''
        }`
        emit('error', 0, m)
        return { ok: false, message: m }
      }
    }

    emit('verify', 99, `v${info.remoteVersion} 更新包已下载，正在校验并准备安装…`)
    // 安装根目录 = resources 的上一级（zip 解压目录）；若当前不是标准布局则退回 exe 所在目录
    let installRoot = path.basename(root).toLowerCase() === 'resources' ? path.dirname(root) : path.dirname(process.execPath)
    let exePath = path.join(installRoot, 'H3-Canvas.exe')
    if (!fs.existsSync(exePath)) {
      exePath = process.execPath
      installRoot = path.dirname(exePath)
    }
    if (!fs.existsSync(exePath)) {
      const m = `找不到当前画布程序文件，无法自动更新（安装目录：${installRoot}）`
      emit('error', 0, m)
      return { ok: false, message: m }
    }
    if (!fs.existsSync(path.join(installRoot, 'resources', 'app.asar'))) {
      const m = `当前目录不是 zip 分发版安装目录（缺少 resources\\app.asar）：${installRoot}`
      emit('error', 0, m)
      return { ok: false, message: m }
    }

    // 直接在压缩包预览里运行时，程序位于系统临时解压目录；覆盖它不能更新用户手里的 ZIP/快捷方式。
    const tempRoot = path.join(app.getPath('temp'), path.sep).toLowerCase()
    const installedWithSep = path.join(installRoot, path.sep).toLowerCase()
    if (installedWithSep.startsWith(tempRoot)) {
      const m = '当前画布似乎是直接在压缩包中打开的。请先把整个 ZIP 完整解压到固定目录，再从解压后的 H3-Canvas.exe 启动并更新。'
      emit('error', 0, m)
      return { ok: false, message: m }
    }

    // 提前发现 Program Files / 只读目录权限问题，避免退出画布后脚本覆盖失败又静默拉起旧版。
    const writeProbe = path.join(installRoot, `.h3-update-write-test-${process.pid}.tmp`)
    try {
      fs.writeFileSync(writeProbe, 'ok', 'utf8')
      fs.rmSync(writeProbe, { force: true })
    } catch {
      const m = `画布安装目录没有写入权限：${installRoot}。请把画布解压/安装到当前用户可写的目录，或以管理员身份运行后再更新。`
      emit('error', 0, m)
      return { ok: false, message: m }
    }

    if (options.deferInstall) {
      pendingInstalledUpdate = { installRoot, exePath, zipPath, version: info.remoteVersion }
      persistPendingUpdate(pendingInstalledUpdate)
      emit('verify', 100, `v${info.remoteVersion} 更新包已下载完成，重启画布后安装`)
      return {
        ok: true,
        readyToRestart: true,
        message: `v${info.remoteVersion} 更新包已在后台下载并校验完成，重启画布后完成安装。`
      }
    }

    const log = path.join(userData, 'app-update.log')
    const scriptPath = writeInstalledUpdateScript({
      installRoot,
      exePath,
      zipPath,
      version: info.remoteVersion,
      userData
    })
    emit('install', 100, '正在退出并安装更新，完成后会自动重新打开画布…')
    spawnInstallScript(scriptPath)
    setTimeout(() => app.quit(), 900)
    return {
      ok: true,
      message: `已下载 v${info.remoteVersion}，正在退出并自动安装；画布会自动重新打开（项目、模型与素材保留）。更新日志：${log}`
    }
  } catch (e) {
    const m = `画布自更新失败：${msgOf(e)}`
    emit('error', 0, m)
    return { ok: false, message: m }
  }
}

/**
 * 画布本体更新入口：
 * - 分发版（zip 解压目录、没有 .git）：在画布内下载新版 Release zip → 退出 → 自动覆盖安装 → 重启；
 * - 源码模式（有 .git 且装了 electron-vite）：拉取最新代码 → 重建 → 自动重启。
 */
export async function installAppUpdate(
  onProgress?: (p: AppUpdateProgress) => void
): Promise<{ ok: boolean; message: string }> {
  const root = projectRoot()
  if (!fs.existsSync(path.join(root, '.git'))) return installInstalledAppUpdate(root, onProgress)
  if (!fs.existsSync(path.join(root, 'node_modules', 'electron-vite'))) {
    return { ok: false, message: '缺少 node_modules，无法在本机重建' }
  }

  const git = findGit(root)
  const electron = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
  const userData = app.getPath('userData')
  const script = path.join(userData, 'app-update.ps1')
  const log = path.join(userData, 'app-update.log')

  const q = (s: string): string => `'${s.replace(/'/g, "''")}'`
  const ps = [
    `$ErrorActionPreference = 'Continue'`,
    `Start-Sleep -Milliseconds 1800`,
    `$root = ${q(root)}`,
    `$log  = ${q(log)}`,
    `"=== $(Get-Date -Format s) update start ===" | Out-File -FilePath $log -Encoding utf8 -Append`,
    `Set-Location -LiteralPath $root`,
    // git 自己的网络和 Electron 的代理设置无关：开代理时可能反被 hosts / 失效代理拖死。
    // 所以按 原样 → 强制直连 → 走本机 7890 的顺序各试一次，任一次成功就往下走。
    `& ${q(git)} pull --ff-only origin ${BRANCH} *>> $log`,
    `$pull = $LASTEXITCODE`,
    `if ($pull -ne 0) {`,
    `  "pull attempt 1 failed (as-is), retry direct" | Out-File -FilePath $log -Encoding utf8 -Append`,
    `  & ${q(git)} -c http.proxy= -c https.proxy= pull --ff-only origin ${BRANCH} *>> $log`,
    `  $pull = $LASTEXITCODE`,
    `}`,
    `if ($pull -ne 0) {`,
    `  "pull attempt 2 failed (direct), retry via 127.0.0.1:7890" | Out-File -FilePath $log -Encoding utf8 -Append`,
    `  & ${q(git)} -c http.proxy=http://127.0.0.1:7890 -c https.proxy=http://127.0.0.1:7890 pull --ff-only origin ${BRANCH} *>> $log`,
    `  $pull = $LASTEXITCODE`,
    `}`,
    `if ($pull -ne 0) { "git pull failed: $pull" | Out-File -FilePath $log -Append -Encoding utf8 } else {`,
    // 本机不一定装了 node：直接用应用自带的 Electron 以 Node 模式跑构建
    `  $env:ELECTRON_RUN_AS_NODE = '1'`,
    `  & ${q(electron)} 'node_modules\\electron-vite\\bin\\electron-vite.js' build *>> $log`,
    `  "build exit: $LASTEXITCODE" | Out-File -FilePath $log -Append -Encoding utf8`,
    `  Remove-Item Env:\\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue`,
    `}`,
    `Start-Process -FilePath ${q(electron)} -ArgumentList '.' -WorkingDirectory $root`,
    ''
  ].join('\r\n')

  try {
    fs.writeFileSync(script, ps, 'utf8')
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', script],
      { detached: true, stdio: 'ignore', windowsHide: true }
    )
    child.unref()
  } catch (e) {
    return { ok: false, message: `启动更新脚本失败：${msgOf(e)}` }
  }

  // 给脚本 1.8s 等待窗口关闭，这里先退出，脚本占位后自动重启新版本
  setTimeout(() => app.quit(), 300)
  return { ok: true, message: '正在后台拉取更新，完成后自动重启' }
}

/**
 * 后台下载但不立即退出安装。分发版下载校验完成后保留安装包，
 * 等用户在胶囊里确认“重启更新”，避免生成任务或未保存操作被强退打断。
 */
export async function downloadAppUpdate(
  onProgress?: (p: AppUpdateProgress) => void
): Promise<{ ok: boolean; message: string; readyToRestart?: boolean; mode?: 'source' | 'installed' }> {
  const root = projectRoot()
  if (!fs.existsSync(path.join(root, '.git'))) {
    return installInstalledAppUpdate(root, onProgress, { deferInstall: true })
  }
  return {
    ok: false,
    mode: 'source',
    message: '源码运行模式需要拉取代码并重新构建，请在“设置 → 版本更新”中执行更新。'
  }
}

/** 应用已经下载暂存的分发版更新；没有暂存包时退回完整更新流程。 */
export async function applyPreparedAppUpdate(
  onProgress?: (p: AppUpdateProgress) => void
): Promise<{ ok: boolean; message: string }> {
  const memoryPending = isValidPendingUpdate(pendingInstalledUpdate) ? pendingInstalledUpdate : null
  const pending = memoryPending ?? readPendingUpdate()
  if (!pending) return installAppUpdate(onProgress)

  const userData = app.getPath('userData')
  const log = path.join(userData, 'app-update.log')
  try {
    const scriptPath = writeInstalledUpdateScript({ ...pending, userData })
    try {
      onProgress?.({ phase: 'install', pct: 100, text: '正在退出并安装更新…' })
    } catch {
      /* ignore */
    }
    spawnInstallScript(scriptPath)
    setTimeout(() => app.quit(), 700)
    return {
      ok: true,
      message: `正在重启并安装 v${pending.version}；更新完成后会自动打开画布。日志：${log}`
    }
  } catch (e) {
    return { ok: false, message: `启动更新脚本失败：${msgOf(e)}` }
  }
}
