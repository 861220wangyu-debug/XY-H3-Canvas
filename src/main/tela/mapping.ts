import type { TelaImageRequest, TelaSwapRequest, TelaUpscaleRequest, TelaVideoRequest } from '@shared/tela'
import type { NodeGen } from '@shared/types'
import { demoteUnsourcedH3Refs } from '@shared/h3'

export interface RefBundle {
  images: string[]
  audio?: string
  /** 多条参考音频（multiref / shots 时并入 ref_items，对应 <Audio 1..N>） */
  audios?: string[]
  video?: string
  /** 续拍首帧软锁（已上传到 Tela 的路径）：多参考路线没有 first_frame 字段，走 extra_args 追加 */
  firstFrame?: string
  /** 局部重绘：原图与遮罩（已上传到 Tela 的绝对路径） */
  canvas?: string
  mask?: string
}

/**
 * 参考图分辨率修饰符：studio 的 `--ref` 支持 `:max` / `:match` / `:0.92mp` 后缀。
 * 不加后缀时引擎按自己的像素上限夹；`:max` 跟随输出分辨率、`:match` 跟随参考原图。
 * 画布以前只发裸路径，等于把这个开关藏起来了 —— 这里按面板显式下发。
 */
const REF_SIZE_MODES = new Set(['max', 'match', '0.92mp', '0.5mp'])

/**
 * 给参考图路径加分辨率修饰符（studio 的 _validate_and_format_ref_list 认 :max / :0.92mp / :0.5mp / :match）。
 * `:match` 只有图片链路支持，视频/换人带上会被当成未知后缀，所以这里按 kind 掐掉。
 * 视频链路 auto/未填时对齐 Studio：多参考/多分镜按图片数取 0.92mp（≤2 张）或 0.5mp（>2 张），单图按 0.92mp；
 * 不传后缀时 Tela 的默认 `:match` 会把参考图放大到输出分辨率（例如 442×1312 单人图被放大编码），产生颗粒/劣化。
 */
function withRefSize(
  paths: string[],
  mode?: string,
  kind: 'video' | 'image' | 'swap' = 'video',
  autoVideoCap?: string
): string[] {
  const m = (mode ?? '').trim()
  if (!paths.length) return paths
  if (!m || m === 'auto') {
    if (kind === 'video' && autoVideoCap) return paths.map((p) => `${p}:${autoVideoCap}`)
    return paths
  }
  if (!REF_SIZE_MODES.has(m)) return paths
  if (m === 'match' && kind !== 'image') return paths
  return paths.map((p) => `${p}:${m}`)
}

/** RefMod 参考调制器：只发有名字的项，强度夹 0–1、份数夹 1–10（与 studio 的解析口径一致） */
function refmodBits(gen: NodeGen): Record<string, unknown> {
  const list = (gen.refmods ?? [])
    .filter((m) => m && typeof m.name === 'string' && m.name.trim())
    .map((m) => {
      const strength = Math.max(0, Math.min(1, Number.isFinite(Number(m.strength)) ? Number(m.strength) : 1))
      const copies = Math.max(1, Math.min(10, Math.round(Number.isFinite(Number(m.copies)) ? Number(m.copies) : 1)))
      return { name: m.name.trim(), strength, copies }
    })
  return list.length ? { refmods: list } : {}
}

/**
 * 没选配方时，LoRA 不该再带上任何配方的痕迹。
 * 历史画布里存过「取消配方但 lora 残留」的节点，这类跨线组合会被 Tela 的防呆直接拦下，
 * 整个任务失败；这里按当前路线摘掉明显跨线的残留，任务照常跑。
 *
 * 注意：`auto_pika` / `auto_lightx2v` 这类别名是**配方本体**要用的值，交给 Tela 按底座路线解析，
 * 不能当残留摘掉 —— 摘了会回落成默认 8 步 LoRA，与配方的采样档对不上。
 */
function stripStaleLora(lora: string, _submode: string | undefined, fromRecipe: boolean): string {
  // 面板显示的就是发出去的值：空 = 不挂 LoRA，显式 auto / none 原样保留。
  // 后端把空串 `''` 当 falsy → `requested_lora or "auto"` 会自己挑一条加速 LoRA 挂上，
  // 面板看着「未选」，实际跑了另一套 LoRA。所以这里一律给 `none`，不给后端留自动兜底的口子。
  if (!lora) return 'none'
  if (lora === 'none') return 'none'
  if (lora === 'auto') return fromRecipe ? lora : 'none'
  if (fromRecipe) return lora
  // 没选配方时，只有用户在专家面板手选的权重文件名才该留下；
  // auto_xxx 这类别名只可能来自配方，属于取消后的残留，必须明确发 none（发空串会被后端当 auto）。
  if (!/\.(safetensors|ckpt|pt|pth|bin)$/i.test(lora)) return 'none'
  // 显式文件名 = 用户在专家面板亲手选的，一律尊重面板，不再按子模式 / 文件名猜路线去摘。
  // 旧规则在这里按「子模式 fl2va 就禁用 ref2va 权重」硬摘，结果是底座明明是 ref2va、
  // 用户也选了 ref2va 加速 LoRA，却被打回 none → 后端无加速 LoRA 就按原生 25 步跑，
  // 面板怎么改都不生效。跨线真冲突交给后端（lora_ckpt_role_mismatch 是 soft 冲突，可提示可覆盖）。
  return lora
}

