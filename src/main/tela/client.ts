import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import https from 'node:https'
import { request, requestJson } from '../http'
import type {
  TelaGenerateResponse,
  TelaDownloadProgress,
  TelaCutDetectResult,
  TelaConcatResult,
  TelaImageRequest,
  TelaQueueSnapshot,
  TelaRecipe,
  TelaRecipesResponse,
  TelaScan,
  TelaSettingsBody,
  TelaStatusResponse,
  TelaSwapRequest,
  TelaTask,
  TelaTaskState,
  TelaUpdateStatus,
  TelaUploadResponse,
  TelaUpscaleRequest,
  TelaVideoRequest,
  TelaWatchPromptResult
} from '@shared/tela'

const JSON_HEADER: Record<string, string> = { 'Content-Type': 'application/json' }

const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg'
}

/**
 * Tela Studio 本地服务客户端（FastAPI，默认 127.0.0.1:17860）。
 * 端点与 E:\tela\studio\app.py 对齐：
 *   GET  /api/status             版本 / 环境 / 队列
 *   GET  /api/recipes            采样配方（内置 + 用户）
 *   POST /api/recipes            保存配方
 *   POST /api/generate/video     standard | multiref | fl2va | inpaint | shots
 *   POST /api/generate/image     standard | inpaint
 *   POST /api/generate/swap      换人 / Viggle 重制
 *   GET  /api/queue              active + pending
 *   GET  /api/history/{task_id}  单任务结果
 *   DELETE /api/queue/{task_id}  移出队列
 *   POST /api/task/cancel        取消当前任务
 *   POST /api/upload             参考素材落盘（返回绝对路径）
 *   GET  /outputs/...            产物静态下载
 */
export class TelaClient {
  constructor(private baseUrl: string) {}

  get base(): string {
    return this.baseUrl
  }

  setBaseUrl(url: string): void {
    this.baseUrl = url.trim().replace(/\/+$/, '')
  }

  private u(p: string): string {
    return /^https?:/i.test(p) ? p : `${this.baseUrl}${p.startsWith('/') ? '' : '/'}${p}`
  }

  status(): Promise<TelaStatusResponse> {
    return requestJson<TelaStatusResponse>(this.u('/api/status'), { timeoutMs: 25_000 })
  }

  async recipes(): Promise<TelaRecipe[]> {
    const res = await requestJson<TelaRecipesResponse>(this.u('/api/recipes'), { timeoutMs: 15_000 })
    return res.recipes ?? []
  }

  saveRecipe(body: {
    id?: string
    name: string
    desc?: string
    badge?: string
    source?: string
    params: Record<string, unknown>
  }): Promise<{ ok: boolean; recipe: TelaRecipe; recipes: TelaRecipe[] }> {
    return requestJson(this.u('/api/recipes'), {
      method: 'POST',
      headers: JSON_HEADER,
      body: JSON.stringify(body)
    })
  }

  generateVideo(body: TelaVideoRequest): Promise<TelaGenerateResponse> {
    return requestJson<TelaGenerateResponse>(this.u('/api/generate/video'), {
      method: 'POST',
      headers: JSON_HEADER,
      body: JSON.stringify(body),
      timeoutMs: 60_000
    })
  }

  generateImage(body: TelaImageRequest): Promise<TelaGenerateResponse> {
    return requestJson<TelaGenerateResponse>(this.u('/api/generate/image'), {
      method: 'POST',
      headers: JSON_HEADER,
      body: JSON.stringify(body),
      timeoutMs: 60_000
    })
  }

  generateSwap(body: TelaSwapRequest): Promise<TelaGenerateResponse> {
    return requestJson<TelaGenerateResponse>(this.u('/api/generate/swap'), {
      method: 'POST',
      headers: JSON_HEADER,
      body: JSON.stringify(body),
      timeoutMs: 60_000
    })
  }

