import fs from 'node:fs'
import path from 'node:path'
import { spawn, execFile, execSync, type ChildProcess } from 'node:child_process'
import { app } from 'electron'
import { healStudioUpdater } from './integrity'

/**
 * 内置 Tela 服务启动器：打包后 tela 运行时随应用一起分发（<应用目录>\tela 或 resources\tela）。
 * 只拉起 Studio（FastAPI），模型目录由用户在设置里选；不选则沿用 tela/studio_config.json 的 models_dir。
 */
/**
 * Tela Studio 0.4.x 的 updater 有个坑：更新包里只要带了 studio_config.json 或 __pycache__，
 * 整个包就被判成“含白名单外路径”而拒绝安装——官方 0.4.9 包正是如此，结果谁都更新不了。
 * 这些文件本来就不该覆盖，正确做法是跳过而不是整包拒绝。这里在启动前做幂等修补：
 * 官方哪天自己修了（文案变了）就匹配不到，原样跳过，不影响启动。
 */
const UPDATER_PATCH_MARK = 'TWY_PATCH_SKIP_DISALLOWED'

export function patchTelaUpdater(root: string): boolean {
  const file = path.join(root, 'studio', 'updater.py')
  try {
    if (!fs.existsSync(file)) return false
    // v0.5.0+ 起 studio 带签名清单：这个文件（以及 studio/ 下所有核心文件）哪怕只多一行注释，
    // 本地 sha 比对都会判「被非法修改」，随后 /api/generate/* 全部 403。
    // 而 0.5.x 的官方包里已经没有白名单外文件（77 项里无 studio_config.json / __pycache__），
    // 当年的补丁在这里只剩副作用 —— 有清单就一律不动，改由 integrity.ts 做校验与自愈。
    if (fs.existsSync(path.join(root, 'studio', 'integrity_manifest.json'))) return false
    const src = fs.readFileSync(file, 'utf8')
    const callMark = `skipped.append(info.filename)  # ${UPDATER_PATCH_MARK}`
    const contMark = `continue  # ${UPDATER_PATCH_MARK}`
    const declMark = `skipped: list[str] = []  # ${UPDATER_PATCH_MARK}`
    const rollMark = `require_core_files=(action != "rollback")  # ${UPDATER_PATCH_MARK}`
    const has = (m: string): boolean => src.includes(m)
    if (has(callMark) && has(contMark) && has(declMark) && has(rollMark)) return false

    let next = src
    if (!has(callMark)) {
      next = next.replace(
        'raise ValueError(f"更新包包含不在白名单内的文件路径：{info.filename}")',
        `${callMark}\n                continue`
      )
    }
    if (!has(contMark)) {
      next = next.replace(
        'raise ValueError(f"更新包包含非法路径：{member.filename}")',
        contMark
      )
    }
    if (!has(declMark)) {
      // 必须接在 entries 声明后面：后面还有 entry_sizes / total_uncompressed 两行，
      // 早先按「entries 紧跟 total_uncompressed」匹配永远不中，skipped 就没定义，一旦遇到白名单外的文件直接 NameError
      next = next.replace(
        '    entries: list[str] = []',
        `    entries: list[str] = []\n    ${declMark}`
      )
    }
    if (!has(rollMark)) {
      // 回滚到旧版时旧备份本来就没有后来新增的核心文件（如 h3_prompt_skill.py），
      // 官方校验会把它们当「包不完整」拒绝，导致所有历史备份都回滚不了。
      next = next.replace(
        'require_core_files=True,',
        rollMark
      )
    }
    if (next === src) return false
    fs.writeFileSync(file, next, 'utf8')
    return true
  } catch {
    /* 补丁写不进去就继续启动，最多是更新按钮回到原样 */
    return false
  }
}