/**
 * 配方参数合并：配方里的 knots / spark / window 等原样透传，Sigmas 与步数的优先级**按后端的来**。
 *
 * studio 的 compile 是 `if valid_knots: --knots / elif steps: --steps`（app.py 4017-4020），
 * 也就是 **Sigmas 优先**。这里以前写反了（以为是「后写的赢」），于是只要面板填了步数，
 * 就把玩家手填或配方自带的 Sigmas 静默删掉 —— 4 步蒸馏 LoRA（anyflow2 / pika / lightx2v）
 * 对 sigma 曲线极敏感，删掉曲线等于用默认调度跑 4 步，出图明显发软发糊。
 */
function applyRecipeBits(
  body: Record<string, unknown>,
  gen: NodeGen,
  kind: 'video' | 'image' | 'swap'
): void {
  // 图片不再强制清零 steps/sampler/Sigmas：用户显式设了步数(>0)或采样器时照发 --steps/--sampler（后端 tela 支持，
  // 实测自定义 --steps 可以正常出图）；steps=0 / sampler=auto 时后端仍按图片底座内嵌的 6 步 PDD 默认走。
  Object.assign(body, recipeBits(gen))
  const knotList =
    typeof body.knots === 'string' ? body.knots.split(',').filter((s) => s.trim()) : []
  if (knotList.length >= 2) {
    // 有 Sigmas 就走 Sigmas：步数清零，否则两个调度器同时存在（后端也一律让 Sigmas 赢）
    body.steps = 0
  } else {
    delete body.knots // 空曲线没有意义，别把空字符串发给后端
  }
}

/**
 * tela v0.5.20 新增的节点级能力：潜空间放大 / 结构控制 / 转向向量 / 多 LoRA / 无级尺寸 / 色彩迁移。
 * 没开就不带键，避免把「off」当成用户显式要求塞给后端。
 */
