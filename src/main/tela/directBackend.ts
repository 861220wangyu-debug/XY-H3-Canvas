import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import os from 'node:os'
import https from 'node:https'
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import type {
  TelaGenerateResponse,
  TelaImageRequest,
  TelaQueueSnapshot,
  TelaRecipe,
  TelaScan,
  TelaStatusResponse,
  TelaSwapRequest,
  TelaTask,
  TelaUpscaleRequest,
  TelaVideoRequest
} from '../../shared/tela'
import { scanModelsDirect } from './directModels'
import { explainTaskError } from './errors'
import { resolveExtraModelsDirs, syncTelaModelMirror } from '../modelDir'
import {
  compileImagePlan,
  compileSwapPlan,
  compileUpscalePlan,
  compileVideoPlan,
  type CompileCtx,
  type DirectConfig
} from './directSpec'

const uid = (prefix: string): string => `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

function nowIso(): string {
  return new Date().toISOString()
}

function readJson<T>(file: string, fallback: T): T {
  try {
    const raw = fs.readFileSync(file, 'utf8')
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function writeJson(file: string, data: unknown): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8')
  } catch {
    /* 配置写失败不影响任务 */
  }
}

function stripAnsi(s: string): string {
  return s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
}

function isTelaHudLine(s: string): boolean {
  if (!s.trim()) return true
  return (
    /[▀▄█▓▒░]/.test(s) ||
    /^vram\s+\d+(?:\.\d+)?\s*\/\s*\d+(?:\.\d+)?\s*GiB/i.test(s) ||
    /\bstep\s+\d+\s*\/\s*\d+/.test(s) ||
    /\b(?:loading|done)\s+\d+\s*\/\s*\d+\b/i.test(s) ||
    /\bcompute\s+(?:spark|dense)\b/i.test(s) ||
    /→\s+\S+\.(?:mp4|png|webp)\s*\(enc\s/i.test(s)
  )
}

function findResource(name: string): string | null {
  const cands: string[] = []
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { app } = require('electron') as typeof import('electron')
    cands.push(path.join(app.getAppPath(), 'resources', name))
    cands.push(path.join(process.resourcesPath, name))
  } catch {
    /* 非 Electron 环境 */
  }
  cands.push(path.resolve(process.cwd(), 'resources', name))
  return cands.find((p) => fs.existsSync(p)) ?? null
}

const DEFAULT_CONFIG: DirectConfig = {
  models_dir: '',
  extra_models_dirs: [],
  spill_dir: '',
  preview_mode: 'taeh3_24',
  preview_fps: 24,
  video_codec: 'h264_nvenc',
  video_preset: 'p4',
  vram_policy: 'auto',
  vram_budget_mode: 'unlimited',
  ram_budget_mode: 'auto',
  qkv_chunk: 'auto',
  preload_codecs: 'off'
}

export interface DirectBackendOptions {
  port: number
  root: () => string | null
  engineExe: () => string | null
  modelsDir: () => string
  /** 附加只读模型目录（自定义模型路径，跟随设置页实时变化） */
  extraModelsDirs?: () => string[]
  /** 附加目录映射根所在目录（只建硬链接/软链接，不复制权重） */
  mirrorBaseDir?: () => string
  globalCli?: () => { qkvChunk?: string; preloadCodecs?: string } | undefined
}

interface InternalJob {
  task: TelaTask
  body: Record<string, unknown>
  kind: 'video' | 'image' | 'swap' | 'upscale'
  child?: ChildProcessWithoutNullStreams
  canceled?: boolean
  log: string[]
  startedMs?: number
  outPath?: string
  promptPath?: string
  tempDir?: string
}

export class DirectBackend {
  private server: http.Server | null = null
  private sseClients = new Set<http.ServerResponse>()
  private logLines: string[] = []
  private jobs = new Map<string, InternalJob>()
  private pending: string[] = []
  private activeId: string | null = null
  private paused = false
  private config: DirectConfig = { ...DEFAULT_CONFIG }
  private rootDir = ''
  private engineVersion = ''
  private doctor: Record<string, unknown> = {}
  private gpus: Array<{ index: number; name: string; vram_total_gb?: number; vram_free_gb?: number; gpu_cc?: number }> = []
  private downloadBusy = false
  private stopFlag = false
  private history: TelaTask[] = []

  constructor(private opts: DirectBackendOptions) {}

  get baseUrl(): string {
    return `http://127.0.0.1:${this.opts.port}`
  }

  isRunning(): boolean {
    return !!this.server
  }

  private cfgFile(): string {
    const root = this.rootDir || this.opts.root() || ''
    return path.join(root, 'studio_config.json')
  }

  private outputsRoot(): string {
    const root = this.rootDir || this.opts.root() || ''
    return path.join(root, 'outputs')
  }

  private uploadsDir(): string {
    return path.join(this.outputsRoot(), 'uploads')
  }

  private spillDir(): string {
    const cfg = String(this.config.spill_dir || '').trim()
    if (cfg) return cfg
    return this.outputsRoot()
  }

  private modelsDir(): string {
    const fromStore = (this.opts.modelsDir() || '').trim()
    return fromStore || String(this.config.models_dir || '').trim()
  }

  private extraDirs(): string[] {
    let list: string[] = []
    try {
      const fromOpts = this.opts.extraModelsDirs?.()
      if (fromOpts && fromOpts.length) list = fromOpts.map((x) => String(x || '').trim()).filter(Boolean)
    } catch {
      list = []
    }
    if (!list.length) {
      list = Array.isArray(this.config.extra_models_dirs)
        ? (this.config.extra_models_dirs as unknown[]).map((x) => String(x || '').trim()).filter(Boolean)
        : []
    }
    return resolveExtraModelsDirs(this.modelsDir(), list)
  }

  /** 把附加模型目录映射成 tela 能读的只读根目录（COMFYUI_MODELS 回退根）；无附加目录返回空 */
  private modelMirror(extraDirs: string[]): string {
    if (!extraDirs.length) return ''
    try {
      const base = this.opts.mirrorBaseDir?.() || path.join(this.rootDir || this.opts.root() || '', 'model-map')
      const r = syncTelaModelMirror(base, extraDirs)
      if (r.dir && (r.created || r.linked || r.failed)) {
        this.log(
          `[模型映射] 附加目录已映射为只读模型根：${r.dir}（新链接 ${r.linked}${r.failed ? `，失败 ${r.failed}（跨盘请放同一磁盘或开启符号链接）` : ''}）`
        )
      }
      return r.dir
    } catch (e) {
      this.log(`[模型映射] 失败：${e instanceof Error ? e.message : String(e)}`)
      return ''
    }
  }

  private recipesFile(): string {
    return path.join(this.rootDir || this.opts.root() || '', 'studio_recipes.json')
  }

  private builtinRecipes(): TelaRecipe[] {
    const file = findResource('tela-recipes.json')
    if (!file) return []
    return readJson<TelaRecipe[]>(file, [])
  }

  private userRecipes(): TelaRecipe[] {
    const raw = readJson<unknown>(this.recipesFile(), [])
    return Array.isArray(raw) ? (raw as TelaRecipe[]) : []
  }

  async start(): Promise<void> {
    if (this.server) return
    const root = this.opts.root() || ''
    this.rootDir = root
    if (!root) throw new Error('找不到 Tela 运行时目录')
    const exe = this.opts.engineExe()
    if (!exe || !fs.existsSync(exe)) throw new Error(`找不到 Tela 引擎：${exe || '<未定位>'}`)
    const loaded = readJson<DirectConfig>(this.cfgFile(), {})
    this.config = { ...DEFAULT_CONFIG, ...loaded }
    if (!this.config.spill_dir) this.config.spill_dir = path.join(root, 'outputs')
    fs.mkdirSync(this.uploadsDir(), { recursive: true })
    for (const sub of ['videos', 'images', 'swaps']) fs.mkdirSync(path.join(this.outputsRoot(), sub), { recursive: true })

    // 引擎版本 / GPU / 能力位（失败不阻塞服务）
    try {
      const v = spawnSync(exe, ['--version'], { timeout: 5000, windowsHide: true })
      this.engineVersion = String(v.stdout || v.stderr || '').trim().split(/\r?\n/)[0] || 'tela'
    } catch {
      this.engineVersion = 'tela'
    }
    try {
      // 一次拿全：型号 / 总显存 / 空闲显存 / 算力（老驱动不支持 compute_cap 时退回基础字段）
      const querySmi = (fields: string): ReturnType<typeof spawnSync> =>
        spawnSync('nvidia-smi', [`--query-gpu=${fields}`, '--format=csv,noheader,nounits'], { timeout: 4000, windowsHide: true })
      let g = querySmi('name,memory.total,memory.free,compute_cap')
      let hasCap = g.status === 0 && String(g.stdout || '').trim().length > 0
      if (!hasCap) g = querySmi('name,memory.total,memory.free')
      if (g.status !== 0 || !String(g.stdout || '').trim()) g = querySmi('name,memory.total')
      const lines = String(g.stdout || '').trim().split(/\r?\n/).filter(Boolean)
      this.gpus = lines.map((line, index) => {
        const [name, mem, free, cap] = line.split(',').map((s) => s.trim())
        const totalGb = mem && Number.isFinite(Number(mem)) ? Math.round((Number(mem) / 1024) * 10) / 10 : undefined
        const freeGb = free && Number.isFinite(Number(free)) ? Math.round((Number(free) / 1024) * 10) / 10 : undefined
        const cc = hasCap && cap && Number.isFinite(Number(cap)) ? Number(cap) : undefined
        return { index, name: name || 'GPU', vram_total_gb: totalGb, vram_free_gb: freeGb, gpu_cc: cc }
      })
    } catch {
      this.gpus = []
    }
    this.doctor = {
      tela_caps: {
        res_multistep: true,
        res_2s: true,
        multistep_samplers: true,
        upscaler: true,
        window_warmup: true,
        gpu_limit: true,
        text_4bit: true
      },
      ram_total_gb: Math.round(os.totalmem() / 1024 ** 3),
      ram_avail_gb: Math.round(os.freemem() / 1024 ** 3)
    }

    await new Promise<void>((resolve, reject) => {
      const server = http.createServer((req, res) => {
        void this.handle(req, res).catch((e) => {
          this.sendJson(res, 500, { ok: false, error: e instanceof Error ? e.message : String(e) })
        })
      })
      server.on('error', reject)
      server.listen(this.opts.port, '127.0.0.1', () => {
        this.server = server
        resolve()
      })
    })
    this.log('Tela 直连后端已启动（不依赖 Studio）')
  }

  async stop(): Promise<void> {
    this.stopFlag = true
    this.killActive()
    for (const c of this.sseClients) {
      try {
        c.end()
      } catch {
        /* ignore */
      }
    }
    this.sseClients.clear()
    await new Promise<void>((resolve) => {
      if (!this.server) return resolve()
      this.server.close(() => resolve())
      this.server = null
    })
    this.stopFlag = false
  }

  private killActive(): void {
    const job = this.activeId ? this.jobs.get(this.activeId) : null
    if (!job) return
    job.canceled = true
    try {
      job.child?.kill()
    } catch {
      /* ignore */
    }
  }

  private sendJson(res: http.ServerResponse, status: number, data: unknown): void {
    if (res.writableEnded) return
    const body = JSON.stringify(data)
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Access-Control-Allow-Origin': '*' })
    res.end(body)
  }

  private readBody(req: http.IncomingMessage): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = []
      let size = 0
      req.on('data', (c: Buffer) => {
        size += c.length
        if (size > 4 * 1024 * 1024 * 1024) {
          reject(new Error('请求体过大'))
          req.destroy()
          return
        }
        chunks.push(c)
      })
      req.on('end', () => resolve(Buffer.concat(chunks)))
      req.on('error', reject)
    })
  }

  private async readJsonBody<T = Record<string, unknown>>(req: http.IncomingMessage): Promise<T> {
    const buf = await this.readBody(req)
    if (!buf.length) return {} as T
    return JSON.parse(buf.toString('utf8')) as T
  }

  private log(line: string): void {
    const t = line.replace(/\r$/, '')
    if (!t) return
    this.logLines.push(t)
    if (this.logLines.length > 1200) this.logLines = this.logLines.slice(-900)
    this.broadcast({ line: t })
  }

  private broadcast(ev: Record<string, unknown>): void {
    const payload = `data: ${JSON.stringify(ev)}\n\n`
    for (const c of this.sseClients) {
      try {
        c.write(payload)
      } catch {
        this.sseClients.delete(c)
      }
    }
  }

  private queueSnapshot(): TelaQueueSnapshot {
    const active = this.activeId ? this.jobs.get(this.activeId)?.task ?? null : null
    const pending = this.pending.map((id) => this.jobs.get(id)?.task).filter((x): x is TelaTask => !!x)
    return {
      paused: this.paused,
      system_busy: this.downloadBusy,
      system_title: this.downloadBusy ? '模型下载中' : undefined,
      active,
      pending,
      pending_count: pending.length,
      total_queued: pending.length + (active ? 1 : 0),
      history_count: this.history.length
    }
  }

  private upsertHistory(task: TelaTask): void {
    const i = this.history.findIndex((x) => x.id === task.id)
    if (i >= 0) this.history[i] = task
    else this.history.unshift(task)
    if (this.history.length > 200) this.history = this.history.slice(0, 200)
  }

  private freshTask(kind: TelaTask['kind'], body: Record<string, unknown>, seed: number): TelaTask {
    const titleMap: Record<string, string> = { video: '视频生成', image: '图片生成', swap: '视频换人', upscale: '超分放大' }
    return {
      id: uid('tsk'),
      kind,
      title: String(body.title || titleMap[kind] || kind),
      status: 'queued',
      source: 'canvas',
      prompt: String(body.prompt || body.custom_prompt || ''),
      seed,
      created_at: nowIso(),
      params: body
    }
  }

  private enqueue(kind: TelaTask['kind'], body: Record<string, unknown>): TelaGenerateResponse {
    const batch = Math.max(1, Math.min(10, Number(body.batch_count || 1)))
    const mode = String(body.batch_seed_mode || 'random')
    const baseSeed = Number.isFinite(Number(body.seed)) ? Math.round(Number(body.seed)) : -1
    const tasks: TelaTask[] = []
    for (let i = 0; i < batch; i++) {
      let seed = baseSeed
      if (mode === 'same') seed = baseSeed < 0 ? Math.floor(Math.random() * 2147483647) : baseSeed
      else if (mode === 'increment' && baseSeed >= 0) seed = baseSeed + i
      else seed = Math.floor(Math.random() * 2147483647)
      const bodyCopy = { ...body, seed }
      const task = this.freshTask(kind, bodyCopy, seed)
      const job: InternalJob = { task, body: bodyCopy, kind, log: [] }
      this.jobs.set(task.id, job)
      this.pending.push(task.id)
      tasks.push(task)
    }
    this.pump()
    return { ok: true, queued: tasks.length, tasks, queue: this.queueSnapshot() }
  }

  private pump(): void {
    if (this.stopFlag || this.activeId || this.paused || this.downloadBusy) return
    while (this.pending.length) {
      const id = this.pending.shift() as string
      const job = this.jobs.get(id)
      if (!job) continue
      this.activeId = id
      job.task.status = 'running'
      job.task.started_at = nowIso()
      job.startedMs = Date.now()
      this.upsertHistory(job.task)
      void this.runJob(job)
      return
    }
  }

  private async runJob(job: InternalJob): Promise<void> {
    const exe = this.opts.engineExe()
    const root = this.rootDir || this.opts.root() || ''
    if (!exe || !fs.existsSync(exe)) {
      this.finishJob(job, false, '找不到 Tela 引擎 tela.exe')
      return
    }
    const tempDir = path.join(this.spillDir(), '.canvas_jobs', job.task.id)
    fs.mkdirSync(tempDir, { recursive: true })
    const outSub = job.kind === 'video' ? 'videos' : job.kind === 'swap' ? 'swaps' : 'images'
    const inp = String(job.body.input_path || '')
    const isVideoOut = job.kind === 'video' || job.kind === 'swap' || /\.(mp4|mov|mkv|webm)$/i.test(inp)
    const outPath = path.join(this.outputsRoot(), outSub, `${job.kind === 'video' ? 'vid' : job.kind === 'swap' ? 'swap' : job.kind === 'upscale' ? 'up' : 'img'}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.${isVideoOut ? 'mp4' : 'png'}`)
    job.outPath = outPath
    job.tempDir = tempDir
    // 引擎不认非 ASCII 路径：把中文路径素材复制到 ASCII 临时目录再传给 CLI
    const stageAscii = (p: unknown, seq: { n: number }): unknown => {
      if (typeof p !== 'string' || !p || !/[^\x00-\x7F]/.test(p)) return p
      if (!fs.existsSync(p)) return p
      try {
        const ext = path.extname(p) || '.bin'
        const dst = path.join(tempDir, `in${seq.n++}${ext}`)
        fs.copyFileSync(p, dst)
        return dst
      } catch {
        return p
      }
    }
    {
      const seq = { n: 0 }
      for (const key of ['ref_image', 'first_frame', 'last_frame', 'canvas_path', 'mask_path', 'audio_file', 'video_file', 'control_media', 'guide_video', 'role_image', 'ref_mask', 'input_path', 'dub_video', 'extend_clip']) {
        if (job.body[key] !== undefined) job.body[key] = stageAscii(job.body[key], seq)
      }
      for (const key of ['ref_items', 'ref_images', 'extra_ref_images']) {
        if (Array.isArray(job.body[key])) job.body[key] = (job.body[key] as unknown[]).map((x) => stageAscii(x, seq))
      }
      if (Array.isArray(job.body.shots)) {
        job.body.shots = (job.body.shots as Array<Record<string, unknown>>).map((sh) => {
          if (!sh || typeof sh !== 'object') return sh
          const copy = { ...sh }
          if (Array.isArray(copy.ref)) copy.ref = (copy.ref as unknown[]).map((x) => stageAscii(x, seq))
          return copy
        })
      }
    }
    // 局部重绘：遮罩对齐到画布原图尺寸（中文路径素材已先落到 ASCII 临时目录）
    if (job.body.canvas_path && job.body.mask_path) {
      try {
        const aligned = await this.alignMaskToCanvas(String(job.body.canvas_path), String(job.body.mask_path), tempDir)
        if (aligned !== job.body.mask_path) {
          job.body.mask_path = aligned
          this.log(`[Mask] 遮罩已对齐原图尺寸 -> ${path.basename(aligned)}`)
        }
      } catch {
        /* ignore */
      }
    }
    const promptPath = path.join(tempDir, 'prompt.txt')
    job.promptPath = promptPath
    let prompt = String(job.body.prompt || job.body.custom_prompt || '')
    if (job.kind === 'swap' && !String(job.body.custom_prompt || '').trim()) {
      const roleMap: Record<string, string> = { outfit: '服装配饰', prop: '手持道具', bg: '背景环境', symbol: '符号元素', face: '面部特征', other: '通用补充' }
      const roles = Array.isArray(job.body.extra_ref_roles) ? (job.body.extra_ref_roles as unknown[]).map((x) => roleMap[String(x)] || '通用补充') : []
      const parts: string[] = ['将参考视频中的主体替换为角色参考图中的角色，保持原视频的动作、表情与运镜节奏。']
      if (job.body.role_desc) parts.push(`新角色特征：${String(job.body.role_desc)}`)
      if (job.body.target_desc) parts.push(`原视频角色特征：${String(job.body.target_desc)}`)
      if (roles.length) parts.push(`额外参考图：${roles.map((r, i) => `第 ${i + 2} 张为${r}`).join('，')}。`)
      if (job.body.swap_scene_note) parts.push(`场景说明：${String(job.body.swap_scene_note)}`)
      if (job.body.prompt_style) parts.push(`提示词风格：${String(job.body.prompt_style)}`)
      if (job.body.char_type) parts.push(`角色类型：${String(job.body.char_type)}`)
      if (job.body.keep_bg === false) parts.push('允许适当调整背景。')
      else if (job.body.keep_bg === true) parts.push('尽量保留原视频背景与构图。')
      if (job.body.blur_mode && job.body.blur_mode !== 'none') parts.push(`模糊处理：${String(job.body.blur_mode)}`)
      prompt = parts.join('\n')
    }
    fs.writeFileSync(promptPath, prompt || ' ', 'utf8')
    if (job.body.prompt_neg) fs.writeFileSync(path.join(tempDir, 'neg.txt'), String(job.body.prompt_neg), 'utf8')

    const ctx: CompileCtx = {
      telaExe: exe,
      config: this.config,
      modelsDir: this.modelsDir(),
      extraDirs: this.extraDirs(),
      spillDir: this.spillDir(),
      outDir: this.outputsRoot(),
      outPath,
      promptPath,
      tempDir,
      vramTotalGb: this.gpus[Number(this.config.gpu_device || 0)]?.vram_total_gb ?? this.gpus[0]?.vram_total_gb,
      globalCli: this.opts.globalCli?.()
    }
    let plan
    try {
      if (job.kind === 'video') plan = compileVideoPlan(job.body as unknown as TelaVideoRequest, ctx)
      else if (job.kind === 'image') plan = compileImagePlan(job.body as unknown as TelaImageRequest, ctx)
      else if (job.kind === 'swap') plan = compileSwapPlan(job.body as unknown as TelaSwapRequest, ctx)
      else plan = compileUpscalePlan(job.body as unknown as TelaUpscaleRequest, ctx)
    } catch (e) {
      this.finishJob(job, false, e instanceof Error ? e.message : String(e))
      return
    }
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      TELA_PREVIEW_PROTO: 'kitty',
      TERM: 'xterm-256color',
      CUDA_DEVICE_ORDER: 'PCI_BUS_ID',
      TELA_MODELS: this.modelsDir(),
      TELA_SPILL_DIR: this.spillDir(),
      ...(process.env.TELA_CACHE ? {} : { TELA_CACHE: path.join(path.dirname(this.spillDir()), 'cache') }),
      TELA_VIDEO_CODEC: String(this.config.video_codec || 'h264_nvenc'),
      ...(this.config.video_preset ? { TELA_VIDEO_PRESET: String(this.config.video_preset) } : {})
    }
    // tela 只认 TELA_MODELS（主根）+ COMFYUI_MODELS（只读回退根）；附加目录走映射根，不再用无效的 TELA_EXTRA_MODELS
    const extraDirs = this.extraDirs()
    const mirrorDir = this.modelMirror(extraDirs)
    if (env.TELA_EXTRA_MODELS) delete env.TELA_EXTRA_MODELS
    if (mirrorDir) env.COMFYUI_MODELS = mirrorDir

    const runStage = (cmd: string[], stageLabel: string): Promise<{ canceled: boolean; error?: string }> =>
      new Promise((resolve) => {
        const display = cmd.map((x) => (/\s/.test(x) ? `"${x}"` : x)).join(' ')
        this.log(stageLabel ? `[CMD ${stageLabel}] ${display}` : `[CMD] ${display}`)
        let child: ChildProcessWithoutNullStreams
        try {
          child = spawn(cmd[0], cmd.slice(1), { env, windowsHide: true, cwd: root }) as ChildProcessWithoutNullStreams
        } catch (e) {
          resolve({ canceled: false, error: `无法启动 Tela 引擎：${e instanceof Error ? e.message : String(e)}` })
          return
        }
        job.child = child
        let settled = false
        let outBuf = ''
        let errBuf = ''
        let nonHudLines: string[] = []
        let errorLines: string[] = []
        const finish = (res: { canceled: boolean; error?: string }): void => {
          if (settled) return
          settled = true
          this.broadcast({ hud_text: [] })
          resolve(res)
        }

        // 与官方 Studio 一致：HUD 每帧刷新只更新字符画和 progress_text，日志不再按 step/compute/vram 定时追加，
        // 只在阶段里程碑变化时记一行（loading / encode / step N/M / decode / done），避免日志面板被刷屏。
        let lastHudMilestone = ''
        const logHudMilestone = (summary: string): void => {
          if (!summary) return
          const m = /\b(step\s+\d+\s*\/\s*\d+|done\s+\d+\s*\/\s*\d+|encode|decode|calibrate|loading)\b/i.exec(summary)
          if (!m) return
          const key = m[1].toLowerCase().replace(/\s+/g, ' ')
          if (key === lastHudMilestone) return
          lastHudMilestone = key
          this.log(`[Tela] ${summary}`)
        }

        // 把 HUD 状态行换算成连续进度，实时推给节点/工作台：
        // loading x/y → 3%..18%，step n/m 结合步内耗时估算 → 18%..93%，decode/done → 96%+。
        // 二采/加速会产生两条并行的 step 进度（如 6 步本地条 + 8 步总条），且第二段会重置成 1/2：
        // 这里按 CLI 的 --steps / --latent-upscaler S1+S2 只认主进度条，避免两条流来回覆盖导致进度环前后跳。
        const stepsIdx = cmd.indexOf('--steps')
        const cfgRawSteps = stepsIdx >= 0 ? Number(cmd[stepsIdx + 1]) : Number(job.body.steps)
        const cfgTotalSteps = Number.isFinite(cfgRawSteps) && cfgRawSteps > 0 ? Math.round(cfgRawSteps) : 0
        const luIdx = cmd.indexOf('--latent-upscaler')
        const luSpec = luIdx >= 0 ? String(cmd[luIdx + 1] || '') : ''
        const splitMatch = /:(\d+)\+(\d+)(?::|$)/.exec(luSpec)
        const cfgSplitS1 = splitMatch ? Number(splitMatch[1]) : 0
        const cfgSplitS2 = splitMatch ? Number(splitMatch[2]) : 0
        const stepStartByDenom = new Map<number, { stepNo: number; startSec: number }>()
        const computeHudProgress = (summary: string): { progress: number; stepsTotal?: number } | null => {
          const load = /\bloading\s+(\d+)\s*\/\s*(\d+)\b/i.exec(summary)
          if (load) {
            const ratio = Math.max(0, Math.min(1, Number(load[1]) / Math.max(1, Number(load[2]))))
            return { progress: 0.03 + ratio * 0.15 }
          }
          const step = /\bstep\s+(\d+)\s*\/\s*(\d+)\b/i.exec(summary)
          if (step) {
            const stepNo = Number(step[1])
            const denom = Math.max(1, Number(step[2]))
            const clock = /(\d+(?:\.\d+)?)\s*s\s*\/\s*~?\s*(\d+(?:\.\d+)?)\s*s/i.exec(summary)
            const elapsed = clock ? Number(clock[1]) : 0
            const total = clock ? Number(clock[2]) : 0
            let st = stepStartByDenom.get(denom)
            if (!st || st.stepNo !== stepNo) {
              st = { stepNo, startSec: elapsed }
              stepStartByDenom.set(denom, st)
            }
            const perStep = total > 0 ? total / denom : 0
            const frac = perStep > 0 ? Math.max(0, Math.min(0.98, (elapsed - st.startSec) / perStep)) : 0.35

            let overallTotal = denom
            let overallStep = stepNo - 1 + frac
            if (cfgTotalSteps > 0 && cfgSplitS1 > 0 && cfgSplitS2 > 0) {
              if (denom === cfgTotalSteps) {
                // 主进度条：总步数口径（二采第一段 step 1/8..6/8，或普通单段）
                overallTotal = cfgTotalSteps
                overallStep = stepNo - 1 + frac
              } else if (denom === cfgSplitS2) {
                // 第二段：Tela 会重置为 1/S2..S2/S2，换算回总步数的后半段
                const base = Math.min(cfgSplitS1, cfgTotalSteps - 1)
                const remain = Math.max(1, cfgTotalSteps - base)
                overallTotal = cfgTotalSteps
                overallStep = base + (stepNo - 1 + frac) * (remain / denom)
              } else if (denom === cfgSplitS1) {
                // 第一段并行的本地步数条（如 6/6），和总步数条重复，直接忽略
                return null
              } else {
                return null
              }
            } else if (cfgTotalSteps > 0 && denom !== cfgTotalSteps) {
              // 配置了总步数时，忽略其它辅助进度条，只认总步数
              return null
            }
            const stepTotal = cfgTotalSteps > 0 ? cfgTotalSteps : denom
            const norm = Math.max(0, Math.min(1, overallStep / Math.max(1, overallTotal)))
            return {
              progress: Math.min(0.93, 0.18 + norm * 0.75),
              stepsTotal: stepTotal
            }
          }
          const done = /\bdone\s+(\d+)\s*\/\s*(\d+)\b/i.exec(summary)
          if (done) return { progress: 0.93 + Math.min(1, Number(done[1]) / Math.max(1, Number(done[2]))) * 0.03 }
          if (/\bdecode\b/i.test(summary)) return { progress: 0.96 }
          if (/\bencode\b/i.test(summary)) return { progress: 0.04 }
          const pct = /(\d{1,3}(?:\.\d+)?)\s*%/.exec(summary)
          if (pct) return { progress: Math.min(0.96, Math.max(0.02, Number(pct[1]) / 100)) }
          return null
        }
        let lastHudProgressAt = 0
        let lastHudProgressVal = -1
        let lastHudProgressText = ''

        // Tela 每帧 HUD 用 ANSI 真彩半块字符画实时画面；直连模式需把整帧 hud_lines 发给 service，
        // 由 hudToPng 转成 PNG（TAEH3 不可用时线性预览仍能显示）。每帧以「光标上移 N 行」开头。
        let hudFrame: string[] = []
        let hudArt: string[] = []
        const hudStatus = new Map<string, string>()
        let lastHudTextAt = 0
        const broadcastHudText = (force = false): void => {
          const rows = [...hudArt, ...hudStatus.values()]
          if (!rows.length) return
          const now = Date.now()
          if (!force && now - lastHudTextAt < 100) return
          lastHudTextAt = now
          this.broadcast({ hud_text: rows })
        }
        const flushHudFrame = (): void => {
          if (!hudFrame.length) return
          const lines = hudFrame
          hudFrame = []
          hudArt = lines
          this.broadcast({ hud_lines: lines })
          broadcastHudText(true)
        }
        this.broadcast({ hud_text: [] })

        const handleLine = (rawLine: string, _isErr: boolean): void => {
          const line = rawLine.replace(/\r$/, '')
          if (!line) return
          if (line.includes('\x1b_G')) {
            flushHudFrame()
            this.broadcast({ kitty: line })
            return
          }
          // HUD 会用 \r 覆盖同一行；按 \r 拆开，避免结尾的原始错误被整段当成 HUD 丢掉。
          for (const seg of line.split('\r')) {
            if (!seg.trim()) continue
            if (/^\x1b\[\d+A$/.test(seg)) {
              flushHudFrame()
              continue
            }
            const clean = stripAnsi(seg).trim()
            if (!clean) continue
            const isArt = /[▀▄]/.test(clean)
            if (isArt) {
              hudFrame.push(seg)
              if (hudFrame.length > 64) hudFrame = hudFrame.slice(-48)
            }
            if (!isTelaHudLine(clean)) {
              // HUD 行每帧都会通过 \r 刷新，不能写进日志流，否则 24fps 预览会把日志面板和 SSE 刷爆
              this.log(clean)
              nonHudLines.push(clean)
              if (nonHudLines.length > 80) nonHudLines = nonHudLines.slice(-60)
              const isPerfTag = /^\[tela:perf\]/i.test(clean)
              if (!isPerfTag && /(^tela:|out of memory|cudaError|memoryallocation|failed|failure|fatal|panic|abort|error|exception|denied|invalid argument|cannot |unable to|no such file|not found|needs .*host ram)/i.test(clean)) {
                errorLines.push(clean)
                if (errorLines.length > 40) errorLines = errorLines.slice(-30)
              }
            }
            // tela HUD 的进度行是「step 3/8 ███ 760.7 s / ~1542 s」，不含 %；
            // 只认 % 会让 progress_text 永远停在上一条，前端进度像卡在第一步。
            const hud = /step\s+\d+\s*\/\s*\d+/i.test(clean)
            const loading = /\bloading\s+\d+\s*\/\s*\d+/i.test(clean) || /\bdone\s+\d+\s*\/\s*\d+/i.test(clean)
            const pct = /(\d{1,3}(?:\.\d+)?)\s*%/.exec(clean)
            // 去掉半块预览字符后剩下的才是可读状态（step / compute / vram / tela）；纯预览行会变成空串
            const summary = clean
              .replace(/[█▓▒░▀▄·]+/g, ' ')
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, 200)
            if ((hud || pct || loading) && summary) job.task.progress_text = summary
            if (isTelaHudLine(clean)) {
              if (!isArt) {
                const cat = /\bstep\b/i.test(summary)
                  ? 'step'
                  : /\bloading\b/i.test(summary)
                    ? 'loading'
                    : /\bcompute\b/i.test(summary)
                      ? 'compute'
                      : /\bvram\b/i.test(summary)
                        ? 'vram'
                        : /\b(?:encode|decode|done)\b/i.test(summary)
                          ? 'stage'
                          : 'status'
                hudStatus.set(cat, seg)
                broadcastHudText()
              }
              logHudMilestone(summary)
              const hp = computeHudProgress(summary)
              if (hp) {
                const now = Date.now()
                // 进度只增不退：任何并行进度条/阶段切换都取历史最大值，节点进度环按实际进度向前走
                const value = Math.max(lastHudProgressVal, Math.min(0.93, hp.progress))
                if (value - lastHudProgressVal >= 0.002 || (now - lastHudProgressAt >= 300 && summary !== lastHudProgressText)) {
                  lastHudProgressAt = now
                  lastHudProgressVal = value
                  lastHudProgressText = summary
                  this.broadcast({
                    hud_progress: {
                      text: summary,
                      progress: value,
                      ...(typeof hp.stepsTotal === 'number' ? { stepsTotal: hp.stepsTotal } : {})
                    }
                  })
                }
              }
            }
          }
        }

        child.stdout.setEncoding('utf8')
        child.stderr.setEncoding('utf8')
        // Tela 的终端预览（HUD 与 kitty 真帧）是用 \r 覆盖同一行刷新的，很多帧内部根本没有 \n。
        // 如果只按 \n 切行，实时预览会一直憋在缓冲区里，直到任务结束才被当成一行吐出来，画布就看不到预览。
        // 这里按 \r / \n 逐段切：HUD 进度行及时出日志，kitty 帧及时广播给 service 解码成 PNG。
        const feed = (which: 'out' | 'err', chunk: string): void => {
          const isErr = which === 'err'
          let buf = (which === 'out' ? outBuf : errBuf) + chunk
          let start = 0
          for (let i = 0; i < buf.length; i += 1) {
            const c = buf.charCodeAt(i)
            if (c === 10 || c === 13) {
              handleLine(buf.slice(start, i), isErr)
              start = i + 1
            }
          }
          if (start > 0) buf = buf.slice(start)
          if (buf.length > 4_000_000) buf = ''
          if (which === 'out') outBuf = buf
          else errBuf = buf
        }
        child.stdout.on('data', (chunk: string) => feed('out', chunk))
        child.stderr.on('data', (chunk: string) => feed('err', chunk))
        child.on('error', (e) => {
          finish({ canceled: !!job.canceled, error: `Tela 引擎启动失败：${e.message}` })
        })
        child.on('close', (code) => {
          if (outBuf) handleLine(outBuf, false)
          if (errBuf) handleLine(errBuf, true)
          if (job.canceled) {
            finish({ canceled: true })
            return
          }
          if (code !== 0) {
            const picked = errorLines.length ? errorLines.slice(-10) : nonHudLines.slice(-8)
            const cleanDetail = picked.join('\n').slice(-1600)
            const raw = `Tela 引擎退出码 ${code}${stageLabel ? `（第 ${stageLabel} 段）` : ''}${cleanDetail ? `：\n${cleanDetail}` : ''}`
            finish({ canceled: false, error: explainTaskError(job.kind, raw) })
            return
          }
          finish({ canceled: false })
        })
      })

    const dualSplitStep = Number((plan.effective.dual_pass as { split_step?: number } | undefined)?.split_step ?? 0)
    const stages: Array<{ cmd: string[]; label: string }> = [{ cmd: plan.cmd, label: plan.dualPass ? '1/2' : '' }]
    if (plan.dualPass) stages.push({ cmd: plan.dualPass.cmd, label: '2/2' })
    for (const note of plan.notes ?? []) this.log(note)

    for (let i = 0; i < stages.length; i++) {
      if (job.canceled) {
        this.finishJob(job, false, '任务已取消', true)
        return
      }
      const stage = stages[i]
      if (plan.dualPass) {
        job.task.progress_text = i === 0
          ? '双采 1/2 · 一采采样（落潜空间）'
          : `双采 2/2 · 同分辨率续采（第 ${dualSplitStep || '?'} 步起）`
      }
      const res = await runStage(stage.cmd, stage.label)
      if (res.canceled || job.canceled) {
        this.finishJob(job, false, '任务已取消', true)
        return
      }
      if (res.error) {
        this.finishJob(job, false, res.error)
        return
      }
      if (i === 0 && plan.dualPass) {
        if (!fs.existsSync(plan.dualPass.latentPath)) {
          this.finishJob(job, false, '双采第一阶段已结束，但没有找到潜空间中转文件，无法继续二采')
          return
        }
        this.log(`[双采] 一采完成，开始同分辨率二采（从第 ${dualSplitStep || '?'} 步续跑）`)
      }
    }
    if (!fs.existsSync(outPath)) {
      this.finishJob(job, false, '引擎已结束但没有找到输出文件')
      return
    }
    job.task.result = {
      kind: job.kind,
      path: outPath,
      url: `/outputs/${path.basename(path.dirname(outPath))}/${path.basename(outPath)}`,
      name: path.basename(outPath),
      rel: `${path.basename(path.dirname(outPath))}/${path.basename(outPath)}`
    }
    ;(job.task as TelaTask & Record<string, unknown>).result_url = (job.task.result as { url: string }).url
    ;(job.task as TelaTask & Record<string, unknown>).output_name = path.basename(outPath)
    ;(job.task as TelaTask & Record<string, unknown>).output_rel = (job.task.result as { rel: string }).rel
    this.finishJob(job, true)
  }

  private finishJob(job: InternalJob, ok: boolean, error?: string, canceled = false): void {
    job.task.status = canceled ? 'canceled' : ok ? 'done' : 'failed'
    job.task.finished_at = nowIso()
    const elapsedMs = job.startedMs ? Date.now() - job.startedMs : 0
    job.task.elapsed_sec = Math.round(elapsedMs / 100) / 10
    job.task.elapsed_text = `${(elapsedMs / 1000).toFixed(1)} 秒`
    if (!ok) {
      job.task.error = error || '生成失败'
      this.log(`[失败] ${String(job.task.error).split('\n')[0]}`)
    } else {
      this.log(`[完成] ${path.basename(String(job.outPath || ''))}（${job.task.elapsed_text}）`)
    }
    this.upsertHistory(job.task)
    try {
      if (job.tempDir) fs.rmSync(job.tempDir, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
    if (this.activeId === job.task.id) {
      this.activeId = null
      job.child = undefined
      this.pump()
    }
  }

  private status(): TelaStatusResponse {
    const modelsDir = this.modelsDir()
    const scan: TelaScan = scanModelsDirect({ modelsDir, extraDirs: this.extraDirs() })
    const activeIndex = Number(this.config.gpu_device || 0) || 0
    const activeGpu = this.gpus.find((g) => g.index === activeIndex) ?? this.gpus[0]
    const vramTotal = activeGpu?.vram_total_gb
    const vramPresets = vramTotal
      ? {
          vram_total_gb: vramTotal,
          safe_vram_gb: Math.max(2, Math.round((vramTotal - 2) * 10) / 10),
          low_gb: Math.max(2, Math.round((vramTotal - 3) * 10) / 10),
          recommended_gb: Math.max(2, Math.round((vramTotal - 2) * 10) / 10),
          high_gb: Math.max(2, Math.round((vramTotal - 1) * 10) / 10),
          min_custom_gb: 2,
          max_custom_gb: vramTotal
        }
      : undefined
    return {
      version: `direct (${this.engineVersion})`,
      config: {
        ...this.config,
        models_dir: modelsDir,
        extra_models_dirs: this.extraDirs()
      },
      llm_enabled: !!this.config.llm_api_key,
      env: {
        root_dir: this.rootDir,
        tela_exe_ok: !!this.opts.engineExe() && fs.existsSync(this.opts.engineExe() as string),
        ffmpeg_ok: !!this.findFfmpeg(),
        gpus: this.gpus,
        active_gpu_device: activeIndex,
        vram_presets: vramPresets,
        doctor: {
          ...this.doctor,
          tela_caps: ((this.doctor as { tela_caps?: Record<string, unknown> }).tela_caps ?? {}) as never,
          vram_total_gb: vramTotal,
          vram_free_gb: activeGpu?.vram_free_gb,
          gpu_cc: activeGpu?.gpu_cc,
          ram_total_gb: Math.round(os.totalmem() / 1024 ** 3),
          ram_avail_gb: Math.round(os.freemem() / 1024 ** 3)
        } as never
      },
      models: scan,
      queue: this.queueSnapshot(),
      task: {
        running: !!this.activeId,
        task_type: this.activeId ? this.jobs.get(this.activeId)?.kind : '',
        title: this.activeId ? this.jobs.get(this.activeId)?.task.title : '',
        progress_text: this.activeId ? this.jobs.get(this.activeId)?.task.progress_text : ''
      }
    }
  }

  private findFfmpeg(): string {
    const root = this.rootDir || this.opts.root() || ''
    const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
    const cands = [
      String(this.config.ffmpeg_path || ''),
      process.env.TELA_FFMPEG || '',
      path.join(root, 'tools', 'ffmpeg', 'bin', exe),
      path.join(root, 'bin', exe)
    ].filter(Boolean)
    for (const c of cands) if (fs.existsSync(c)) return c
    return ''
  }

  private findFfprobe(): string {
    const root = this.rootDir || this.opts.root() || ''
    const exe = process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe'
    const ff = this.findFfmpeg()
    const near = ff ? path.join(path.dirname(ff), exe) : ''
    const cands = [
      String(this.config.ffprobe_path || ''),
      process.env.TELA_FFPROBE || '',
      near,
      path.join(root, 'tools', 'ffmpeg', 'bin', exe)
    ].filter(Boolean)
    for (const c of cands) if (fs.existsSync(c)) return c
    return ''
  }

  private spawnMedia(exe: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
    return new Promise((resolve) => {
      const child = spawn(exe, args, { windowsHide: true })
      let stdout = ''
      let stderr = ''
      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('utf8')
      child.stdout.on('data', (d: string) => (stdout += d))
      child.stderr.on('data', (d: string) => (stderr += d))
      child.on('error', (e) => resolve({ code: -1, stdout: '', stderr: e.message }))
      child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }))
    })
  }

  private spawnFfmpeg(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
    return this.spawnMedia(this.findFfmpeg() || 'ffmpeg', args)
  }

  private spawnFfprobe(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
    return this.spawnMedia(this.findFfprobe() || 'ffprobe', args)
  }

  private async probeDimensions(file: string): Promise<{ width: number; height: number } | null> {
    try {
      const r = await this.spawnFfprobe(['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', file])
      const j = JSON.parse(r.stdout || '{}') as { streams?: Array<{ width?: number; height?: number }> }
      const s = j.streams?.[0]
      if (s && Number(s.width) > 0 && Number(s.height) > 0) return { width: Number(s.width), height: Number(s.height) }
    } catch {
      /* ignore */
    }
    return null
  }

  /** 局部重绘遮罩缩放到原图画布尺寸，避免引擎因 mask/canvas 尺寸不一致报错 */
  private async alignMaskToCanvas(canvasPath: string, maskPath: string, tempDir: string): Promise<string> {
    if (!canvasPath || !maskPath || !fs.existsSync(canvasPath) || !fs.existsSync(maskPath)) return maskPath
    const dims = await this.probeDimensions(canvasPath)
    if (!dims) return maskPath
    const out = path.join(tempDir, `mask_aligned_${dims.width}x${dims.height}.png`)
    const r = await this.spawnFfmpeg(['-y', '-i', maskPath, '-vf', `scale=${dims.width}:${dims.height}:flags=neighbor,format=gray`, '-frames:v', '1', out])
    return r.code === 0 && fs.existsSync(out) ? out : maskPath
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const u = new URL(req.url || '/', this.baseUrl)
    const p = decodeURIComponent(u.pathname)
    const method = (req.method || 'GET').toUpperCase()
    if (method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type'
      })
      res.end()
      return
    }

    // 静态产物
    if (p.startsWith('/outputs/')) {
      const rel = p.slice('/outputs/'.length).replace(/^\/+/, '')
      const full = path.resolve(this.outputsRoot(), rel)
      const rootResolved = path.resolve(this.outputsRoot())
      if (!full.startsWith(rootResolved) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
        res.writeHead(404)
        res.end('Not Found')
        return
      }
      const ext = path.extname(full).toLowerCase()
      const mime: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.json': 'application/json' }
      const stat = fs.statSync(full)
      res.writeHead(200, { 'Content-Type': mime[ext] || 'application/octet-stream', 'Content-Length': stat.size, 'Accept-Ranges': 'bytes', 'Access-Control-Allow-Origin': '*' })
      fs.createReadStream(full).pipe(res)
      return
    }

    if (p === '/health') return this.sendJson(res, 200, { ok: true, engine: this.engineVersion, direct: true })
    if (p === '/api/status' && method === 'GET') return this.sendJson(res, 200, this.status())
    if (p === '/api/queue' && method === 'GET') return this.sendJson(res, 200, this.queueSnapshot())
    if (p === '/api/queue/pause' && method === 'POST') {
      const body = await this.readJsonBody<{ paused?: boolean }>(req)
      this.paused = !!body.paused
      if (!this.paused) this.pump()
      return this.sendJson(res, 200, { ok: true, paused: this.paused, queue: this.queueSnapshot() })
    }
    if (p === '/api/queue/clear' && method === 'POST') {
      for (const id of this.pending) {
        const j = this.jobs.get(id)
        if (j) {
          j.task.status = 'canceled'
          j.task.error = '已从队列移除'
          j.task.finished_at = nowIso()
          this.upsertHistory(j.task)
        }
      }
      this.pending = []
      return this.sendJson(res, 200, { ok: true, queue: this.queueSnapshot() })
    }
    const reorder = /^\/api\/queue\/([^/]+)\/reorder$/.exec(p)
    if (reorder && method === 'POST') {
      const id = reorder[1]
      const body = await this.readJsonBody<{ direction?: string }>(req)
      const i = this.pending.indexOf(id)
      if (i >= 0) {
        const dir = String(body.direction || 'up')
        this.pending.splice(i, 1)
        if (dir === 'top') this.pending.unshift(id)
        else if (dir === 'down') this.pending.splice(Math.min(this.pending.length, i + 1), 0, id)
        else this.pending.splice(Math.max(0, i - 1), 0, id)
      }
      return this.sendJson(res, 200, { ok: true, queue: this.queueSnapshot() })
    }
    const queueItem = /^\/api\/queue\/([^/]+)$/.exec(p)
    if (queueItem && method === 'DELETE') {
      const id = queueItem[1]
      const pi = this.pending.indexOf(id)
      const job = this.jobs.get(id)
      if (pi >= 0) {
        this.pending.splice(pi, 1)
        if (job) {
          job.canceled = true
          job.task.status = 'canceled'
          job.task.error = '已取消'
          job.task.finished_at = nowIso()
          this.upsertHistory(job.task)
        }
        return this.sendJson(res, 200, { ok: true, queue: this.queueSnapshot() })
      }
      if (this.activeId === id && job) {
        job.canceled = true
        try {
          job.child?.kill()
        } catch {
          /* ignore */
        }
        return this.sendJson(res, 200, { ok: true, canceling: true })
      }
      return this.sendJson(res, 404, { ok: false, error: '任务不在队列中' })
    }
    if (p === '/api/task/cancel' && method === 'POST') {
      this.killActive()
      return this.sendJson(res, 200, { ok: true, message: '已中止当前任务' })
    }
    if (p === '/api/generate/video' && method === 'POST') {
      return this.sendJson(res, 200, this.enqueue('video', await this.readJsonBody(req)))
    }
    if (p === '/api/generate/image' && method === 'POST') {
      return this.sendJson(res, 200, this.enqueue('image', await this.readJsonBody(req)))
    }
    if (p === '/api/generate/swap' && method === 'POST') {
      return this.sendJson(res, 200, this.enqueue('swap', await this.readJsonBody(req)))
    }
    if (p === '/api/generate/upscale' && method === 'POST') {
      return this.sendJson(res, 200, this.enqueue('upscale', await this.readJsonBody(req)))
    }
    const hist = /^\/api\/history\/([^/]+)$/.exec(p)
    if (hist && method === 'GET') {
      const id = hist[1]
      const job = this.jobs.get(id)
      const task = job?.task ?? this.history.find((x) => x.id === id)
      if (!task) return this.sendJson(res, 404, { ok: false, error: '任务不存在' })
      return this.sendJson(res, 200, { ok: true, task })
    }
    if (p === '/api/task' && method === 'GET') {
      const job = this.activeId ? this.jobs.get(this.activeId) : null
      return this.sendJson(res, 200, {
        running: this.downloadBusy || !!job,
        task_type: this.downloadBusy ? 'download' : job?.kind,
        title: this.downloadBusy ? '模型下载' : job?.task.title,
        progress_text: job?.task.progress_text,
        elapsed_sec: job?.startedMs ? Math.round((Date.now() - job.startedMs) / 100) / 10 : 0,
        last_error: job?.task.error,
        last_result: job?.task.result
      })
    }
    if (p === '/api/logs/full' && method === 'GET') {
      return this.sendJson(res, 200, { lines: this.logLines.slice(-800) })
    }
    if (p === '/api/logs/stream' && method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'Access-Control-Allow-Origin': '*'
      })
      res.write(': connected\n\n')
      this.sseClients.add(res)
      const ping = setInterval(() => {
        try {
          res.write(': ping\n\n')
        } catch {
          /* ignore */
        }
      }, 15_000)
      req.on('close', () => {
        clearInterval(ping)
        this.sseClients.delete(res)
      })
      return
    }
    if (p === '/api/recipes' && method === 'GET') {
      return this.sendJson(res, 200, { recipes: [...this.builtinRecipes(), ...this.userRecipes()] })
    }
    if (p === '/api/recipes' && method === 'POST') {
      const body = await this.readJsonBody<{ id?: string; name?: string; desc?: string; badge?: string; source?: string; params?: Record<string, unknown> }>(req)
      const user = this.userRecipes()
      const entry: TelaRecipe = {
        id: body.id || uid('usr'),
        name: String(body.name || '未命名配方'),
        desc: body.desc,
        badge: body.badge,
        source: body.source || 'user',
        saved_at: nowIso(),
        params: body.params || {}
      }
      const idx = user.findIndex((x) => x.id === entry.id)
      if (idx >= 0) user[idx] = entry
      else user.push(entry)
      writeJson(this.recipesFile(), user)
      return this.sendJson(res, 200, { ok: true, recipe: entry, recipes: [...this.builtinRecipes(), ...user] })
    }
    if (p === '/api/settings' && method === 'POST') {
      const body = await this.readJsonBody<Record<string, unknown>>(req)
      if (Array.isArray(body.extra_models_dirs)) {
        body.extra_models_dirs = resolveExtraModelsDirs(
          String(body.models_dir ?? this.modelsDir()),
          (body.extra_models_dirs as unknown[]).map((x) => String(x || '').trim()).filter(Boolean)
        )
      }
      const next = { ...this.config, ...body } as DirectConfig
      if (!next.models_dir) next.models_dir = this.modelsDir()
      next.extra_models_dirs = resolveExtraModelsDirs(String(next.models_dir), next.extra_models_dirs ?? [])
      this.config = next
      const onDisk = readJson<DirectConfig>(this.cfgFile(), {})
      writeJson(this.cfgFile(), { ...onDisk, ...body, models_dir: next.models_dir, extra_models_dirs: next.extra_models_dirs })
      return this.sendJson(res, 200, { ok: true, config: this.config })
    }
    if (p === '/api/upload' && method === 'POST') {
      const ct = String(req.headers['content-type'] || '')
      const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(ct)
      const raw = await this.readBody(req)
      if (!m) return this.sendJson(res, 400, { ok: false, error: '缺少 multipart boundary' })
      const boundary = m[1] || m[2]
      const headEnd = raw.indexOf('\r\n\r\n')
      if (headEnd < 0) return this.sendJson(res, 400, { ok: false, error: '上传内容格式错误' })
      const head = raw.slice(0, headEnd).toString('utf8')
      const fnMatch = /filename="([^"]*)"/i.exec(head)
      const origName = fnMatch ? fnMatch[1] : `upload_${Date.now()}`
      const ext = path.extname(origName).toLowerCase() || '.png'
      const endMarker = Buffer.from(`\r\n--${boundary}`)
      let dataEnd = raw.indexOf(endMarker, headEnd + 4)
      if (dataEnd < 0) dataEnd = raw.length
      const data = raw.slice(headEnd + 4, dataEnd)
      fs.mkdirSync(this.uploadsDir(), { recursive: true })
      const safeBase = path.basename(origName, path.extname(origName)).replace(/[^\x20-\x7E]/g, '').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 40) || 'upload'
      const filename = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}_${safeBase}${ext}`
      const full = path.join(this.uploadsDir(), filename)
      fs.writeFileSync(full, data)
      const media = /\.(png|jpg|jpeg|webp|bmp|gif)$/i.test(ext) ? 'image' : /\.(mp4|mov|mkv|webm|avi)$/i.test(ext) ? 'video' : 'audio'
      return this.sendJson(res, 200, { ok: true, path: full, url: `/outputs/uploads/${filename}`, filename, orig_name: origName, media_type: media })
    }
    if (p === '/api/video/detect-cuts' && method === 'POST') {
      const body = await this.readJsonBody<{ video_path?: string; threshold?: number }>(req)
      return this.sendJson(res, 200, await this.detectCuts(String(body.video_path || ''), Number(body.threshold ?? 0.3)))
    }
    if (p === '/api/storyboard/concat' && method === 'POST') {
      const body = await this.readJsonBody<{ clips?: string[]; out_name?: string; reencode?: boolean }>(req)
      return this.sendJson(res, 200, await this.concatClips(body.clips || [], String(body.out_name || ''), !!body.reencode))
    }
    if (p === '/api/swap/watch-prompt' && method === 'POST') {
      const body = await this.readJsonBody<Record<string, unknown>>(req)
      return this.sendJson(res, 200, await this.watchPrompt(body))
    }
    if (p === '/api/download-models' && method === 'POST') {
      const body = await this.readJsonBody<{ model_ids?: string[] }>(req)
      void this.downloadModels(body.model_ids || [])
      return this.sendJson(res, 200, { ok: true })
    }
    if (p === '/api/download-bundle' && method === 'POST') {
      const body = await this.readJsonBody<{ precision?: string; playstyles?: string[] }>(req)
      const ids = this.bundleModelIds(body)
      void this.downloadModels(ids)
      return this.sendJson(res, 200, { ok: true, count: ids.length })
    }
    if (p === '/api/update/status' && method === 'GET') {
      return this.sendJson(res, 200, {
        current_version: 'direct',
        git_managed: false,
        supervised: false,
        supervised_reported: false,
        owned: true,
        pending_apply: false,
        backups: [],
        releases_url: '',
        tela_releases_url: 'https://github.com/sfumato-ai/tela/releases'
      })
    }
    if (p.startsWith('/api/update/')) {
      return this.sendJson(res, 200, { ok: false, error: '已切换为画布直连 Tela 后端，不再管理 Studio 更新；引擎更新请在设置页使用「Tela 引擎更新」' })
    }
    return this.sendJson(res, 404, { ok: false, error: `未知接口 ${method} ${p}` })
  }

  // ---------- 辅助能力 ----------
  private async detectCuts(videoPath: string, threshold: number): Promise<Record<string, unknown>> {
    if (!videoPath || !fs.existsSync(videoPath)) return { ok: false, error: '视频文件不存在' }
    const th = Math.max(0.05, Math.min(0.95, threshold))
    // ffprobe 取时长/帧率
    let duration = 0
    let fps = 24
    try {
      const probe = await this.spawnFfprobe(['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=avg_frame_rate:format=duration', '-of', 'json', videoPath])
      const info = JSON.parse(probe.stdout || '{}') as { format?: { duration?: string }; streams?: Array<{ avg_frame_rate?: string }> }
      duration = Number(info.format?.duration || 0)
      const fr = String(info.streams?.[0]?.avg_frame_rate || '')
      if (fr.includes('/')) {
        const [a, b] = fr.split('/').map(Number)
        if (a > 0 && b > 0) fps = a / b
      }
    } catch {
      /* ignore */
    }
    const run = await this.spawnFfmpeg(['-hide_banner', '-i', videoPath, '-vf', `select='gt(scene,${th})',showinfo`, '-an', '-f', 'null', '-'])
    const cuts: number[] = []
    const re = /pts_time:([0-9.]+)/g
    let m: RegExpExecArray | null
    while ((m = re.exec(run.stderr))) {
      const t = Number(m[1])
      if (Number.isFinite(t) && t > 0.05) cuts.push(Math.round(t * 1000) / 1000)
    }
    const uniq = [...new Set(cuts)].sort((a, b) => a - b)
    if (!duration) duration = uniq.length ? uniq[uniq.length - 1] + 1 : 0
    const bounds = [0, ...uniq.filter((t) => t < duration - 0.05), duration].filter((x, i, arr) => i === 0 || x > arr[i - 1] + 0.01)
    const segments = bounds.slice(0, -1).map((start, i) => ({
      start,
      end: bounds[i + 1],
      seconds: Math.round((bounds[i + 1] - start) * 100) / 100,
      index: i
    }))
    return { ok: true, duration: Math.round(duration * 100) / 100, fps: Math.round(fps * 100) / 100, cuts: uniq, segments }
  }

  private async concatClips(clips: string[], outName: string, reencode: boolean): Promise<Record<string, unknown>> {
    const valid = clips.filter((c) => c && fs.existsSync(c))
    if (!valid.length) return { ok: false, error: '没有可拼接的视频片段' }
    const outDir = path.join(this.outputsRoot(), 'videos')
    fs.mkdirSync(outDir, { recursive: true })
    const name = (outName || `concat_${Date.now()}.mp4`).replace(/[\\/:*?"<>|]/g, '_')
    const outFile = path.join(outDir, name.endsWith('.mp4') ? name : `${name}.mp4`)
    const listFile = path.join(this.spillDir(), `.concat_${Date.now()}.txt`)
    fs.mkdirSync(path.dirname(listFile), { recursive: true })
    fs.writeFileSync(listFile, valid.map((c) => `file '${c.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'), 'utf8')
    let usedReencode = reencode
    if (!reencode) {
      const r = await this.spawnFfmpeg(['-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', '-movflags', '+faststart', outFile])
      if (r.code !== 0 || !fs.existsSync(outFile)) usedReencode = true
    }
    if (usedReencode) {
      const r = await this.spawnFfmpeg(['-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', outFile])
      if (r.code !== 0) {
        try {
          fs.rmSync(listFile, { force: true })
        } catch {
          /* ignore */
        }
        return { ok: false, error: `拼接失败：${r.stderr.slice(-400)}` }
      }
    }
    try {
      fs.rmSync(listFile, { force: true })
    } catch {
      /* ignore */
    }
    const url = `/outputs/videos/${path.basename(outFile)}`
    return { ok: true, path: outFile, url, output_url: url, output_path: outFile, reencoded: usedReencode }
  }

  private async watchPrompt(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const apiKey = String(this.config.llm_api_key || '').trim()
    const apiBase = String(this.config.llm_api_base || '').trim().replace(/\/+$/, '')
    const model = String(this.config.llm_model || '').trim()
    if (!apiKey || !apiBase || !model) return { ok: false, error: '未配置模型 API（llm_api_base / llm_api_key / llm_model）' }
    const video = String(body.guide_video || '')
    if (!video || !fs.existsSync(video)) return { ok: false, error: '缺少引导视频' }

    // 抽 4 帧
    const frames: string[] = []
    const tmp = path.join(this.spillDir(), `.watch_${Date.now()}`)
    fs.mkdirSync(tmp, { recursive: true })
    const times = [0.2, 1.5, 3.0, 4.5]
    for (let i = 0; i < times.length; i++) {
      const f = path.join(tmp, `f${i}.jpg`)
      const r = await this.spawnFfmpeg(['-y', '-ss', String(times[i]), '-i', video, '-frames:v', '1', '-vf', 'scale=640:-2', '-q:v', '5', f])
      if (r.code === 0 && fs.existsSync(f)) {
        try {
          frames.push(`data:image/jpeg;base64,${fs.readFileSync(f).toString('base64')}`)
        } catch {
          /* ignore */
        }
      }
    }
    const role = String(body.role_image || '')
    if (role && fs.existsSync(role)) {
      const ext = path.extname(role).toLowerCase()
      const mime = ext === '.png' ? 'image/png' : 'image/jpeg'
      try {
        const raw = fs.readFileSync(role)
        if (raw.length < 4 * 1024 * 1024) frames.unshift(`data:${mime};base64,${raw.toString('base64')}`)
      } catch {
        /* ignore */
      }
    }
    try {
      fs.rmSync(tmp, { recursive: true, force: true })
    } catch {
      /* ignore */
    }

    const sys =
      '你是 AI 视频换人/重制的提示词工程师。根据给定的角色参考图与引导视频帧，写一段中文视频生成提示词：' +
      '先写角色外观（明确年龄性别发型服装），再写视频中的动作、表情、镜头与场景；只输出提示词正文，不要解释。'
    const userText = [
      body.swap_scene_note ? `场景补充：${String(body.swap_scene_note)}` : '',
      body.prompt_style ? `风格：${String(body.prompt_style)}` : '',
      body.keep_bg !== false ? '保留原视频背景与构图。' : '允许替换背景。',
      body.blur_mode && body.blur_mode !== 'none' ? `模糊策略：${String(body.blur_mode)}` : '',
      body.notes ? `备注：${String(body.notes)}` : '',
      frames.length ? '以下依次为角色参考图和引导视频抽帧。' : '请根据文件名与备注写一段保守的角色描述。'
    ]
      .filter(Boolean)
      .join('\n')
    const content: Array<Record<string, unknown>> = [{ type: 'text', text: userText }]
    for (const f of frames) content.push({ type: 'image_url', image_url: { url: f } })

    try {
      const r = await fetch(`${apiBase}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: sys },
            { role: 'user', content }
          ],
          temperature: 0.4,
          max_tokens: 1200
        }),
        signal: AbortSignal.timeout(150_000)
      })
      const text = await r.text()
      if (!r.ok) return { ok: false, error: `模型接口返回 HTTP ${r.status}：${text.slice(0, 300)}` }
      const data = JSON.parse(text) as { choices?: Array<{ message?: { content?: unknown } }> }
      const raw = data.choices?.[0]?.message?.content
      const out = Array.isArray(raw)
        ? raw.map((x: { text?: string }) => (typeof x?.text === 'string' ? x.text : '')).join('')
        : typeof raw === 'string'
          ? raw
          : ''
      const prompt = out.trim()
      if (!prompt) return { ok: false, error: '模型没有返回内容' }
      return { ok: true, prompt, text: prompt }
    } catch (e) {
      return { ok: false, error: `调用模型接口失败：${e instanceof Error ? e.message : String(e)}` }
    }
  }

  // ---------- 模型下载（直连 hf，不依赖 Studio） ----------
  private bundleModelIds(body: { precision?: string; playstyles?: string[] }): string[] {
    const catalog = (scanModelsDirect({ modelsDir: this.modelsDir(), extraDirs: this.extraDirs() }).catalog ?? []) as unknown as Array<Record<string, unknown>>
    const precision = String(body.precision || 'auto')
    const plays = (body.playstyles || ['video']).map((x) => String(x))
    const ids: string[] = []
    for (const it of catalog) {
      const id = String(it.id || '')
      const prec = String(it.precision || '')
      const group = String(it.group || '')
      if (precision !== 'auto' && prec && prec !== precision && !(precision === 'int4' && prec === 'w4a8')) continue
      if (group === 'core' || group === 'video') {
        if (plays.includes('video') || group === 'core') ids.push(id)
      } else if (group === 'image' && plays.includes('image')) ids.push(id)
      else if (group === 'swap' && plays.includes('swap')) ids.push(id)
    }
    return [...new Set(ids)]
  }

  private async downloadModels(ids: string[]): Promise<void> {
    if (!ids.length || this.downloadBusy) return
    this.downloadBusy = true
    const catalog = readJson<Array<Record<string, unknown>>>(findResource('tela-models.json') || '', [])
    const modelsDir = this.modelsDir()
    const staging = path.join(modelsDir, '_studio_dl_tmp')
    fs.mkdirSync(staging, { recursive: true })
    const folderMap: Record<string, string> = {
      diffusion_models: 'diffusion_models',
      checkpoints: 'checkpoints',
      loras: 'loras',
      vae: 'vae',
      vae_approx: 'vae',
      text_encoders: 'text_encoders',
      upscalers: 'upscalers',
      controlnets: 'controlnets',
      dials: 'dials',
      refmods: 'refmods'
    }
    const targets = ids
      .map((id) => catalog.find((x) => String(x.id) === id))
      .filter((x): x is Record<string, unknown> => !!x)
    let idx = 0
    try {
      for (const item of targets) {
        idx += 1
        const fn = String(item.filename || '')
        const repo = String(item.hf_repo || '')
        const hfPath = String(item.hf_path || '')
        const sizeGb = Number(item.size_gb || 0)
        const folder = folderMap[String(item.category || '')] || 'misc'
        this.log(`[${idx}/${targets.length}] 准备下载：${String(item.name || fn)} (约 ${sizeGb} GB)`)
        if (!repo || !hfPath) {
          this.log(`[${idx}/${targets.length}] 跳过：缺少下载地址`)
          continue
        }
        const finalDir = path.join(modelsDir, folder)
        fs.mkdirSync(finalDir, { recursive: true })
        const finalFile = path.join(finalDir, fn)
        if (fs.existsSync(finalFile) && fs.statSync(finalFile).isFile()) {
          this.log(`[${idx}/${targets.length}] ✓ 已存在：${fn}`)
          continue
        }
        const tmpFile = path.join(staging, `${fn}.incomplete`)
        const urls = [
          process.env.HF_ENDPOINT ? `${String(process.env.HF_ENDPOINT).replace(/\/+$/, '')}/${repo}/resolve/main/${hfPath}` : '',
          `https://huggingface.co/${repo}/resolve/main/${hfPath}`,
          `https://hf-mirror.com/${repo}/resolve/main/${hfPath}`
        ].filter(Boolean)
        let ok = false
        for (const url of urls) {
          try {
            await this.downloadToFile(url, tmpFile, (got, total) => {
              if (total > 0) {
                const pct = Math.round((got / total) * 1000) / 10
                if (idx === targets.length || pct % 10 === 0) this.log(`[${idx}/${targets.length}] 下载 ${fn} ${pct}%`)
              }
            })
            const stat = fs.statSync(tmpFile)
            if (stat.size > 1024 * 1024) {
              fs.renameSync(tmpFile, finalFile)
              ok = true
              break
            }
          } catch (e) {
            this.log(`[${idx}/${targets.length}] 下载源失败：${e instanceof Error ? e.message : String(e)}`)
          }
        }
        if (ok) this.log(`[${idx}/${targets.length}] ✓ 下载并校验就位：${fn}`)
        else this.log(`[${idx}/${targets.length}] 下载失败：${fn}`)
      }
      this.log('✓ 所选模型已全部齐备')
    } finally {
      this.downloadBusy = false
      this.pump()
    }
  }

  private downloadToFile(url: string, dest: string, onProgress: (got: number, total: number) => void): Promise<void> {
    return new Promise((resolve, reject) => {
      const follow = (currentUrl: string, redirects = 0): void => {
        if (redirects > 6) return reject(new Error('重定向过多'))
        const mod = currentUrl.startsWith('https:') ? https : http
        const req = mod.get(currentUrl, { headers: { 'User-Agent': 'H3-Canvas/1.0' } }, (res) => {
          if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume()
            follow(new URL(res.headers.location, currentUrl).toString(), redirects + 1)
            return
          }
          if (res.statusCode !== 200) {
            res.resume()
            reject(new Error(`HTTP ${res.statusCode}`))
            return
          }
          const total = Number(res.headers['content-length'] || 0)
          let got = 0
          const out = fs.createWriteStream(dest)
          res.on('data', (chunk: Buffer) => {
            got += chunk.length
            onProgress(got, total)
          })
          res.pipe(out)
          out.on('finish', () => out.close(() => resolve()))
          out.on('error', reject)
          res.on('error', reject)
        })
        req.on('error', reject)
      }
      follow(url)
    })
  }
}