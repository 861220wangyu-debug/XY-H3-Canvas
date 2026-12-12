import fs from 'node:fs'
import path from 'node:path'
import { spawn, execSync, type ChildProcess } from 'node:child_process'
import { app } from 'electron'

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
    const src = fs.readFileSync(file, 'utf8')
    const callMark = `skipped.append(info.filename)  # ${UPDATER_PATCH_MARK}`
    const contMark = `continue  # ${UPDATER_PATCH_MARK}`
    const declMark = `skipped: list[str] = []  # ${UPDATER_PATCH_MARK}`
    const has = (m: string): boolean => src.includes(m)
    if (has(callMark) && has(contMark) && has(declMark)) return false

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
      // 文件是 CRLF，必须用正则兼容两种换行
      next = next.replace(
        /(entries: list\[str\] = \[\])(\r?\n)( *)total_uncompressed = 0/,
        `$1$2$3${declMark}$2$3total_uncompressed = 0`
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

export class TelaLauncher {
  private child: ChildProcess | null = null

  constructor(
    private baseUrl: () => string,
    private modelsDir: () => string | undefined = () => undefined
  ) {}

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
    patchTelaUpdater(root)
    // 同理：引擎更新会把带 UTF-8 清单的 tela.exe 换回来，启动前再抹一次（幂等，已是干净版则秒返回）
    patchTelaCodePage(root)
    // 已经在跑（用户自己开的或上一次启动的）就直接复用，避免起第二个端口
    try {
      const alive = await fetch(`${this.baseUrl().replace(/\/+$/, '')}/api/status`)
      if (alive.ok) return { ok: true, message: 'Tela 服务已在线，直接复用', root }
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
          return { ok: true, message: `Tela ${json.version ?? ''} 已启动（端口 ${port}）`, root }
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