function proBits(gen: NodeGen, refs: RefBundle, kind: 'video' | 'image' | 'swap'): Record<string, unknown> {
  const out: Record<string, unknown> = {}

  // 潜空间放大（SelfLift / H3 3D-Conv）：空或 off 都不发；图片链路没有这个字段，别塞（ImageGenReq 不认）
  const lu = (gen.latentUpscaler ?? '').trim()
  if (kind !== 'image' && lu && lu !== 'off') {
    out.latent_upscaler = lu
    out.latent_upscaler_mode = gen.latentUpscalerMode ?? 'split'
    if (Number.isFinite(gen.latentUpscalerS1) && Number(gen.latentUpscalerS1) > 0) out.latent_upscaler_s1 = gen.latentUpscalerS1
    if (Number.isFinite(gen.latentUpscalerS2) && Number(gen.latentUpscalerS2) > 0) out.latent_upscaler_s2 = gen.latentUpscalerS2
    // split 的分界 sigma：只有 split 模式才认，空则让引擎按 S1/S2 自动挑
    if (
      (gen.latentUpscalerMode ?? 'split') === 'split' &&
      Number.isFinite(gen.latentUpscalerSplitSigma) &&
      Number(gen.latentUpscalerSplitSigma) > 0
    ) {
      out.latent_upscaler_split_sigma = gen.latentUpscalerSplitSigma
    }
    if (Number.isFinite(gen.latentUpscalerDenoise)) out.latent_upscaler_denoise = gen.latentUpscalerDenoise
    if (Number.isFinite(gen.latentUpscalerScale) && Number(gen.latentUpscalerScale) > 0) {
      out.latent_upscaler_scale = gen.latentUpscalerScale
    }
    // 精炼步数（Studio latent_upscaler_steps → CLI :steps=1|2）：只在显式选了 1/2 时发，0/空交给引擎自动拆
    if (Number.isFinite(gen.latentUpscalerSteps) && Number(gen.latentUpscalerSteps) > 0) {
      out.latent_upscaler_steps = Math.min(2, Math.max(1, Math.round(Number(gen.latentUpscalerSteps))))
    }
    // 目标尺寸走 studio 的 latent_upscaler_size（32 对齐的 "WxH"），空则仍由 scale 推导
    const luSize = (gen.latentUpscalerSize ?? '').trim()
    if (/^\s*\d{2,5}\s*[x×*]\s*\d{2,5}\s*$/i.test(luSize)) out.latent_upscaler_size = luSize.replace(/[×*]/g, 'x')
  }

  // 结构控制：control_mode 决定素材来源，面板显示什么就发什么（custom=面板单独选的引导素材）
  const cnMode = gen.controlnetMode ?? 'off'
  if (cnMode !== 'off' && (gen.controlnetFile ?? '').trim()) {
    const media =
      cnMode === 'custom' ? (gen.controlnetMedia ?? '').trim() : cnMode === 'video' ? refs.video : refs.images[0]
    if (media) {
      out.controlnet = (gen.controlnetFile ?? '').trim()
      out.control_media = media
      out.controlnet_strength = Number.isFinite(gen.controlnetStrength) ? gen.controlnetStrength : 1
      out.controlnet_start = Number.isFinite(gen.controlnetStart) ? gen.controlnetStart : 0
      out.controlnet_end = Number.isFinite(gen.controlnetEnd) ? gen.controlnetEnd : 1
    }
  }

  // 生成后像素超分（视频/图片通用）：面板勾了就把整套 --upscaler 参数发出去。
  // 换人节点的超分就是「下拉选了哪档 = 开哪档」，没有单独的开关，所以 kind==='swap' 时只看下拉值；
  // 否则老节点（选过超分但没存 postUpscale）会被静默跳过，面板显示 2× 实际原分辨率。
  const up = (gen.upscaler ?? '').trim()
  if ((gen.postUpscale || (kind === 'swap' && up && up !== 'off')) && up && up !== 'off') {
    out.upscaler = up
    out.upscaler_scale = Number.isFinite(gen.upscalerScale) ? gen.upscalerScale : 2
    out.upscaler_quant = (gen.upscalerQuant ?? '').trim() || 'int8'
    out.upscaler_detail = Number.isFinite(gen.upscalerDetail) ? gen.upscalerDetail : 1
    out.upscaler_interval = Number.isFinite(gen.upscalerInterval) ? gen.upscalerInterval : 15
    if (Number.isFinite(gen.upscalerTile) && Number(gen.upscalerTile) > 0) out.upscaler_tile = gen.upscalerTile
    // 色彩修复：studio 的 upscaler_color_fix（lab | wavelet | adain | off）。以前生成后超分不传，等于锁死默认
    const cf = (gen.upscalerColorFix ?? '').trim()
    if (cf) out.upscaler_color_fix = cf
  }

  // 转向向量：一行一条，原样交给 Tela 解析 "<file>[:strength[:hold]]"
  const dialItems = (gen.dials ?? '')
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean)
  if (dialItems.length) out.dials = dialItems

  // 多 LoRA：与主 LoRA 去重交给 Tela，空文件名的行直接丢
  const extras = (gen.extraLoras ?? [])
    .filter((l) => l && typeof l.file === 'string' && l.file.trim())
    .map((l) => ({
      file: l.file.trim(),
      strength: Number.isFinite(l.strength) ? Number(l.strength) : 1,
      ...(l.mode && l.mode.trim() ? { mode: l.mode.trim() } : {}),
      ...(l.sigma && l.sigma.trim() ? { sigma: l.sigma.trim() } : {}),
      ...(l.blocks && l.blocks.trim() ? { blocks: l.blocks.trim() } : {})
    }))
  if (extras.length) out.extra_loras = extras

  if (gen.sparkReblockReuse === 'on' || gen.sparkReblockReuse === 'off') out.spark_reblock_reuse = gen.sparkReblockReuse
  if (gen.colorMatch === 'reinhard') out.color_match = 'reinhard'

  // 自定义 W×H：后端只有 aspect=custom（或 mp=custom）时才认 size
  const w = Number(gen.sizeW ?? 0)
  const h = Number(gen.sizeH ?? 0)
  const capMax = kind === 'image' ? 6144 : 2560
  if (w >= 256 && h >= 256) {
    const aw = Math.min(capMax, Math.max(256, Math.round(w / 32) * 32))
    const ah = Math.min(capMax, Math.max(256, Math.round(h / 32) * 32))
    out.size = `${aw}x${ah}`
  }
  return out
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
    ...(lora !== 'none' && lora !== 'auto' ? { lora_strength: gen.loraStrength ?? 1 } : {}),
    lora
  }
}

/**
 * 配方采样参数透传：knots / spark_* / step_cache / window_* 等只在 Tela 侧解释，
 * 画布不猜、不丢，原样带过去（缺省则交给 Tela 的 auto 逻辑）。
 */
const RECIPE_KEYS = [
  'checkpoint',
  'text_encoder',
  'plato_key',
  'tokenizer',
  'vae_enc_quant',
  'vae_dec_quant',
  'image_vae',
  'video_vae',
  'video_vae_decode',
  'audio_vae',
  'snapback',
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
  'step_cache_alpha',
  'swiglu_quant',
  'strict_fastpath',
  'reuse',
  'reuse_blocks',
  'reuse_anchor',
  'reuse_schedule',
  'guide_megapixels',
  'sheet_megapixels',
  'guidance',
  'slg',
  'refiner_residency',
  'metadata_mode',
  'text_quant',
  'spectral',
  'window_mode',
  'window_frames',
  'window_overlap',
  'window_blend',
  'window_rope',
  'prefix_noise_aug',
  'dwd_adapter',
  'lora2',
  'lora2_strength',
  'lora2_sigma',
  'lora2_blocks',
  'lora_mode',
  'lora_sigma',
  'lora_blocks',
  'latent_decode_inputs',
  'latent_decode_overlap',
  'dual_pass_enabled',
  'dual_pass_split_step',
  'dual_pass_sampler',
  'dual_pass_spark_mode',
  'dual_pass_lora',
  'dual_pass_lora_strength',
  'ref_cache',
  'ref_tokens',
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
  'latent_upscaler',
  'latent_upscaler_mode',
  'latent_upscaler_s1',
  'latent_upscaler_s2',
  'latent_upscaler_split_sigma',
  'latent_upscaler_denoise',
  'latent_upscaler_scale',
  'controlnet',
  'control_media',
  'controlnet_strength',
  'controlnet_start',
  'controlnet_end',
  'dials',
  'extra_loras',
  'spark_reblock_reuse',
  'color_match',
  'size',
  'shots_split_export',
  'extra_args',
  'expert_override'
] as const

