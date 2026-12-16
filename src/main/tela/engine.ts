import fs from 'node:fs'
import path from 'node:path'
import https from 'node:https'
import http from 'node:http'
import crypto from 'node:crypto'
import { execFile, execSync, spawn } from 'node:child_process'
import { dohAgentFor, proxyAgentFor } from '../net/proxy'
import { channelLabel, githubJson, latestReleaseFromAtom } from '../net/github'
import { patchTelaCodePage } from './launcher'
import type { EngineCheckResult, EngineProgress, EngineUpdateResult } from '@shared/tela'

export type { EngineCheckResult, EngineProgress, EngineUpdateResult }

/**
 * Tela 引擎（后端 tela.exe + dll + assets/presets）自更新。
 *
 * 与 Tela Studio 自己的 /api/update/* 分开：
 *   - Studio 更新（0.4.x 那套）只换 studio/ 里的 Python 代码，不含引擎；
 *   - 引擎在 sfumato-ai/tela 独立发布，600MB 级 zip，画布这边必须自己下。
 *
 * 安全边界：
 *   1. 只认官方 GitHub Release，必须带 asset digest（sha256），不校验就拒绝替换；
 *   2. 先解压到 <tela>/updates/engine/v<ver>，用新 exe 跑 --version 自检通过才动线上文件；
 *   3. 替换用同盘 rename（瞬间完成），旧 bin 改名保留，失败自动回滚；
 *   4. 有生成任务在跑时直接拒绝。
 */

const REPO = 'sfumato-ai/tela'
/**
 * v0.5.22 起官方把 Windows 包拆成两个 CUDA 变体：
 *   cu134 —— 驱动 CUDA 13.0+（R580+），带 L2::cache_hint，新卡吃这档
 *   cu128 —— 驱动 CUDA 12.8+（R570+），回退档
 * 不带后缀的老文件名是 cu128 的别名。以前写死 cu128，R580+ 的机器永远拿不到 cu134。
 */
const CU134_ASSET = 'tela-windows-x86_64-cu134.zip'
const CU128_ASSET = 'tela-windows-x86_64-cu128.zip'
const LEGACY_ASSET = 'tela-windows-x86_64.zip'
/** 更新包里的这些顶层目录才替换，其余（lib/include/LICENSE）不动 */
const SWAP_DIRS = ['bin', 'assets', 'presets']

function execFileP(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, timeout: 20_000 }, (err, stdout, stderr) => {
      if (err) reject(err)
      else resolve(`${stdout}${stderr}`)
    })
  })
}

/** 读 tela.exe 自报版本："sfumato tela 0.5.18 (abi v5)" → "0.5.18" */
export async function readLocalEngineVersion(binDir: string): Promise<string> {
  const exe = path.join(binDir, 'tela.exe')
  if (!fs.existsSync(exe)) return ''
  try {
    const out = await execFileP(exe, ['--version'])
    return /tela\s+(\d+\.\d+\.\d+)/i.exec(out)?.[1] ?? ''
  } catch {
    return ''
  }
}

function cmpVer(a: string, b: string): number {
  const pa = a.split('.').map((x) => parseInt(x, 10) || 0)
  const pb = b.split('.').map((x) => parseInt(x, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0
    const y = pb[i] ?? 0
    if (x !== y) return x > y ? 1 : -1
  }
  return 0
}

/** GitHub 读取统一走 ../net/github：免限额优先 + 缓存 + 代理/直连/DoH 三通道重试 */

/**
 * 引擎包 600MB，本机网络到 GitHub 常常只有几十 KB/s 且一断线就得从头下。
 * 这里做两件事：断点续传（.part + Range）和加速前缀（沿用 Studio 配置里的 update_mirror）。
 * 传输中途 45 秒没收到字节就报明确错误，别让按钮在那里无声地转半小时。
 */
function normalizeMirror(raw: string): string {
  const v = raw.trim()
  if (!v) return ''
  const probe = v.replace('{url}', 'https://github.com/x')
  if (!probe.startsWith('https://') && !probe.startsWith('http://127.0.0.1') && !probe.startsWith('http://localhost')) return ''
  return v.includes('{url}') ? v : v.endsWith('/') ? v : `${v}/`
}

function mirrorPrefix(root: string, override?: string): string {
  const fromUi = normalizeMirror(String(override ?? ''))
  if (fromUi) return fromUi
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(root, 'studio_config.json'), 'utf8')) as Record<string, unknown>
    return normalizeMirror(String(cfg['update_mirror'] ?? ''))
  } catch {
    return ''
  }
}

