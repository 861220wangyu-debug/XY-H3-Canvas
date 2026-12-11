import h3Template from '../workflows/h3-ref2va.json'
import mossTemplate from '../workflows/moss-t2i.json'

export type ComfyNode = {
  inputs: Record<string, unknown>
  class_type: string
  _meta?: Record<string, unknown>
  mode?: number
}
export type ComfyPrompt = Record<string, ComfyNode>

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T
}

function setInput(prompt: ComfyPrompt, nodeId: string, key: string, value: unknown): void {
  const node = prompt[nodeId]
  if (!node) return
  node.inputs[key] = value
}

function mute(prompt: ComfyPrompt, ...ids: string[]): void {
  for (const id of ids) {
    if (prompt[id]) prompt[id].mode = 2
  }
}

function drop(prompt: ComfyPrompt, ...ids: string[]): void {
  for (const id of ids) delete prompt[id]
  for (const node of Object.values(prompt)) {
    for (const [k, v] of Object.entries(node.inputs)) {
      if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && ids.includes(v[0])) {
        delete node.inputs[k]
      }
    }
  }
}

/** H3 官方工作流要求 length 满足 (n % 17 === 5)，且不小于 5 帧 */
export function h3Frames(seconds: number, fps: number): number {
  const raw = Math.max(5, Math.round(seconds * fps))
  return raw + ((5 - (raw % 17)) % 17)
}

export interface H3Params {
  refImages: string[]
  prompt: string
  width: number
  height: number
  seconds: number
  fps: number
  seed: number
  unet: string
  lora: string
  clip: string
  loraStrength: number
  steps: number
  shiftVideo: number
  shiftAudio: number
  upscale: number
  taskType?: string
  audioMode?: string
  audioDenoise?: number
  crf?: number
  frameRate?: number
  /** 已上传到 ComfyUI input 目录的音频文件名（音频驱动） */
  audioFile?: string
  /** 已上传到 ComfyUI input 目录的视频文件名（参考视频 / 视频生视频） */
  videoFile?: string
}

export function buildH3Workflow(p: H3Params): ComfyPrompt {
  const wf = clone(h3Template) as unknown as ComfyPrompt

  const frames = h3Frames(p.seconds, p.fps)
  const seed = Math.floor(p.seed)

  // Pika 双采链：1=UNET → 2=LoRA → 3/4=分块 → 9=双采（LOW 4步 512p / HIGH 2步 1024p）
  setInput(wf, '1', 'unet_name', p.unet)
  setInput(wf, '2', 'lora_name', p.lora)
  setInput(wf, '2', 'strength_model', p.loraStrength)
  setInput(wf, '5', 'clip_name', p.clip)
  setInput(wf, '9', 'seed', seed)
  // 双采步数：steps≥6 → LOW4+HIGH2；否则 LOW3+HIGH3（节点约束 low_evaluations ∈ [1,5]）
  const lowEval = p.steps >= 6 ? 4 : 3
  setInput(wf, '9', 'low_evaluations', lowEval)

  for (const id of ['8', '14']) {
    setInput(wf, id, 'prompt', p.prompt)
    setInput(wf, id, 'length', frames)
    setInput(wf, id, 'task_type', p.taskType ?? 'Ref2VA')
    setInput(wf, id, 'audio_mode', p.audioMode ?? 'native')
    setInput(wf, id, 'audio_denoise_strength', p.audioDenoise ?? 0.35)
  }

  // HIGH 段 = 用户指定分辨率（32 倍数对齐）；LOW 段固定取其一半（Pika 双采口径，尺寸需 32 倍数）
  const align32 = (n: number): number => Math.max(64, Math.round(n / 32) * 32)
  const highW = align32(p.width)
  const highH = align32(p.height)
  setInput(wf, '8', 'width', highW)
  setInput(wf, '8', 'height', highH)
  setInput(wf, '14', 'width', Math.max(64, Math.round(highW / 2 / 32) * 32))
  setInput(wf, '14', 'height', Math.max(64, Math.round(highH / 2 / 32) * 32))

  // 音频驱动：LoadAudio → drive_audio（两段条件同步驱动）
  if (p.audioFile) {
    wf['audio_in'] = {
      class_type: 'LoadAudio',
      inputs: { audio: p.audioFile },
      _meta: { title: 'Drive audio' }
    } as never
    setInput(wf, '8', 'drive_audio', ['audio_in', 0])
    setInput(wf, '14', 'drive_audio', ['audio_in', 0])
  }

  // 参考视频 / 视频生视频：LoadVideo → ref_videos.ref_video_0
  if (p.videoFile) {
    wf['video_in'] = {
      class_type: 'LoadVideo',
      inputs: { video: p.videoFile },
      _meta: { title: 'Reference video' }
    } as never
    setInput(wf, '8', 'ref_videos.ref_video_0', ['video_in', 0])
    setInput(wf, '14', 'ref_videos.ref_video_0', ['video_in', 0])
  }

  // 参考图：单图沿用原始节点，多图动态扩展 LoadImage + ref_images.ref_image_N
  const refs = p.refImages.length ? p.refImages : []
  if (refs.length > 0) {
    setInput(wf, '13', 'image', refs[0])
    for (const id of ['8', '14']) setInput(wf, id, 'ref_images.ref_image_0', ['13', 0])
  }
  for (let i = 1; i < refs.length; i++) {
    const nodeId = `ref${i}`
    wf[nodeId] = { class_type: 'LoadImage', inputs: { image: refs[i] }, _meta: { title: `Reference image · Picture ${i + 1}` } }
    for (const id of ['8', '14']) setInput(wf, id, `ref_images.ref_image_${i}`, [nodeId, 0])
  }

  // 输出
  setInput(wf, '11', 'frame_rate', p.frameRate ?? p.fps)
  if (p.crf != null) setInput(wf, '11', 'crf', p.crf)
  setInput(wf, '11', 'filename_prefix', 'TWY画布/h3_ref2va')

  return wf
}