/**
 * H3 总控里的引擎级 CLI 覆盖。显存/内存/溢出/GPU 限流由 Tela /api/settings
 * 全局处理；这里只补 Tela 设置模型尚未持久化的参数。只接受白名单格式，避免配置注入额外 CLI。
 */
export interface GlobalEngineCli {
  qkvChunk?: unknown
  preloadCodecs?: unknown
}

function globalEngineCliArgs(cli: GlobalEngineCli | undefined): string[] {
  if (!cli) return []
  const args: string[] = []

  const qkv = String(cli.qkvChunk ?? '').trim().toLowerCase()
  if (qkv === 'off' || (/^\d+$/.test(qkv) && Number(qkv) > 0)) {
    args.push('--qkv-chunk', qkv)
  }

  const preloadCodecs = String(cli.preloadCodecs ?? '').trim().toLowerCase()
  if (preloadCodecs === 'on' || preloadCodecs === 'off') {
    args.push('--preload-codecs', preloadCodecs)
  }

  return args
}

function mergeGlobalEngineCliArgs(prev: unknown, cli: GlobalEngineCli | undefined): string | undefined {
  const base = typeof prev === 'string' ? prev.trim() : ''
  const runtime = globalEngineCliArgs(cli).join(' ')
  return [base, runtime].filter(Boolean).join(' ') || undefined
}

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
      delete out.lora2_sigma
      delete out.lora2_blocks
    }
  }
  // 多分镜面板允许保留空行用于继续编辑；提交前统一丢掉空文件名并归一强度。
  if (Array.isArray(out.extra_loras)) {
    const extras = out.extra_loras
      .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object')
      .map((item) => {
        const file = typeof item.file === 'string' ? item.file.trim() : ''
        if (!file) return null
        const strength = Number(item.strength)
        return {
          file,
          strength: Number.isFinite(strength) ? strength : 1,
          ...(typeof item.mode === 'string' && item.mode.trim() ? { mode: item.mode.trim() } : {}),
          ...(typeof item.sigma === 'string' && item.sigma.trim() ? { sigma: item.sigma.trim() } : {}),
          ...(typeof item.blocks === 'string' && item.blocks.trim() ? { blocks: item.blocks.trim() } : {})
        }
      })
      .filter((item): item is { file: string; strength: number; mode?: string; sigma?: string; blocks?: string } => !!item)
    if (extras.length) out.extra_loras = extras
    else delete out.extra_loras
  }
  return out
}

