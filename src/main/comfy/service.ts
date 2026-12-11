import path from 'node:path'
import type { ComfyEvent } from '@shared/ipc'
import type { Asset, Job } from '@shared/types'
import { ComfyClient, type HistoryEntry } from './client'
import { buildH3Workflow, buildMossWorkflow, type H3Params, type MossParams } from './workflow'
import { injectCustomWorkflow, type CustomWorkflow, type InjectValues } from '@shared/workflow'
import type { Repo } from '../repo'

interface OutputFile {
  filename: string
  subfolder: string
  type: string
}

function collectOutputs(entry: HistoryEntry): OutputFile[] {
  const out: OutputFile[] = []
  const seen = new Set<string>()
  for (const nodeOut of Object.values(entry.outputs ?? {})) {
    for (const value of Object.values(nodeOut)) {
      const arr = Array.isArray(value) ? value : [value]
      for (const item of arr) {
        if (item && typeof item === 'object') {
          const rec = item as Record<string, unknown>
          if (typeof rec.filename === 'string') {
            const key = `${rec.subfolder ?? ''}/${rec.filename}`
            if (!seen.has(key)) {
              seen.add(key)
              out.push({
                filename: rec.filename,
                subfolder: typeof rec.subfolder === 'string' ? rec.subfolder : '',
                type: typeof rec.type === 'string' ? rec.type : 'output'
              })
            }
          }
        }
      }
    }
  }
  return out
}

export class ComfyService {
  private timers = new Map<string, NodeJS.Timeout>()

  constructor(
    private client: ComfyClient,
    private repo: Repo,
    private emit: (e: ComfyEvent) => void,
    private timeoutMs: () => number
  ) {}

  private newJob(kind: Job['kind'], projectId: string, base: Partial<Job>): Job {
    const now = Date.now()
    const job: Job = {
      id: `j_${Math.random().toString(36).slice(2, 10)}`,
      kind,
      projectId,
      status: 'queued',
      prompt: base.prompt ?? '',
      negative: base.negative,
      model: base.model,
      seed: base.seed ?? 0,
      params: base.params ?? {},
      assetIds: [],
      createdAt: now,
      updatedAt: now,
      log: []
    }
    this.repo.createJob(job)
    return job
  }

  async runCustom(args: {
    projectId: string
    kind: 'image' | 'video'
    workflow: CustomWorkflow
    values: InjectValues
    prompt: string
    negative?: string
    seed: number
    model?: string
  }): Promise<Job> {
    const job = this.newJob(args.kind === 'video' ? 'h3-ref2va' : 'moss-t2i', args.projectId, {
      prompt: args.prompt,
      negative: args.negative,
      model: args.model,
      seed: args.seed,
      params: { customWorkflowId: args.workflow.id, values: args.values }
    })

    void (async () => {
      try {
        const uploaded: string[] = []
        for (const p of args.values.refImages ?? []) {
          uploaded.push(await this.client.uploadImage(p))
        }
        const prompt = injectCustomWorkflow(args.workflow.json, args.workflow.mapping, {
          ...args.values,
          refImages: uploaded
        })
        await this.execute(job, prompt)
      } catch (e) {
        this.fail(job, e)
      }
    })()

    return job
  }