/**
 * v0.5.19 的 tela.exe 内嵌了 `<activeCodePage>UTF-8</activeCodePage>` 清单（PR #212 引入），
 * 于是进程 ANSI 代码页变成 65001；而引擎创建时会调 nvidia-smi 读 GPU 进程列表，
 * nvidia-smi 没有该清单、按系统 CP936 输出中文路径，引擎拿 GBK 字节按 UTF-8 解就抛 Win32 1113
 * （"在多字节的目标代码页中，没有此 Unicode 字符可以映射到的字符"），任何真正加载模型的命令都秒崩。
 * 官方在 v0.5.20 才修，这里做等长抹除：把该元素整段替换成空格，XML 仍合法、PE 资源大小不变、
 * 进程代码页回到系统默认，与 v0.5.18 行为一致。幂等，重复调用返回 false。
 */
export function patchTelaCodePage(root: string): boolean {
  const exe = path.join(root, 'bin', 'tela.exe')
  try {
    if (!fs.existsSync(exe)) return false
    const buf = fs.readFileSync(exe)
    const raw = buf.toString('latin1')
    const re = /<activeCodePage[^>]*>[^<]*<\/activeCodePage>/g
    let changed = false
    let m: RegExpExecArray | null
    while ((m = re.exec(raw)) !== null) {
      buf.fill(0x20, m.index, m.index + m[0].length)
      changed = true
    }
    if (!changed) return false
    fs.writeFileSync(exe, buf)
    return true
  } catch {
    /* 改不动就照常启动，最多是该版本仍然 1113 */
    return false
  }
}

/**
 * 预览协议补丁：Studio 把传给 tela 的环境变量 TELA_PREVIEW_PROTO 硬编码成 ansi，
 * 管道里只能拿到 41×24 的半块字符画。改成 kitty 后 tela 直接吐 \x1b_G 真帧
 * （实测 0.5.22 + 448×256 六步：62 帧 256×146 RGB，与最终出图同一源）。
 * 0.5.21 及更早只给终态一帧，切了反而丢掉过程预览，所以由调用方按版本 gate。
 * 目标文件随 Studio 版本不同：0.4.15 内置版是 studio/app.py；0.5.x 挪到 studio/core/config_store.py。
 * 这两个文件都不在 Studio 的完整性清单里（清单 9 项：run_tela.py / bat / LICENSE / integrity_guard.py /
 * updater.py / avatar / index.html / anti-resale.js / main.js），改了不触发 403。
 * 幂等：已经是 kitty 就返回 false；改之前备份到 <root>/.integrity-bak/。
 */
export function patchPreviewProto(root: string, proto = 'kitty'): boolean {
  const from = '"TELA_PREVIEW_PROTO": "ansi"'
  const to = `"TELA_PREVIEW_PROTO": "${proto}"`
  const targets = [
    path.join(root, 'studio', 'app.py'),
    path.join(root, 'studio', 'core', 'config_store.py')
  ]
  for (const file of targets) {
    try {
      if (!fs.existsSync(file)) continue
      const src = fs.readFileSync(file, 'utf8')
      if (src.includes(to)) return false
      if (!src.includes(from)) continue
      const bak = path.join(root, '.integrity-bak')
      fs.mkdirSync(bak, { recursive: true })
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
      fs.copyFileSync(file, path.join(bak, `${path.basename(file)}-proto-ansi-${stamp}`))
      fs.writeFileSync(file, src.replace(from, to), 'utf8')
      return true
    } catch {
      /* 改不动就继续启动，预览退回字符画 */
    }
  }
  return false
}

