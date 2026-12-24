import fs from 'node:fs'
import path from 'node:path'
import { spawn, execFile, execSync, type ChildProcess } from 'node:child_process'
import { app } from 'electron'
import { runtimeIntegrity } from './integrity'
import { ensurePreviewBridge } from './previewBridge'
import { prepareTelaOutputLink } from '../outputDir'

/**
 * 内置 Tela 服务启动器：打包后 tela 运行时随应用一起分发（<应用目录>\tela 或 resources\tela）。
 * 只拉起 Studio（FastAPI），模型目录由用户在设置里选；不选则沿用 tela/studio_config.json 的 models_dir。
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

  constructor(
    private baseUrl: () => string,
    private modelsDir: () => string | undefined = () => undefined,
    private persistResolvedModelsDir?: (dir: string) => void,
    private outputDir?: () => string | undefined
  ) {}

  /** 当前这个 Tela 服务是不是本应用拉起的（有 supervisor 归我们管） */
  owns(): boolean {
    return !!(this.child && !this.child.killed)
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
    const port = this.portNum()
    if (this.child) {
      this.killTree(this.child.pid ?? 0)
      try {
        this.child.kill()
      } catch {
        /* 已经退出 */
      }
      this.child = null
    }
    // supervisor 可能是别的进程拉起的（上次退出留下的孤儿），按端口把所有 worker 清掉
    for (let i = 0; i < 6; i += 1) {
      const pid = this.listeningPid(port)
      if (!pid) break
      this.killTree(pid)
      await new Promise((r) => setTimeout(r, 800))
    }
    // 端口清了不代表没进程：把这份运行时下的 run_tela.py 全收掉，别留 supervisor 复活
    if (root) {
      this.killTelaProcesses(root)
      await this.waitBinUnlocked(root)
    }
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline) {
      if (!(await this.currentVersion())) return
      await new Promise((r) => setTimeout(r, 500))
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
    const root = this.resolveRoot()
    const before = await this.currentVersion()
    if (!root) return { ok: false, from: before, to: before, verified: false, message: '找不到内置 Tela 运行时（tela\\run_tela.py）' }

    if (this.owns()) {
      try {
        await fetch(`${this.baseUrl().replace(/\/+$/, '')}/api/update/restart`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
          signal: AbortSignal.timeout(15_000)
        })
      } catch {
        /* 服务在读响应前退出是正常现象 */
      }
      const after = await this.waitVersion(before, 240_000)
      if (after) {
        return {
          ok: true,
          from: before,
          to: after,
          verified: true,
          message: `已更新到 v${after}，Tela 已自动重启`
        }
      }
      // 自家 supervisor 也没把新版拉起来（比如 pip 卡住/新版启动就崩），继续走下面的接管流程
    }

    await this.stopForMaintenance()
    const py = this.pythonCandidates(root)[0]
    if (!py) throw new Error('找不到可用的 Python，无法应用更新')
    await new Promise<void>((resolve, reject) => {
      execFile(py.cmd, [...py.args, 'studio/updater.py', '--apply', '--root', root], { cwd: root, timeout: 480_000, windowsHide: true }, (err, stdout, stderr) => {
        if (err) reject(new Error(`应用更新失败：${String(stderr || stdout || err.message).trim().slice(-300)}`))
        else resolve()
      })
    })
    const started = await this.start()
    if (!started.ok) return { ok: false, from: before, to: before, verified: false, message: `更新已应用，但服务没起来：${started.message}` }
    const after = await this.currentVersion()
    return {
      ok: true,
      from: before,
      to: after,
      verified: !!after && after !== before,
      message: after && after !== before ? `已更新到 v${after}` : `更新已应用（当前版本 v${after || '未知'}），服务已重启`
    }
  }

  private looksLikeModelLibrary(dir: string): boolean {
    try {
      return (
        fs.existsSync(dir) &&
        fs.statSync(dir).isDirectory() &&
        ['diffusion_models', 'text_encoders', 'vae', 'loras', 'checkpoints'].some((name) =>
          fs.existsSync(path.join(dir, name))
        )
      )
    } catch {
      return false
    }
  }

  /**
   * 手动解压新版到新目录时，默认模型库会随安装目录变化。
   * 只在常见的同级解压目录里找最近使用过的 tela/models，不做整盘扫描。
   */
  private discoverSiblingModelDir(root: string): string {
    if (!app.isPackaged) return ''
    const currentModels = path.resolve(root, 'models').toLowerCase()
    const versionParent = path.dirname(path.dirname(path.resolve(root)))
    const seen = new Set<string>()
    let best = ''
    let bestMtime = 0

    const considerInstallDir = (installDir: string): void => {
      const modelDir = path.join(installDir, 'tela', 'models')
      const key = path.resolve(modelDir).toLowerCase()
      if (!key || key === currentModels || seen.has(key) || !this.looksLikeModelLibrary(modelDir)) return
      seen.add(key)
      let mtime = 0
      try {
        mtime = fs.statSync(modelDir).mtimeMs
      } catch {
        /* ignore */
      }
      if (!best || mtime >= bestMtime) {
        best = modelDir
        bestMtime = mtime
      }
    }

    try {
      for (const entry of fs.readdirSync(versionParent, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const child = path.join(versionParent, entry.name)
        considerInstallDir(child)
        try {
          for (const nested of fs.readdirSync(child, { withFileTypes: true })) {
            if (nested.isDirectory()) considerInstallDir(path.join(child, nested.name))
          }
        } catch {
          /* 无权限读取的解压目录直接跳过 */
        }
      }
    } catch {
      /* 父目录不可读时使用当前安装目录默认值 */
    }
    return best
  }

  /** 把最终模型目录写进内置 Tela 的 studio_config.json（服务没起也能生效） */
  private applyModelsDir(root: string): void {
    const cfgPath = path.join(root, 'studio_config.json')
    let cfg: Record<string, unknown> = {}
    try {
      if (fs.existsSync(cfgPath)) cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as Record<string, unknown>
    } catch {
      cfg = {}
    }

    const canvasDir = (this.modelsDir() ?? '').trim()
    const telaDir = typeof cfg['models_dir'] === 'string' ? cfg['models_dir'].trim() : ''
    // 画布显式选择优先；否则保留用户在 Tela 原生界面写入的目录；
    // 两者都为空时，尝试继承相邻旧解压目录，最后才落到当前包内 models。
    const dir = canvasDir || telaDir || this.discoverSiblingModelDir(root) || path.join(root, 'models')

    try {
      cfg['models_dir'] = dir
      fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8')
    } catch {
      /* 配置写不进去就让用户到工作台里改 */
    }
    try {
      this.persistResolvedModelsDir?.(dir)
    } catch {
      /* 全局记忆失败不影响 Tela 启动 */
    }
  }

  /**
   * 找一个可用的 Tela 运行目录。
   * 顺序：环境变量 → 应用目录旁 → resources → 用户 AppData → 开发机常见位置。
   * 开发机的 E:\tela 只作最后兜底，装在别人机器上前面几项会先命中，不会误用本机路径。
   */
  resolveRoot(): string | null {
    for (const c of this.rootCandidates()) {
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
    return { root: this.resolveRoot(), running: this.child !== null && !this.child.killed }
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
    const root = this.resolveRoot()
    if (!root) return { ok: false, message: '找不到内置 Tela 运行时（tela\\run_tela.py）' }

    // 只读巡检：画布不改 Studio / tela 的任何文件；不一致就明确告知，由官方完整包修复
    const integ = runtimeIntegrity(root)
    if (!integ.ok) {
      return {
        ok: false,
        root,
        message:
          `Studio 运行时完整性异常（清单 v${integ.version || '未知'}）：` +
          `${integ.mismatched.join('、')} 与官方签名清单不一致。` +
          `画布不会修改 Studio 文件；请用官方 Tela Studio v${integ.version || '最新版'} 完整包修复该运行时（保留 studio_config.json / models / outputs）。`
      }
    }

    // 画布侧预览桥：只写 .venv 的 site-packages（studio 目录与签名清单一律不动），
    // 让 Studio 调引擎时把预览协议换成 kitty 真帧；装不上就按 Studio 原生 ANSI HUD 映射兜底
    try {
      const bridge = ensurePreviewBridge(root)
      if (!bridge.ok) console.warn('[tela] preview bridge not installed:', bridge.detail)
    } catch {
      /* 保留 ANSI 兜底 */
    }

    const port = this.portNum()

    // 已经在跑（用户自己开的或上一次启动的）就直接复用，避免起第二个端口
    try {
      const alive = await fetch(`${this.baseUrl().replace(/\/+$/, '')}/api/status`, { signal: AbortSignal.timeout(4000) })
      if (alive.ok) return { ok: true, message: 'Tela 服务已在线，直接复用', root }
    } catch {
      /* 未在线，继续启动 */
    }

    // 关键修复：端口被占但 /api/status 不通（旧 Studio/孤儿 supervisor 卡死、或正在跑渲染导致无响应）。
    // 以前这里继续往同一端口 spawn 新进程 → 绑定失败 → 空等 90s 后报“拉起超时”，画布启动也被拖慢。
    // 现在识别占用者：确认是本运行时的 tela/python 进程就整棵进程树收掉再重启；是别的程序则立刻报具体原因。
    const occupiedPid = this.listeningPid(port)
    if (occupiedPid) {
      const info = this.processInfo(occupiedPid)
      const cmdLower = info.cmd.toLowerCase()
      const exeLower = info.exe.toLowerCase()
      const rootLower = root.toLowerCase().replace(/[\\/]+$/, '')
      const isTela =
        cmdLower.includes('run_tela.py') ||
        exeLower.endsWith('\\tela.exe') ||
        (!!exeLower && exeLower.startsWith(rootLower))
      if (!isTela) {
        return {
          ok: false,
          root,
          message: `Tela 端口 ${port} 被其他程序占用（PID ${occupiedPid}${info.exe ? `：${info.exe}` : ''}），请先关闭占用程序或到设置里修改 Tela 端口`
        }
      }
      console.warn(`[tela] port ${port} held by unresponsive Tela Studio (PID ${occupiedPid}); restarting`)
      try {
        const lp = this.backendLogPath()
        if (lp) fs.appendFileSync(lp, `\n===== ${new Date().toISOString()} recover: unresponsive Studio PID ${occupiedPid} on port ${port}, restarting =====\n`)
      } catch {
        /* 日志写不了不影响恢复 */
      }
      if (this.child) {
        this.killTree(this.child.pid ?? 0)
        try {
          this.child.kill()
        } catch {
          /* 已退出 */
        }
        this.child = null
      }
      this.killTelaProcesses(root)
      // 等端口释放；若 listener 还活着，再定点清一次（含 tela.exe 子进程）
      const portDeadline = Date.now() + 10_000
      while (Date.now() < portDeadline) {
        const pidNow = this.listeningPid(port)
        if (!pidNow) break
        this.killTree(pidNow)
        await new Promise((r) => setTimeout(r, 600))
      }
      await new Promise((r) => setTimeout(r, 500))
    }
    if (this.child && !this.child.killed) return { ok: true, message: 'Tela 服务已在启动中', root }

    this.applyModelsDir(root)

    try {
      const configuredOutput = this.outputDir?.()
      // 开发机复用外部 E:\tela 时，不因为画布默认目录而搬走它的 outputs；
      // 只有用户显式配置输出目录时才尝试切换（旧目录非空会安全跳过）。
      const outputForLink = app.isPackaged || configuredOutput?.trim() ? configuredOutput : undefined
      const link = prepareTelaOutputLink(root, outputForLink)
      if (link.warning) console.warn('[tela] output link:', link.warning)
    } catch (e) {
      console.warn('[tela] output link prepare failed:', e)
    }

    const env = {
      ...process.env,
      TELA_NO_BROWSER: '1',
      TELA_PORT: String(port),
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8'
    }

    // 先探测哪个解释器真能加载 Studio：随包 runtime 可能只有标准库，带依赖的是 .venv
    const candidates = this.pythonCandidates(root)
    const problems: string[] = []
    let chosen: { cmd: string; args: string[] } | null = null
    for (const c of candidates) {
      const probe = await this.probePython(c, root, env)
      if (probe.ok) {
        chosen = c
        break
      }
      problems.push(`${[c.cmd, ...c.args].join(' ')} → ${probe.detail}`)
    }
    if (!chosen) {
      return {
        ok: false,
        root,
        message:
          `Tela 后端起不来：没有可用的 Python 环境能加载 Studio。` +
          problems.join('；') +
          `。请用官方包补齐运行时依赖（tela\\.venv 或随包 runtime），或设置 TWY_PYTHON 指向可用的 python.exe。`
      }
    }

    const logPath = this.backendLogPath()
    let logStream: fs.WriteStream | null = null
    if (logPath) {
      try {
        logStream = fs.createWriteStream(logPath, { flags: 'a' })
        logStream.write(`\n===== ${new Date().toISOString()} start [${chosen.cmd}] port=${port} root=${root} =====\n`)
      } catch {
        logStream = null
      }
    }
    const tail = { text: '' }
    const appendLog = (chunk: string): void => {
      tail.text = (tail.text + chunk).slice(-16_000)
      logStream?.write(chunk)
    }

    let child: ChildProcess
    try {
      child = spawn(chosen.cmd, [...chosen.args, 'run_tela.py'], {
        cwd: root,
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      })
    } catch (e) {
      logStream?.end()
      return { ok: false, root, logPath: logPath || undefined, message: `Tela 后端进程创建失败：${(e as Error).message}` }
    }
    child.stdout?.on('data', (d: Buffer) => appendLog(d.toString('utf8')))
    child.stderr?.on('data', (d: Buffer) => appendLog(d.toString('utf8')))
    let exited = false
    let exitCode: number | null = null
    child.on('exit', (code) => {
      exited = true
      exitCode = code
      if (this.child === child) this.child = null
      logStream?.end()
    })
    child.on('error', (err) => {
      exited = true
      appendLog(`\n[spawn error] ${err.message}\n`)
    })
    this.child = child

    const summarize = (): string => {
      const lines = tail.text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
      const errLine = [...lines].reverse().find((l) => /Error|Exception|Traceback|Failed|failed|No such file/i.test(l))
      return errLine || lines.slice(-2).join(' | ') || '（没有输出）'
    }

    // 等 /api/status 起来（首次启动要初始化依赖，最多等 90 秒）；子进程死掉就立刻报错，不再干等
    const deadline = Date.now() + 90_000
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1200))
      try {
        const res = await fetch(`${this.baseUrl().replace(/\/+$/, '')}/api/status`, { signal: AbortSignal.timeout(4000) })
        if (res.ok) {
          const json = (await res.json()) as { version?: string }
          return { ok: true, message: `Tela ${json.version ?? ''} 已启动（端口 ${port}）`, root }
        }
      } catch {
        /* 还在启动 */
      }
      if (exited) {
        return {
          ok: false,
          root,
          logPath: logPath || undefined,
          message: `Studio 启动失败（退出码 ${exitCode ?? '未知'}）：${summarize()}。完整日志：${logPath || '未写入'}`
        }
      }
    }
    return {
      ok: false,
      root,
      logPath: logPath || undefined,
      message: `Tela 启动超时（90s）：${summarize()}。完整日志：${logPath || '未写入'}`
    }
  }

  dispose(): void {
    // Windows 上 child.kill() 只结束 run_tela.py supervisor，worker 会留下来继续占着端口/显存：
    // 下次启动画布时旧 Studio（可能还没加载预览桥）仍占 17860，新 Studio 被挤到 17861，画布却还在连旧进程。
    // 退出时用 taskkill /T 把整棵进程树收掉（停服时已有同类逻辑）；非 Windows 仍走 child.kill()。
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
