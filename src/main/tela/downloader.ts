import fs from 'node:fs'
import path from 'node:path'
import { spawn, execFileSync, type ChildProcess } from 'node:child_process'
import type { TelaFastDownloadState, TelaModelEntry } from '@shared/tela'

/**
 * 模型「极速下载」：绕开 Tela 的单连接 hf_hub_download，直接用 aria2c 多线程分段。
 *
 * 为什么不改 Tela：它的下载跑在引擎任务队列里（system_busy），而且 hf_hub_download
 * 是单连接，实测 0.85 MB/s，8 连接能到 5.66 MB/s 以上。深改引擎会被版本更新覆盖，
 * 所以在这里做一条并行通道，落盘位置严格对齐 Tela 的扫描规则：
 *   <models_dir>/<category>/<filename>
 * 下完再搬进去，避免 Tela 扫到半截文件报"残缺"。
 */

const TMP_DIR_NAME = '_canvas_dl_tmp'

let aria2Path: string | null = null
let proc: ChildProcess | null = null
let cancelFlag = false
let sample = { ts: 0, bytes: 0, speed: 0 }
let state: TelaFastDownloadState = {
  active: false,
  aria2: false,
  status: 'idle',
  index: 0,
  total: 0,
  itemName: '',
  bytesDone: 0,
  bytesTotal: 0,
  percent: 0,
  speedBps: 0,
  etaSec: -1,
  doneItems: [],
  message: ''
}

export function resolveAria2(appRoot: string): string | null {
  const roots = [appRoot, process.cwd(), process.resourcesPath || '']
  const cands = roots.filter(Boolean).map((r) => path.join(r, 'tools', 'aria2', 'aria2c.exe'))
  for (const c of cands) {
    try {
      if (fs.existsSync(c)) return c
    } catch {
      // ignore
    }
  }
  return null
}

export function getFastState(appRoot?: string): TelaFastDownloadState {
  if (!aria2Path && appRoot) aria2Path = resolveAria2(appRoot)
  return { ...state, aria2: !!aria2Path }
}

export function cancelFastDownload(): void {
  cancelFlag = true
  if (proc && proc.pid) {
    try {
      spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true })
    } catch {
      proc.kill()
    }
  }
  state = { ...state, active: false, status: 'idle', message: '已取消' }
}

const hfUrl = (repo: string, file: string): string =>
  `https://hf-mirror.com/${repo}/resolve/main/${file}`

const officialUrl = (repo: string, file: string): string =>
  `https://huggingface.co/${repo}/resolve/main/${file}`

/**
 * 读 Windows 系统代理。
 * 实测：hf-mirror 多连接会被 429 限流（单连接 2 MB/s）；官方源 + 代理 + 16 线程能到 40 MB/s。
 * 所以优先走官方源 + 代理，代理不可用再回落镜像单连接。
 */
export function detectSystemProxy(): string | null {
  const envProxy = process.env.HTTPS_PROXY || process.env.HTTP_PROXY || process.env.ALL_PROXY
  if (envProxy) return envProxy
  try {
    const out = execFileSync(
      'reg',
      ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
      { encoding: 'utf8', windowsHide: true }
    )
    if (!/ProxyEnable\s+REG_DWORD\s+0x1/i.test(out)) return null
    const m = /ProxyServer\s+REG_SZ\s+(.+)/i.exec(out)
    if (!m) return null
    const raw = m[1].trim()
    const httpsPart = /https=([^;]+)/i.exec(raw)
    const val = (httpsPart ? httpsPart[1] : raw).trim()
    if (!val) return null
    return val.includes('://') ? val : `http://${val}`
  } catch {
    return null
  }
}

function sizeOk(file: string): number {
  try {
    return fs.statSync(file).size
  } catch {
    return 0
  }
}

/** 跑一次 aria2c 下单个文件，返回退出码；期间定时采样字节数算速度 */
function runAria2(opts: {
  url: string
  dir: string
  out: string
  targetBytes: number
  conns: number
  proxy?: string | null
}): Promise<number> {
  const { url, dir, out, targetBytes, conns, proxy } = opts
  return new Promise<number>((resolve) => {
    const args = [
      `-x${conns}`,
      `-s${conns}`,
      '-k',
      '4M',
      '--continue=true',
      '--file-allocation=none',
      '--auto-file-renaming=false',
      '--allow-overwrite=true',
      '--summary-interval=0',
      '--console-log-level=warn',
      '--connect-timeout=20',
      '--timeout=60',
      '--max-tries=4',
      '--retry-wait=3',
      '--min-split-size=4M',
      `--dir=${dir}`,
      `--out=${out}`,
      url
    ]
    if (proxy) args.splice(args.length - 1, 0, `--all-proxy=${proxy}`)
    const p = spawn(aria2Path as string, args, { windowsHide: true, stdio: 'ignore' })
    proc = p
    const target = path.join(dir, out)

    const tick = setInterval(() => {
      const b = sizeOk(target)
      const now = Date.now()
      if (sample.ts && b > sample.bytes) {
        const dt = (now - sample.ts) / 1000
        if (dt > 0.2) sample.speed = (b - sample.bytes) / dt
      }
      sample.ts = now
      sample.bytes = b
      const pct = targetBytes > 0 ? Math.min(100, (b / targetBytes) * 100) : 0
      const eta = sample.speed > 100_000 ? (targetBytes - b) / sample.speed : -1
      state = { ...state, bytesDone: b, bytesTotal: targetBytes, percent: pct, speedBps: sample.speed, etaSec: eta }
    }, 250)

    p.on('exit', (code) => {
      clearInterval(tick)
      proc = null
      resolve(code ?? 1)
    })
    p.on('error', () => {
      clearInterval(tick)
      proc = null
      resolve(1)
    })
  })
}