/** 本地引擎版本是否 ≥ 指定版本（读不到版本按不满足处理，宁可保住字符画预览） */
async function engineAtLeast(binDir: string, want: string): Promise<boolean> {
  const exe = path.join(binDir, 'tela.exe')
  if (!fs.existsSync(exe)) return false
  const ver = await new Promise<string>((resolve) => {
    execFile(exe, ['--version'], { windowsHide: true, timeout: 20_000 }, (err, stdout, stderr) => {
      resolve(err ? '' : `${stdout}${stderr}`)
    })
  })
  const got = /tela\s+(\d+\.\d+\.\d+)/i.exec(ver)?.[1]
  if (!got) return false
  const a = got.split('.').map((x) => parseInt(x, 10) || 0)
  const b = want.split('.').map((x) => parseInt(x, 10) || 0)
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const x = a[i] ?? 0
    const y = b[i] ?? 0
    if (x !== y) return x > y
  }
  return true
}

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
    private modelsDir: () => string | undefined = () => undefined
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

  /** 把用户选的模型目录写进内置 Tela 的 studio_config.json（服务没起也能生效） */
  private applyModelsDir(root: string): void {
    // 用户没选过就落到随包模型目录（绝对路径，省得相对路径在别人机器上解析错位）
    const dir = (this.modelsDir() ?? '').trim() || path.join(root, 'models')
    const cfgPath = path.join(root, 'studio_config.json')
    try {
      const cfg = fs.existsSync(cfgPath) ? (JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as Record<string, unknown>) : {}
      cfg['models_dir'] = dir
      fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8')
    } catch {
      /* 配置写不进去就让用户到工作台里改 */
    }
  }

  /**
   * 找一个可用的 Tela 运行目录。
   * 顺序：环境变量 → 应用目录旁 → resources → 用户 AppData → 开发机常见位置。
   * 开发机的 E:\tela 只作最后兜底，装在别人机器上前面几项会先命中，不会误用本机路径。
   */
  resolveRoot(): string | null {
    const userData = (): string => {
      try {
        return app.getPath('userData')
      } catch {
        return ''
      }
    }
    const candidates = [
      process.env['TWY_TELA_ROOT'] ?? '',
      app.isPackaged ? path.join(path.dirname(app.getPath('exe')), 'tela') : '',
      app.isPackaged ? path.join(process.resourcesPath, 'tela') : '',
      userData() ? path.join(userData(), 'tela') : '',
      path.join(app.getAppPath(), 'tela'),
      'E:\\tela'
    ].filter(Boolean)
    for (const c of candidates) {
      if (fs.existsSync(path.join(c, 'run_tela.py'))) return c
    }
    return null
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

  async start(): Promise<{ ok: boolean; message: string; root?: string }> {
    const root = this.resolveRoot()
    if (!root) return { ok: false, message: '找不到内置 Tela 运行时（tela\\run_tela.py）' }
    // 每次启动都检查一遍：装完新版后官方 updater.py 会覆盖回有 bug 的版本，这里补回来
    // （0.5.x 有签名清单时这个补丁会自动跳过，改由下面 healStudioUpdater 处理）
    patchTelaUpdater(root)
    // 同理：引擎更新会把带 UTF-8 清单的 tela.exe 换回来，启动前再抹一次（幂等，已是干净版则秒返回）
    patchTelaCodePage(root)
    // 预览协议：Studio 官方更新会把硬编码的 ansi 恢复回来，这里补成 kitty。
    // 0.5.22 起引擎才逐步吐真帧，低版本切了只剩终态一帧，所以按版本 gate。
    const binDir = path.join(root, 'bin')
    if (await engineAtLeast(binDir, '0.5.22')) patchPreviewProto(root)
    // 签名清单自愈：更新包里的 updater.py 与清单不符会直接 403，生成全被拦。拉起服务前先对齐。
    let healNote = ''
    try {
      const heal = await healStudioUpdater(root, (l) => console.log(l))
      if (heal.changed || !heal.ok) healNote = heal.message
    } catch (e) {
      healNote = `Studio 完整性自检异常：${(e as Error).message}`
    }
    // 已经在跑（用户自己开的或上一次启动的）就直接复用，避免起第二个端口
    try {
      const alive = await fetch(`${this.baseUrl().replace(/\/+$/, '')}/api/status`)
      if (alive.ok) {
        return {
          ok: true,
          message: healNote ? `Tela 服务已在线，直接复用；${healNote}` : 'Tela 服务已在线，直接复用',
          root
        }
      }
    } catch {
      /* 未在线，继续启动 */
    }
    if (this.child && !this.child.killed) return { ok: true, message: 'Tela 服务已在启动中', root }

    this.applyModelsDir(root)

    let port = 17860
    try {
      port = Number(new URL(this.baseUrl()).port || 17860)
    } catch {
      /* 地址不合法就用默认端口 */
    }
    const env = {
      ...process.env,
      TELA_NO_BROWSER: '1',
      TELA_PORT: String(port)
    }

    const candidates = this.pythonCandidates(root)
    let child: ChildProcess | null = null
    const tried: string[] = []
    for (const c of candidates) {
      child = await this.spawnTela(c, root, env)
      if (child) break
      tried.push(c.args.length ? `${c.cmd} ${c.args.join(' ')}` : c.cmd)
    }
    if (!child) {
      return {
        ok: false,
        message: `找不到可用的 Python（尝试过：${tried.join(' / ')}）。装 Python 3.12+ 后执行 pip install -r tela\\requirements.txt，或设置环境变量 TWY_PYTHON 指向 python.exe`,
        root
      }
    }
    this.child = child
    child.on('exit', () => {
      this.child = null
    })
    child.on('error', () => {
      this.child = null
    })

    // 等 /api/status 起来（Tela 首次启动要初始化 CUDA/依赖，最多等 90 秒）
    const deadline = Date.now() + 90_000
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1500))
      try {
        const res = await fetch(`${this.baseUrl().replace(/\/+$/, '')}/api/status`)
        if (res.ok) {
          const json = (await res.json()) as { version?: string }
          const base = `Tela ${json.version ?? ''} 已启动（端口 ${port}）`
          return { ok: true, message: healNote ? `${base}；${healNote}` : base, root }
        }
      } catch {
        /* 还在启动 */
      }
    }
    return { ok: false, message: 'Tela 启动超时：看 tela 控制台日志确认是否缺 CUDA/依赖', root }
  }

  dispose(): void {
    if (this.child && !this.child.killed) this.child.kill()
    this.child = null
  }

  /**
   * 补丁是写磁盘的，正在跑的 Tela 内存里还是旧代码，必须让它重新加载一次。
   * 只重启我们自己拉起的那份，且队列里有任务时不打断。
   */
  async restartAfterPatch(): Promise<void> {
    const raw = this.baseUrl().replace(/\/+$/, '')
    let port = 17860
    try {
      port = Number(new URL(this.baseUrl()).port || 17860)
    } catch {
      /* 地址不合法就用默认端口 */
    }
    // 队列里有任务在跑就不打断，等下次启动再重载
    try {
      const r = await fetch(`${raw}/api/queue`)
      if (r.ok) {
        const q = (await r.json()) as { running?: boolean; pending_count?: number }
        if (q.running || (q.pending_count ?? 0) > 0) return
      }
    } catch {
      /* 查不到就当作空闲 */
    }

    if (this.child && !this.child.killed) {
      this.dispose()
    } else if (process.platform === 'win32') {
      // Tela 是上一次进程拉起的（现在成了孤儿）：杀掉 worker，让 supervisor 用新代码重拉
      try {
        const out = execSync('netstat -ano -p tcp', { encoding: 'utf8' })
        const line = out
          .split(/\r?\n/)
          .find((l) => new RegExp(`:${port}\\s+\\S+\\s+LISTENING`, 'i').test(l))
        const pid = line ? Number(line.trim().split(/\s+/).pop()) : 0
        if (pid) execSync(`taskkill /PID ${pid} /F`)
      } catch {
        /* 杀不掉就走下面的 start 兜底 */
      }
    }
    await new Promise((r) => setTimeout(r, 2500))
    await this.start()
  }
}