function applyMirror(url: string, mirror: string): string {
  if (!mirror) return url
  return mirror.includes('{url}') ? mirror.replace('{url}', url) : mirror + url
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/**
 * 内置加速前缀。实测本机直连 GitHub 只有 80KB/s 上下（600MB 要两个小时），
 * 而 GitHub 加速前缀能到 4MB/s 以上。前缀只是传输通道，内容仍按官方 sha256 校验，
 * 校验不过就删包重来，不存在“镜像给错文件”的风险。
 */
const DEFAULT_MIRRORS = [
  'https://gh-proxy.org/',
  'https://hk.gh-proxy.com/',
  'https://gh-proxy.com/',
  'https://ghproxy.net/'
]

function mirrorCandidates(root: string, override?: string): string[] {
  const out: string[] = []
  const add = (v: string): void => {
    const m = normalizeMirror(v)
    if (m && !out.includes(m)) out.push(m)
  }
  add(String(override ?? ''))
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(root, 'studio_config.json'), 'utf8')) as Record<string, unknown>
    add(String(cfg['update_mirror'] ?? ''))
  } catch {
    /* 没配置就没有 */
  }
  for (const m of DEFAULT_MIRRORS) add(m)
  return out
}

function curlExe(): string {
  if (process.platform !== 'win32') return ''
  try {
    const out = execSync('where curl.exe', { encoding: 'utf8', windowsHide: true })
    return (
      out
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find(Boolean) ?? ''
    )
  } catch {
    return ''
  }
}

/** 用 curl 试传 1MB 量一下速度（%{speed_download} 是字节/秒） */
function mirrorSpeed(url: string, seconds = 4): Promise<number> {
  const curl = curlExe()
  if (!curl) return Promise.resolve(0)
  return new Promise((resolve) => {
    execFile(
      curl,
      ['-sSL', '--max-time', String(seconds), '-r', '0-1048575', '-o', 'NUL', '-w', '%{speed_download}', url],
      { timeout: (seconds + 3) * 1000, windowsHide: true, maxBuffer: 64 * 1024 },
      (_e, stdout) => {
        const v = Number(String(stdout).trim())
        resolve(Number.isFinite(v) && v > 0 ? v : 0)
      }
    )
  })
}

/**
 * 单次 curl 下载：-C - 续传，--speed-limit 防止“连着但不给数据”把界面挂在转圈上。
 * 退出码 33 表示服务端不认 Range（续传的包要作废重下），单独标出来。
 */