export async function runFastDownload(
  items: TelaModelEntry[],
  modelsDir: string,
  aria: string
): Promise<void> {
  aria2Path = aria
  cancelFlag = false
  sample = { ts: 0, bytes: 0, speed: 0 }
  const tmpDir = path.join(modelsDir, TMP_DIR_NAME)
  fs.mkdirSync(tmpDir, { recursive: true })
  const proxy = detectSystemProxy()

  state = {
    active: true,
    aria2: true,
    status: 'running',
    index: 0,
    total: items.length,
    itemName: '',
    bytesDone: 0,
    bytesTotal: 0,
    percent: 0,
    speedBps: 0,
    etaSec: -1,
    doneItems: [],
    message: '准备下载'
  }

  for (let i = 0; i < items.length; i++) {
    if (cancelFlag) break
    const it = items[i]
    const targetBytes = Math.round((it.size_gb || 0) * 1024 ** 3)
    const dstDir = path.join(modelsDir, it.category)
    const dst = path.join(dstDir, it.filename)

    state = {
      ...state,
      index: i + 1,
      itemName: it.name,
      bytesDone: 0,
      bytesTotal: targetBytes,
      percent: 0,
      message: `正在下载 ${i + 1}/${items.length}`
    }
    sample = { ts: Date.now(), bytes: 0, speed: 0 }

    // 已经下好的直接跳过。catalog 的 size_gb 是粗估值（0.5 GB 可能是 478 MB），
    // 不能按 ±2% 卡，否则下好的会被判成"没下好"再重下一遍。
    const existing = sizeOk(dst)
    if (existing > 0 && (targetBytes === 0 || existing >= targetBytes * 0.9)) {
      state = { ...state, doneItems: [...state.doneItems, it.filename], percent: 100, message: '已存在，跳过' }
      continue
    }

    if (!it.hf_repo || !it.hf_path) {
      state = { ...state, message: `跳过：${it.name} 没有可用下载源` }
      continue
    }

    const code = await runAria2({
      url: officialUrl(it.hf_repo, it.hf_path),
      dir: tmpDir,
      out: it.filename,
      targetBytes,
      conns: 16,
      proxy
    })
    if (cancelFlag) break

    let got = sizeOk(path.join(tmpDir, it.filename))
    // aria2 退出码 0 = 所有分片都下完了，这才是权威；
    // size_gb 只是粗估，只能做"别明显不全"的下限校验。
    let complete = code === 0 && (targetBytes === 0 || got >= targetBytes * 0.9)

    // 官方源不通时回落镜像（镜像只扛得住单连接，多连会 429）
    if (!complete && !cancelFlag) {
      state = { ...state, message: `官方源失败，回落 HF-Mirror 单连接（${it.name}）` }
      try {
        fs.rmSync(path.join(tmpDir, it.filename), { force: true })
        fs.rmSync(path.join(tmpDir, `${it.filename}.aria2`), { force: true })
      } catch {
        // ignore
      }
      sample = { ts: Date.now(), bytes: 0, speed: 0 }
      const code2 = await runAria2({
        url: hfUrl(it.hf_repo, it.hf_path),
        dir: tmpDir,
        out: it.filename,
        targetBytes,
        conns: 1,
        proxy: null
      })
      got = sizeOk(path.join(tmpDir, it.filename))
      complete = code2 === 0 && (targetBytes === 0 || got >= targetBytes * 0.9)
    }

    if (!complete) {
      state = {
        ...state,
        status: 'failed',
        active: false,
        message: `下载失败：${it.name}（已下 ${(got / 1024 ** 3).toFixed(2)} GB / ${(targetBytes / 1024 ** 3).toFixed(2)} GB，可直接重试，aria2 会续传）`
      }
      return
    }

    fs.mkdirSync(dstDir, { recursive: true })
    try {
      if (fs.existsSync(dst)) fs.unlinkSync(dst)
      fs.renameSync(path.join(tmpDir, it.filename), dst)
    } catch (e) {
      state = {
        ...state,
        status: 'failed',
        active: false,
        message: `搬运失败：${it.name} · ${e instanceof Error ? e.message : String(e)}`
      }
      return
    }
    state = { ...state, doneItems: [...state.doneItems, it.filename], percent: 100 }
  }

  try {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  } catch {
    // ignore
  }

  state = {
    ...state,
    active: false,
    status: cancelFlag ? 'idle' : 'done',
    percent: cancelFlag ? state.percent : 100,
    message: cancelFlag ? '已取消' : `全部完成：${state.doneItems.length} 项`
  }
}