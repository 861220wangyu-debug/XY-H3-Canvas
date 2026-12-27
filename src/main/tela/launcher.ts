import fs from 'node:fs'
import path from 'node:path'
import { spawn, execFile, execSync, type ChildProcess } from 'node:child_process'
import { app } from 'electron'
import { runtimeIntegrity } from './integrity'
import { ensurePreviewBridge } from './previewBridge'
import { prepareTelaOutputLink } from '../outputDir'
import { ensureModelsLayout, resolveModelsDir } from '../modelDir'
import { DirectBackend } from './directBackend'

/**
 * 内置 Tela 服务启动器：打包后 tela 运行时随应用一起分发（<应用目录>\tela 或 resources\tela）。
 * 只拉起 Studio（FastAPI），模型目录由用户在设置里选；不选则统一使用应用目录下的 models。
 */
/** applyStudioUpdate 结果：verified=true 表示已经确认新版本在线 */export interface StudioApplyResult {
  ok: boolean
  from: string
  to: string
  verified: boolean
  message: string
}

export class TelaLauncher {
  private child: ChildProcess | null = null
  private direct: DirectBackend | null = null
  private starting: Promise<{ ok: boolean; message: string; root?: string; logPath?: string }> | null = null
  private globalCli?: () => { qkvChunk?: string; preloadCodecs?: string } | undefined

  private extraModelsDirs?: () => string[]

  constructor(
    private baseUrl: () => string,
    private modelsDir: () => string | undefined = () => undefined,
    private persistResolvedModelsDir?: (dir: string) => void,
    private outputDir?: () => string | undefined,
    globalCli?: () => { qkvChunk?: string; preloadCodecs?: string } | undefined,
    extraModelsDirs?: () => string[]
  ) {
    this.globalCli = globalCli
    this.extraModelsDirs = extraModelsDirs
  }

  /** 当前后端是不是本应用拉起的直连后端 */
  owns(): boolean {
    return !!this.direct?.isRunning() || !!(this.child && !this.child.killed)
  }

  private engineExe(root: string): string {
    return path.join(root, 'bin', process.platform === 'win32' ? 'tela.exe' : 'tela')
  }

  private portNum(): number {
    try {
      return Number(new URL(this.baseUrl()).port || 17860)
    } catch {
      return 17860
    }
  }

  private listeningPid(port: number): number {
    if (process.platform !== 'win32') return 0
    try {
      const out = execSync('netstat -ano -p tcp', { encoding: 'utf8' })
      const line = out.split(/\r?\n/).find((l) => new RegExp(`:${port}\\s+\\S+\\s+LISTENING`, 'i').test(l))
      return line ? Number(line.trim().split(/\s+/).pop()) : 0
    } catch {
      return 0
    }
  }

