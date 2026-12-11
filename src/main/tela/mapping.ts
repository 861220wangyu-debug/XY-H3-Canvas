import type { TelaImageRequest, TelaSwapRequest, TelaUpscaleRequest, TelaVideoRequest } from '@shared/tela'
import type { NodeGen } from '@shared/types'

export interface RefBundle {
  images: string[]
  audio?: string
  video?: string
  /** 局部重绘：原图与遮罩（已上传到 Tela 的绝对路径） */
  canvas?: string
  mask?: string
}

/**
 * 没选配方时，LoRA 不该再带上任何配方的痕迹。
 * 历史画布里存过「取消配方但 lora 残留」的节点，这类跨线组合会被 Tela 的防呆直接拦下，
 * 整个任务失败；这里按当前路线摘掉明显跨线的残留，任务照常跑。
 *
 * 注意：`auto_pika` / `auto_lightx2v` 这类别名是**配方本体**要用的值，交给 Tela 按底座路线解析，
 * 不能当残留摘掉 —— 摘了会回落成默认 8 步 LoRA，与配方的采样档对不上。
 */
function stripStaleLora(lora: string, submode: string | undefined, fromRecipe: boolean): string {
  if (!lora) return ''
  if (fromRecipe) return lora
  // 没选配方时，只有用户在专家面板手选的权重文件名才该留下；
  // auto_xxx 这类别名只可能来自配方，属于取消后的残留。
  if (!/\.(safetensors|ckpt|pt|pth|bin)$/i.test(lora)) return ''
  const route = String(submode ?? '')
  const low = lora.toLowerCase()
  if (route === 'fl2va' && low.includes('ref2va')) return ''
  if (route === 'multiref' && low.includes('fl2va')) return ''
  return lora
}

const withCommon = (gen: NodeGen): Partial<TelaVideoRequest> => {
  // 选了配方就原样交给后端解析；没选配方才按路线过滤跨线残留
  const fromRecipe = !!gen.recipeId
  const lora = stripStaleLora(gen.lora ?? '', gen.submode, fromRecipe)
  return {
    sampler: gen.sampler || 'auto',
    steps: Number.isFinite(gen.steps) ? gen.steps : 0,
    cfg: Number.isFinite(gen.cfg) ? gen.cfg : 1,
    seed: Number.isFinite(gen.seed) ? gen.seed : -1,
    batch_count: Math.max(1, Math.min(10, gen.batchCount || 1)),
    batch_seed_mode: gen.batchSeedMode || 'random',
    ...(lora ? { lora, lora_strength: gen.loraStrength ?? 1 } : {})
  }
}

/**
 * 配方采样参数透传：knots / spark_* / step_cache / window_* 等只在 Tela 侧解释，
 * 画布不猜、不丢，原样带过去（缺省则交给 Tela 的 auto 逻辑）。
 */
const RECIPE_KEYS = [
  'checkpoint',
  'text_encoder',
  'vae_enc_quant',
  'vae_dec_quant',
  'image_vae',
  'denoise',
  'shift',
  'knots',
  'spark_mode',
  'spark_tau',
  'spark_warmup',
  'spark_min_rows',
  'spark_topk',
  'step_cache',
  'step_cache_thresh',
  'window_mode',
  'window_frames',
  'window_overlap',
  'window_blend',
  'window_rope',
  'dwd_adapter',
  'lora2',
  'lora2_strength',
  'lora_mode',
  'ref_cache',
  'crf',
  'pix_fmt',
  'dit_quant',
  'attn_quant',
  'cuda_graph',
  'ref_vlm_drop',
  'keep_raw_prompt',
  'diff_diffusion',
  'facefix',
  'upscaler',
  'upscaler_scale',
  'upscaler_quant',
  'upscaler_detail',
  'upscaler_interval',
  'upscaler_color_fix',
  'upscaler_tile',
  'extra_args',
  'expert_override'
] as const

function recipeBits(gen: NodeGen): Record<string, unknown> {
  const raw = gen.recipeParams ?? {}
  const out: Record<string, unknown> = {}
  for (const k of RECIPE_KEYS) {
    const v = raw[k]
    if (v !== undefined && v !== null && v !== '') out[k] = v
  }
  // 第二个 LoRA 走同一条规则，别让跨线组合把任务打挂
  if (typeof out.lora2 === 'string') {
    out.lora2 = stripStaleLora(out.lora2, gen.submode, !!gen.recipeId)
    if (!out.lora2) {
      delete out.lora2
      delete out.lora2_strength
    }
  }
  return out
}