  /** 独立超分：对已有图片/视频放大（不注入 checkpoint / prompt） */
  generateUpscale(body: TelaUpscaleRequest): Promise<TelaGenerateResponse> {
    return requestJson<TelaGenerateResponse>(this.u('/api/generate/upscale'), {
      method: 'POST',
      headers: JSON_HEADER,
      body: JSON.stringify(body),
      timeoutMs: 60_000
    })
  }

  /** 暂停 / 恢复队列（只影响排队中的任务，不打断正在跑的） */
  queuePause(paused: boolean): Promise<{ ok: boolean; paused: boolean; queue: TelaQueueSnapshot }> {
    return requestJson(this.u('/api/queue/pause'), {
      method: 'POST',
      headers: JSON_HEADER,
      body: JSON.stringify({ paused }),
      timeoutMs: 10_000
    })
  }

  /** 调整排队顺序：direction = up | down | top */
  queueReorder(taskId: string, direction: 'up' | 'down' | 'top'): Promise<{ ok: boolean; queue?: TelaQueueSnapshot }> {
    return requestJson(this.u(`/api/queue/${encodeURIComponent(taskId)}/reorder`), {
      method: 'POST',
      headers: JSON_HEADER,
      body: JSON.stringify({ direction }),
      timeoutMs: 10_000
    })
  }

  /** 清空待跑队列（活动任务不受影响） */
  queueClear(): Promise<{ ok: boolean; queue?: TelaQueueSnapshot }> {
    return requestJson(this.u('/api/queue/clear'), {
      method: 'POST',
      headers: JSON_HEADER,
      body: '{}',
      timeoutMs: 15_000
    })
  }

  queue(): Promise<TelaQueueSnapshot> {
    return requestJson<TelaQueueSnapshot>(this.u('/api/queue'), { timeoutMs: 10_000 })
  }

  /** 写 Tela 配置（模型目录 / GPU / 显存与内存预算 / 文本编码 / 温控）；空 models_dir 表示保持 Tela 现有配置 */
  saveSettings(body: TelaSettingsBody): Promise<Record<string, unknown>> {
    return requestJson<Record<string, unknown>>(this.u('/api/settings'), {
      method: 'POST',
      headers: JSON_HEADER,
      body: JSON.stringify(body),
      timeoutMs: 120_000
    })
  }

  async task(id: string): Promise<TelaTask | null> {
    try {
      const res = await requestJson<{ ok: boolean; task: TelaTask }>(this.u(`/api/history/${encodeURIComponent(id)}`), {
        timeoutMs: 15_000
      })
      return res.task
    } catch {
      return null
    }
  }

  /**
   * 取消任务：只从 pending 队列移除。
   * Tela 的 /api/task/cancel 没有 task_id，是全局取消，画布不能替用户按下去
   * （否则会把工作台里别人正在跑的任务一起打掉）。
   */
  async cancel(id: string): Promise<{ ok: boolean; reason?: string }> {
    const res = await request(this.u(`/api/queue/${encodeURIComponent(id)}`), {
      method: 'DELETE',
      timeoutMs: 10_000
    }).catch(() => null)
    if (res && res.status >= 200 && res.status < 300) return { ok: true }
    const q = await this.queue().catch(() => null)
    if (q?.active?.id === id) {
      return { ok: false, reason: '任务正在渲染：Tela 只提供全局取消，已保留该任务（需要中止请到 Tela 工作台点取消）' }
    }
    return { ok: false, reason: '任务已不在队列中（可能已完成或已从队列移除）' }
  }

