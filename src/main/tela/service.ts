import path from 'node:path'
import { app } from 'electron'
import { existsSync, readFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type { TelaEvent, TelaGenerateArgs } from '@shared/ipc'
import type { Asset, BackendStatus, Job, NodeGen } from '@shared/types'
import type { TelaCaps } from '@shared/tela'
import { mergeTelaCaps } from './caps'
import { defaultGen } from '../store'
import type { TelaClient } from './client'
import {
  buildImageRequest,
  buildSwapRequest,
  buildUpscaleRequest,
  buildVideoRequest,
  type GlobalEngineCli,
  type RefBundle
} from './mapping'
import { hudToPng, kittyToPng, type HudImage } from './preview'
import {
  detectForkFamily,
  forkEnginePath,
  listForkModelFiles,
  runForkImage,
  type ForkFamily,
  type ModelFileGroups
} from './forkImage'
import type { Repo } from '../repo'
import { resolveModelsDir } from '../modelDir'
import { toSingleFigureRef } from './charSheet'
import { explainTaskError } from './errors'

const uid = (prefix: string): string => `${prefix}_${Math.random().toString(36).slice(2, 10)}`

export interface TelaRuntimeConfig {
  autoUploadRefs: boolean
  pollMs: number
  timeoutMs: number
  engineCli?: GlobalEngineCli
  /** Tela 安装根（fork 引擎在 <root>/fork 下）；未安装时返回 null */
  forkRoot?: () => string | null
  /** 模型目录（fork 引擎直连时用它找 checkpoint / 文本编码器 / VAE）；传函数可跟随设置页实时变化 */
  modelsDir?: string | (() => string)
  /** 附加只读模型目录（自定义模型路径） */
  extraModelsDirs?: () => string[]
  /** FFmpeg 可执行文件（视频参考图预处理用，例如裁出人物设定图的单人视图） */
  ffmpegPath?: () => Promise<string> | string
}

/**
 * Tela 通道编排：节点参数 → 请求体 → 提交 → 轮询队列/历史 → 产物落盘为项目资产 → 事件回写节点。
 * 这是「生成模型 + 工作流接口」的唯一入口，ComfyUI 通道后续按同一 Job/TelaEvent 形状接入。
 */
export class TelaService {
  private timers = new Map<string, NodeJS.Timeout>()
  /** 画布级任务队列：同一时间只执行一个 Tela 任务（H3 官方管线与 fork 引擎共用） */
  private activeJobId: string | null = null
  private activeController: AbortController | null = null
  /** 官方远端任务轮询结束回调：取消/完成时释放队列占用 */
  private pollDone = new Map<string, () => void>()
  private disposed = false
  /** 服务启动时刻：只对账本次启动前遗留的任务，不误伤启动后刚提交的新任务 */
  private readonly startedAt = Date.now()
  private streamOff: (() => void) | null = null
  private lastPreviewAt = 0
  /** 与「设置 → 实时预览解码」同一份 Studio 配置（/api/status 的 config.preview_mode），不另设工作台预览档位 */
  private previewMode = 'auto'
  private kittyParts: string[] = []
  private kittyBytes = 0
  /** 哪个节点已经收到过 kitty 真帧：该任务不再用 HUD 字符画兜底，避免 160×8 的进度条纹覆盖真画面 */
  private kittySeenFor = ''
  /** 当前任务预览画质护栏：只允许清晰度不下降；kitty 真帧出现后禁止回退到 ANSI HUD 字符画 */
  private previewQuality = { jobId: '', nodeId: '', area: 0, kitty: false }
  private logSubs = 0
  /** fork 引擎日志尾部：日志面板打开时通过 logsFull 补回启动/心跳行（Tela 自己的日志文件不收录 fork 引擎） */
  private forkLogLines: string[] = []
  /** 任务未指定画幅时，用首帧比例锁定预览取景 */
  private ratioLock: number | undefined
  /**
   * 当前真正在 Studio 里渲染的本地任务（以 /api/queue 返回的 active.id 与 remoteId 对账为准）。
   * 预览/HUD 只能挂到它身上：以前取「最新创建的 running/queued 任务」，一旦在 A 渲染期间又提交了 B（排队），
   * 预览会挂到 B 的节点上，看起来就是「新任务的预览窗里出现了上一个任务的残像」。
   */
  private previewJob: Job | null = null
  /** 直连后端的实时 HUD 进度（300ms 级），供节点进度环/工作台显示；轮询读数时优先采用它避免回跳 */
  private liveProgress: { jobId: string; value: number; text: string; stepsTotal?: number; at: number } | null = null
  /** 每个任务已经通知给界面的最大进度：HUD 与轮询两路读数统一取历史最大值，保证进度只进不退 */
  private progressSeen = new Map<string, number>()
  /** 日志面板 HUD 状态行节流：字符预览不再下发，只保留进度条/状态摘要 */
  private lastHudLogAt = 0

  constructor(
    private client: TelaClient,
    private repo: Repo,
    private emit: (e: TelaEvent) => void,
    private runtime: () => TelaRuntimeConfig,
    /** 主进程给界面的一句提示（不绑任务），能力位不满足之类的运维提醒用它 */
    private notice: (text: string, level?: 'ok' | 'error') => void = () => undefined
  ) {}

  /** 订阅 Tela 实时流：预览帧（kitty 真帧优先，退回 HUD 字符画）→ PNG；line → 日志行 */
  private ensureStream(): void {
    if (this.streamOff) return
    this.streamOff = this.client.streamLogs((ev) => {
      const hudText = ev['hud_text']
      // 只有日志面板打开（logSubs>0）才需要把 HUD 状态行发给界面；关闭时不再无意义地跨 IPC 传帧。
      // 同时过滤掉含半块字符（▀▄）的字符画预览行——画面预览只保留画布节点/工作台那条，日志里只看字符进度条。
      if (Array.isArray(hudText) && this.logSubs > 0) {
        const nowHud = Date.now()
        if (nowHud - this.lastHudLogAt >= 120) {
          this.lastHudLogAt = nowHud
          const rows = (hudText as unknown[]).map((x) => String(x)).filter((l) => !/[▀▄]/.test(l))
          if (rows.length) this.emit({ jobId: '', nodeId: '', type: 'hud', hudLines: rows })
        }
      }
      const hp = ev['hud_progress'] as { text?: unknown; progress?: unknown; stepsTotal?: unknown } | undefined
      if (hp && this.previewJob) {
        const raw = Number(hp.progress)
        if (Number.isFinite(raw)) {
          const pj = this.previewJob
          const text = String(hp.text || '生成中')
          const stepsTotal = typeof hp.stepsTotal === 'number' ? hp.stepsTotal : undefined
          const prev = this.progressSeen.get(pj.id) ?? -1
          const value = Math.max(prev < 0 ? 0 : prev, Math.min(0.99, raw))
          this.liveProgress = { jobId: pj.id, value, text, stepsTotal, at: Date.now() }
          if (prev < 0 || value > prev + 0.001) {
            this.progressSeen.set(pj.id, value)
            this.emit({
              jobId: pj.id,
              nodeId: pj.nodeId ?? '',
              type: 'progress',
              progress: value,
              message: text,
              ...(stepsTotal ? { stepsTotal } : {})
            })
          }
        }
      }
      let frame: HudImage | null = null
      const line = ev['line']
      // Studio 把 kitty 帧走独立字段（kitty）逐块下发：一帧会切成上百块、每块一行。
      // 只在收尾块（m=0）到达时拼一次整帧，避免每来一块就把几百 KB 全量重扫。
      const kittyChunk =
        typeof ev['kitty'] === 'string' && ev['kitty'].includes('\x1b_G')
          ? ev['kitty']
          : typeof line === 'string' && line.includes('\x1b_G')
            ? line
            : ''
      if (kittyChunk) {
        // 这类行绝不能进日志面板，几百 KB 的 base64 会把 UI 撑死
        this.kittyParts.push(kittyChunk)
        this.kittyBytes += kittyChunk.length
        // 兜底：攒到上限还没等到收尾块，丢掉最早的块，避免无限增长
        while (this.kittyBytes > 16 * 1024 * 1024 && this.kittyParts.length > 1) {
          this.kittyBytes -= this.kittyParts.shift()!.length
        }
        // 收尾块的 params 只有 `m=0`（紧跟在 ESC_G 后面，前面既不是逗号也不是分号），
        // 首块才带 s=/v=/f=。所以必须认 `\x1b_Gm=0` 这种形态，否则一整帧永远进不了解码。
        const finished = /(?:\x1b_G|[;,])m=0(?:[;,]|$)/.test(kittyChunk) || !/m=\d/.test(kittyChunk)
        if (finished) {
          frame = kittyToPng(this.kittyParts.join('\n'))
          // 收尾块一定清空：留着残块会把下一帧的头拼到旧尾巴上
          this.kittyParts = []
          this.kittyBytes = 0
        }
      } else if (typeof line === 'string' && line.trim() && this.kittyParts.length === 0) {
        this.emit({ jobId: '', nodeId: '', type: 'logline', line })
      }

      // 跟随 Studio 保存的 preview_mode 控制转帧节流：24fps 档不再被旧的 8fps 上限压慢
      const now = Date.now()
      if (frame) {
        if (now - this.lastPreviewAt < this.previewMinInterval()) return
        this.lastPreviewAt = now
        this.kittySeenFor = this.activeNodeId()
        this.emitPreview(frame, true)
        return
      }
      const lines = ev['hud_lines']
      if (!Array.isArray(lines) || lines.length === 0) return
      // 这条任务已经出过 kitty 真帧：HUD 只能给出 40×12 的进度条字符画，放大到节点就是一片渐变，
      // 绝不能让它盖掉真画面。换任务（nodeId 变了）自动恢复兜底，老引擎只发字符画时仍然有预览。
      const activeId = this.activeNodeId()
      if (activeId && this.kittySeenFor === activeId) return
      // Studio 原生 ANSI HUD：每帧 40 列 × 12 行真彩半块字符（TAEH3 解码后约 80×48 像素）。
      // 4 MP 这类大画幅在采样期间引擎只发暗棋盘占位（亮度跨度约 9，hudToPng 会标 blank 丢掉），
      // 真正的 TAEH3 帧要到采样末尾才随 ANSI 出现；这里不再按 MP 丢弃，全部交给 hudToPng 判定。
      // （画布侧另有 venv 层的预览桥；kitty 真帧到达时走上面的 kitty 分支 / 下面的扫描行分支）
      // Studio 广播的是整屏 hud_lines，kitty 真帧（\x1b_G…\x1b\）就藏在其中一行里，
      // 一行即一张完整图（m=1 分块全在同一行）。取最后一条含 APC 的行＝最新帧。
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        const l = lines[i]
        if (typeof l === 'string' && l.includes('\x1b_G')) {
          const f = kittyToPng(l)
          if (f) {
            if (now - this.lastPreviewAt < this.previewMinInterval()) return
            this.lastPreviewAt = now
            this.emitPreview(f, true)
            return
          }
          break
        }
      }
      if (now - this.lastPreviewAt < this.previewMinInterval()) return
      this.lastPreviewAt = now
      const ratio = this.previewRatio()
      const img = hudToPng(lines as string[], ratio)
      // 进度/状态帧只有 1–3 行块字符（高 ≤ 12 像素）；带画面的原生 HUD 是 12 行，
      // 按 16:9 / 21:9 画幅裁切后仍有 36–44 像素高。阈值取 24：挡住纯进度条纹，不误杀画面帧。
      if (!img || img.height < 24) return
      // 任务没给明确画幅（auto）时，用首帧比例锁定，后续帧都按同一取景比裁，避免逐帧变形
      if (!ratio && !this.ratioLock) this.ratioLock = img.width / img.height
      this.emitPreview(img)
    })
  }

  /** 由 Studio 的 preview_mode 推导最小转帧间隔：24fps ≈ 41.7ms，12fps ≈ 83.3ms；linear/off 维持较慢刷新 */
  private previewMinInterval(): number {
    const pm = String(this.previewMode || 'auto').toLowerCase()
    if (pm === 'taeh3_24') return 38
    if (pm === 'taeh3_12' || pm === 'auto') return 82
    return 110
  }

  /** 把一帧图挂到当前在跑的节点上 */
  private emitPreview(img: HudImage, fromKitty = false): void {
    const job = this.previewJob
    const nodeId = job?.nodeId ?? ''
    if (!job || !nodeId) return
    // 字符画兜底帧中段常是一块动态范围极窄的棋盘，原样发出去就是「有预览标签、画面全黑」。
    // kitty 真帧不走这条：它是引擎解出的真实画面，暗场景本来就窄，丢了反而没预览。
    if (img.blank && !fromKitty && !img.boosted) return
    const q = this.previewQuality
    if (q.jobId !== job.id || q.nodeId !== nodeId) this.previewQuality = { jobId: job.id, nodeId, area: 0, kitty: false }
    const best = this.previewQuality
    const area = img.width * img.height
    // 同一任务后段偶尔会混入低清 ANSI HUD / 占位帧；已经显示过清晰 kitty 真帧或更大画幅后直接丢弃
    if (best.kitty && !fromKitty) return
    if (best.area > 0 && area < best.area * 0.95) return
    if (fromKitty) best.kitty = true
    best.area = Math.max(best.area, area)
    this.emit({
      jobId: '',
      nodeId,
      type: 'preview',
      preview: `data:image/png;base64,${img.png.toString('base64')}`,
      previewSize: { w: img.width, h: img.height }
    })
  }

  /** 日志面板打开时取回最近的 fork 引擎日志（避免中途打开面板时看不到已经发生的启动/心跳行） */
  recentForkLogs(): string[] {
    return this.forkLogLines.slice(-300)
  }

  /** 日志面板打开时保活流；关闭后若没有任务则断开 */
  startLogs(): void {
    this.logSubs += 1
    this.ensureStream()
  }

  stopLogs(): void {
    this.logSubs = Math.max(0, this.logSubs - 1)
    const busy = this.repo.listJobs().some((j) => j.status === 'running' || j.status === 'queued')
    if (this.logSubs === 0 && !busy) {
      this.streamOff?.()
      this.streamOff = null
    }
  }

  private activeNodeId(): string {
    return this.previewJob?.nodeId ?? ''
  }

  /**
   * 预览取景比例：优先用当前任务的画幅（16:9 / 9:16…），任务没指定就用首帧锁定的比例。
   * 不锁比例的话，tela 每帧行列数一变，铺满节点后画面就会忽长忽扁。
   */
  private previewRatio(): number | undefined {
    const job = this.previewJob
    const aspect = String((job?.params as Record<string, unknown> | undefined)?.aspect ?? '')
    const m = /(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)/.exec(aspect)
    if (m) {
      const w = Number(m[1])
      const h = Number(m[2])
      if (w > 0 && h > 0) return w / h
    }
    return this.ratioLock
  }

  /**
   * 能力位（doctor.tela_caps），带 60 秒缓存。
   * status 会触发一次 doctor，不能在每次提交都调，所以只在真要用到能力位时才取。
   */
  private capsCache: { at: number; caps: TelaCaps | null } | null = null

  private async caps(): Promise<TelaCaps | null> {
    if (this.capsCache && Date.now() - this.capsCache.at < 60_000) return this.capsCache.caps
    try {
      // status 会触发 doctor，慢的时候能拖十几秒；提交不能被它卡住，8 秒拿不到就当未知
      const s = await Promise.race([
        this.client.status(),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 8_000))
      ])
      const doctor = s?.env?.doctor as Record<string, unknown> | undefined
      const caps = mergeTelaCaps(doctor?.tela_caps as TelaCaps | null | undefined, doctor) ?? null
      this.capsCache = { at: Date.now(), caps }
      return caps
    } catch {
      // 取不到就别当拦路虎：请求原样发出去，后端自己会处理
      this.capsCache = { at: Date.now(), caps: null }
      return null
    }
  }

  async status(): Promise<BackendStatus> {
    try {
      const s = await this.client.status()
      // 与设置页同一份 preview_mode（taeh3_24 / taeh3_12 / auto / linear / off），供实时流转帧节流使用
      this.previewMode = String(s.config?.['preview_mode'] ?? 'auto').toLowerCase()
      const gpu = s.env?.gpus?.[0]
      const detail = [
        s.env?.tela_exe_ok === false ? '未找到 tela.exe' : null,
        s.env?.ffmpeg_ok === false ? 'FFmpeg 未就绪' : null,
        gpu?.name ?? null
      ]
        .filter(Boolean)
        .join(' · ')
      return {
        backend: 'tela',
        online: true,
        baseUrl: this.client.base,
        version: s.version,
        detail: detail || 'Tela 服务在线',
        modelsDir: typeof s.config?.['models_dir'] === 'string' ? (s.config['models_dir'] as string) : undefined,
        config: s.config,
        env: s.env,
        // 能力位归一化：Studio 0.5.4 的 codec_gazer 在 doctor 顶层、步缓存叫 step_cache_liteca（见 caps.ts）
        caps: mergeTelaCaps(s.env?.doctor?.tela_caps, s.env?.doctor as Record<string, unknown> | undefined),
        queue: {
          pending: s.queue?.pending_count ?? 0,
          active: s.queue?.active?.title ?? ''
        }
      }
    } catch (e) {
      return {
        backend: 'tela',
        online: false,
        baseUrl: this.client.base,
        error: e instanceof Error ? e.message : String(e)
      }
    }
  }

  private normalizeGen(raw: Record<string, unknown> | undefined): NodeGen {
    const source = raw ?? {}
    const gen: NodeGen = {
      ...defaultGen,
      ...Object.fromEntries(Object.entries(source).filter(([, v]) => v !== undefined && v !== null && v !== '')),
      submode: (source.submode as string) ?? ''
    }
    // 未显式给的采样参数仍用全局默认；空字符串 lora 代表不套
    if (!source.lora) gen.lora = ''
    return gen
  }

  private queuedTelaJobs(): Job[] {
    return this.repo
      .listJobs()
      .filter((j) => j.backend === 'tela' && j.status === 'queued' && j.queueArgs)
      .sort((a, b) => a.createdAt - b.createdAt)
  }

  private hasRunningTelaJob(): boolean {
    return this.repo.listJobs().some((j) => j.backend === 'tela' && j.status === 'running')
  }

  private queueAheadCount(jobId?: string): number {
    const jobs = this.repo.listJobs()
    const waiting = jobs.filter((j) => j.backend === 'tela' && j.status === 'queued' && j.id !== jobId && j.queueArgs).length
    const running = jobs.filter((j) => j.backend === 'tela' && j.status === 'running').length
    return waiting + running
  }

  /** 画布统一队列：同一时间只派发一个任务；H3 官方任务与 fork 任务共用此队列 */
  private drainQueue(): void {
    if (this.disposed || this.activeJobId || this.pollDone.size > 0) return
    // 重启对账恢复的官方远端任务仍为 running 时，先等它结束再取本地队列
    if (this.hasRunningTelaJob()) return
    const next = this.queuedTelaJobs()[0]
    const args = next?.queueArgs
    if (!next || !args) return

    this.activeJobId = next.id
    this.activeController = new AbortController()
    this.repo.updateJob(next.id, {
      status: 'running',
      queueArgs: undefined,
      progress: { value: 0.03, max: 1 },
      message: '开始执行',
      log: [...next.log, '轮到执行']
    })
    this.emit({
      jobId: next.id,
      nodeId: next.nodeId ?? '',
      type: 'progress',
      progress: 0.03,
      message: '开始执行'
    })
    void this.execute(next, args, this.activeController)
  }

  private async execute(job: Job, args: TelaGenerateArgs, controller: AbortController): Promise<void> {
    try {
      this.ratioLock = undefined
      const gen = this.normalizeGen(job.params)
      const forkFamily = job.local && args.kind === 'image' ? detectForkFamily(this.pickedCheckpoint(gen)) : null
      if (forkFamily) {
        await this.runFork(job, gen, args, forkFamily, controller)
      } else {
        await this.dispatchOfficial(job, args, controller.signal)
      }
    } catch (e) {
      this.fail(job, e)
    } finally {
      if (this.activeJobId === job.id) {
        this.activeJobId = null
        this.activeController = null
      }
      this.drainQueue()
    }
  }

  async submit(args: TelaGenerateArgs): Promise<Job> {
    const gen = this.normalizeGen((args.params ?? {}) as Record<string, unknown>)

    // fork 引擎家族（MOSS-Image / Qwen-Image 2.1 / Krea 2）：官方 Studio 没有这些家族的编译入口，
    // 且图片管线会固定注入 --image-vae（三族白名单不收），所以这里绕过 Studio 直连引擎跑 CLI。
    const forkFamily = args.kind === 'image' ? detectForkFamily(this.pickedCheckpoint(gen)) : null

    // 同一节点已有 running/queued 任务 → 拦下，避免两个任务回写同一节点；
    // 不同节点统一进入画布队列，由 drainQueue 按提交顺序串行执行。
    const nodeBusy = this.repo
      .listJobs()
      .find((j) => j.nodeId === args.nodeId && (j.status === 'running' || j.status === 'queued'))
    if (nodeBusy) {
      throw new Error(`该节点已有任务在跑（任务 ${nodeBusy.id}，状态 ${nodeBusy.status}），请等它完成或先点停止后再生成。`)
    }

    // spark-reblock-reuse 是 tela v0.5.20 才认的参数。低版本引擎收到会当成未知开关，
    // 表现为「跑完但结果没变」，所以这里按能力位先判一次：没这个位就当没填。
    if (gen.sparkReblockReuse) {
      const caps = await this.caps()
      if (caps && caps.spark_reblock_reuse !== true) {
        delete gen.sparkReblockReuse
        this.notice('当前引擎不支持 Spark 复用（需 tela v0.5.20+），本次已按 auto 处理')
      }
    }

    const now = Date.now()
    const jobKind: Job['kind'] =
      args.kind === 'video'
        ? 'tela-video'
        : args.kind === 'image'
          ? 'tela-image'
          : args.kind === 'upscale'
            ? 'tela-upscale'
            : 'tela-swap'
    const jobId = uid('j')
    const ahead = this.queueAheadCount(jobId)
    const queueMsg = ahead > 0 ? `排队中（前面还有 ${ahead} 个任务）` : '已加入生成队列'
    const job: Job = {
      id: jobId,
      kind: jobKind,
      nodeId: args.nodeId,
      backend: 'tela',
      projectId: args.projectId,
      local: !!forkFamily,
      status: 'queued',
      prompt: args.prompt,
      negative: gen.negative,
      model: gen.lora || 'tela',
      seed: Number(gen.seed ?? -1),
      params: { ...gen },
      queueArgs: { ...args, params: { ...gen } },
      assetIds: [],
      progress: { value: 0.02, max: 1 },
      createdAt: now,
      updatedAt: now,
      log: [queueMsg]
    }
    this.repo.createJob(job)
    this.emit({ jobId: job.id, nodeId: job.nodeId ?? '', type: 'queued', progress: 0.02, message: queueMsg })
    this.drainQueue()
    return job
  }

  /** 官方 Studio 管线派发：只有轮到自己（画布队列空闲）时才上传素材并提交后端 */
  private async dispatchOfficial(job: Job, args: TelaGenerateArgs, signal: AbortSignal): Promise<void> {
    const gen = this.normalizeGen(job.params)
    const ensureActive = (): void => {
      if (signal.aborted) throw new Error('任务已取消')
    }
    ensureActive()

    if ((args.kind === 'image' || args.kind === 'video') && gen.submode === 'inpaint') {
      const canvasPath = args.canvasPath?.trim()
      const maskPath = args.maskPath?.trim()
      if (!canvasPath || !existsSync(canvasPath)) {
        throw new Error('局部重绘缺少可读取的原图或原片，请重新打开遮罩编辑器并保存后再生成。')
      }
      if (!maskPath || !existsSync(maskPath)) {
        throw new Error('局部重绘缺少遮罩文件，请重新涂抹并保存遮罩后再生成。')
      }
    }

    const refs = await this.prepareRefs(args, gen)
    ensureActive()
    if (args.kind === 'swap' && !refs.video) throw new Error('换人节点需要上游连入一段视频')
    if (args.kind === 'upscale' && !(refs.video || refs.images[0]))
      throw new Error('超分节点需要上游连入一张图片或一段视频')
    this.ensureStream()

    // 预览参数完全交给 Studio（设置里保存的 preview_mode 决定 --preview 的值），
    // 画布不再往 extra_args 里塞 --preview-scale：放大一档就把 SSE 帧量抬到 200KB+，帧率直接崩
    const engineCli = this.runtime().engineCli
    const res =
      args.kind === 'video'
        ? await this.client.generateVideo(buildVideoRequest(gen, args.prompt, refs, engineCli))
        : args.kind === 'image'
          ? await this.client.generateImage(buildImageRequest(gen, args.prompt, refs, engineCli))
          : args.kind === 'upscale'
            ? await this.client.generateUpscale(buildUpscaleRequest(gen, (refs.video || refs.images[0]) as string))
            : await this.client.generateSwap(buildSwapRequest(gen, args.prompt, refs))

    const task = res.tasks?.[0]
    if (signal.aborted) {
      // 取消发生在提交请求在途时：把已经建出来的远端任务一并撤掉，别让它在后台继续跑
      if (task?.id) void this.client.cancel(task.id).catch(() => undefined)
      throw new Error('任务已取消')
    }
    if (!task?.id) throw new Error('Tela 未返回任务 id')
    this.repo.updateJob(job.id, { status: 'running', remoteId: task.id, progress: { value: 0.05, max: 1 } })
    this.emit({
      jobId: job.id,
      nodeId: job.nodeId ?? '',
      type: 'progress',
      progress: 0.05,
      message: res.queued > 1 ? `批量 ${res.queued} 个任务已入队（画布按首个任务回写）` : '已提交到 Tela 引擎'
    })
    await this.poll(job, task.id, args.projectId)
  }

  /** 图片节点选中的底模：专家参数落在 recipeParams.checkpoint，兜底读节点级同名字段 */
  private pickedCheckpoint(gen: NodeGen): string {
    const fromRecipe = gen.recipeParams?.['checkpoint']
    const raw =
      typeof fromRecipe === 'string' ? fromRecipe : (gen as unknown as Record<string, unknown>)['checkpoint']
    return String(raw ?? '').trim()
  }

  /**
   * fork 引擎直连：自己拼 CLI、自己收产物，不经 Studio。
   * 这样 MOSS-Image / Qwen-Image 2.1 / Krea 2 才能用上（Studio 的图片管线会把这三族拒收的 --image-vae 塞进去）。
   */
  private async runFork(
    job: Job,
    gen: NodeGen,
    args: TelaGenerateArgs,
    family: ForkFamily,
    controller: AbortController
  ): Promise<void> {
    const cfg = this.runtime()
    const root = cfg.forkRoot?.() ?? null
    const exe = forkEnginePath(root)
    if (!exe) {
      throw new Error(
        '没有找到 fork 引擎（应为 <Tela 目录>\\fork\\bin\\tela.exe）。MOSS-Image / Qwen-Image 2.1 / Krea 2 只有 fork 版 tela 支持，官方 tela.exe 里没有这三族。'
      )
    }
    if (controller.signal.aborted) throw new Error('任务已取消')
    const modelsDir = await this.modelsDir()
    if (!modelsDir) throw new Error('还没有配置模型目录，fork 引擎找不到模型文件（设置 → Tela 后端 → 模型目录）')
    const modelRoots = [modelsDir, ...this.extraModelsDirs()]
    if (controller.signal.aborted) throw new Error('任务已取消')

    // 生成模式：局部重绘（inpaint）用 --canvas/--mask/--denoise；参考改图（edit）用 --ref；其余纯文生图
    const forkMode: 't2i' | 'edit' | 'inpaint' =
      gen.forkMode === 'inpaint' || !!args.canvasPath || !!args.maskPath
        ? 'inpaint'
        : gen.forkMode === 'edit'
          ? 'edit'
          : 't2i'
    const IMG_RE = /\.(png|jpe?g|webp|bmp)$/i
    const allRefs = forkMode === 'inpaint' ? [] : (args.refs ?? []).filter(Boolean)
    let imageRefs = allRefs.filter((p) => IMG_RE.test(p))
    // 被扩展名过滤掉的素材（视频 / gif 等）单独提示，别让用户以为已经生效
    for (const p of allRefs.filter((p) => !IMG_RE.test(p))) {
      this.notice(`非图片参考已忽略：${path.basename(p)}`)
    }
    if (imageRefs.length && !family.supportsRef) {
      throw new Error(`${family.label} 暂不支持参考图改图；请改用支持改图的家族或切回文生图。`)
    }
    // MOSS 参考改图依赖官方 Edit LoRA：缺件在启动引擎前就给出明确提示
    if (forkMode === 'edit' && family.editLoraTest) {
      const found = listForkModelFiles(modelRoots).loras.find((n) => family.editLoraTest!.test(n))
      if (!found) {
        throw new Error(
          `${family.label} 参考改图需要官方 Edit LoRA（${family.editLoraFile ?? 'moss_image_edit_lora_rank_64_bf16.safetensors'}），请先放进模型目录的 loras 文件夹后重试。`
        )
      }
    }
    // 含非 ASCII 的路径引擎直接读不了（实测 E:/TWY画布/… no such reference image），统一上传换成 ASCII 路径
    const toAsciiPath = async (p: string, label: string): Promise<string> => {
      if (!/[^\x00-\x7F]/.test(p)) return p
      let upPath = ''
      try {
        const up = await this.client.upload(p)
        upPath = up.path
      } catch {
        /* 上传失败或返回空 path 都落到下面统一抛错 */
      }
      if (!upPath) {
        throw new Error(`${label}路径含中文/非 ASCII 字符，引擎直接读不了；上传到 Tela 也失败了，请把文件放到英文目录后再生成，或确认 Tela 后端在线。`)
      }
      return upPath
    }
    const resolvedRefs: string[] = []
    for (const p of imageRefs) resolvedRefs.push(await toAsciiPath(p, '参考图'))
    let canvasPath = ''
    let maskPath = ''
    if (forkMode === 'inpaint') {
      const rawCanvas = String(args.canvasPath ?? '').trim()
      const rawMask = String(args.maskPath ?? '').trim()
      if (!rawCanvas || !existsSync(rawCanvas)) throw new Error('局部重绘缺少可读取的原图，请先在画布图片节点里生成或选择一张图。')
      if (!rawMask || !existsSync(rawMask)) throw new Error('局部重绘缺少遮罩文件，请先点「涂抹遮罩」画好要重画的区域并保存。')
      canvasPath = await toAsciiPath(rawCanvas, '局部重绘原图')
      maskPath = await toAsciiPath(rawMask, '遮罩')
    }
    if (forkMode === 'inpaint' && imageRefs.length) {
      this.notice('局部重绘只按遮罩重画原图，已忽略额外参考图')
      imageRefs = []
    }
    const checkpoint = this.pickedCheckpoint(gen)
    const projectId = args.projectId ?? job.projectId ?? ''
    this.repo.updateJob(job.id, {
      status: 'running',
      progress: { value: 0.06, max: 1 },
      // 实际下发的参考图落盘存证（顺序即 --ref 顺序），面板/日志/排查都能对上
      ...(resolvedRefs.length ? { refs: resolvedRefs } : {}),
      log: [`${family.label}（fork 引擎）启动`]
    })
    const forkLog = (line: string): void => {
      const full = `[fork] ${line}`
      this.forkLogLines.push(full)
      if (this.forkLogLines.length > 300) this.forkLogLines.splice(0, this.forkLogLines.length - 300)
      // 也写进任务日志，任务列表/历史里能看到 fork 的启动、心跳和报错
      const latest = this.repo.listJobs().find((j) => j.id === job.id)
      this.repo.updateJob(job.id, { log: [...(latest?.log ?? job.log), full] })
      this.emit({ jobId: job.id, nodeId: job.nodeId ?? '', type: 'logline', line: full })
    }
    this.emit({
      jobId: job.id,
      nodeId: job.nodeId ?? '',
      type: 'progress',
      progress: 0.06,
      message: `${family.label}（fork 引擎）加载模型`
    })
    forkLog(`${family.label} 任务已启动，正在加载模型…`)

    // 看门狗：onLog / onProgress 都刷新最后输出时间；连续 15 分钟无任何输出（显存/内存不足被系统挂起、
    // 模型加载卡死等）就 abort 结束子进程并按 fail 落失败。定时器在 finally 里清掉，不泄漏。
    let lastOutputAt = Date.now()
    let lastBeatLogAt = 0
    let timedOut = false
    const watchdog = setInterval(() => {
      // 超时后子进程往往卡死不退、close 迟迟不来，finally 清不掉定时器；
      // 这里守住只落一次失败，避免 interval 每 60 秒反复 updateJob + emit failed 刷屏
      if (timedOut) return
      if (Date.now() - lastOutputAt > 15 * 60_000) {
        timedOut = true
        this.fail(
          job,
          new Error(
            'fork 引擎连续 15 分钟无任何输出：可能是显存/内存不足、进程被系统挂起或模型加载卡死，子进程正在结束。请关闭其他占用显存/内存的程序后重新生成。'
          )
        )
        controller.abort()
      }
    }, 60_000)

    // 多 LoRA：优先 gen.loras 数组，旧工程的单值 lora 当一行；MOSS 分支不实现社区 LoRA，整组忽略
    const loraRows = (
      Array.isArray(gen.loras) && gen.loras.length
        ? gen.loras.map((r) => ({ file: String(r?.file ?? '').trim(), strength: Number(r?.strength ?? 1) }))
        : String(gen.lora ?? '').trim()
          ? [{ file: String(gen.lora).trim(), strength: Number(gen.loraStrength ?? 1) }]
          : []
    )
      .filter((r) => r.file)
      .slice(0, 4)
    let loraFile = loraRows[0]?.file ?? ''
    let loras = loraRows
    if (family.id === 'moss' && loras.length) {
      const loraNames = loras.map((r) => path.basename(r.file)).join('、')
      this.notice(`MOSS 仅支持官方 Edit LoRA（参考改图自动挂载），社区 LoRA 已忽略：${loraNames}`)
      forkLog(`MOSS 仅支持官方 Edit LoRA（参考改图自动挂载），社区 LoRA 已忽略：${loraNames}`)
      loraFile = ''
      loras = []
    }

    try {
      if (controller.signal.aborted) throw new Error('任务已取消')
      const png = await runForkImage({
        exe,
        modelsDir,
        extraModelsDirs: this.extraModelsDirs(),
        family,
        checkpoint,
        prompt: args.prompt,
        width: Number(gen.sizeW ?? 0) || 1024,
        height: Number(gen.sizeH ?? 0) || 1024,
        seed: Number(gen.seed ?? -1),
        steps: gen.steps,
        cfg: gen.cfg,
        negativePrompt: gen.negative,
        accelerate: gen.accelerate !== false,
        mode: forkMode,
        canvasPath: canvasPath || undefined,
        maskPath: maskPath || undefined,
        maskInvert: gen.maskInvert === true,
        maskGrow: gen.maskGrow,
        maskFeather: gen.maskFeather,
        denoise: gen.denoise,
        assetsDir: path.join(root as string, 'fork', 'assets'),
        workDir: path.join(tmpdir(), 'h3-fork-image'),
        // 图片节点自己选的 LoRA / VAE / 文本编码器：fork 家族的文件才生效（见 runForkImage 的家族判定）
        lora: loraFile,
        loras,
        // 参考图改图（Qwen/Krea）；空数组＝纯文生图，命令行不下发 --ref
        refs: resolvedRefs,
        // lora_down/up 命名的 LoRA 转成引擎认的 lora_A/B，缓存放用户数据目录（别写进安装目录或系统盘临时区）
        cacheDir: path.join(app.getPath('userData'), 'fork-lora-cache'),
        textEncoder: String(
          gen.recipeParams?.['text_encoder'] ?? (gen as unknown as Record<string, unknown>)['textEncoder'] ?? ''
        ).trim(),
        vae: String(
          gen.recipeParams?.['image_vae'] ?? gen.recipeParams?.['vae'] ?? (gen as unknown as Record<string, unknown>)['imageVae'] ?? ''
        ).trim(),
        onLog: (line) => {
          lastOutputAt = Date.now()
          forkLog(line)
        },
        onProgress: (value, message) => {
          lastOutputAt = Date.now()
          this.repo.updateJob(job.id, { status: 'running', progress: { value, max: 1 } })
          this.emit({ jobId: job.id, nodeId: job.nodeId ?? '', type: 'progress', progress: value, message })
        },
        onHeartbeat: (value, message, line) => {
          // 心跳只负责让用户看到任务在跑，不刷新 lastOutputAt：引擎真卡死仍由 15 分钟看门狗兜底
          const now = Date.now()
          if (line && now - lastBeatLogAt >= 10_000) {
            lastBeatLogAt = now
            forkLog(line)
          }
          this.repo.updateJob(job.id, { status: 'running', progress: { value, max: 1 } })
          this.emit({ jobId: job.id, nodeId: job.nodeId ?? '', type: 'progress', progress: value, message })
        },
        signal: controller.signal
      })
      const asset = this.repo.saveBuffer(projectId, readFileSync(png), '.png', {
        kind: 'image',
        prompt: args.prompt,
        negativePrompt: gen.negative,
        model: checkpoint,
        seed: Number(gen.seed ?? -1),
        source: 'tela',
        fileNameHint: path.basename(png),
        meta: { forkFamily: family.id, checkpoint }
      })
      this.repo.updateJob(job.id, {
        status: 'succeeded',
        progress: { value: 1, max: 1 },
        assetIds: [asset.id],
        resultPaths: [asset.filePath],
        elapsedSec: Math.round((Date.now() - job.createdAt) / 1000)
      })
      const elapsedSec = Math.round((Date.now() - job.createdAt) / 1000)
      this.emit({
        jobId: job.id,
        nodeId: job.nodeId ?? '',
        type: 'succeeded',
        progress: 1,
        assetPaths: [asset.filePath],
        elapsedSec
      })
      this.emit({
        jobId: job.id,
        nodeId: job.nodeId ?? '',
        type: 'logline',
        line: `[fork] 进度 100% · 生成完成（${elapsedSec}s）：${asset.fileName}`
      })
      // fork 产出不进 Studio 历史，产物文件留给画布引用即可
      try {
        unlinkSync(png)
      } catch {
        /* 临时文件删不掉不影响结果 */
      }
    } catch (e) {
      // 看门狗已落失败（timedOut），或已到终态（取消 / 成功）：abort 后这里只会收到「任务已取消」，
      // 别再二次 fail 覆盖终态；只有既没超时、也没到终态的错误才向上抛给 submit 的 catch。
      const latest = this.repo.listJobs().find((j) => j.id === job.id)
      if (latest?.status !== 'canceled' && latest?.status !== 'succeeded' && !timedOut) throw e
    } finally {
      clearInterval(watchdog)
    }
  }

  /** 画布可选的 fork 家族底模（MOSS-Image / Qwen-Image 2.1 / Krea 2），用于注入图片节点的底模清单 */
  async forkModelFiles(): Promise<ModelFileGroups> {
    const modelsDir = await this.modelsDir()
    const roots = [modelsDir, ...this.extraModelsDirs()].filter(Boolean)
    return roots.length ? listForkModelFiles(roots) : { checkpoints: [], loras: [], vaes: [], textEncoders: [] }
  }

  /** fork 引擎要的模型目录：画布手动指定优先，否则统一使用应用目录下的 models */
  private async modelsDir(): Promise<string> {
    const raw = this.runtime().modelsDir
    const value = typeof raw === 'function' ? raw() : raw
    return resolveModelsDir(value)
  }

  /** 附加只读模型目录（自定义模型路径） */
  private extraModelsDirs(): string[] {
    try {
      return (this.runtime().extraModelsDirs?.() ?? []).map((x) => String(x || '').trim()).filter(Boolean)
    } catch {
      return []
    }
  }

  private async prepareRefs(args: TelaGenerateArgs, gen: NodeGen): Promise<RefBundle> {
    const images = (args.refs ?? []).filter(Boolean)
    const cfg = this.runtime()
    const bundle: RefBundle = { images, audio: args.audioFile, video: args.videoFile }
    /** 引擎侧读不了非 ASCII 路径（实测 E:/TWY画布/… 直接 no such reference image），
     *  这类文件必须落到 Tela 自己的 uploads 目录（纯英文）才能被看到 */
    const needsUpload = (p?: string): boolean => !!p && /[^\x00-\x7F]/.test(p)
    if (images.length > 0) {
      const uploaded: string[] = []
      // 视频多参考：三视图/四视图人物设定图直接当参考会让 H3 生成重影/多肢体，先裁成单人视图再送
      const ffPath = args.kind === 'video' ? cfg.ffmpegPath?.() : ''
      const ffmpegExe = ffPath ? String((await Promise.resolve(ffPath).catch(() => '')) || '') : ''
      for (const p of images.slice(0, 9)) {
        let src = p
        if (ffmpegExe) {
          const single = toSingleFigureRef(src, ffmpegExe)
          if (single) {
            src = single
            this.emit({
              jobId: '',
              nodeId: args.nodeId || '',
              type: 'logline',
              line: `[参考图] 检测到多视图人物设定图 ${path.basename(p)}，已自动裁取单人全身视图作为视频参考（避免重影/多肢体）`
            })
          }
        }
        if (!cfg.autoUploadRefs && !needsUpload(src)) {
          uploaded.push(src)
          continue
        }
        try {
          const up = await this.client.upload(src)
          uploaded.push(up.path || src)
        } catch {
          uploaded.push(src)
        }
      }
      bundle.images = uploaded
    }
    // 故事板 per-shot 额外参考图（shots[].ref）：与全局参考图一样落到 Tela 能读的上传路径
    if (Array.isArray(gen.shotsPlan)) {
      for (const sh of gen.shotsPlan) {
        if (!Array.isArray(sh.ref) || !sh.ref.length) continue
        const uploadedShot: string[] = []
        for (const p of sh.ref.slice(0, 9)) {
          if (!cfg.autoUploadRefs && !needsUpload(p)) {
            uploadedShot.push(p)
            continue
          }
          try {
            const up = await this.client.upload(p)
            uploadedShot.push(up.path || p)
          } catch {
            uploadedShot.push(p)
          }
        }
        sh.ref = uploadedShot
      }
    }
    // 多条参考音频（Storyboard 全局音色 <Audio 1..N>）：与图片一样，非自动上传时保留可直接读取的 ASCII 路径
    const audioFiles = (args.audioFiles ?? []).filter(Boolean)
    if (audioFiles.length > 0) {
      const uploadedAudios: string[] = []
      for (const p of audioFiles.slice(0, 16)) {
        if (!cfg.autoUploadRefs && !needsUpload(p)) {
          uploadedAudios.push(p)
          continue
        }
        try {
          const up = await this.client.upload(p)
          uploadedAudios.push(up.path || p)
        } catch {
          uploadedAudios.push(p)
        }
      }
      bundle.audios = uploadedAudios
    }
    // 音轨与参考视频没有「本地直读」这条路：中文路径必然失败，统一上传
    for (const key of ['audio', 'video'] as const) {
      const src = key === 'audio' ? args.audioFile : args.videoFile
      if (!src) continue
      if (!cfg.autoUploadRefs && !needsUpload(src)) {
        bundle[key] = src
        continue
      }
      try {
        const up = await this.client.upload(src)
        bundle[key] = up.path || src
      } catch {
        bundle[key] = src
      }
    }
    // 续拍首帧软锁（仅首尾帧锁定模式）：多参考路线靠 extra_args 里的 --first-frame 生效，同样必须落到 Tela 能读的路径
    const ff = (gen.softFirstFrame ?? '').trim()
    if (ff) {
      if (!cfg.autoUploadRefs && !needsUpload(ff)) {
        bundle.firstFrame = ff
      } else {
        try {
          const up = await this.client.upload(ff)
          bundle.firstFrame = up.path || ff
        } catch {
          bundle.firstFrame = ff
        }
      }
    }
    // 局部重绘的原图与遮罩也要落到 Tela 能读的位置
    for (const key of ['canvas', 'mask'] as const) {
      const src = key === 'canvas' ? args.canvasPath : args.maskPath
      if (!src) continue
      try {
        const up = await this.client.upload(src)
        bundle[key] = up.path || src
      } catch {
        bundle[key] = src
      }
    }
    return bundle
  }

  private fail(job: Job, e: unknown): void {
    const raw = e instanceof Error ? e.message : String(e)
    const msg = explainTaskError(job.kind, raw)
    // 已到终态（主动取消 / 已成功）：不再覆盖状态、不重复弹失败事件，只在日志补一行便于排查
    const latest = this.repo.listJobs().find((j) => j.id === job.id)
    if (latest?.status === 'canceled' || latest?.status === 'succeeded') {
      this.repo.updateJob(job.id, { log: [...(latest.log ?? job.log), `终态后忽略的失败：${msg}`] })
      return
    }
    this.repo.updateJob(job.id, { status: 'failed', error: msg, log: [...(latest?.log ?? job.log), msg] })
    this.emit({ jobId: job.id, nodeId: job.nodeId ?? '', type: 'failed', error: msg })
  }

  private poll(job: Job, remoteId: string, projectId: string): Promise<void> {
    return new Promise<void>((resolvePoll) => {
      let settled = false
      const finishPoll = (): void => {
        if (settled) return
        settled = true
        if (this.pollDone.get(job.id) === finishPoll) this.pollDone.delete(job.id)
        resolvePoll()
        // 重启对账恢复的远端任务不在 execute() 里，结束时也要拉起下一个队列任务
        queueMicrotask(() => this.drainQueue())
      }
      this.pollDone.set(job.id, finishPoll)

    // timeoutMs 只约束「连续联系不上 Tela」，不能从提交时起算总时长：
    // 排队和真实渲染都算在总时长里，0.5–15 秒视频在单卡上很容易超过 90 分钟；
    // 以前超时后只把画布 Job 标成 failed，既不取消远端任务也不收结果，造成“节点爆红但后端还在跑”。
    const offlineTimeoutMs = Math.max(60_000, this.runtime().timeoutMs || 1000 * 60 * 90)
    let lastConnectedAt = Date.now()
    let lastPollError = ''
    let missingTicks = 0
    // 上一次已经通知给界面的进度：进度文本没变就不重复发（每次 progress 都会让整画布重渲染）
    let lastText = ''
    let lastTextAt = 0
    /** 后端这轮真正跑的总步数，完成事件里一并回写 */
    let lastSteps = 0
    const tick = async (): Promise<void> => {
      if (settled) return
      try {
        const q = await this.client.queue()
        if (settled) return
        lastConnectedAt = Date.now()
        if (lastPollError) {
          this.emit({
            jobId: job.id,
            nodeId: job.nodeId ?? '',
            type: 'logline',
            line: `[Tela] 轮询已恢复：${lastPollError}`
          })
          lastPollError = ''
        }
        if (q.active?.id === remoteId) {
          if (this.previewJob?.id !== job.id) {
            // 渲染权刚切到这个任务：清掉上一个任务留下的 kitty 分块 / 节流 / 取景锁 / 真帧标记
            this.previewJob = job
            this.kittyParts = []
            this.kittyBytes = 0
            this.kittySeenFor = ''
            this.lastPreviewAt = 0
            this.ratioLock = undefined
            this.liveProgress = null
          }
          const text = q.active.progress_text ?? ''
          // 去掉终端块字符与多余空白，只留 "step 3/4 · 34s / ~150s" 这种能看懂的摘要
          // 注意：块字符必须先在原文里剥掉，否则 "step ███ 3/4" 会让下面的 step 正则匹配不到，
          // 进度就永远停在兜底值 0.35，看上去像卡死
          const clean = text.replace(/[█▓▒░▀▄·]+/g, ' ').replace(/\s+/g, ' ').trim()
          const live =
            this.liveProgress && this.liveProgress.jobId === job.id && Date.now() - this.liveProgress.at < 3000
              ? this.liveProgress
              : null
          const pretty = live ? live.text : clean
          const pct = /(\d{1,3}(?:\.\d+)?)\s*%/.exec(clean)
          const step = /step\s+(\d+)\s*\/\s*(\d+)/i.exec(clean)
          const loading = /loading\s+(\d+)\s*\/\s*(\d+)/i.exec(clean)
          // HUD 的「760.7 s / ~1542 s」是整段已耗时/预估总时长，能给出步内更细的百分比
          const clock = /(\d+(?:\.\d+)?)\s*s\s*\/\s*~?\s*(\d+(?:\.\d+)?)\s*s/i.exec(clean)
          // step N/M 的 M 就是后端真正在跑的步数：蒸馏/加速底座会把 25 步压到 4~8 步，
          // 面板填的数字不可信，只有这个才准
          const stepsTotal = live?.stepsTotal ?? (step ? Number(step[2]) : undefined)
          if (stepsTotal && stepsTotal > 0) lastSteps = stepsTotal
          const timeRatio = clock && Number(clock[2]) > 0 ? Number(clock[1]) / Number(clock[2]) : undefined
          const rawValue = live
            ? live.value
            : loading
              ? Math.min(0.18, 0.03 + (Number(loading[1]) / Math.max(1, Number(loading[2]))) * 0.15)
              : pct
                ? Math.min(0.96, Number(pct[1]) / 100)
                : timeRatio !== undefined
                  ? Math.min(0.96, Math.max(0.02, timeRatio))
                  : step
                    ? Math.min(0.93, 0.18 + (Number(step[1]) / Math.max(1, Number(step[2]))) * 0.75)
                    : 0.35
          // 进度没有实际前进就不写库、不通知；HUD 与轮询共用 progressSeen 作为单调下限，绝不向回跳
          const prevSeen = this.progressSeen.get(job.id) ?? -1
          const value = Math.max(prevSeen < 0 ? 0 : prevSeen, Math.min(0.99, rawValue))
          const advanced = prevSeen < 0 || value > prevSeen + 0.002
          const alive = pretty && pretty !== lastText && Date.now() - lastTextAt >= 3000
          if (advanced || alive) {
            if (advanced) this.progressSeen.set(job.id, value)
            if (alive) {
              lastText = pretty
              lastTextAt = Date.now()
            }
            this.repo.updateJob(job.id, { status: 'running', progress: { value, max: 1 }, log: pretty ? [pretty] : job.log })
            this.emit({
              jobId: job.id,
              nodeId: job.nodeId ?? '',
              type: 'progress',
              progress: value,
              message: pretty || '生成中',
              stepsTotal
            })
          }
        } else if (q.pending.some((t) => t.id === remoteId)) {
          // 排队中的任务不再持有预览权（渲染权属于正在跑的那个任务）
          if (this.previewJob?.id === job.id) this.previewJob = null
          this.emit({ jobId: job.id, nodeId: job.nodeId ?? '', type: 'progress', progress: 0.06, message: '排队中' })
        } else {
          // 既不在跑也不在排队：任务已结束 / 失败 / 丢失，先释放预览权（预览帧再晚到也不会写进这个节点）
          if (this.previewJob?.id === job.id) this.previewJob = null
          const task = await this.client.task(remoteId)
          if (settled) return
          if (!task) {
            // 队列刚切换到历史时可能有一瞬间两边都查不到：连续 3 次确认再判丢失。
            missingTicks += 1
            if (missingTicks >= 3) {
              // 后端队列/历史被清理时，如果本任务其实已落过成片，按成功处理，不制造假失败
              const latest = this.repo.listJobs().find((x) => x.id === job.id)
              if (latest?.resultPaths?.length || latest?.assetIds?.length) {
                this.repo.updateJob(job.id, { status: 'succeeded', progress: { value: 1, max: 1 }, error: undefined })
                this.emit({ jobId: job.id, nodeId: job.nodeId ?? '', type: 'succeeded', progress: 1, assetPaths: latest.resultPaths || [], elapsedSec: typeof latest.elapsedSec === 'number' ? latest.elapsedSec : undefined })
                finishPoll()
                return
              }
              const msg = 'Tela 队列与历史中连续 3 次找不到该任务（可能被手动删除、后端重启或历史已清理）'
              this.repo.updateJob(job.id, { status: 'failed', error: msg, log: [msg] })
              this.emit({ jobId: job.id, nodeId: job.nodeId ?? '', type: 'failed', error: msg })
              finishPoll()
              return
            }
          } else if (task.status === 'done') {
            missingTicks = 0
            let asset: Asset | null = null
            try {
              asset = await this.collect(job, task, projectId)
            } catch (e) {
              // 产物下载/落盘失败要显式失败，不能无限轮询
              if (settled) return
              this.fail(job, e)
              finishPoll()
              return
            }
            if (settled) return
            this.repo.updateJob(job.id, {
              status: 'succeeded',
              progress: { value: 1, max: 1 },
              assetIds: asset ? [asset.id] : [],
              resultPaths: asset ? [asset.filePath] : [],
              log: [...job.log, task.elapsed_text ?? '完成'],
              ...(typeof task.elapsed_sec === 'number' ? { elapsedSec: task.elapsed_sec } : {})
            } as Partial<Job>)
            this.emit({
              jobId: job.id,
              nodeId: job.nodeId ?? '',
              type: 'succeeded',
              progress: 1,
              assetPaths: asset ? [asset.filePath] : [],
              elapsedSec: typeof task.elapsed_sec === 'number' ? task.elapsed_sec : undefined,
              stepsTotal: lastSteps || undefined
            })
            finishPoll()
            return
          } else if (task.status === 'failed' || task.status === 'canceled') {
            missingTicks = 0
            const rawMsg = task.error || (task.status === 'canceled' ? '任务已取消' : '生成失败')
            const msg = task.status === 'failed' ? explainTaskError(job.kind, rawMsg) : rawMsg
            this.repo.updateJob(job.id, {
              status: task.status === 'canceled' ? 'canceled' : 'failed',
              error: msg
            })
            this.emit({
              jobId: job.id,
              nodeId: job.nodeId ?? '',
              type: task.status === 'canceled' ? 'canceled' : 'failed',
              error: msg
            })
            finishPoll()
            return
          } else {
            missingTicks = 0
          }
        }
      } catch (e) {
        if (settled) return
        const msg = (e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ').trim().slice(0, 300)
        if (msg !== lastPollError) {
          lastPollError = msg
          this.emit({
            jobId: job.id,
            nodeId: job.nodeId ?? '',
            type: 'logline',
            line: `[Tela] 暂时无法读取队列，继续重试（不影响远端任务）：${msg}`
          })
        }
        // 正常渲染/排队时上面的 queue() 成功会刷新 lastConnectedAt，不会触发这里。
        if (Date.now() - lastConnectedAt > offlineTimeoutMs) {
          const minutes = Math.round(offlineTimeoutMs / 60000)
          const failMsg = `连续 ${minutes} 分钟无法联系 Tela（${lastPollError || '未知错误'}）；未取消可能仍在远端运行的任务`
          if (this.previewJob?.id === job.id) this.previewJob = null
          this.repo.updateJob(job.id, { status: 'failed', error: failMsg, log: [failMsg] })
          this.emit({ jobId: job.id, nodeId: job.nodeId ?? '', type: 'failed', error: failMsg })
          finishPoll()
          return
        }
      }
      if (settled) return
      this.timers.set(job.id, setTimeout(() => void tick(), this.runtime().pollMs || 1200))
    }
    void tick()
    })
  }

  private async collect(job: Job, task: { result_url?: string; output_name?: string; output_rel?: string; result?: { name?: string; path?: string } | null }, projectId: string): Promise<Asset | null> {
    const url = task.result_url || ''
    if (!url) throw new Error(`任务完成但没有产物地址：${JSON.stringify(task).slice(0, 200)}`)
    const name = task.output_name || task.result?.name || task.output_rel || ''
    // 产物可能是图也可能是视频（超分对两者都支持），按扩展名判定，不按任务种类猜
    const isVideoOut = /\.(mp4|mov|webm|mkv)$/i.test(name || url)
    const ext = path.extname(name) || (isVideoOut ? '.mp4' : '.png')
    const buf = await this.client.downloadOutput(url)
    return this.repo.saveBuffer(projectId, buf, ext, {
      kind: isVideoOut ? 'video' : 'image',
      prompt: job.prompt,
      negativePrompt: job.negative,
      model: job.model,
      seed: job.seed,
      source: 'tela',
      fileNameHint: name || undefined,
      meta: { telaTaskId: task.output_rel ?? '', params: job.params }
    })
  }

  /**
   * 启动对账：应用意外退出后，repo 里可能残留 queued/running 的任务，
   * 而后端其实已经没有这些任务在跑。逐个查远端：
   *   - /api/task 总状态 running=false → 该任务若在队列/活动里都找不到 → 判定为中断失败；
   *   - 若能在历史里找到且已完成 → 正常收产物/落失败。
   * 每个对账结果都 emit 对应 TelaEvent，画布节点据此回写终态。
   */
  async reconcileRunning(): Promise<void> {
    const active = this.repo
      .listJobs()
      .filter((j) => j.backend === 'tela' && (j.status === 'queued' || j.status === 'running') && j.createdAt < this.startedAt)
    if (!active.length) {
      this.drainQueue()
      return
    }

    // 后端总体是否在跑任务 + 活动队列快照
    let backendRunning = false
    let snapshot: { active?: { id?: string } | null; pending?: Array<{ id?: string }> } = {}
    try {
      const st = await this.client.taskState()
      backendRunning = st.running === true
      const q = await this.client.queue()
      snapshot = { active: q.active, pending: q.pending }
    } catch {
      /* 后端不在：下面逐任务按"找不到"处理 */
    }

    for (const job of active) {
      const rid = job.remoteId
      // 已有成功产物记录（例如关窗前已完成并落盘）：直接恢复成成功状态，不能再被“找不到任务”覆盖成失败
      if (job.resultPaths?.length || job.assetIds?.length) {
        this.repo.updateJob(job.id, { status: 'succeeded', progress: { value: 1, max: 1 }, error: undefined })
        this.emit({ jobId: job.id, nodeId: job.nodeId ?? '', type: 'succeeded', progress: 1, assetPaths: job.resultPaths || [], elapsedSec: typeof job.elapsedSec === 'number' ? job.elapsedSec : undefined })
        continue
      }
      // 画布队列里尚未派发的任务：参数已随 Job 持久化，启动后继续按顺序排队执行
      if (job.status === 'queued' && job.queueArgs) continue
      // fork 本地子进程任务不经 Studio 队列、没有 remoteId：重启后子进程已随画布退出，不查远端
      if (job.local) {
        const latest = this.repo.listJobs().find((j) => j.id === job.id)
        if (latest?.status === 'canceled' || latest?.status === 'succeeded') continue
        const msg = '应用重启时 fork 任务中断（本地子进程已随画布退出），请重新生成'
        this.repo.updateJob(job.id, { status: 'failed', error: msg, queueArgs: undefined })
        this.emit({ jobId: job.id, nodeId: job.nodeId ?? '', type: 'failed', error: msg })
        continue
      }
      // 没拿到远端 id（提交中途被打断）→ 直接失败
      if (!rid) {
        this.repo.updateJob(job.id, { status: 'failed', error: '应用重启时任务中断（未进入后端队列）' })
        this.emit({ jobId: job.id, nodeId: job.nodeId ?? '', type: 'failed', error: '应用重启时任务中断，请重新生成' })
        continue
      }
      // 在活动/队列里 → 恢复轮询（pollDone 会在全部恢复任务结束后再拉起画布本地队列）
      if (snapshot.active?.id === rid || snapshot.pending?.some((x) => x.id === rid)) {
        void this.poll(job, rid, job.projectId)
        continue
      }
      // 后端明确在跑别的任务、但这个任务不在队列里 → 历史里查终态
      try {
        const task = await this.client.task(rid)
        if (task?.status === 'done') {
          let asset: Asset | null = null
          try {
            asset = await this.collect(job, task, job.projectId)
          } catch (e) {
            // 历史里任务已 done 但远端产物地址暂不可取：已有本地落盘结果则保持成功，不把已完成任务判死
            if (job.resultPaths?.length || job.assetIds?.length) {
              this.repo.updateJob(job.id, { status: 'succeeded', progress: { value: 1, max: 1 }, error: undefined })
              this.emit({ jobId: job.id, nodeId: job.nodeId ?? '', type: 'succeeded', progress: 1, assetPaths: job.resultPaths || [], elapsedSec: typeof job.elapsedSec === 'number' ? job.elapsedSec : undefined })
              continue
            }
            this.fail(job, e)
            continue
          }
          this.repo.updateJob(job.id, {
            status: 'succeeded',
            progress: { value: 1, max: 1 },
            assetIds: asset ? [asset.id] : [],
            resultPaths: asset ? [asset.filePath] : [],
            ...(typeof task.elapsed_sec === 'number' ? { elapsedSec: task.elapsed_sec } : {})
          } as Partial<Job>)
          this.emit({
            jobId: job.id,
            nodeId: job.nodeId ?? '',
            type: 'succeeded',
            progress: 1,
            assetPaths: asset ? [asset.filePath] : [],
            elapsedSec: typeof task.elapsed_sec === 'number' ? task.elapsed_sec : undefined
          })
          continue
        }
        if (task?.status === 'failed' || task?.status === 'canceled') {
          const rawMsg = task.error || (task.status === 'canceled' ? '任务已取消' : '生成失败')
          const msg = task.status === 'failed' ? explainTaskError(job.kind, rawMsg) : rawMsg
          this.repo.updateJob(job.id, { status: task.status === 'canceled' ? 'canceled' : 'failed', error: msg })
          this.emit({ jobId: job.id, nodeId: job.nodeId ?? '', type: task.status === 'canceled' ? 'canceled' : 'failed', error: msg })
          continue
        }
      } catch {
        /* 历史接口失败，按中断处理 */
      }
      // 后端不在跑 + 队列/历史都没有这个任务 → 应用重启时已中断
      if (!backendRunning) {
        this.repo.updateJob(job.id, { status: 'failed', error: '应用重启时任务中断（后端无此任务）' })
        this.emit({ jobId: job.id, nodeId: job.nodeId ?? '', type: 'failed', error: '应用重启时任务中断，请重新生成' })
      }
    }
    this.drainQueue()
  }

  async cancel(jobId: string): Promise<{ ok: boolean; reason?: string }> {
    const job = this.repo.listJobs().find((j) => j.id === jobId)
    if (!job) return { ok: false, reason: '任务不存在' }
    if (job.status === 'canceled' || job.status === 'failed' || job.status === 'succeeded') return { ok: true }

    // 还在画布队列里等待：直接移除，不影响当前执行中的任务
    if (job.status === 'queued' && this.activeJobId !== jobId) {
      this.repo.updateJob(jobId, { status: 'canceled', error: '已取消', queueArgs: undefined })
      this.emit({ jobId, nodeId: job.nodeId ?? '', type: 'canceled', error: '已取消' })
      return { ok: true }
    }

    // 当前正在执行且还没拿到远端 id：fork 子进程或官方请求准备阶段
    if (this.activeJobId === jobId && !job.remoteId) {
      this.activeController?.abort()
      this.repo.updateJob(jobId, { status: 'canceled', error: '已取消', queueArgs: undefined })
      this.emit({ jobId, nodeId: job.nodeId ?? '', type: 'canceled', error: '已取消' })
      return { ok: true }
    }

    // fork 本地子进程任务：取消就是结束子进程，等子进程退出后由 execute finally 拉起下一项
    if (!job.remoteId) {
      if (job.local) {
        this.activeController?.abort()
        this.repo.updateJob(jobId, { status: 'canceled', error: '已取消', queueArgs: undefined })
        this.emit({ jobId, nodeId: job.nodeId ?? '', type: 'canceled', error: '已取消' })
        return { ok: true }
      }
      return { ok: false, reason: '任务还没有远端 id' }
    }

    const res = await this.client.cancel(job.remoteId)
    if (!res.ok) {
      this.repo.updateJob(jobId, { message: res.reason })
      this.emit({ jobId, nodeId: job.nodeId ?? '', type: 'log', message: res.reason })
      return res
    }
    const timer = this.timers.get(jobId)
    if (timer) clearTimeout(timer)
    this.timers.delete(jobId)
    this.repo.updateJob(jobId, { status: 'canceled', error: '已取消', queueArgs: undefined })
    this.emit({ jobId, nodeId: job.nodeId ?? '', type: 'canceled', error: '已取消' })
    // 通知 poll 结束，释放画布队列占用
    this.pollDone.get(jobId)?.()
    return { ok: true }
  }

  async recipes() {
    return this.client.recipes()
  }

  dispose(): void {
    this.disposed = true
    for (const t of this.timers.values()) clearTimeout(t)
    this.timers.clear()
    // 关窗时结束当前 fork 子进程，不留孤儿 tela.exe；排队任务保留到下次启动继续
    this.activeController?.abort()
    this.activeController = null
    this.pollDone.clear()
    this.streamOff?.()
    this.streamOff = null
  }
}