function curlDownload(
  url: string,
  part: string,
  total: number,
  onProgress: (received: number, total: number) => void
): Promise<{ ok: boolean; noResume: boolean; msg: string }> {
  const curl = curlExe()
  return new Promise((resolve) => {
    if (!curl) {
      resolve({ ok: false, noResume: false, msg: '系统没有 curl' })
      return
    }
    let settled = false
    const fin = (r: { ok: boolean; noResume: boolean; msg: string }): void => {
      if (settled) return
      settled = true
      resolve(r)
    }
    const p = spawn(
      curl,
      [
        '-sSL',
        '--fail',
        '--connect-timeout',
        '25',
        '--speed-limit',
        '20480',
        '--speed-time',
        '120',
        '-C',
        '-',
        '-o',
        part,
        url
      ],
      { windowsHide: true }
    )
    let errTail = ''
    p.stderr.on('data', (c: Buffer) => {
      errTail = (errTail + c.toString('utf8')).slice(-400)
    })
    const samples: Array<{ t: number; size: number }> = []
    const startedAt = Date.now()
    const tick = setInterval(() => {
      let size = 0
      try {
        size = fs.statSync(part).size
      } catch {
        return
      }
      onProgress(size, total)
      const now = Date.now()
      samples.push({ t: now, size })
      while (samples.length > 2 && now - samples[0].t > 12_000) samples.shift()
      // 跑够 20 秒还只有几百 KB/s：这条通道没必要死等，掐掉换下一条（已下的字节保留，能续传）
      if (now - startedAt < 20_000) return
      const first = samples[0]
      const dt = (now - first.t) / 1000
      if (dt <= 0) return
      const speed = (size - first.size) / dt
      if (speed < 500 * 1024) {
        clearInterval(tick)
        try {
          p.kill()
        } catch {
          /* 已经退了 */
        }
        fin({ ok: false, noResume: false, msg: `这条通道只有 ${(speed / 1024).toFixed(0)}KB/s，换下一条` })
      }
    }, 700)
    p.on('error', (e) => {
      clearInterval(tick)
      fin({ ok: false, noResume: false, msg: e.message })
    })
    p.on('close', (code) => {
      clearInterval(tick)
      const size = fs.existsSync(part) ? fs.statSync(part).size : 0
      if (code === 0 && (total <= 0 || size >= total)) {
        fin({ ok: true, noResume: false, msg: '' })
        return
      }
      fin({
        ok: false,
        noResume: code === 33,
        msg: `curl 退出码 ${code}${errTail ? `：${errTail.trim().split(/\r?\n/).pop()}` : ''}`
      })
    })
  })
}

async function downloadWithResume(
  assetUrl: string,
  dest: string,
  root: string,
  onProgress: (received: number, total: number) => void,
  mirrorOverride?: string,
  total = 0,
  onSource?: (label: string) => void
): Promise<void> {
  const part = `${dest}.part`
  const curl = curlExe()
  if (!curl) {
    // 非 Windows 或没有 curl：退回原来的 Node 下载
    await downloadWithNodeResume(assetUrl, dest, root, onProgress, mirrorOverride)
    return
  }

  const mirrors = mirrorCandidates(root, mirrorOverride)
  const urls: string[] = []
  if (mirrors.length) {
    const probed = await Promise.all(
      mirrors.map(async (m) => ({ url: applyMirror(assetUrl, m), speed: await mirrorSpeed(applyMirror(assetUrl, m)) }))
    )
    probed.sort((a, b) => b.speed - a.speed)
    const best = probed[0]
    if (best && best.speed >= 500 * 1024) {
      urls.push(best.url)
      const host = (() => {
        try {
          return new URL(best.url).host
        } catch {
          return '加速通道'
        }
      })()
      onSource?.(`${host}（${(best.speed / 1048576).toFixed(1)}MB/s）`)
    }
    // 最快的那个也不给力就再留一条备份通道，最后才是直连
    for (const p of probed.slice(0, 2)) {
      if (p.speed > 0 && !urls.includes(p.url)) urls.push(p.url)
    }
  }
  urls.push(assetUrl)

  // 上次已经下满：直接改名交差
  if (total > 0 && fs.existsSync(part) && fs.statSync(part).size >= total) {
    fs.rmSync(dest, { force: true })
    fs.renameSync(part, dest)
    return
  }

  let lastErr = ''
  // 两轮：第一轮按速度挑通道，全都败了再回来重试一轮（此时 part 里已有进度，能续传）
  for (let round = 0; round < 2; round += 1) {
    for (const url of urls) {
      const before = fs.existsSync(part) ? fs.statSync(part).size : 0
      const r = await curlDownload(url, part, total, onProgress)
      if (r.ok) {
        fs.rmSync(dest, { force: true })
        fs.renameSync(part, dest)
        return
      }
      if (r.noResume) fs.rmSync(part, { force: true })
      lastErr = r.msg
      const after = fs.existsSync(part) ? fs.statSync(part).size : 0
      if (after > before) await sleep(1200)
    }
    if (round === 0) await sleep(1500)
  }
  const have = fs.existsSync(part) ? fs.statSync(part).size : 0
  throw new Error(
    `引擎包下载中断（已下 ${(have / 1048576).toFixed(0)}MB，保留在 ${path.basename(part)}，重试会接着下）：${lastErr}。` +
      '如果一直卡住，在「GitHub 加速前缀」里填一个能用的通道（如 https://gh-proxy.org/）再试。'
  )
}