export interface MossParams {
  prompt: string
  negative: string
  aspect: string
  megapixels: number
  seed: number
  unet: string
  lora: string
  loraStrength: number
  clip: string
  vae: string
  steps: number
  cfg: number
  sampler: string
  scheduler: string
  upscale: boolean
}

export function buildMossWorkflow(p: MossParams, refImage?: string): ComfyPrompt {
  const wf = clone(mossTemplate) as unknown as ComfyPrompt
  drop(wf, '20')

  setInput(wf, '2', 'unet_name', p.unet)
  setInput(wf, '5', 'clip_name', p.clip)
  setInput(wf, '4', 'vae_name', p.vae)
  setInput(wf, '10', 'lora_name', p.lora)
  setInput(wf, '10', 'strength_model', p.loraStrength)
  setInput(wf, '9', 'text', p.prompt)
  setInput(wf, '7', 'text', p.negative)
  setInput(wf, '3', 'seed', Math.floor(p.seed) % 1125899906842624)
  setInput(wf, '8', 'steps', Math.max(1, Math.round(p.steps)))
  setInput(wf, '8', 'cfg', p.cfg)
  setInput(wf, '8', 'sampler_name', p.sampler)
  setInput(wf, '8', 'scheduler', p.scheduler)
  setInput(wf, '15', 'aspect_ratio', p.aspect)
  setInput(wf, '15', 'megapixels', p.megapixels)
  setInput(wf, '12', 'filename_prefix', 'TWY画布/moss_t2i')
  setInput(wf, '19', 'filename_prefix', 'TWY画布/moss_t2i_upscaled')

  if (p.upscale) {
    // 只保留放大后的成品，避免一次生成两张重复图
    mute(wf, '12')
  } else {
    mute(wf, '17', '19')
  }

  // 图生图：LoadImage → VAEEncode → 采样器 latent（denoise 保留 0.75 让构图跟随参考）
  if (refImage) {
    wf['img_in'] = {
      class_type: 'LoadImage',
      inputs: { image: refImage },
      _meta: { title: '参考图 / 节点内容' }
    } as never
    wf['latent_in'] = {
      class_type: 'VAEEncode',
      inputs: { pixels: ['img_in', 0], vae: ['4', 0] },
      _meta: { title: 'VAE 编码' }
    } as never
    setInput(wf, '8', 'latent_image', ['latent_in', 0])
    setInput(wf, '8', 'denoise', 0.75)
  }
  return wf
}

export const workflowTemplates = {
  h3: h3Template as unknown as ComfyPrompt,
  moss: mossTemplate as unknown as ComfyPrompt
}
