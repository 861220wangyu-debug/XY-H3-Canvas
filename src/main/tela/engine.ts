import fs from 'node:fs'
import path from 'node:path'
import https from 'node:https'
import http from 'node:http'
import crypto from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { proxyAgentFor } from '../net/proxy'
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
const PREFERRED_ASSET = 'tela-windows-x86_64-cu128.zip'
const FALLBACK_ASSET = 'tela-windows-x86_64.zip'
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

function httpGetJson(url: string, timeoutMs = 20_000): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    void (async () => {
      const agent = await proxyAgentFor(url)
      const req = https.get(
        url,
        { agent: agent ?? undefined, headers: { 'User-Agent': 'TWY-Canvas', Accept: 'application/vnd.github+json' }, timeout: timeoutMs },
        (res) => {
          const chunks: Buffer[] = []
          res.on('data', (c: Buffer) => chunks.push(c))
          res.on('end', () => {
            const body = Buffer.concat(chunks).toString('utf8')
            if (!res.statusCode || res.statusCode >= 400) {
              reject(new Error(`GitHub API HTTP ${res.statusCode}：${body.slice(0, 200)}`))
              return
            }
            try {
              resolve(JSON.parse(body) as Record<string, unknown>)
            } catch {
              reject(new Error('GitHub API 返回的不是 JSON'))
            }
          })
          res.on('error', reject)
        }
      )
      req.on('timeout', () => req.destroy(new Error('连接 GitHub 超时（可能需要代理）')))
      req.on('error', reject)
    })()
  })
}

function downloadFile(url: string, dest: string, onProgress: (received: number, total: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    let hops = 0
    const go = async (u: string): Promise<void> => {
      const agent = await proxyAgentFor(u)
      const req = https.get(
        u,
        { agent: agent ?? undefined, headers: { 'User-Agent': 'TWY-Canvas' }, timeout: 60_000 },
        (res) => {
          const code = res.statusCode ?? 0
          if (code >= 300 && code < 400 && res.headers.location) {
            res.resume()
            if (++hops > 6) return reject(new Error('下载重定向过多'))
            go(new URL(res.headers.location, u).toString()).then(resolve, reject)
            return
          }
          if (code !== 200) {
            res.resume()
            return reject(new Error(`下载失败 HTTP ${code}`))
          }
          const total = Number(res.headers['content-length'] ?? 0)
          let received = 0
          const out = fs.createWriteStream(dest)
          res.on('data', (c: Buffer) => {
            received += c.length
            onProgress(received, total)
          })
          res.pipe(out)
          out.on('finish', () => out.close(() => resolve()))
          out.on('error', reject)
          res.on('error', reject)
        }
      )
      req.on('timeout', () => req.destroy(new Error('下载超时（60s 无数据）')))
      req.on('error', reject)
    }
    void go(url).catch(reject)
  })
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
    const rel = await httpGetJson(`https://api.github.com/repos/${REPO}/releases/latest`)
    const latest = String(rel['tag_name'] ?? '').replace(/^v/i, '')
    const assets = (rel['assets'] as Array<Record<string, unknown>> | undefined) ?? []
    const asset =
      assets.find((a) => a['name'] === PREFERRED_ASSET) ?? assets.find((a) => a['name'] === FALLBACK_ASSET) ?? null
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
      notes: String(rel['body'] ?? '').slice(0, 1200)
    }
  } catch (e) {
    return { ...base, error: e instanceof Error ? e.message : String(e) }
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

function swapDir(root: string, name: string, stage: string, suffix: string): { live: string; bak: string } | null {
  const from = path.join(stage, name)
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
  onProgress: (p: EngineProgress) => void
): Promise<EngineUpdateResult> {
  if (engineUpdating) throw new Error('引擎更新正在进行中，请等当前流程结束')
  engineUpdating = true
  try {
    return await runUpdateEngine(root, baseUrl, onProgress)
  } finally {
    engineUpdating = false
  }
}

async function runUpdateEngine(
  root: string,
  baseUrl: string,
  onProgress: (p: EngineProgress) => void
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
    onProgress({ phase: 'download', pct: 0, text: `下载 ${info.assetName}（${Math.round(info.assetSize / 1048576)}MB）…` })
    let last = 0
    await downloadFile(info.assetUrl, zipPath, (received, total) => {
      const now = Date.now()
      if (now - last < 500) return
      last = now
      const pct = total ? Math.round((received / total) * 100) : 0
      onProgress({
        phase: 'download',
        pct,
        text: `下载引擎 ${info.latest}：${(received / 1048576).toFixed(0)}/${(total / 1048576).toFixed(0)}MB`
      })
    })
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