/** 单次「续传一段」：从 part 现有大小往下写，写完核对总字节数 */
function downloadOnce(
  url: string,
  part: string,
  onProgress: (received: number, total: number) => void
): Promise<{ complete: boolean; received: number; total: number; stopped: boolean }> {
  return new Promise((resolve, reject) => {
    const start = fs.existsSync(part) ? fs.statSync(part).size : 0
    const go = async (u: string, hops = 0): Promise<void> => {
      if (hops > 6) return reject(new Error('下载重定向过多'))
      const agent = (await proxyAgentFor(u)) ?? (await dohAgentFor(u))
      const req = https.get(
        u,
        {
          agent: agent ?? undefined,
          headers: {
            'User-Agent': 'TWY-Canvas',
            ...(start > 0 ? { Range: `bytes=${start}-` } : {})
          }
        },
        (res) => {
          const code = res.statusCode ?? 0
          if (code >= 300 && code < 400 && res.headers.location) {
            res.resume()
            go(new URL(res.headers.location, u).toString(), hops + 1).then(undefined, reject)
            return
          }
          if (!(code === 200 || code === 206)) {
            res.resume()
            return reject(new Error(`下载失败 HTTP ${code}`))
          }
          // 服务器不认 Range 就重头来
          let received = code === 206 ? start : 0
          if (code === 200 && start > 0) {
            try {
              fs.rmSync(part, { force: true })
            } catch {
              /* 删不掉就让写入失败报出来 */
            }
          }
          const range = /bytes\s+\d+-\d+\/(\d+)/i.exec(String(res.headers['content-range'] ?? ''))
          const total = range
            ? Number(range[1])
            : Number(res.headers['content-length'] ?? 0) + (code === 206 ? start : 0)
          const out = fs.createWriteStream(part, { flags: code === 206 ? 'a' : 'w' })
          let lastDataAt = Date.now()
          let done = false
          const tick = setInterval(() => {
            if (done) return
            if (Date.now() - lastDataAt > 45_000) {
              clearInterval(tick)
              req.destroy(new Error('45 秒没有收到数据（GitHub 直连被卡住）'))
            }
          }, 5_000)
          res.on('data', (c: Buffer) => {
            received += c.length
            lastDataAt = Date.now()
            onProgress(received, total)
          })
          res.pipe(out)
          out.on('finish', () => {
            done = true
            clearInterval(tick)
            out.close(() => {
              const size = fs.existsSync(part) ? fs.statSync(part).size : 0
              resolve({ complete: total > 0 && size >= total, received: size, total, stopped: false })
            })
          })
          out.on('error', (e) => {
            done = true
            clearInterval(tick)
            reject(e)
          })
          res.on('error', (e) => {
            done = true
            clearInterval(tick)
            out.end()
            reject(e)
          })
        }
      )
      req.on('error', reject)
    }
    void go(url).catch(reject)
  })
}