  async runH3(args: {
    projectId: string
    params: Omit<H3Params, 'refImages'> & { refImages: string[] }
  }): Promise<Job> {
    const job = this.newJob('h3-ref2va', args.projectId, {
      prompt: args.params.prompt,
      model: args.params.unet,
      seed: args.params.seed,
      params: { ...args.params, refImages: args.params.refImages }
    })

    void (async () => {
      try {
        // 提交前先校验依赖文件，避免 ComfyUI 跑到一半才报 FileNotFound
        const [unets, loras, clips, pddLoras, vaes] = await Promise.all([
          this.client.modelsForNode('UNETLoader', 'unet_name'),
          this.client.modelsForNode('MiniMaxH3LoRACompatibilityLoaderT8Advanced', 'lora_name'),
          this.client.modelsForNode('CLIPLoader', 'clip_name'),
          this.client.modelsForNode('MiniMaxH3LoRACompatibilityLoaderT8Advanced', 'lora_name'),
          this.client.modelsForNode('VAELoader', 'vae_name')
        ])
        const missing: string[] = []
        if (unets.length && !unets.includes(args.params.unet)) missing.push(`主模型 ${args.params.unet}`)

        // PDD 8 步 LoRA 必须配 full non-pruned 基模（AdaLN 2688 输入）。
        // pruned/turbo 变体头数对不上，ComfyUI 会直接抛 ValueError（实测：MiniMax H3 PDD requires a full
        // non-pruned base with AdaLN input 2688）。提交前拦截并给出可选基模清单。
        const isPddLora = /pdd/i.test(args.params.lora ?? '')
        if (isPddLora && /pruned|turbo/i.test(args.params.unet)) {
          const fullBases = unets.filter((u) => /^s3_|full|raw/i.test(u) && !/pruned|turbo/i.test(u))
          throw new Error(
            `PDD 8 步加速 LoRA 不能配 pruned/turbo 基模（AdaLN 头数不匹配，ComfyUI 必报错）。\n` +
              `当前基模：${args.params.unet}\n` +
              `请在节点面板把基模换成完整版，如：\n- ${fullBases.join('\n- ') || 's3_raw_int8.safetensors'}`
          )
        }

        // PDD LoRA：下拉候选名和磁盘文件名可能不一致（如 ..._pdd.safetensors vs ..._pdd-T8.safetensors）
        // 这里做一次自动纠正，避免因为差一个后缀就拒跑
        const pddCandidates = pddLoras
        let resolvedLora = args.params.lora
        if (resolvedLora) {
          const onDisk = loras.includes(resolvedLora)
          if (!onDisk && pddCandidates.includes(resolvedLora)) {
            const base = resolvedLora.replace(/\.safetensors$/i, '')
            const near = pddCandidates.filter((c) => {
              const cbase = c.replace(/\.safetensors$/i, '')
              return c !== resolvedLora && (cbase.startsWith(base) || base.startsWith(cbase))
            })
            const usable = near.filter((c) => loras.includes(c))
            if (usable.length === 1) {
              resolvedLora = usable[0]
              job.log = [...job.log, `LoRA 自动纠正：${args.params.lora} → ${resolvedLora}`]
              this.repo.updateJob(job.id, { log: job.log })
            }
          }
          if (!loras.includes(resolvedLora)) {
            missing.push(`H3 PDD LoRA ${resolvedLora}（磁盘上不存在）`)
          }
        }
        if (args.params.clip && clips.length && !clips.includes(args.params.clip)) missing.push(`CLIP ${args.params.clip}`)
        if (missing.length) {
          throw new Error(
            `ComfyUI 缺少依赖文件：\n- ${missing.join('\n- ')}\n\n` +
              `可选 PDD LoRA（节点要求 *_comfyui_pdd.safetensors）：\n- ${pddCandidates.join('\n- ') || '（节点未提供候选）'}\n\n` +
              `把缺失文件放进 models/loras 或 models/diffusion_models 后点「刷新模型」。`
          )
        }

        const uploaded: string[] = []
        for (const p of args.params.refImages) {
          uploaded.push(await this.client.uploadImage(p))
        }
        // 音频 / 视频输入同样先上传到 ComfyUI input 目录
        const audioFile = args.params.audioFile
          ? await this.client.uploadImage(args.params.audioFile)
          : undefined
        const videoFile = args.params.videoFile
          ? await this.client.uploadImage(args.params.videoFile)
          : undefined
        const prompt = buildH3Workflow({ ...args.params, lora: resolvedLora, refImages: uploaded, audioFile, videoFile })
        await this.execute(job, prompt)
      } catch (e) {
        this.fail(job, e)
      }
    })()

    return job
  }

  async runMoss(args: { projectId: string; params: MossParams & { refImages?: string[] } }): Promise<Job> {
    const job = this.newJob('moss-t2i', args.projectId, {
      prompt: args.params.prompt,
      negative: args.params.negative,
      model: args.params.unet,
      seed: args.params.seed,
      params: { ...args.params }
    })
    void (async () => {
      try {
        // 有参考图（节点内容 / 画布上游 / 引用）→ 图生图：LoadImage → VAE Encode → KSampler latent
        let ref = args.params.refImages?.[0]
        if (ref) ref = await this.client.uploadImage(ref)
        const { refImages: _omit, ...mossParams } = args.params
        const prompt = buildMossWorkflow(mossParams, ref)
        await this.execute(job, prompt)
      } catch (e) {
        this.fail(job, e)
      }
    })()
    return job
  }