/** 视频节点 → /api/generate/video（子模式自动判定，与 Tela 工作台口径一致） */
export function buildVideoRequest(
  gen: NodeGen,
  prompt: string,
  refs: RefBundle,
  engineCli?: GlobalEngineCli
): TelaVideoRequest {
  const images = refs.images.filter(Boolean)
  let submode = gen.submode || 'standard'
  /**
   * 分镜短剧常见：用户取消了参考图但提示词里还留着 <Picture 3>/<Subject 3>。
   * 没有对应上传素材的 Picture/Subject 一律降级成纯文字描述（文生），不阻断、也不乱重映射到别的图。
   */
  let sanitizedPrompt = prompt
  if (submode !== 'dub' && submode !== 'extend') {
    let pictureCount = images.length
    if (submode === 'shots' && Array.isArray(gen.shotsPlan)) {
      for (const s of gen.shotsPlan) {
        if (Array.isArray(s.ref)) pictureCount = Math.max(pictureCount, s.ref.length)
      }
    }
    const demoted = demoteUnsourcedH3Refs(prompt, pictureCount)
    if (demoted.text.trim()) sanitizedPrompt = demoted.text
    else if (demoted.droppedPictures.length || demoted.demotedSubjects.length || demoted.droppedKeyframeLines) {
      sanitizedPrompt = images.length
        ? 'Follow the uploaded reference visuals to generate the shot.'
        : 'Generate a cinematic shot based on the scene.'
    }
  }
  /**
   * 像素档 `auto` 后端不认识：studio 的 resolve_video_size 拿不到键就回落到固定的 1312x736 / 16:9，
   * 连用户选的画幅一起丢掉（9:16 会变成横屏）。这里显式给一个确定档位。
   */
  const mpRaw = (gen.mp ?? '').trim()
  const mp = !mpRaw || mpRaw === 'auto' ? '0.98' : mpRaw
  const body: TelaVideoRequest = {
    prompt: sanitizedPrompt,
    prompt_neg: gen.negative || '',
    aspect: gen.aspect || '16:9',
    mp,
    seconds: gen.seconds || 5,
    ...withCommon(gen)
  }

  // 参考图分辨率修饰符：对齐 Studio；fl2va 首尾帧/dub/extend 不挂后缀
  const refSizeDisabled = submode === 'fl2va' || submode === 'dub' || submode === 'extend'
  const autoVideoCap =
    submode === 'multiref' || submode === 'shots' || images.length > 1
      ? images.length <= 2
        ? '0.92mp'
        : '0.5mp'
      : '0.92mp'
  const refImages = refSizeDisabled ? images : withRefSize(images, gen.refSizeMode, 'video', autoVideoCap)

  if (submode === 'fl2va') {
    body.first_frame = refImages[0] ?? ''
    body.last_frame = refImages[1] ?? ''
  } else if (submode === 'dub' || submode === 'extend') {
    // 配音 / 续写只吃一片底片：参考图一律不派发，否则引擎会把它当首帧把原片画面改写掉
  } else if (submode === 'shots') {
    // 多分镜（Storyboard）：保留 shots 子模式，全局参考图仍走 ref_items；不能因为参考图 >1 被改写成 multiref
    body.ref_items = refImages.slice(0, 9)
    if (refImages[0]) body.ref_image = refImages[0]
  } else if (submode === 'multiref' || images.length > 1) {
    submode = 'multiref'
    body.ref_items = refImages.slice(0, 9)
    if (refImages[0]) body.ref_image = refImages[0]
  } else if (images.length === 1) {
    body.ref_image = refImages[0]
  }
  body.video_submode = submode as TelaVideoRequest['video_submode']
  Object.assign(body, refmodBits(gen))

  // 音轨模式：面板选了什么就用什么；没选（历史节点）才沿用「连了音频就外部音轨」的老规则
  const am = gen.audioMode
  if (am) body.audio_mode = am
  if (refs.audio && (am === 'custom_file' || !am)) {
    body.audio_file = refs.audio
    body.audio_mode = 'custom_file'
  }
  /**
   * dub（无损配音）/ extend（视频续写）：这两条路线的「底片」是主角，
   * 走各自的原生字段（dub_video / extend_clip），不能再塞进 ref_items 当参考素材，
   * 否则引擎会把原片当成参考图去编码，画面直接被改写。面板手填的路径优先于连入视频。
   */
  const srcVideo = (gen.srcVideo ?? '').trim() || (refs.video ?? '').trim()
  if (submode === 'dub') {
    if (srcVideo) body.dub_video = srcVideo
    // 配音 = 换音轨：没选音轨模式时默认让引擎生成一条，配 custom_file 则用外部音轨
    if (!body.audio_mode) body.audio_mode = 'generate'
  } else if (submode === 'extend') {
    if (srcVideo) body.extend_clip = srcVideo
    const ef = Number(gen.extendFrames ?? 0)
    if (Number.isFinite(ef) && ef > 0) body.extend_frames = Math.round(ef)
    const ea = Number(gen.extendAt ?? -1)
    if (Number.isFinite(ea) && ea >= 0) body.extend_at = Math.round(ea)
    if (gen.extendNoAudio) body.extend_no_audio = true
    if (gen.extendSoft) body.extend_soft = true
  }
  if (Array.isArray(refs.audios) && refs.audios.length && (submode === 'multiref' || submode === 'shots')) {
    // 多条参考音频（<Audio 1..N>）：Studio 的 multiref / shots 解析 ref_items 里的音频路径
    body.ref_items = [...(body.ref_items ?? []), ...refs.audios.filter(Boolean)].slice(0, 25)
  }
  if (refs.video && submode !== 'dub' && submode !== 'extend') {
    // 上游视频作为参考素材：多参考（multiref）、多分镜（shots）和文生（standard）都要带，否则连进来的视频被静默丢掉
    body.ref_items = [...(body.ref_items ?? []), refs.video]
  }
  // 分镜多段：Tela 的 shots 是 [{prompt, seconds}]；不给数据时后端会直接报「至少需要 1 个分镜」，
  // 所以这里把提示词按 || / 换行拆成镜，均分时长，保证这个子模式真的能跑
  if (submode === 'shots') {
    const beats = sanitizedPrompt
      .split(/\|\||\r?\n+/)
      .map((s) => s.trim())
      .filter(Boolean)
    const total = Number(gen.seconds) > 0 ? Number(gen.seconds) : 5
    const per = Number((total / Math.max(1, beats.length)).toFixed(2))
    const base = beats.length ? beats : [sanitizedPrompt]
    // 「检测切镜」写入的 shotsPlan 带真实镜头长度；没有就用均分
    const plan = Array.isArray(gen.shotsPlan) && gen.shotsPlan.length ? gen.shotsPlan : null
    const shotPrompt = (raw: string, refCount: number): string => {
      const d = demoteUnsourcedH3Refs(raw, Math.max(images.length, refCount))
      return d.text.trim() || raw
    }
    const all = plan
      ? plan.map((s, i) => {
          const ownRefs = Array.isArray(s.ref) ? s.ref.length : 0
          return {
            prompt: shotPrompt((typeof s.prompt === 'string' && s.prompt.trim()) || base[i] || base[0], ownRefs),
            seconds: Math.max(1, Number(s.seconds) || per),
            ...(typeof s.chain === 'boolean' ? { chain: s.chain } : {}),
            ...(Array.isArray(s.ref) && s.ref.length ? { ref: s.ref } : {})
          }
        })
      : base.map((p) => ({ prompt: shotPrompt(p, 0), seconds: Math.max(1, per) }))
    // 单镜重抽：只把选中的那一镜交给后端（同一条底层链路，不改子模式，避免被当成新序列）
    const only = Number(gen.shotOnly ?? 0)
    if (only > 0 && only <= all.length) {
      body.shots = [all[only - 1]]
      body.prompt = all[only - 1].prompt
    } else {
      body.shots = all
    }
    // 后续镜头是否继承首镜的采样参数：studio 支持关掉（每镜各自跑自己的档位）
    body.shots_follow_first = gen.shotsFollowFirst !== false
    if (gen.shotsSplitExport) body.shots_split_export = true
  }
  // 局部重绘：原图 + 遮罩（Tela 侧只在 inpaint 子模式生效）
  if (submode === 'inpaint' && refs.canvas) {
    body.canvas_path = refs.canvas
    body.mask_path = refs.mask ?? ''
    body.mask_invert = !!gen.maskInvert
    body.mask_grow = gen.maskGrow ?? 0
    body.mask_feather = gen.maskFeather ?? 0
  }
  applyRecipeBits(body as unknown as Record<string, unknown>, gen, 'video')
  Object.assign(body, proBits(gen, refs, 'video'))
  /**
   * 首帧软锁（续拍）：Ref2VA / 多参考路线**没有** first_frame 字段，
   * 想「锁上一镜尾帧又保留参考对象」只能把 `--first-frame` 追加到 CLI 末尾。
   * 实测 studio 允许这样组合：`--ref ... --first-frame ...` 会同时进命令行，只给一条软提示。
   * FL2VA 路线已有原生 first_frame（在上面的分支里塞过），这里不重复追加。
   */
  const softFF = (refs.firstFrame ?? '').trim()
  if (softFF && submode !== 'fl2va') {
    const prev = typeof body.extra_args === 'string' ? body.extra_args.trim() : ''
    body.extra_args = `${prev ? prev + ' ' : ''}--first-frame "${softFF}"`
  }
  const mergedEngineArgs = mergeGlobalEngineCliArgs(body.extra_args, engineCli)
  if (mergedEngineArgs) body.extra_args = mergedEngineArgs
  // 给了自定义尺寸就必须把画幅切成 custom，否则后端按「画幅 + 像素档」覆盖掉
  if (body.size) body.aspect = 'custom'
  return body
}