async function downloadWithNodeResume(
  assetUrl: string,
  dest: string,
  root: string,
  onProgress: (received: number, total: number) => void,
  mirrorOverride?: string
): Promise<void> {
  const part = `${dest}.part`
  const mirror = mirrorPrefix(root, mirrorOverride)
  const candidates = mirror ? [applyMirror(assetUrl, mirror), assetUrl] : [assetUrl]
  let lastErr = ''
  let blocked = false
  for (const url of candidates) {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const before = fs.existsSync(part) ? fs.statSync(part).size : 0
      try {
        const r = await downloadOnce(url, part, onProgress)
        if (r.complete) {
          fs.rmSync(dest, { force: true })
          fs.renameSync(part, dest)
          return
        }
        lastErr = `只下到 ${(r.received / 1048576).toFixed(0)}MB / ${(r.total / 1048576).toFixed(0)}MB 就停了`
      } catch (e) {
        lastErr = e instanceof Error ? e.message : String(e)
        const after = fs.existsSync(part) ? fs.statSync(part).size : 0
        // 一个字节都没拿到 = 网络这条路径被卡死，换源后仍然没有就整体放弃，别让按钮空转十几分钟
        if (after === before) {
          if (attempt === 0) break
          blocked = true
          break
        }
        // 明确是「没数据」就换下一个源（镜像 / 直连），别再原地重试
        if (lastErr.includes('45 秒没有收到数据') || lastErr.includes('HTTP 4')) break
      }
      await sleep(3000)
    }
    if (blocked) break
  }
  const have = fs.existsSync(part) ? fs.statSync(part).size : 0
  throw new Error(
    `引擎包下载中断（已下 ${(have / 1048576).toFixed(0)}MB，保留在 ${path.basename(part)}，重试会接着下）：${lastErr}。` +
      (mirrorOverride ? '' : '如果一直卡住，在「GitHub 加速前缀」里填一个能用的通道（如 https://hk.gh-proxy.com/）再试。')
  )
}

function sha256File(file: string): Promise<string> {
  return new Promise((resolve) => {
    const h = crypto.createHash('sha256')
    const s = fs.createReadStream(file)
    s.on('data', (c) => h.update(c))
    s.on('end', () => resolve(h.digest('hex')))
    // 文件不存在/被占用时不要炸掉整个更新流程：返回空串，调用方会当作“校验不通过”重新下载
    s.on('error', () => resolve(''))
  })
}

/** 同一时刻只允许一个更新流程，避免按钮连点把同一个 zip 写坏 */
let engineUpdating = false

/**
 * 用 .NET ZipFile 解压（比 Expand-Archive 快，且 node_modules 里没有可打包的 zip 库）。
 * 注意：Windows PowerShell 5.1 走的是 .NET Framework，ExtractToDirectory 只有 (src,dest)
 * 和 (src,dest,entryNameEncoding) 两个重载——没有 overwrite 重载，传 $true 会被当成 Encoding 报错。
 * 所以这里先删干净目标目录，再用两参数版本。
 */
function unzipTo(src: string, dest: string): Promise<void> {
  return new Promise((resolve, reject) => {
    fs.rmSync(dest, { recursive: true, force: true })
    const q = (s: string): string => `'${s.replace(/'/g, "''")}'`
    const script = [
      'Add-Type -AssemblyName System.IO.Compression.FileSystem',
      `[System.IO.Compression.ZipFile]::ExtractToDirectory(${q(src)}, ${q(dest)})`
    ].join('; ')
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true })
    let err = ''
    p.stderr.on('data', (c: Buffer) => (err += c.toString('utf8')))
    p.on('error', reject)
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`解压失败（exit ${code}）：${err.slice(0, 300)}`))))
  })
}

/**
 * 本机 NVIDIA 驱动主版本（R570 → 570）。读不到（无 N 卡 / 没装 nvidia-smi）返回 0。
 * 只用来决定拿 cu134 还是 cu128，判错最多掉到回退包，不会让引擎起不来。
 */
async function nvidiaDriverMajor(): Promise<number> {
  try {
    const out = await execFileP('nvidia-smi', ['--query-gpu=driver_version', '--format=csv,noheader'])
    const m = /(\d+)\.\d+/.exec(out)
    return m ? Number(m[1]) : 0
  } catch {
    return 0
  }
}