  private fail(job: Job, e: unknown): void {
    const msg = e instanceof Error ? e.message : String(e)
    this.repo.updateJob(job.id, { status: 'failed', error: msg, log: [...job.log, msg] })
    this.emit({ jobId: job.id, type: 'failed', error: msg })
  }

  private async execute(job: Job, prompt: Record<string, unknown>): Promise<void> {
    const clientId = `twy-${Math.random().toString(36).slice(2, 10)}`
    this.emit({ jobId: job.id, type: 'log', message: '提交到 ComfyUI 队列' })
    const promptId = await this.client.queuePrompt(prompt as never, clientId)
    this.repo.updateJob(job.id, { status: 'running', promptId })
    this.emit({ jobId: job.id, type: 'queued', message: promptId })
    await this.poll(job, promptId)
  }

  private poll(job: Job, promptId: string): Promise<void> {
    const started = Date.now()
    return new Promise((resolve) => {
      const tick = async (): Promise<void> => {
        const elapsed = Date.now() - started
        if (elapsed > this.timeoutMs()) {
          this.repo.updateJob(job.id, { status: 'failed', error: '生成超时，已停止跟踪（任务可能仍在 ComfyUI 中运行）' })
          this.emit({ jobId: job.id, type: 'failed', error: '生成超时' })
          resolve()
          return
        }
        try {
          const entry = await this.client.history(promptId)
          if (entry) {
            if (entry.status?.status_str === 'error') {
              // 从 status.messages 里挖出 [execution_error] 的具体报错（node_type + exception_message）
              let detail = ''
              for (const m of entry.status.messages ?? []) {
                if (Array.isArray(m) && m[0] === 'execution_error') {
                  const d = m[1] as Record<string, unknown>
                  detail = `${d.node_type ?? d.node_id ?? '节点'}: ${d.exception_message ?? JSON.stringify(d).slice(0, 300)}`
                  break
                }
              }
              const msg = detail ? `ComfyUI 执行报错：${detail}` : 'ComfyUI 执行报错，请在 ComfyUI 控制台查看细节'
              this.repo.updateJob(job.id, { status: 'failed', error: msg })
              this.emit({ jobId: job.id, type: 'failed', error: msg })
              resolve()
              return
            }
            const files = collectOutputs(entry)
            if (files.length > 0) {
              const assets = await this.download(job, files, promptId)
              this.repo.updateJob(job.id, { status: 'succeeded', assetIds: assets.map((a) => a.id), progress: { value: 1, max: 1 } })
              this.emit({ jobId: job.id, type: 'succeeded', assetIds: assets.map((a) => a.id) })
              resolve()
              return
            }
            if (entry.status?.completed) {
              this.repo.updateJob(job.id, { status: 'failed', error: '任务完成但没有输出文件' })
              this.emit({ jobId: job.id, type: 'failed', error: '没有输出文件' })
              resolve()
              return
            }
          }
          const fake = Math.min(0.95, 0.08 + elapsed / 1000 / 90)
          this.repo.updateJob(job.id, { progress: { value: fake, max: 1 } })
          this.emit({ jobId: job.id, type: 'progress', progress: { value: fake, max: 1 } })
        } catch {
          /* ComfyUI 短暂不可用，继续轮询 */
        }
        const t = setTimeout(() => void tick(), 900)
        this.timers.set(job.id, t)
      }
      void tick()
    })
  }

  private async download(job: Job, files: OutputFile[], promptId: string): Promise<Asset[]> {
    const assets: Asset[] = []
    for (const f of files) {
      const buf = await this.client.viewBuffer(f.filename, f.subfolder, f.type)
      const ext = path.extname(f.filename) || (job.kind === 'h3-ref2va' ? '.mp4' : '.png')
      const asset = this.repo.saveBuffer(job.projectId, buf, ext, {
        source: job.kind === 'h3-ref2va' ? 'h3' : 'moss',
        prompt: job.prompt,
        negativePrompt: job.negative,
        model: job.model,
        seed: job.seed,
        fileNameHint: f.filename,
        meta: { promptId, params: job.params }
      })
      assets.push(asset)
    }
    return assets
  }

  dispose(): void {
    for (const t of this.timers.values()) clearTimeout(t)
    this.timers.clear()
  }
}