/** 视频节点 → /api/generate/video（子模式自动判定，与 Tela 工作台口径一致） */
export function buildVideoRequest(gen: NodeGen, prompt: string, refs: RefBundle): TelaVideoRequest {
  const images = refs.images.filter(Boolean)
  let submode = gen.submode || 'standard'
  const body: TelaVideoRequest = {
    prompt,
    prompt_neg: gen.negative || '',
    aspect: gen.aspect || '16:9',
    mp: gen.mp || 'auto',
    seconds: gen.seconds || 5,
    ...withCommon(gen)
  }

  if (submode === 'fl2va') {
    body.first_frame = images[0] ?? ''
    body.last_frame = images[1] ?? ''
  } else if (submode === 'multiref' || images.length > 1) {
    submode = 'multiref'
    body.ref_items = images.slice(0, 9)
    if (images[0]) body.ref_image = images[0]
  } else if (images.length === 1) {
    body.ref_image = images[0]
  }
  body.video_submode = submode as TelaVideoRequest['video_submode']

  if (refs.audio) {
    body.audio_file = refs.audio
    body.audio_mode = 'custom_file'
  }
  if (refs.video) {
    // 上游视频作为参考素材：多参考（multiref）和文生（standard）都要带，否则连进来的视频被静默丢掉
    body.ref_items = [...(body.ref_items ?? []), refs.video]
  }
  // 分镜多段：Tela 的 shots 是 [{prompt, seconds}]；不给数据时后端会直接报「至少需要 1 个分镜」，
  // 所以这里把提示词按 || / 换行拆成镜，均分时长，保证这个子模式真的能跑
  if (submode === 'shots') {
    const beats = prompt
      .split(/\|\||\r?\n+/)
      .map((s) => s.trim())
      .filter(Boolean)
    const total = Number(gen.seconds) > 0 ? Number(gen.seconds) : 5
    const per = Number((total / Math.max(1, beats.length)).toFixed(2))
    body.shots = (beats.length ? beats : [prompt]).map((p) => ({ prompt: p, seconds: Math.max(1, per) }))
    body.shots_follow_first = true
  }
  // 局部重绘：原图 + 遮罩（Tela 侧只在 inpaint 子模式生效）
  if (submode === 'inpaint' && refs.canvas) {
    body.canvas_path = refs.canvas
    body.mask_path = refs.mask ?? ''
    body.mask_invert = !!gen.maskInvert
    body.mask_grow = gen.maskGrow ?? 0
    body.mask_feather = gen.maskFeather ?? 0
  }
  Object.assign(body, recipeBits(gen))
  return body
}

export function buildImageRequest(gen: NodeGen, prompt: string, refs: RefBundle): TelaImageRequest {
  const images = refs.images.filter(Boolean)
  const body: TelaImageRequest = {
    prompt,
    prompt_neg: gen.negative || '',
    image_submode: (gen.submode === 'inpaint' ? 'inpaint' : 'standard') as TelaImageRequest['image_submode'],
    aspect: gen.aspect === 'auto' ? '16:9' : gen.aspect || '16:9',
    megapixels: gen.mp === 'auto' ? '4mp' : gen.mp || '4mp',
    sampler: gen.sampler || 'auto',
    steps: Number.isFinite(gen.steps) ? gen.steps : 0,
    cfg: Number.isFinite(gen.cfg) ? gen.cfg : 1,
    denoise: gen.denoise ?? 0.75,
    seed: Number.isFinite(gen.seed) ? gen.seed : -1,
    batch_count: Math.max(1, Math.min(10, gen.batchCount || 1)),
    batch_seed_mode: gen.batchSeedMode || 'random'
  }
  if (gen.lora) body.lora = gen.lora
  if (gen.lora) body.lora_strength = gen.loraStrength ?? 1
  if (images.length === 1) body.ref_image = images[0]
  if (images.length > 1) body.ref_images = images.slice(0, 8)
  // 局部重绘：原图 + 遮罩
  if (body.image_submode === 'inpaint' && refs.canvas) {
    body.canvas_path = refs.canvas
    body.mask_path = refs.mask ?? ''
    body.mask_invert = !!gen.maskInvert
    body.mask_grow = gen.maskGrow ?? 0
    body.mask_feather = gen.maskFeather ?? 0
  }
  Object.assign(body, recipeBits(gen))
  return body
}

/**
 * 超分节点 → /api/generate/upscale。
 * Tela 的独立超分不注入 checkpoint / prompt，只吃一个已有媒体文件，保留原帧率与原音轨。
 */
export function buildUpscaleRequest(gen: NodeGen, inputPath: string): TelaUpscaleRequest {
  return {
    input_path: inputPath,
    upscaler: gen.upscaler || 'relayvsr',
    scale: gen.upscalerScale ?? 2,
    quant: (gen.upscalerQuant as TelaUpscaleRequest['quant']) || 'int8',
    detail: gen.upscalerDetail ?? 1,
    interval: gen.upscalerInterval ?? 15,
    color_fix: (gen.upscalerColorFix as TelaUpscaleRequest['color_fix']) || 'lab',
    tile: gen.upscalerTile ?? 0,
    seed: Number.isFinite(gen.seed) ? gen.seed : -1,
    batch_count: Math.max(1, Math.min(10, gen.batchCount || 1)),
    batch_seed_mode: gen.batchSeedMode || 'random'
  }
}

/** 换人节点 → /api/generate/swap（role_image 角色参考 + guide_video 引导视频） */
export function buildSwapRequest(gen: NodeGen, prompt: string, refs: RefBundle): TelaSwapRequest {
  const images = refs.images.filter(Boolean)
  const body: TelaSwapRequest = {
    guide_video: refs.video ?? '',
    role_image: images[0] ?? '',
    swap_engine: (gen.submode === 'viggle_swap' || gen.submode === 'viggle_edit' ? gen.submode : 'ref2va') as TelaSwapRequest['swap_engine'],
    custom_prompt: prompt,
    prompt_neg: gen.negative || '',
    duration_mode: gen.seconds && gen.seconds > 5.5 ? 'full' : 'preview_5s',
    aspect: gen.aspect || 'auto',
    mp: gen.mp === 'auto' ? 'auto' : gen.mp,
    sampler: gen.sampler || 'auto',
    steps: Number.isFinite(gen.steps) ? gen.steps : 0,
    cfg: Number.isFinite(gen.cfg) ? gen.cfg : 1,
    seed: Number.isFinite(gen.seed) ? gen.seed : -1,
    batch_count: Math.max(1, Math.min(10, gen.batchCount || 1))
  }
  Object.assign(body, recipeBits(gen))
  return body
}