/** 按驱动能力挑包：R580+ 且有 cu134 就用 cu134，其余一律 cu128 → 老文件名兜底 */
function pickEngineAsset(
  assets: Array<Record<string, unknown>>,
  driverMajor: number
): { asset: Record<string, unknown> | null; note: string } {
  const find = (name: string): Record<string, unknown> | undefined => assets.find((a) => a['name'] === name)
  const cu134 = find(CU134_ASSET)
  const cu128 = find(CU128_ASSET) ?? find(LEGACY_ASSET)
  if (driverMajor >= 580 && cu134) {
    return { asset: cu134, note: `驱动 ${driverMajor} 支持 CUDA 13，使用 cu134 包` }
  }
  if (cu134 && driverMajor > 0 && driverMajor < 580 && cu128) {
    return { asset: cu128, note: `驱动 ${driverMajor} 未到 R580，回退 cu128 包` }
  }
  return { asset: cu128 ?? cu134 ?? null, note: cu128 ? '' : '未找到 Windows 引擎包' }
}

export async function checkEngine(root: string): Promise<EngineCheckResult> {
  const binDir = path.join(root, 'bin')
  const current = await readLocalEngineVersion(binDir)
  const base: EngineCheckResult = {
    ok: false,
    current,
    latest: '',
    updateAvailable: false,
    assetName: '',
    assetUrl: '',
    assetSize: 0,
    sha256: '',
    binDir,
    error: ''
  }
  try {
    // 资产清单（含 sha256 digest）只有 API 给，所以这条必须打 api.github.com；
    // 但 githubJson 会做 10 分钟缓存 + 代理/直连/DoH 三条通道重试，403 限额时不会直接把英文报错甩到界面上。
    const rel = await githubJson<Record<string, unknown>>(`https://api.github.com/repos/${REPO}/releases/latest`, {
      ttlMs: 10 * 60_000,
      timeoutMs: 20_000
    })
    const latest = String(rel['tag_name'] ?? '').replace(/^v/i, '')
    const assets = (rel['assets'] as Array<Record<string, unknown>> | undefined) ?? []
    const picked = pickEngineAsset(assets, await nvidiaDriverMajor())
    const asset = picked.asset
    const digest = String(asset?.['digest'] ?? '')
    const sha = digest.startsWith('sha256:') ? digest.slice(7) : ''
    return {
      ...base,
      ok: true,
      latest,
      updateAvailable: !!latest && (!current || cmpVer(latest, current) > 0),
      assetName: String(asset?.['name'] ?? ''),
      assetUrl: String(asset?.['browser_download_url'] ?? ''),
      assetSize: Number(asset?.['size'] ?? 0),
      sha256: sha,
      publishedAt: String(rel['published_at'] ?? ''),
      notes: String(rel['body'] ?? '').slice(0, 1200),
      channel: picked.note ? `API · 缓存 10 分钟 · ${picked.note}` : 'API · 缓存 10 分钟'
    }
  } catch (e) {
    const apiErr = e instanceof Error ? e.message : String(e)
    // 接口读不到时退一步：Release feed 免限额，至少把"最新是哪个版本"告诉用户，并说清为什么不能一键更新
    try {
      const atom = await latestReleaseFromAtom(REPO)
      const latest = atom.tag.replace(/^v/i, '')
      return {
        ...base,
        latest,
        updateAvailable: !!latest && (!current || cmpVer(latest, current) > 0),
        publishedAt: atom.publishedAt,
        channel: `Release feed · ${channelLabel(atom.channel)}`,
        error: `已读到最新版 v${latest}，但拿不到安装包的 sha256 校验值，暂不能一键更新（${apiErr}）。等几分钟再检查一次，或到 github.com/${REPO}/releases 手动下载。`
      }
    } catch {
      return { ...base, error: apiErr }
    }
  }
}

/** 跑生成时不许动 dll：先问一下 Tela 队列 */
async function assertIdle(baseUrl: string): Promise<void> {
  try {
    const url = `${baseUrl.replace(/\/+$/, '')}/api/queue`
    const body = await new Promise<string>((resolve, reject) => {
      const req = http.get(url, { timeout: 8000 }, (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      })
      req.on('timeout', () => req.destroy(new Error('timeout')))
      req.on('error', reject)
    })
    const q = JSON.parse(body) as { active?: unknown; pending_count?: number }
    if (q.active || (q.pending_count ?? 0) > 0) {
      throw new Error('Tela 还有生成任务在跑，等它跑完再更新引擎（此时替换 dll 会打断渲染）。')
    }
  } catch (e) {
    if (e instanceof Error && e.message.includes('还有生成任务')) throw e
    // 服务没起 / 查不到队列：不阻塞（引擎没跑就肯定没任务）
  }
}

