import { app, shell } from 'electron'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { latestCommitFromAtom, latestReleaseFromAtom, channelLabel, githubJson, mirrorUrl } from './net/github'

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

/**
 * 整包的镜像直链。只有本次检查是靠镜像读到 feed 时才填：
 * 镜像只转发文件、不转发网页，打开发布页在无代理环境里是白屏，直接给包地址更实在。
 */
let distZipCache = ''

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
    reason: ''
  }

  // 分发版（zip 解压出来的目录）没有 .git，拿不到本地 commit，
  // 所以这里改用 Release 版本号比对，而不是硬要求本地有 git 记录
  if (info.mode === 'installed') {
    try {
      const rel = await latestReleaseFromAtom(REPO)
      info.remoteVersion = rel.tag.replace(/^v/i, '').trim()
      info.releaseUrl = rel.url || info.releaseUrl
      // 走镜像读出来的，说明 github.com 网页本身打不开（镜像只转发文件、不转发网页），
      // 所以「下载新版」直接给整包的镜像直链，而不是让人去点一个打不开的发布页
      distZipCache = rel.channel === 'mirror' ? mirrorUrl(zipUrlOf(rel.tag)) : ''
      info.remoteChannel = `发布 feed · ${channelLabel(rel.channel)}`
      info.remoteDate = rel.publishedAt
      info.updateAvailable = Boolean(info.remoteVersion && cmpVersion(info.remoteVersion, info.version) > 0)
      // 版本号相同就是最新；读不到版本才报原因，避免"没 git 记录"这种误报
      info.reason = info.remoteVersion ? '' : '发布 feed 里没解析出版本号'
      releaseUrlCache = info.releaseUrl
      return info
    } catch (e) {
      info.reason = `读取发布列表失败：${(e as Error).message}`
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

/** 拉取最新代码 → 重新构建 → 自动重启。真正干活的是脱离本进程的 PowerShell 脚本 */
export function installAppUpdate(): { ok: boolean; message: string } {
  const root = projectRoot()
  if (!fs.existsSync(path.join(root, '.git'))) {
    // 分发版没有 git 工作区，不能就地重建：能给镜像直链就直接下载整包
    const target = distZipCache || releaseUrlCache || `https://github.com/${REPO}/releases/latest`
    try {
      void shell.openExternal(target)
    } catch {
      /* ignore */
    }
    return {
      ok: true,
      message: distZipCache
        ? '已在浏览器开始下载新版压缩包：解压覆盖当前安装目录即可（保留 userData 里的项目与素材）'
        : '已在浏览器打开最新发布页：下载 H3-Canvas-*-windows-x64.zip，解压覆盖当前安装目录即可（保留 userData 里的项目与素材）'
    }
  }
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
    return { ok: false, message: `启动更新脚本失败：${(e as Error).message}` }
  }

  // 给脚本 1.8s 等待窗口关闭，这里先退出，脚本占位后自动重启新版本
  setTimeout(() => app.quit(), 300)
  return { ok: true, message: '正在后台拉取更新，完成后自动重启' }
}