  /** 读取某个 PID 的可执行路径与命令行，用于判断占着 Tela 端口的到底是不是本运行时进程 */
  private processInfo(pid: number): { exe: string; cmd: string } {
    if (process.platform !== 'win32' || !pid) return { exe: '', cmd: '' }
    try {
      const script = `$p = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}'; if ($p) { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Write-Output ($p.ExecutablePath + [char]9 + $p.CommandLine) }`
      const enc = Buffer.from(script, 'utf16le').toString('base64')
      const out = execSync(`powershell.exe -NoProfile -NonInteractive -EncodedCommand ${enc}`, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 6000,
        windowsHide: true
      })
      const line = String(out).trim().split(/\r?\n/)[0] || ''
      const [exe, ...rest] = line.split('\t')
      return { exe: (exe || '').trim(), cmd: rest.join('\t').trim() }
    } catch {
      return { exe: '', cmd: '' }
    }
  }

  private killTree(pid: number): void {
    if (!pid) return
    try {
      execSync(`taskkill /PID ${pid} /T /F`, { stdio: 'ignore' })
    } catch {
      /* 进程可能已经退出 */
    }
  }

  async currentVersion(): Promise<string> {
    try {
      const res = await fetch(`${this.baseUrl().replace(/\/+$/, '')}/api/status`, { signal: AbortSignal.timeout(4000) })
      if (!res.ok) return ''
      const j = (await res.json()) as { version?: string }
      return j.version ?? ''
    } catch {
      return ''
    }
  }

  /**
   * 把这份 Tela 运行时相关的 python 进程全杀掉。
   * run_tela.py 是 supervisor + worker 双层，worker 再套一层 venv 的 python 转发进程，
   * 只按端口杀 listener 会漏掉 supervisor，它会用旧代码把 worker 再拉起来，
   * 于是「停服」变成「停一秒又活了」，bin 一直被锁、替换必失败。
   */
  private killTelaProcesses(root: string): void {
    if (process.platform !== 'win32') return
    try {
      const script = [
        `$root = '${root.replace(/'/g, "''")}'`,
        `Get-CimInstance Win32_Process -Filter "Name='python.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine -match 'run_tela\\.py' -and $_.ExecutablePath -and $_.ExecutablePath.StartsWith($root, [System.StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { & taskkill /PID $_.ProcessId /T /F 2>$null }`
      ].join('; ')
      const enc = Buffer.from(script, 'utf16le').toString('base64')
      execSync(`powershell.exe -NoProfile -NonInteractive -EncodedCommand ${enc}`, {
        stdio: 'ignore',
        timeout: 15_000
      })
    } catch {
      /* 杀不干净还有端口那一路兜底 */
    }
  }

  /** 等到 bin 里的 exe/dll 能改名，就说明没有进程还握着它们了 */
  private async waitBinUnlocked(root: string, timeoutMs = 15_000): Promise<boolean> {
    const names = ['tela.exe', 'tela.dll', 'h3.dll']
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      let free = true
      for (const n of names) {
        const f = path.join(root, 'bin', n)
        if (!fs.existsSync(f)) continue
        const probe = `${f}.unlock-probe`
        try {
          fs.renameSync(f, probe)
          fs.renameSync(probe, f)
        } catch {
          free = false
          break
        }
      }
      if (free) return true
      this.killTelaProcesses(root)
      await new Promise((r) => setTimeout(r, 1500))
    }
    return false
  }

  /** 停服（连 supervisor + worker 一起），更新文件前必须先做，否则 Windows 会锁住 bin\\*.exe */
  async stopForMaintenance(): Promise<void> {
    const root = this.resolveRoot()
    if (this.direct) {
      try {
        await this.direct.stop()
      } catch {
        /* 已停 */
      }
      this.direct = null
    }
    if (this.child) {
      this.killTree(this.child.pid ?? 0)
      try {
        this.child.kill()
      } catch {
        /* 已经退出 */
      }
      this.child = null
    }
    // 清掉旧版可能残留的 Studio python 进程（已切割依赖，不再依赖 python）
    if (root) {
      this.killTelaProcesses(root)
      await this.waitBinUnlocked(root)
    }
  }

  private async waitVersion(before: string, timeoutMs: number): Promise<string> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1200))
      const v = await this.currentVersion()
      if (v && v !== before) return v
    }
    return ''
  }

  /**
   * 应用 Studio 更新包并重启。
   * 分两条路：
   *   - 服务是本应用拉起的 → 交给 run_tela.py 的 supervisor（worker 以 42 退出，supervisor 应用后重拉）；
   *   - 服务是外部/上次遗留的孤儿（supervisor 已死，只有 worker 还带着 TELA_SUPERVISED=1）→
   *     这种 worker 收到重启只会自己退出、没人应用更新，最后服务彻底消失。这里直接由应用接管：
   *     停服 → 跑 studio\\updater.py --apply → 重新拉起。
   */
  async applyStudioUpdate(): Promise<StudioApplyResult> {
    const before = await this.currentVersion()
    return {
      ok: false,
      from: before,
      to: before,
      verified: false,
      message: '画布已切换为直连 Tela 后端，不再依赖/更新 Tela-H3-Studio；引擎更新请在设置页使用「Tela 引擎更新」'
    }
  }

  /** 把最终模型目录写进内置 Tela 的 studio_config.json（服务没起也能生效），返回实际目录 */
  private applyModelsDir(root: string): string {
    const cfgPath = path.join(root, 'studio_config.json')
    let cfg: Record<string, unknown> = {}
    try {
      if (fs.existsSync(cfgPath)) cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as Record<string, unknown>
    } catch {
      cfg = {}
    }

    // 画布显式选择优先；未选择时统一落到应用目录下的 models，不再继承 Tela 旧配置或安装目录外的模型库。
    const dir = ensureModelsLayout(resolveModelsDir(this.modelsDir()))

    const extras = (() => {
      try {
        return (this.extraModelsDirs?.() ?? []).map((x) => String(x || '').trim()).filter(Boolean)
      } catch {
        return []
      }
    })()
    try {
      cfg['models_dir'] = dir
      cfg['extra_models_dirs'] = extras
      fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8')
    } catch {
      /* 配置写不进去就让用户到工作台里改 */
    }
    return dir
  }

  /**
   * 找一个可用的 Tela 运行目录。
   * 顺序：环境变量 → 应用目录旁 → resources → 用户 AppData → 开发机常见位置。
   * 开发机的 E:\tela 只作最后兜底，装在别人机器上前面几项会先命中，不会误用本机路径。
   */
  resolveRoot(): string | null {
    for (const c of this.rootCandidates()) {
      if (fs.existsSync(path.join(c, 'bin', 'tela.exe'))) return c
      if (fs.existsSync(path.join(c, 'run_tela.py'))) return c
    }
    return null
  }

  /** Tela 运行目录候选（顺序即优先级），配置在 resolveRoot / resolveForkRoot 之间共用 */
  private rootCandidates(): string[] {
    const userData = (): string => {
      try {
        return app.getPath('userData')
      } catch {
        return ''
      }
    }
    return [
      process.env['TWY_TELA_ROOT'] ?? '',
      app.isPackaged ? path.join(path.dirname(app.getPath('exe')), 'tela') : '',
      app.isPackaged ? path.join(process.resourcesPath, 'tela') : '',
      userData() ? path.join(userData(), 'tela') : '',
      path.join(app.getAppPath(), 'tela'),
      'E:\\tela'
    ].filter(Boolean)
  }

  /**
   * fork 引擎（MOSS-Image / Qwen-Image 2.1 / Krea 2）所在目录。
   * 与 Studio 根不是同一个安装：随包的官方 tela 里没有 fork\，fork 引擎通常单独装在别处，
   * 所以按同一份候选顺序找“真的带 fork\bin\tela.exe 的那一个”，一个都没有才退回 Studio 根（好让报错指向真实检查过的目录）。
   */
  resolveForkRoot(): string | null {
    for (const c of this.rootCandidates()) {
      if (fs.existsSync(path.join(c, 'fork', 'bin', 'tela.exe'))) return c
      if (fs.existsSync(path.join(c, 'fork', 'tela.exe'))) return c
    }
    return this.resolveRoot()
  }

  /**
   * 内置运行时修复：venv 的 base 解释器路径写死在 pyvenv.cfg 里，随安装包搬到别人机器就失效。
   * 若 tela\runtime\python 存在且原 base 不在，则把 home/executable 改写成随包解释器。
   */
  private repairBundledVenv(root: string): void {
    const cfgPath = path.join(root, '.venv', 'pyvenv.cfg')
    const bundledHome = path.join(root, 'runtime', 'python')
    const bundledExe = path.join(bundledHome, 'python.exe')
    if (!fs.existsSync(cfgPath) || !fs.existsSync(bundledExe)) return
    try {
      const raw = fs.readFileSync(cfgPath, 'utf8')
      const cur = /^executable\s*=\s*(.+)$/m.exec(raw)?.[1]?.trim() ?? ''
      if (cur && fs.existsSync(cur)) return
      const version = /^version\s*=\s*(.+)$/m.exec(raw)?.[1]?.trim() ?? ''
      const lines = [
        `home = ${bundledHome}`,
        'include-system-site-packages = false',
        version ? `version = ${version}` : '',
        `executable = ${bundledExe}`
      ].filter(Boolean)
      fs.writeFileSync(cfgPath, lines.join('\n') + '\n', 'utf8')
    } catch {
      /* 修复失败则继续尝试其它解释器候选 */
    }
  }

  /**
   * 解释器候选：内置 venv 只有在其 home 解释器还在本机时才可用（venv 不随目录搬家）。
   * 之后依次尝试 TWY_PYTHON / python / py -3。
   */
  private pythonCandidates(root: string): Array<{ cmd: string; args: string[] }> {
    this.repairBundledVenv(root)
    const out: Array<{ cmd: string; args: string[] }> = []
    // 随包解释器优先：绿色包把 python 放在 tela\runtime\python，site-packages 直接装在该解释器下，不依赖 .venv
    const bundled = path.join(root, 'runtime', 'python', 'python.exe')
    if (fs.existsSync(bundled)) out.push({ cmd: bundled, args: [] })
    const venv = path.join(root, '.venv', 'Scripts', 'python.exe')
    if (fs.existsSync(venv)) {
      try {
        const cfg = fs.readFileSync(path.join(root, '.venv', 'pyvenv.cfg'), 'utf8')
        const exe = /^executable\s*=\s*(.+)$/m.exec(cfg)?.[1]?.trim()
        if (!exe || fs.existsSync(exe)) out.push({ cmd: venv, args: [] })
      } catch {
        /* 读不到 pyvenv.cfg 就不冒险用 venv */
      }
    }
    const envPy = process.env['TWY_PYTHON']
    if (envPy) out.push({ cmd: envPy, args: [] })
    out.push({ cmd: 'python', args: [] }, { cmd: 'py', args: ['-3'] })
    return out
  }

  private spawnTela(entry: { cmd: string; args: string[] }, root: string, env: NodeJS.ProcessEnv): Promise<ChildProcess | null> {
    return new Promise((resolve) => {
      let child: ChildProcess
      try {
        child = spawn(entry.cmd, [...entry.args, 'run_tela.py'], { cwd: root, env, windowsHide: true })
      } catch {
        resolve(null)
        return
      }
      const onError = (): void => {
        child.removeListener('spawn', onSpawn)
        resolve(null)
      }
      const onSpawn = (): void => {
        child.removeListener('error', onError)
        resolve(child)
      }
      child.once('spawn', onSpawn)
      child.once('error', onError)
    })
  }

  statusText(): { root: string | null; running: boolean } {
    return { root: this.resolveRoot(), running: !!this.direct?.isRunning() || (this.child !== null && !this.child.killed) }
  }

  /** 画布自己的后端日志（userData\logs），不写进 tela 目录 */
  private backendLogPath(): string {
    try {
      const dir = path.join(app.getPath('userData'), 'logs')
      fs.mkdirSync(dir, { recursive: true })
      return path.join(dir, 'tela-backend.log')
    } catch {
      return ''
    }
  }

  /**
   * 用候选解释器真实 import 一次 Studio：缺依赖、半升级造成的 ImportError 都在这里暴露，
   * 不会被“进程 spawn 成功”骗过去。只执行 Python，不写任何 Studio 文件。
   */
  private probePython(
    entry: { cmd: string; args: string[] },
    root: string,
    env: NodeJS.ProcessEnv
  ): Promise<{ ok: boolean; detail: string }> {
    const code = "import sys; sys.path.insert(0, sys.argv[1]); import studio.app; print('h3-canvas-probe-ok')"
    return new Promise((resolve) => {
      execFile(
        entry.cmd,
        [...entry.args, '-B', '-c', code, root],
        { cwd: root, env, windowsHide: true, timeout: 40_000, maxBuffer: 4 * 1024 * 1024 },
        (err, stdout, stderr) => {
          if (!err && String(stdout).includes('h3-canvas-probe-ok')) {
            resolve({ ok: true, detail: '' })
            return
          }
          const text = `${stderr || ''}\n${stdout || ''}\n${err ? err.message : ''}`
          const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
          const errLine = [...lines].reverse().find((l) => /Error|Exception|Traceback|No module/i.test(l))
          resolve({ ok: false, detail: errLine || lines[lines.length - 1] || '未知错误' })
        }
      )
    })
  }

  async start(): Promise<{ ok: boolean; message: string; root?: string; logPath?: string }> {
    if (this.starting) return this.starting
    this.starting = this.startDirect().finally(() => {
      this.starting = null
    })
    return this.starting
  }

  /** 直连 Tela 后端：不再启动 Python Studio，直接在 Electron 主进程起本地 HTTP 门面并 spawn tela.exe render */
  private async startDirect(): Promise<{ ok: boolean; message: string; root?: string; logPath?: string }> {
    const root = this.resolveRoot()
    if (!root) return { ok: false, message: '找不到 Tela 运行时（缺少 bin\\tela.exe，请确认 tela 目录完整）' }
    const exe = this.engineExe(root)
    if (!fs.existsSync(exe)) return { ok: false, root, message: `找不到 Tela 引擎：${exe}` }
    if (this.direct?.isRunning()) return { ok: true, message: 'Tela 直连后端已在线，直接复用', root }
    const port = this.portNum()

    // 已在线的直连后端（其它窗口/热重启）：直接复用
    try {
      const alive = await fetch(`${this.baseUrl().replace(/\/+$/, '')}/health`, { signal: AbortSignal.timeout(3000) })
      if (alive.ok) {
        const j = (await alive.json()) as { direct?: boolean }
        if (j.direct) {
          this.applyModelsDir(root)
          return { ok: true, message: 'Tela 直连后端已在线，直接复用', root }
        }
      }
    } catch {
      /* 未在线，继续启动 */
    }

    // 端口被旧版 Tela Studio / 遗留 python 占用：仅清理本运行时的 python 进程；其它程序直接报占用
    const occupiedPid = this.listeningPid(port)
    if (occupiedPid && occupiedPid !== process.pid) {
      const info = this.processInfo(occupiedPid)
      const cmdLower = info.cmd.toLowerCase()
      const exeLower = info.exe.toLowerCase()
      const rootLower = root.toLowerCase().replace(/[\\/]+$/, '')
      const isLegacyTela = cmdLower.includes('run_tela.py') || (!!exeLower && exeLower.startsWith(rootLower) && exeLower.endsWith('python.exe'))
      if (!isLegacyTela) {
        return {
          ok: false,
          root,
          message: `Tela 端口 ${port} 被其他程序占用（PID ${occupiedPid}${info.exe ? `：${info.exe}` : ''}），请先关闭占用程序或到设置里修改 Tela 端口`
        }
      }
      this.killTree(occupiedPid)
      const deadline = Date.now() + 8000
      while (Date.now() < deadline && this.listeningPid(port)) await new Promise((r) => setTimeout(r, 400))
    }

    this.applyModelsDir(root)
    const backend = new DirectBackend({
      port,
      root: () => this.resolveRoot(),
      engineExe: () => {
        const r = this.resolveRoot()
        return r ? this.engineExe(r) : null
      },
      modelsDir: () => ensureModelsLayout(resolveModelsDir(this.modelsDir())),
      extraModelsDirs: () => (this.extraModelsDirs?.() ?? []).map((x) => String(x || '').trim()).filter(Boolean),
      mirrorBaseDir: () => path.join(app.getPath('userData'), 'model-map'),
      globalCli: () => this.globalCli?.()
    })
    try {
      await backend.start()
      this.direct = backend
      this.child = null
    } catch (e) {
      return { ok: false, root, message: `Tela 直连后端启动失败：${e instanceof Error ? e.message : String(e)}` }
    }
    return { ok: true, root, message: `Tela 直连后端已启动（端口 ${port}，直调 tela.exe）` }
  }

  dispose(): void {
    const d = this.direct
    this.direct = null
    if (d) void d.stop().catch(() => undefined)
    if (this.child && !this.child.killed) {
      const pid = this.child.pid ?? 0
      if (pid) this.killTree(pid)
      try {
        this.child.kill()
      } catch {
        /* 已退出 */
      }
    }
    this.child = null
  }
}