/** 换目录前最后一道闸：bin 里的文件能改名，才说明没有进程握着它们 */
async function assertBinUnlocked(root: string, timeoutMs = 12_000): Promise<void> {
  const names = ['tela.exe', 'tela.dll', 'h3.dll']
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    let free = true
    for (const n of names) {
      const f = path.join(root, 'bin', n)
      if (!fs.existsSync(f)) continue
      try {
        fs.renameSync(f, `${f}.probe`)
        fs.renameSync(`${f}.probe`, f)
      } catch {
        free = false
        break
      }
    }
    if (free) return
    await sleep(1500)
  }
  throw new Error('bin 里的 tela.exe / dll 还被进程占用（旧服务没退干净），先关掉 Tela 再更新')
}

function swapDir(root: string, name: string, stage: string, suffix: string): { live: string; bak: string } | null {  const from = path.join(stage, name)
  if (!fs.existsSync(from)) return null
  const live = path.join(root, name)
  const bak = path.join(root, `${name}.old-${suffix}`)
  if (fs.existsSync(bak)) fs.rmSync(bak, { recursive: true, force: true })
  if (fs.existsSync(live)) fs.renameSync(live, bak)
  try {
    fs.renameSync(from, live)
  } catch (e) {
    // 换不动就把旧的放回去，别留半个环境
    if (fs.existsSync(bak) && !fs.existsSync(live)) fs.renameSync(bak, live)
    throw e
  }
  return { live, bak }
}

export async function updateEngine(
  root: string,
  baseUrl: string,
  onProgress: (p: EngineProgress) => void,
  opts: { beforeSwap?: () => Promise<void>; mirror?: string } = {}
): Promise<EngineUpdateResult> {
  if (engineUpdating) throw new Error('引擎更新正在进行中，请等当前流程结束')
  engineUpdating = true
  try {
    return await runUpdateEngine(root, baseUrl, onProgress, opts)
  } finally {
    engineUpdating = false
  }
}