/**
 * 图片像素档：studio 的 IMAGE_SIZE_MAP 只认 4mp / 8mp / 16mp。
 * 以前面板还提供 1mp / 2mp（后端没有映射），发过去会被兜底成 1536x2720；
 * 这里统一在白名单外一律回落到 4mp，保证「面板选的档 = 出的图」。
 */
const IMAGE_MP = new Set(['4mp', '8mp', '16mp'])

function imageMp(raw?: string): string {
  const k = (raw ?? '').trim().toLowerCase()
  return IMAGE_MP.has(k) ? k : '4mp'
}

/**
 * 图片超分护栏：16mp 已经是 5120×2880，再 ×2 会到 10240×5760（59 MP）。
 * 实测 RelayVSR 在 5120 宽以上的输出里会往平坦区（墙面、天空、皮肤）注入细颗粒，
 * 用户看到的就是「不管选哪个像素档噪点都多」。所以 16mp 下不发任何超分字段。
 * 4mp/8mp 的 ×2 落在 5120 以内，实测干净，保留。
 */
const UPSCALE_KEYS = [
  'upscaler',
  'upscaler_scale',
  'upscaler_quant',
  'upscaler_detail',
  'upscaler_interval',
  'upscaler_color_fix',
  'upscaler_tile'
]

function capImageUpscale(body: TelaImageRequest): void {
  if (body.megapixels !== '16mp') return
  const b = body as unknown as Record<string, unknown>
  if (!b.upscaler) return
  for (const k of UPSCALE_KEYS) delete b[k]
}

const PDD_IMAGE_CKPT_RE = /(?:^|[-_])h3[-_]?image(?:[-_.]|$)|pdd/i
const REF2VA_ROUTE_LORA_RE = /(pika|anyflow|lightx2v|ref2v|fl2v|turbo|singularity|omniref|codecopsd)/i

