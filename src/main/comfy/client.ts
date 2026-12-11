import fs from 'node:fs'
import path from 'node:path'
import { request, requestJson } from '../http'
import type { ComboOptions, ComfyStatus } from '@shared/types'
import type { ComfyPrompt } from './workflow'

interface ObjectInfoNode {
  input?: {
    required?: Record<string, unknown>
    optional?: Record<string, unknown>
  }
}
type ObjectInfo = Record<string, ObjectInfoNode>

function comboOf(info: ObjectInfo, node: string, key: string): string[] {
  const def = info[node]?.input?.required?.[key] ?? info[node]?.input?.optional?.[key]
  if (!Array.isArray(def)) return []
  // 旧式：[[...options], {...}]
  if (Array.isArray(def[0])) return def[0] as string[]
  // 新式：["COMBO", { options: [...] }]
  if (def[0] === 'COMBO') {
    const meta = def[1] as { options?: string[] } | undefined
    return meta?.options ?? []
  }
  return []
}

function uniq(list: string[]): string[] {
  return Array.from(new Set(list.filter(Boolean))).sort((a, b) => a.localeCompare(b))
}

export class ComfyClient {
  baseUrl: string
  private optionsCache: { at: number; data: ComboOptions } | null = null

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, '')
  }

  setBaseUrl(url: string): void {
    this.baseUrl = url.replace(/\/+$/, '')
    this.optionsCache = null
  }

  private url(p: string): string {
    return `${this.baseUrl}${p.startsWith('/') ? p : '/' + p}`
  }

  async status(): Promise<ComfyStatus> {
    try {
      const stats = await requestJson<{
        system?: { comfyui_version?: string; devices?: Array<{ name?: string }> }
      }>(this.url('/system_stats'), { timeoutMs: 6000 })
      const devices = (stats.system?.devices ?? []).map((d) => d.name ?? 'device')
      return {
        online: true,
        baseUrl: this.baseUrl,
        version: stats.system?.comfyui_version,
        devices
      }
    } catch (e) {
      return {
        online: false,
        baseUrl: this.baseUrl,
        error: e instanceof Error ? e.message : String(e)
      }
    }
  }

  async objectInfo(force = false): Promise<ObjectInfo> {
    if (!force && this.rawInfoCache && Date.now() - this.rawInfoCache.at < 60_000) {
      return this.rawInfoCache.data
    }
    const info = await requestJson<ObjectInfo>(this.url('/object_info'), { timeoutMs: 60_000 })
    this.rawInfoCache = { at: Date.now(), data: info }
    return info
  }
  private rawInfoCache: { at: number; data: ObjectInfo } | null = null

  async options(force = false): Promise<ComboOptions> {
    if (!force && this.optionsCache && Date.now() - this.optionsCache.at < 30_000) {
      return this.optionsCache.data
    }
    const info = await this.objectInfo(force)
    const data: ComboOptions = {
      checkpoints: uniq(comboOf(info, 'CheckpointLoaderSimple', 'ckpt_name')),
      unets: uniq(comboOf(info, 'UNETLoader', 'unet_name')),
      loras: uniq(comboOf(info, 'LoraLoader', 'lora_name').concat(comboOf(info, 'LoraLoaderModelOnly', 'lora_name'))),
      clips: uniq(comboOf(info, 'CLIPLoader', 'clip_name')),
      vaes: uniq(comboOf(info, 'VAELoader', 'vae_name')),
      samplers: uniq(comboOf(info, 'KSampler', 'sampler_name')),
      schedulers: uniq(comboOf(info, 'KSampler', 'scheduler')),
      pddLoras: uniq(comboOf(info, 'MiniMaxH3PDD8StepSetupT8Advanced', 'pdd_lora_name')),
      videoVaes: [],
      upscalers: uniq(comboOf(info, 'UpscaleModelLoader', 'model_name')),
      raw: { nodes: Object.keys(info) }
    }
    this.optionsCache = { at: Date.now(), data }
    return data
  }

  /** 参考图 / 输入素材上传，返回 ComfyUI 内部文件名 */
  async uploadImage(filePath: string): Promise<string> {
    const buf = await fs.promises.readFile(filePath)
    const name = `twy_${Date.now()}_${path.basename(filePath).replace(/[^\w.\-]/g, '_')}`
    const boundary = '----twy' + Math.random().toString(16).slice(2)
    const parts: Buffer[] = []
    const pushField = (k: string, v: string): void => {
      parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`))
    }
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`
      )
    )
    parts.push(buf)
    parts.push(Buffer.from('\r\n'))
    pushField('overwrite', 'true')
    pushField('type', 'input')
    parts.push(Buffer.from(`--${boundary}--\r\n`))
    const body = Buffer.concat(parts)

    const res = await request(this.url('/upload/image'), {
      method: 'POST',
      headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
      body,
      timeoutMs: 120_000
    })
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`上传失败 HTTP ${res.status}: ${res.body.toString('utf8').slice(0, 300)}`)
    }
    const json = JSON.parse(res.body.toString('utf8')) as { name: string; subfolder?: string; type?: string }
    return json.subfolder ? `${json.subfolder}/${json.name}` : json.name
  }

  async queuePrompt(prompt: ComfyPrompt, clientId: string): Promise<string> {
    const res = await requestJson<{ prompt_id?: string; error?: unknown; node_errors?: unknown }>(
      this.url('/prompt'),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, client_id: clientId }),
        timeoutMs: 60_000
      }
    ).catch((e) => {
      throw new Error(`提交工作流失败: ${e instanceof Error ? e.message : String(e)}`)
    })
    if (!res.prompt_id) {
      throw new Error(`ComfyUI 拒绝了工作流: ${JSON.stringify(res.error ?? res.node_errors ?? res).slice(0, 800)}`)
    }
    return res.prompt_id
  }

  async history(promptId: string): Promise<HistoryEntry | null> {
    const all = await requestJson<Record<string, HistoryEntry>>(this.url(`/history/${promptId}`), {
      timeoutMs: 30_000
    })
    return all[promptId] ?? null
  }

  async queueState(): Promise<{ running: number; pending: number }> {
    const q = await requestJson<{ queue_running?: unknown[]; queue_pending?: unknown[] }>(this.url('/queue'), {
      timeoutMs: 15_000
    })
    return { running: q.queue_running?.length ?? 0, pending: q.queue_pending?.length ?? 0 }
  }

  async interrupt(): Promise<void> {
    await request(this.url('/interrupt'), { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } })
  }

  async cancelPrompt(promptId: string): Promise<void> {
    await request(this.url('/queue'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ delete: [promptId] })
    }).catch(() => undefined)
  }

  /** 拉取一个输出文件内容 */
  async viewBuffer(filename: string, subfolder: string, type: string): Promise<Buffer> {
    const q = new URLSearchParams({ filename, subfolder, type })
    const res = await request(this.url(`/view?${q.toString()}`), { timeoutMs: 300_000 })
    if (res.status !== 200) throw new Error(`下载输出失败 HTTP ${res.status}`)
    return res.body
  }

  async modelsForNode(node: string, key: string, force = false): Promise<string[]> {
    const info = await this.objectInfo(force)
    return uniq(comboOf(info, node, key))
  }
}

export interface HistoryOutputFile {
  filename: string
  subfolder: string
  type: string
}
export interface HistoryEntry {
  prompt?: unknown
  outputs?: Record<string, Record<string, unknown>>
  status?: { status_str?: string; completed?: boolean; messages?: unknown[] }
}