async function runUpdateEngine(
  root: string,
  baseUrl: string,
  onProgress: (p: EngineProgress) => void,
  opts: { beforeSwap?: () => Promise<void>; mirror?: string }
): Promise<EngineUpdateResult> {
  onProgress({ phase: 'check', pct: 0, text: '查询 sfumato-ai/tela 最新版…' })
  const info = await checkEngine(root)
  if (!info.ok) throw new Error(`检查最新引擎失败：${info.error ?? '未知错误'}`)
  if (!info.updateAvailable) {
    return { ok: true, from: info.current, to: info.current, backups: [], alreadyLatest: true, message: `引擎已是最新 v${info.current || '?'}` }
  }
  if (!info.sha256) {
    throw new Error('Release 没有提供 sha256 digest，拒绝自动替换（请手动下载）')
  }
  await assertIdle(baseUrl)

  const workDir = path.join(root, 'updates', 'engine')
  fs.mkdirSync(workDir, { recursive: true })
  const zipPath = path.join(workDir, `${info.assetName || `tela-v${info.latest}.zip`}`)

  let needDownload = true
  if (fs.existsSync(zipPath)) {
    const size = fs.statSync(zipPath).size
    if (size < 1024 * 1024) {
      // 上次下载被中断留下的空包/残包
      fs.rmSync(zipPath, { force: true })
    } else {
      onProgress({ phase: 'verify', pct: 0, text: '发现已下载的同名包，核对校验值…' })
      needDownload = (await sha256File(zipPath)) !== info.sha256
      if (needDownload) fs.rmSync(zipPath, { force: true })
    }
  }
  if (needDownload) {
    onProgress({
      phase: 'download',
      pct: 0,
      text: `下载 ${info.assetName}（${Math.round(info.assetSize / 1048576)}MB），正在选最快通道…`
    })
    let last = 0
    await downloadWithResume(
      info.assetUrl,
      zipPath,
      root,
      (received, total) => {
        const now = Date.now()
        if (now - last < 500) return
        last = now
        const pct = total ? Math.round((received / total) * 100) : 0
        onProgress({
          phase: 'download',
          pct,
          text: `下载引擎 ${info.latest}：${(received / 1048576).toFixed(0)}/${(total / 1048576).toFixed(0)}MB`
        })
      },
      opts.mirror,
      info.assetSize,
      (label) => onProgress({ phase: 'download', pct: 0, text: `走加速通道 ${label}，开始下载 ${info.latest}…` })
    )
  }

  onProgress({ phase: 'verify', pct: 100, text: '校验 SHA-256…' })
  const got = await sha256File(zipPath)
  if (got !== info.sha256) {
    fs.rmSync(zipPath, { force: true })
    throw new Error(`SHA-256 不匹配（期望 ${info.sha256.slice(0, 12)}…，实际 ${got.slice(0, 12)}…），已删除下载包`)
  }

  onProgress({ phase: 'extract', pct: 0, text: '解压到暂存区（约 1GB，需要几分钟）…' })
  const stage = path.join(workDir, `v${info.latest}`)
  fs.rmSync(stage, { recursive: true, force: true })
  await unzipTo(zipPath, stage)

  onProgress({ phase: 'selfcheck', pct: 60, text: '用新 tela.exe 自检版本…' })
  const newVer = await readLocalEngineVersion(path.join(stage, 'bin'))
  if (newVer !== info.latest) {
    throw new Error(`暂存的 tela.exe 报 ${newVer || '未知版本'}，与目标 v${info.latest} 不符，已中止（线上文件未动）`)
  }

  onProgress({ phase: 'swap', pct: 80, text: '替换 bin / assets / presets（旧版改名备份）…' })
  // 到这一步才需要停服：下载/解压/自检期间服务照常可用，不必提前下线
  if (opts.beforeSwap) {
    onProgress({ phase: 'stop', pct: 80, text: '先停掉 Tela 服务，释放 bin 里的 tela.exe 与 dll…' })
    await opts.beforeSwap()
  }
  await assertBinUnlocked(root)
  const suffix = info.current || 'unknown'
  const backups: string[] = []
  const done: Array<{ live: string; bak: string }> = []
  try {
    for (const name of SWAP_DIRS) {
      const r = swapDir(root, name, stage, suffix)
      if (r) {
        done.push(r)
        backups.push(r.bak)
      }
    }
  } catch (e) {
    // 回滚已替换的目录
    for (const d of done.reverse()) {
      try {
        if (fs.existsSync(d.live)) fs.rmSync(d.live, { recursive: true, force: true })
        if (fs.existsSync(d.bak)) fs.renameSync(d.bak, d.live)
      } catch {
        /* 回滚尽力而为 */
      }
    }
    throw new Error(`替换失败已回滚：${e instanceof Error ? e.message : String(e)}`)
  }

  onProgress({ phase: 'done', pct: 100, text: `引擎已更新 ${info.current || '?'} → ${info.latest}` })
  // v0.5.19 的 tela.exe 带 UTF-8 ACP 清单，在中文 Windows 上任何模型加载都会崩（Win32 1113）；
  // 换完立刻抹掉，别等下次启动
  const patched = patchTelaCodePage(root)
  // 换完就没用了：626MB 的包 + 解压残壳，留着白占 1.2GB
  try {
    fs.rmSync(zipPath, { force: true })
    fs.rmSync(stage, { recursive: true, force: true })
  } catch {
    /* 清理失败不影响更新结果 */
  }
  return {
    ok: true,
    from: info.current,
    to: info.latest,
    backups,
    message: `引擎已更新到 v${info.latest}${patched ? '（已修补中文系统代码页兼容）' : ''}。重启 Tela 服务后新引擎生效（旧版保留在 bin.old-${suffix}）。`
  }
}