  /**
   * 中止当前正在跑的任务（下载 / 渲染）。
   * Tela 的 /api/task/cancel 不带 task_id，是全局取消——只在用户明确点「取消」时调。
   */
  async cancelCurrentTask(): Promise<{ ok: boolean; message?: string }> {
    try {
      const res = await requestJson<{ ok: boolean; message?: string }>(this.u('/api/task/cancel'), {
        method: 'POST',
        headers: JSON_HEADER,
        body: '{}',
        timeoutMs: 20_000
      })
      return { ok: res.ok !== false, message: res.message }
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) }
    }
  }

  /** 参考素材上传：返回 /outputs/uploads 下的绝对路径 */
  async upload(filePath: string): Promise<TelaUploadResponse> {
    const buf = await fs.promises.readFile(filePath)
    const boundary = `----twy${Math.random().toString(16).slice(2)}`
    const filename = path.basename(filePath).replace(/["\r\n]/g, '_')
    const mime = MIME[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream'
    const head = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`,
      'utf8'
    )
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8')
    const res = await request(this.u('/api/upload'), {
      method: 'POST',
      headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
      body: Buffer.concat([head, buf, tail]),
      timeoutMs: 300_000
    })
    const text = res.body.toString('utf8')
    if (res.status < 200 || res.status >= 300) throw new Error(`上传失败 HTTP ${res.status}：${text.slice(0, 300)}`)
    return JSON.parse(text) as TelaUploadResponse
  }

  /**
   * 订阅 Tela 的 SSE 日志/预览流（GET /api/logs/stream）。
   * 返回取消函数；断流自动重连。事件里带 hud_lines（ANSI 半块字符画）就是实时预览帧。
   */
  streamLogs(onEvent: (ev: Record<string, unknown>) => void): () => void {
    const url = new URL(this.u('/api/logs/stream'))
    const lib = url.protocol === 'https:' ? https : http
    let closed = false
    let req: http.ClientRequest | null = null
    let buf = ''

    const connect = (): void => {
      if (closed) return
      req = lib.get(
        {
          hostname: url.hostname,
          port: url.port || (url.protocol === 'https:' ? 443 : 80),
          path: url.pathname + url.search,
          headers: { Accept: 'text/event-stream' }
        },
        (res) => {
          res.setEncoding('utf8')
          res.on('data', (chunk: string) => {
            buf += chunk
            let idx = buf.indexOf('\n\n')
            while (idx >= 0) {
              const part = buf.slice(0, idx)
              buf = buf.slice(idx + 2)
              const line = part.split('\n').find((l) => l.startsWith('data: '))
              if (line) {
                try {
                  onEvent(JSON.parse(line.slice(6)) as Record<string, unknown>)
                } catch {
                  /* 忽略坏帧 */
                }
              }
              idx = buf.indexOf('\n\n')
            }
            if (buf.length > 2_000_000) buf = ''
          })
          res.on('end', () => {
            if (!closed) setTimeout(connect, 1200)
          })
          res.on('error', () => {
            if (!closed) setTimeout(connect, 1500)
          })
        }
      )
      req.on('error', () => {
        if (!closed) setTimeout(connect, 1500)
      })
    }

    connect()
    return () => {
      closed = true
      req?.destroy()
    }
  }

  /** 模型清单缓存：/api/status 每次都要扫一遍模型目录（秒级），展开参数面板不该等它 */
  private scanCache: { ts: number; data: TelaScan } | null = null
  private static readonly SCAN_TTL_MS = 5 * 60_000

  /** 设置里改了模型目录后必须立刻作废缓存，否则 5 分钟内仍返回旧目录的清单 */
  invalidateModelsCache(): void {
    this.scanCache = null
  }

  /** 模型管家：/api/status 的 models 扫描（catalog + 已安装清单） */
  async models(force = false): Promise<TelaScan> {
    if (!force && this.scanCache && Date.now() - this.scanCache.ts < TelaClient.SCAN_TTL_MS) {
      return this.scanCache.data
    }
    // 直接取原始 /api/status（service.status() 会重组丢掉 models 字段）
    const rawRes = await requestJson<{ models?: unknown; config?: Record<string, unknown> }>(this.u('/api/status'), {
      timeoutMs: 30_000
    })
    const fallback: TelaScan = {
      models_dir: typeof rawRes.config?.['models_dir'] === 'string' ? (rawRes.config['models_dir'] as string) : '',
      exists: false,
      catalog: [],
      available_dit: [],
      available_loras: [],
      available_dwd_adapters: [],
      available_text_encoders: [],
      available_image_vaes: []
    }
    const raw = (rawRes.models as TelaScan | undefined) ?? fallback
    // React #31 防线：catalog entry 必须是扁平对象（字符串/数字/布尔），防止后端塞嵌套对象被当 children 渲染
    const catalog = (Array.isArray(raw.catalog) ? raw.catalog : []).filter(
      (it): it is TelaScan['catalog'][number] =>
        !!it && typeof it === 'object' && !Array.isArray(it) && typeof (it as { id?: unknown }).id === 'string'
    )
    // Tela 0.6.x 的 available_* 是文件名字符串数组（旧版/部分后端是 {filename} 对象数组），两种都要认
    const names = (v: unknown): string[] =>
      Array.isArray(v)
        ? v
            .map((x) => {
              if (typeof x === 'string') return x
              if (x && typeof x === 'object' && typeof (x as { filename?: unknown }).filename === 'string') {
                return (x as { filename: string }).filename
              }
              return ''
            })
            .filter((s) => !!s)
        : []
    // LoRA 详情保留 abs_path：主进程不再直接读缩略图，但 renderer 需要它拼同目录同名缩略图（twyasset://local/...）
    const rawScan = raw as unknown as { available_loras?: unknown; available_loras_detail?: unknown }
    const loraDetailsSource = Array.isArray(rawScan.available_loras_detail)
      ? rawScan.available_loras_detail
      : Array.isArray(rawScan.available_loras)
        ? rawScan.available_loras.filter((x) => !!x && typeof x === 'object')
        : []
    const loraDetails = loraDetailsSource
      .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
      .map((x) => ({
        filename: typeof x['filename'] === 'string' ? (x['filename'] as string) : '',
        ...(typeof x['abs_path'] === 'string' && x['abs_path'] ? { abs_path: x['abs_path'] as string } : {}),
        ...(typeof x['role'] === 'string' ? { role: x['role'] as string } : {}),
        ...(typeof x['from_fallback'] === 'boolean' ? { from_fallback: x['from_fallback'] as boolean } : {})
      }))
      .filter((x) => !!x.filename)
    const scan: TelaScan = {
      ...raw,
      catalog,
      available_dit: names(raw.available_dit),
      available_loras: names(raw.available_loras),
      available_loras_detail: loraDetails,
      available_dwd_adapters: names(raw.available_dwd_adapters),
      available_text_encoders: names(raw.available_text_encoders),
      available_image_vaes: names(raw.available_image_vaes),
      available_refmods: names(raw.available_refmods),
      available_upscalers: names(raw.available_upscalers),
      available_latent_upscalers: names(raw.available_latent_upscalers),
      available_controlnets: names(raw.available_controlnets),
      available_dials: names(raw.available_dials)
    }
    this.scanCache = { ts: Date.now(), data: scan }
    return scan
  }

  /** 硬切镜检测（POST /api/video/detect-cuts）：返回切点秒与分段 */
  detectCuts(videoPath: string, threshold = 0.3): Promise<TelaCutDetectResult> {
    return requestJson<TelaCutDetectResult>(this.u('/api/video/detect-cuts'), {
      method: 'POST',
      headers: JSON_HEADER,
      body: JSON.stringify({ video_path: videoPath, threshold }),
      timeoutMs: 180_000
    })
  }

  /** 看片写词（POST /api/swap/watch-prompt）：参考图 + 视频帧网格 → 一段可直接用的提示词 */
  watchPrompt(body: {
    guide_video: string
    role_image?: string
    extra_images?: string[]
    /** 额外参考图语义，与 studio 同名字段 */
    extra_ref_roles?: string[]
    swap_scene_note?: string
    swap_engine?: string
    prompt_style?: string
    keep_bg?: boolean
    keep_audio?: boolean
    blur_mode?: string
    /** 试片时长（秒）：preview_5s 传 5，全长传视频总长 */
    seconds?: number
    notes?: string
  }): Promise<TelaWatchPromptResult> {
    return requestJson<TelaWatchPromptResult>(this.u('/api/swap/watch-prompt'), {
      method: 'POST',
      headers: JSON_HEADER,
      body: JSON.stringify(body),
      timeoutMs: 180_000
    })
  }

  /** 分镜无损拼接（POST /api/storyboard/concat）：流拷贝，失败自动重编码 */
  concat(clips: string[], outName = '', reencode = false): Promise<TelaConcatResult> {
    return requestJson<TelaConcatResult>(this.u('/api/storyboard/concat'), {
      method: 'POST',
      headers: JSON_HEADER,
      body: JSON.stringify({ clips, out_name: outName, reencode }),
      timeoutMs: 600_000
    })
  }

  downloadModels(modelIds: string[]): Promise<{ ok: boolean }> {
    return requestJson(this.u('/api/download-models'), {
      method: 'POST',
      headers: JSON_HEADER,
      body: JSON.stringify({ model_ids: modelIds }),
      timeoutMs: 60_000
    })
  }

  downloadBundle(body: {
    path?: string
    precision?: 'auto' | 'nvfp4' | 'int4' | 'int8'
    playstyles?: Array<'swap' | 'image' | 'video'>
  }): Promise<Record<string, unknown>> {
    return requestJson(this.u('/api/download-bundle'), {
      method: 'POST',
      headers: JSON_HEADER,
      body: JSON.stringify(body),
      timeoutMs: 120_000
    })
  }

  taskState(): Promise<TelaTaskState> {
    return requestJson<TelaTaskState>(this.u('/api/task'), { timeoutMs: 10_000 })
  }

  // ── 模型下载进度 ──
  // Tela 的下载是一条阻塞的子进程（hf_hub_download），而 tqdm 进度条写 stderr、
  // 在管道（非 TTY）下会被自动禁用，所以 /api/task 的 progress_text 一直停在前面的 [ENV] 行，
  // 前端只能看到"任务在跑"却完全看不到进度。
  // 这里不猜它的文本，直接量磁盘：_studio_dl_tmp 下 .incomplete 的字节 = 已下字节；
  // 当前项与目标大小从日志那行 `[i/N] ⬇ 准备下载：<名称> (约 X GB)` 取。
  private dlModelsDir = ''
  private dlModelsDirTs = 0
  private dlLogCache: { ts: number; lines: string[] } = { ts: 0, lines: [] }
  private dlSample: { ts: number; bytes: number; speed: number; grewTs: number } | null = null
  private dlPrevActive = false
  private dlLast: { ok: boolean; message: string; at: number } | null = null

  private async resolveModelsDir(): Promise<string> {
    if (this.dlModelsDir && Date.now() - this.dlModelsDirTs < 60_000) return this.dlModelsDir
    try {
      const raw = await requestJson<{ config?: Record<string, unknown> }>(this.u('/api/status'), { timeoutMs: 20_000 })
      const dir = typeof raw.config?.['models_dir'] === 'string' ? (raw.config['models_dir'] as string) : ''
      if (dir) {
        this.dlModelsDir = dir
        this.dlModelsDirTs = Date.now()
      }
    } catch {
      // 拿不到就沿用上次的
    }
    return this.dlModelsDir
  }

  /** 递归统计下载中/待搬移的文件字节（跳过 .lock，只认数据文件） */
  private countStagedBytes(root: string): number {
    if (!root || !fs.existsSync(root)) return 0
    let total = 0
    const stack: string[] = [root]
    while (stack.length) {
      const cur = stack.pop() as string
      let ents: fs.Dirent[]
      try {
        ents = fs.readdirSync(cur, { withFileTypes: true })
      } catch {
        continue
      }
      for (const e of ents) {
        const p = path.join(cur, e.name)
        if (e.isDirectory()) {
          stack.push(p)
          continue
        }
        if (!/\.(incomplete|safetensors|ckpt|pt|pth|bin|sft)$/i.test(e.name)) continue
        try {
          total += fs.statSync(p).size
        } catch {
          // 正被写入时偶发失败，忽略
        }
      }
    }
    return total
  }

  private async downloadLogLines(): Promise<string[]> {
    if (Date.now() - this.dlLogCache.ts < 4000) return this.dlLogCache.lines
    try {
      const r = await requestJson<{ lines?: string[] }>(this.u('/api/logs/full'), { timeoutMs: 15_000 })
      this.dlLogCache = { ts: Date.now(), lines: r.lines ?? [] }
    } catch {
      // 保留旧缓存
    }
    return this.dlLogCache.lines
  }

  async downloadProgress(): Promise<TelaDownloadProgress> {
    const task = await this.taskState()
    const base: TelaDownloadProgress = {
      active: false,
      taskType: task.task_type,
      title: task.title,
      stage: 'idle',
      itemIndex: 0,
      itemTotal: 0,
      bytesDone: 0,
      bytesTotal: 0,
      percent: 0,
      overallPercent: 0,
      speedBps: 0,
      etaSec: -1,
      stalled: false,
      message: '',
      lastError: task.last_error
    }
    if (!task.running || task.task_type !== 'download') {
      // 任务刚结束：从日志尾部判一次成败并留档，避免进度块一消失就没法复盘
      if (this.dlPrevActive) {
        this.dlPrevActive = false
        const tail = (await this.downloadLogLines()).slice(-8).join('\n')
        const bad = /Traceback|下载失败|校验未通过|下载任务已取消/.test(tail)
        const good = /✓ 下载并校验就位|✓ 所选模型已全部齐备/.test(tail)
        const badLine = tail.split('\n').filter((l) => /Traceback|下载失败|校验未通过|已取消/.test(l)).slice(-1)[0]
        this.dlLast = {
          ok: good && !bad,
          message: bad ? (badLine ?? '下载中断').slice(0, 200) : good ? '全部模型已下载并校验就位' : '任务结束，未捕获到明确结果',
          at: Date.now()
        }
      }
      this.dlSample = null
      return { ...base, lastResult: this.dlLast }
    }
    this.dlPrevActive = true

    const modelsDir = await this.resolveModelsDir()
    const lines = await this.downloadLogLines()

    // 日志里最后一个 [i/N] 行决定"当前第几项、在干什么"
    let itemIndex = 0
    let itemTotal = 0
    let line = ''
    for (let i = lines.length - 1; i >= 0; i--) {
      const m = /\[(\d+)\/(\d+)\]/.exec(lines[i])
      if (m) {
        itemIndex = Number(m[1])
        itemTotal = Number(m[2])
        line = lines[i]
        break
      }
    }
    const dl = /准备下载[：:]\s*(.+?)\s*\(约\s*([\d.]+)\s*GB\)/.exec(line)
    const itemName = dl ? dl[1] : undefined
    const sizeGb = dl ? Number(dl[2]) : 0
    const bytesTotal = sizeGb > 0 ? Math.round(sizeGb * 1024 ** 3) : 0
    const alreadyDone = !!line && !dl

    const bytesDone = this.countStagedBytes(path.join(modelsDir, '_studio_dl_tmp'))
    const now = Date.now()
    if (!this.dlSample) {
      this.dlSample = { ts: now, bytes: bytesDone, speed: 0, grewTs: now }
    } else if (bytesDone > this.dlSample.bytes) {
      const dt = (now - this.dlSample.ts) / 1000
      const db = bytesDone - this.dlSample.bytes
      if (dt > 0.2) this.dlSample.speed = db / dt
      this.dlSample.ts = now
      this.dlSample.bytes = bytesDone
      this.dlSample.grewTs = now
    } else {
      this.dlSample.ts = now
      this.dlSample.bytes = bytesDone
    }

    const percent = bytesTotal > 0 ? Math.min(100, (bytesDone / bytesTotal) * 100) : 0
    const seen = Math.max(0, itemIndex - 1)
    const overallPercent =
      itemTotal > 0 ? Math.min(100, ((seen + (alreadyDone ? 1 : percent / 100)) / itemTotal) * 100) : 0
    const stalled = bytesDone > 0 && now - this.dlSample.grewTs > 60_000
    const etaSec = bytesTotal > 0 && this.dlSample.speed > 50_000 ? (bytesTotal - bytesDone) / this.dlSample.speed : -1

    let stage: TelaDownloadProgress['stage'] = 'prepare'
    if (alreadyDone) stage = 'verifying'
    else if (!bytesTotal) stage = 'prepare'
    else if (bytesDone > 0) stage = 'downloading'

    let message = ''
    if (stalled) message = '超过 1 分钟没有新数据，可能已卡住（可取消后重下，支持断点续传）'
    else if (stage === 'downloading') message = '正在下载'
    else if (itemName) message = '正在与镜像建立连接 / 校验分片'

    return {
      ...base,
      active: true,
      stage,
      itemIndex,
      itemTotal,
      itemName,
      bytesDone,
      bytesTotal,
      percent,
      overallPercent,
      speedBps: this.dlSample.speed,
      etaSec,
      stalled,
      modelsDir,
      message,
      lastResult: this.dlLast
    }
  }

  logsFull(): Promise<{ lines: string[] }> {
    return requestJson<{ lines: string[] }>(this.u('/api/logs/full'), { timeoutMs: 15_000 })
  }

  updateStatus(): Promise<TelaUpdateStatus> {
    return requestJson<TelaUpdateStatus>(this.u('/api/update/status'), { timeoutMs: 30_000 })
  }

  updateCheck(force = false): Promise<Record<string, unknown>> {
    return requestJson(this.u(`/api/update/check${force ? '?force=true' : ''}`), { timeoutMs: 60_000 })
  }

  updatePrepare(mirror?: string): Promise<Record<string, unknown>> {
    return requestJson(this.u('/api/update/prepare'), {
      method: 'POST',
      headers: JSON_HEADER,
      body: JSON.stringify(mirror ? { mirror } : {}),
      timeoutMs: 120_000
    })
  }

  updateRestart(): Promise<Record<string, unknown>> {
    return requestJson(this.u('/api/update/restart'), {
      method: 'POST',
      headers: JSON_HEADER,
      body: '{}',
      timeoutMs: 30_000
    })
  }

  updateRollback(backupName = ''): Promise<Record<string, unknown>> {
    return requestJson(this.u('/api/update/rollback'), {
      method: 'POST',
      headers: JSON_HEADER,
      body: JSON.stringify({ backup_name: backupName }),
      timeoutMs: 120_000
    })
  }

  updateSkip(version: string): Promise<Record<string, unknown>> {
    return requestJson(this.u('/api/update/skip'), {
      method: 'POST',
      headers: JSON_HEADER,
      body: JSON.stringify({ version }),
      timeoutMs: 30_000
    })
  }
  /** 产物下载：result_url 形如 /outputs/videos/xxx.mp4 */
  async downloadOutput(resultUrl: string): Promise<Buffer> {
    const res = await request(this.u(resultUrl), { timeoutMs: 600_000 })
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`下载产物失败 HTTP ${res.status}：${res.body.toString('utf8').slice(0, 200)}`)
    }
    return res.body
  }
}