function stripCliOption(args: unknown, option: string): string | undefined {
  if (typeof args !== 'string') return undefined
  const escaped = option.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const stripped = args
    .replace(new RegExp(`(?:^|\\s)${escaped}(?:=\\S+|\\s+\\S+)?`, 'g'), ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return stripped || undefined
}

/**
 * 静帧局部重绘在 Tela 中走 Ref2VA/Pika 路线，不能沿用普通 PDD 生图的底座、风格 LoRA
 * 和 Spectral 加速参数。这里在提交前统一归一，避免旧节点配方或全局默认把任务拦在编译期。
 */
function normalizeImageInpaintBody(body: TelaImageRequest): void {
  if (body.image_submode !== 'inpaint' || !body.canvas_path) return

  const record = body as unknown as Record<string, unknown>
  delete record.spectral
  if (typeof record.extra_args === 'string') {
    record.extra_args = stripCliOption(record.extra_args, '--spectral')
  }

  const checkpoint = String(body.checkpoint ?? '').trim()
  const checkpointFile = checkpoint.split(/[\\/]/).pop() ?? checkpoint
  if (!checkpoint || checkpoint === 'auto' || PDD_IMAGE_CKPT_RE.test(checkpointFile)) {
    body.checkpoint = 'auto'
  }

  const lora = String(body.lora ?? '').trim()
  if (!REF2VA_ROUTE_LORA_RE.test(lora)) {
    body.lora = 'auto_pika'
  }
}

export function buildImageRequest(
  gen: NodeGen,
  prompt: string,
  refs: RefBundle,
  engineCli?: GlobalEngineCli
): TelaImageRequest {
  const images = refs.images.filter(Boolean)
  const body: TelaImageRequest = {
    prompt,
    prompt_neg: gen.negative || '',
    image_submode: (gen.submode === 'inpaint' ? 'inpaint' : 'standard') as TelaImageRequest['image_submode'],
    aspect: gen.aspect === 'auto' ? '16:9' : gen.aspect || '16:9',
    megapixels: imageMp(gen.mp),
    sampler: gen.sampler || 'auto',
    steps: Number.isFinite(gen.steps) ? Math.max(0, Math.round(Number(gen.steps))) : 0,
    cfg: Number.isFinite(gen.cfg) ? gen.cfg : 1,
    denoise: gen.denoise ?? 0.75,
    seed: Number.isFinite(gen.seed) ? gen.seed : -1,
    batch_count: Math.max(1, Math.min(10, gen.batchCount || 1)),
    batch_seed_mode: gen.batchSeedMode || 'random'
  }
  const imgLora = stripStaleLora(gen.lora ?? '', gen.submode, !!gen.recipeId)
  body.lora = imgLora
  if (imgLora !== 'none' && imgLora !== 'auto') body.lora_strength = gen.loraStrength ?? 1
  const refImages = withRefSize(images, gen.refSizeMode, 'image')
  if (refImages.length === 1) body.ref_image = refImages[0]
  if (refImages.length > 1) body.ref_images = refImages.slice(0, 8)
  Object.assign(body, refmodBits(gen))
  // 局部重绘：原图 + 遮罩
  if (body.image_submode === 'inpaint' && refs.canvas) {
    body.canvas_path = refs.canvas
    body.mask_path = refs.mask ?? ''
    body.mask_invert = !!gen.maskInvert
    body.mask_grow = gen.maskGrow ?? 0
    // 对齐 Tela Studio 图片局部重绘默认值：硬边笔刷外再给 12px 羽化，减少拼接接缝。
    body.mask_feather = gen.maskFeather ?? 12
  }
  applyRecipeBits(body as unknown as Record<string, unknown>, gen, 'image')
  Object.assign(body, proBits(gen, refs, 'image'))
  capImageUpscale(body)
  normalizeImageInpaintBody(body)
  const mergedEngineArgs = mergeGlobalEngineCliArgs(body.extra_args, engineCli)
  if (mergedEngineArgs) body.extra_args = mergedEngineArgs
  if (body.size) body.aspect = 'custom'
  return body
}

/**
 * 超分节点 → /api/generate/upscale。
 * Tela 的独立超分不注入 checkpoint / prompt，只吃一个已有媒体文件，保留原帧率与原音轨。
 */
export function buildUpscaleRequest(gen: NodeGen, inputPath: string): TelaUpscaleRequest {
  const body: TelaUpscaleRequest = {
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
  // SeedVR2 族的分片/时序参数：面板填过才发，留空交给引擎默认（0 表示「自动」的项不发）
  const ov = Number(gen.upscalerOverlap ?? 0)
  if (Number.isFinite(ov) && ov > 0) body.overlap = Math.round(ov)
  const to = Number(gen.upscalerTileOverlap ?? 0)
  if (Number.isFinite(to) && to > 0) body.tile_overlap = Math.round(to)
  const bs = Number(gen.upscalerBatchSize ?? 0)
  if (Number.isFinite(bs) && bs > 0) body.batch_size = Math.round(bs)
  const nz = Number(gen.upscalerNoise ?? -1)
  if (Number.isFinite(nz) && nz >= 0) body.noise = nz
  const crf = Number(gen.upscalerCrf ?? 0)
  if (Number.isFinite(crf) && crf > 0) body.crf = Math.round(crf)
  if (gen.upscalerPixFmt) body.pix_fmt = gen.upscalerPixFmt
  return body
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
    /**
     * 时长档要显式决定，不能靠 seconds 猜：
     * full 跟原视频同长（引擎自己按窗口滑完整条），preview_5s 只出 5.17 秒。
     * 老节点没存 swapDurMode 时退回原启发（>5.5 秒按全长），保证历史项目行为不变。
     */
    duration_mode: gen.swapDurMode ?? (gen.seconds && gen.seconds > 5.5 ? 'full' : 'preview_5s'),
    aspect: gen.aspect || 'auto',
    mp: gen.mp === 'auto' ? 'auto' : gen.mp,
    sampler: gen.sampler || 'auto',
    steps: Number.isFinite(gen.steps) ? gen.steps : 0,
    cfg: Number.isFinite(gen.cfg) ? gen.cfg : 1,
    seed: Number.isFinite(gen.seed) ? gen.seed : -1,
    batch_count: Math.max(1, Math.min(10, gen.batchCount || 1)),
    batch_seed_mode: gen.batchSeedMode || 'random'
  }
  /**
   * 换人自己的进阶参数（SwapGenReq 同名）：以前这些一个都没发，
   * 等于把 studio 的角色类型 / 提示词风格 / 背景保留 / 时间轴控制全藏起来了。
   * 只在面板填过才发，没填保持后端默认。
   */
  if (images.length > 1) {
    body.extra_ref_images = withRefSize(images.slice(1, 9), gen.refSizeMode, 'swap')
    /**
     * 额外参考的语义必须逐张对上（服装配饰/手持道具/背景环境/符号元素/角色补充/通用补充）。
     * 引擎只认 outfit|prop|bg|symbol|face|other；发空串或旧版的 scene/clothing/style
     * 会被写成 "supplementary reference(xxx)"，等于这张参考图白接了。
     */
    const n = body.extra_ref_images.length
    const raw = gen.swapExtraRoles ?? []
    body.extra_ref_roles = Array.from({ length: n }, (_, i) => {
      const r = String(raw[i] ?? '').trim()
      return r || 'other'
    })
  }
  if (gen.swapSceneNote) body.swap_scene_note = String(gen.swapSceneNote)
  /**
   * LoRA 必须发：面板「加速 / 风格 LoRA」选了什么就用什么，
   * 以前 buildSwapRequest 完全没带 lora，等于面板那一栏是摆设 ——
   * 选了具体权重也跑默认，Remake/Edit 则由引擎自己按路线挑（这里显式发 none）。
   */
  const swapLora = stripStaleLora(gen.lora ?? '', gen.submode, !!gen.recipeId)
  body.lora = swapLora
  if (swapLora !== 'none' && swapLora !== 'auto') body.lora_strength = gen.loraStrength ?? 1
  // 提示词的两段来源：新角色特征 / 原视频描述。填了就用用户的，留空交给引擎自己识别
  if (gen.swapRoleDesc && String(gen.swapRoleDesc).trim()) body.role_desc = String(gen.swapRoleDesc).trim()
  if (gen.swapTargetDesc && String(gen.swapTargetDesc).trim()) body.target_desc = String(gen.swapTargetDesc).trim()
  if (gen.swapRefTokens) body.ref_tokens = gen.swapRefTokens
  if (gen.swapRefMask) body.ref_mask = gen.swapRefMask
  if (Number.isFinite(gen.swapKeyframeUntil)) body.keyframe_until = Math.max(0, Math.min(1, Number(gen.swapKeyframeUntil)))
  if (gen.swapPins) body.pins = String(gen.swapPins).replace(/，/g, ',')
  if (gen.swapCharType) body.char_type = gen.swapCharType
  if (gen.swapPromptStyle) body.prompt_style = gen.swapPromptStyle
  if (typeof gen.swapKeepBg === 'boolean') body.keep_bg = gen.swapKeepBg
  if (gen.swapBlurMode) body.blur_mode = gen.swapBlurMode as TelaSwapRequest['blur_mode']
  if (Number.isFinite(gen.swapStartSec)) body.start_sec = Math.max(0, Number(gen.swapStartSec))
  if (gen.swapGuideMp) body.guide_mp = String(gen.swapGuideMp)
  if (typeof gen.swapUseCodecopsd === 'boolean') body.use_codecopsd = gen.swapUseCodecopsd
  if (typeof gen.swapIsTurnaround === 'boolean') body.is_turnaround = gen.swapIsTurnaround
  /**
   * 音轨策略必须按换人自己的口径：换人默认「继承原声」(auto)，
   * 以前这里读的是通用 audioMode（文生视频默认 generate）→ 换完人原声被 AI 重新配了一遍。
   * 老节点没存 swapAudioMode 时也回落到 auto，跟 studio 面板默认一致。
   */
  body.audio_mode = (gen.swapAudioMode as TelaSwapRequest['audio_mode']) ?? 'auto'
  Object.assign(body, refmodBits(gen))
  applyRecipeBits(body as unknown as Record<string, unknown>, gen, 'swap')
  Object.assign(body, proBits(gen, refs, 'swap'))
  if (body.size) body.aspect = 'custom'
  return body
}
