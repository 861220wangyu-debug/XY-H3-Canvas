/**
 * Tela Studio 后端接口契约（本地 FastAPI，默认 http://127.0.0.1:17860）。
 * 来源：E:\tela\studio\app.py（v0.4.5 系列）。字段名与后端 Pydantic 模型逐字对齐。
 */

export interface TelaVideoRequest {
  prompt?: string
  prompt_neg?: string
  video_submode?: 'standard' | 'multiref' | 'fl2va' | 'inpaint' | 'shots' | 'dub' | 'extend'
  /** 视频子模式 dub：待配音的原片（视频流 copy、只换音轨） */
  dub_video?: string
  /** v0.6.0+ 多段 Latent 合并解码（tela decode）：每行一个 .safetensors，后续段可带 :overlap=N|auto */
  latent_decode_inputs?: string
  latent_decode_overlap?: string
  /** extend：待续写的底片 */
  extend_clip?: string
  extend_frames?: number
  /** 在第几帧处续写；-1 = 末尾追加 */
  extend_at?: number
  extend_no_audio?: boolean
  extend_soft?: boolean
  aspect?: string
  mp?: string
  seconds?: number
  sampler?: string
  steps?: number
  cfg?: number
  shift?: string
  knots?: string
  lora?: string
  lora_strength?: number
  /** Tela v0.6.3 LoRA 门控：sigma 区间（lo..hi）与 blocks（0..41 / 0,5..12） */
  lora_sigma?: string
  lora_blocks?: string
  lora2?: string
  lora2_strength?: number
  lora2_sigma?: string
  lora2_blocks?: string
  dwd_adapter?: string
  checkpoint?: string
  text_encoder?: string
  /** 小文本编码器（2B/4B/8B Qwen3-VL）投影到 H3 5120 维的 Plato Key 权重 */
  plato_key?: string
  tokenizer?: string
  /** 显式指定 3D 视频 VAE 编码器 / 解码器 / 音频 VAE 权重（留空走引擎默认） */
  video_vae?: string
  video_vae_decode?: string
  audio_vae?: string
  /** 参考 token 剪枝：full / codec / pcrg（含可选 :drop / :sigma） */
  ref_tokens?: string
  ref_vlm_drop?: string
  /** Taylor 步缓存外推系数（step_cache 含 taylor 时生效，范围 [-1, 2]） */
  step_cache_alpha?: number
  swiglu_quant?: 'on' | 'off'
  strict_fastpath?: 'on' | 'off'
  reuse?: 'on' | 'off'
  reuse_blocks?: number
  reuse_anchor?: number
  reuse_schedule?: 'adaptive' | 'flat'
  /** 引导视频 / 全部参考图的像素预算（megapixels）；v0.6.2+ 同时用于解码时缩放（不放大） */
  guide_megapixels?: number
  /** v0.6.0+ 前缀噪声增强（0..0.5，仅续写或 pin/warmup 分窗有意义；0=关闭） */
  prefix_noise_aug?: number
  sheet_megapixels?: number
  /** 元数据写出方式：embed（默认）/ sidecar（输出同名 .json）/ none */
  metadata_mode?: 'embed' | 'sidecar' | 'none'
  ref_image?: string
  ref_items?: string[]
  first_frame?: string
  last_frame?: string
  audio_file?: string
  audio_mode?: 'generate' | 'forced' | 'custom_file' | 'none'
  /** 分镜多段（shots）：每镜独立提示词与时长，Tela 按顺序接龙 */
  shots?: Array<{ prompt: string; seconds?: number; frames?: number; seed?: number; cfg?: number; chain?: boolean; ref?: string[] }>
  shots_follow_first?: boolean
  /** 局部重绘（inpaint）：原图 + 遮罩 */
  canvas_path?: string
  mask_path?: string
  mask_invert?: boolean
  mask_grow?: number
  mask_feather?: number
  refmods?: unknown[]
  seed?: number
  batch_count?: number
  batch_seed_mode?: 'random' | 'increment' | 'same'
  out_name?: string
  denoise?: number
  crf?: number
  gpu_limit?: number
  /** 自定义输出尺寸：aspect 置 custom 才生效（"WxH"，32 对齐） */
  size?: string
  /** 分镜渲染后按镜头的帧边界拆成多个片段（+ .meta.json） */
  shots_split_export?: boolean
  /** 潜空间放大（SelfLift / H3 3D-Conv），tela v0.5.20+ */
  latent_upscaler?: string
  latent_upscaler_mode?: 'split' | 'refine' | 'upscale_only'
  latent_upscaler_s1?: number
  latent_upscaler_s2?: number
  latent_upscaler_split_sigma?: number
  latent_upscaler_denoise?: number
  latent_upscaler_scale?: number
  /** ControlNet-Union v2：结构控制 */
  controlnet?: string
  control_media?: string
  controlnet_strength?: number
  controlnet_start?: number
  controlnet_end?: number
  /** 转向向量（Steering Vectors）：每项 "<file|path>[:strength[:hold]]" */
  dials?: Array<string | { file?: string; name?: string; path?: string; strength?: number; hold?: boolean }>
  /** 无限多 LoRA 叠加（Tela 自动折入 lora2 并去重） */
  extra_loras?: Array<{ file: string; strength?: number; mode?: string; sigma?: string; blocks?: string }>
  spark_reblock_reuse?: 'on' | 'off'
  color_match?: 'off' | 'reinhard'
  /**
   * 追加原始 CLI（Tela 会 shlex 解析后拼到命令末尾）。
   * 续拍的首帧软锁就靠它把 `--first-frame` 加到多参考路线上。
   */
  extra_args?: string
  /** 专家覆盖：允许绕过 L3 软冲突提示 */
  expert_override?: boolean
  /** 潜空间放大目标尺寸（"WxH"） */
  latent_upscaler_size?: string
  /** 步缓存（tela v0.5.24 起含 reuse+taylor 与 LiteCa）：off | tea | taylor | reuse | reuse+tea | reuse+taylor | liteca */
  step_cache?: string
  step_cache_thresh?: number
  /** Spectral Tracing 粗到细加速（tela v0.5.23+；speed 需 v0.5.24）：off | on | speed */
  spectral?: string
  /** 潜空间放大精炼步数（latent_upscaler_steps）：1 | 2；0/缺省 = 引擎默认 */
  latent_upscaler_steps?: number
  /** 同分辨率双阶段接力：一采 --stop-after-step 落 latent，二采 --canvas + --resume-step 续跑 */
  dual_pass_enabled?: boolean
  /** 切分步数（1..总步数-1；缺省/0 = 总步数-2） */
  dual_pass_split_step?: number
  /** 二采采样器（缺省 euler） */
  dual_pass_sampler?: string
  /** 二采 Spark：on | off（缺省 off） */
  dual_pass_spark_mode?: string
  /** 二采主 LoRA：留空沿用一采主 LoRA / none 不挂 / 其它文件切换 */
  dual_pass_lora?: string
  /** 二采主 LoRA 强度（不夹值） */
  dual_pass_lora_strength?: number
}

export interface TelaImageRequest {
  prompt?: string
  prompt_neg?: string
  image_submode?: 'standard' | 'inpaint'
  aspect?: string
  megapixels?: string
  sampler?: string
  steps?: number
  cfg?: number
  lora?: string
  lora_strength?: number
  lora_mode?: string
  lora_sigma?: string
  lora_blocks?: string
  lora2?: string
  lora2_strength?: number
  lora2_sigma?: string
  lora2_blocks?: string
  checkpoint?: string
  text_encoder?: string
  plato_key?: string
  tokenizer?: string
  image_vae?: string
  /** Ideogram 4.6 编辑时保留原图背景（on/off） */
  snapback?: 'on' | 'off'
  dit_quant?: string
  attn_quant?: string
  cuda_graph?: string
  shift?: string
  knots?: string
  keep_raw_prompt?: boolean
  diff_diffusion?: string
  facefix?: boolean
  ref_image?: string
  ref_images?: string[]
  canvas_path?: string
  mask_path?: string
  mask_invert?: boolean
  mask_grow?: number
  mask_feather?: number
  denoise?: number
  seed?: number
  batch_count?: number
  batch_seed_mode?: 'random' | 'increment' | 'same'
  upscaler?: string
  upscaler_scale?: number
  upscaler_quant?: string
  upscaler_detail?: number
  upscaler_interval?: number
  upscaler_color_fix?: string
  upscaler_tile?: number
  extra_args?: string
  expert_override?: boolean
  out_name?: string
  gpu_limit?: number
  /** 自定义尺寸（aspect 置 custom） */
  size?: string
  dials?: Array<string | { file?: string; name?: string; path?: string; strength?: number; hold?: boolean }>
  extra_loras?: Array<{ file: string; strength?: number; mode?: string; sigma?: string; blocks?: string }>
  color_match?: 'off' | 'reinhard'
  /** RefMod 参考调制器（studio ImageGenReq 同名） */
  refmods?: unknown[]
  /** Spectral Tracing（tela v0.5.23+；ImageGenReq 同样继承 CommonGenMixin）：off | on | speed（图像下 speed 由后端降级为 on） */
  spectral?: string
}

export interface TelaSwapRequest {
  guide_video: string
  role_image?: string
  swap_engine?: 'ref2va' | 'viggle_swap' | 'viggle_edit'
  role_desc?: string
  target_desc?: string
  custom_prompt?: string
  prompt_neg?: string
  duration_mode?: 'preview_5s' | 'full'
  aspect?: string
  mp?: string
  sampler?: string
  steps?: number
  cfg?: number
  seed?: number
  batch_count?: number
  out_name?: string
  extra_loras?: Array<{ file: string; strength?: number; mode?: string; sigma?: string; blocks?: string }>
  dials?: Array<string | { file?: string; name?: string; path?: string; strength?: number; hold?: boolean }>
  latent_upscaler?: string
  latent_upscaler_mode?: 'split' | 'refine' | 'upscale_only'
  latent_upscaler_s1?: number
  latent_upscaler_s2?: number
  latent_upscaler_denoise?: number
  latent_upscaler_scale?: number
  controlnet?: string
  control_media?: string
  controlnet_strength?: number
  controlnet_start?: number
  controlnet_end?: number
  color_match?: 'off' | 'reinhard'
  /** 换人只看前 N 秒："preview_5s" 现在等于 5.18s / 124 帧，裁回 5.00s */
  start_sec?: number
  /** 自定义尺寸（aspect 置 custom） */
  size?: string
  // ── 换人进阶（SwapGenReq 同名，做全了才不是「只显示名字」）──
  lora?: string
  lora_strength?: number
  /** 小文本编码器 Plato Key 投影；显式 video/audio VAE 与 tokenizer 路径 */
  plato_key?: string
  tokenizer?: string
  video_vae?: string
  video_vae_decode?: string
  audio_vae?: string
  step_cache_thresh?: number
  step_cache_alpha?: number
  swiglu_quant?: 'on' | 'off'
  strict_fastpath?: 'on' | 'off'
  reuse?: 'on' | 'off'
  reuse_blocks?: number
  reuse_anchor?: number
  reuse_schedule?: 'adaptive' | 'flat'
  guide_megapixels?: number
  sheet_megapixels?: number
  metadata_mode?: 'embed' | 'sidecar' | 'none'
  audio_mode?: 'generate' | 'forced' | 'custom_file' | 'none' | 'auto'
  batch_seed_mode?: 'random' | 'increment' | 'same'
  refmods?: unknown[]
  ref_tokens?: string
  ref_mask?: string
  extra_ref_images?: string[]
  /** 额外参考图各自的语义，顺序一一对应：scene / clothing / prop / style / other */
  extra_ref_roles?: string[]
  /** 场景补充说明（引擎会拼进换人提示词的场景段） */
  swap_scene_note?: string
  keyframe_until?: number
  pins?: string
  char_type?: string
  prompt_style?: string
  keep_bg?: boolean
  blur_mode?: 'none' | 'head_only' | 'full_body'
  guide_mp?: string
  use_codecopsd?: boolean
  is_turnaround?: boolean
  gpu_limit?: number | null
  extra_args?: string
  expert_override?: boolean
  /** Spectral Tracing 粗到细加速（tela v0.5.23+；SwapGenReq 继承 CommonGenMixin）：off | on | speed */
  spectral?: string
  /** 潜空间放大精炼步数（latent_upscaler_steps）：1 | 2；0/缺省 = 引擎默认 */
  latent_upscaler_steps?: number
}

/** 独立超分（POST /api/generate/upscale）：对已有图片/视频放大，不注入 checkpoint/prompt */
export interface TelaUpscaleRequest {
  input_path: string
  /** relayvsr | relayvsr-x2 | seedvr2-3b | seedvr2-7b | <模型文件名> */
  upscaler?: string
  scale?: number
  quant?: 'int8' | 'bf16'
  detail?: number
  interval?: number
  color_fix?: 'lab' | 'wavelet' | 'adain' | 'off'
  batch_size?: number
  overlap?: number
  tile?: number
  tile_overlap?: number
  noise?: number
  crf?: number
  pix_fmt?: string
  seed?: number
  out_name?: string
  batch_count?: number
  batch_seed_mode?: 'random' | 'increment' | 'same'
  gpu_limit?: number | null
  extra_args?: string
}

export interface TelaTask {
  id: string
  kind: 'image' | 'video' | 'swap' | 'upscale'
  title: string
  status: 'queued' | 'running' | 'done' | 'failed' | 'canceled'
  source?: string
  prompt?: string
  seed?: number
  params?: Record<string, unknown>
  created_at?: string
  started_at?: string
  finished_at?: string
  elapsed_sec?: number
  elapsed_text?: string
  progress_text?: string
  error?: string
  result?: {
    kind?: string
    path?: string
    url?: string
    name?: string
    rel?: string
    output_rel?: string
    size?: string
    seconds?: number
  } | null
  result_url?: string
  output_name?: string
  output_rel?: string
}

export interface TelaQueueSnapshot {
  paused: boolean
  system_busy?: boolean
  system_title?: string
  active: TelaTask | null
  pending: TelaTask[]
  pending_count: number
  total_queued: number
  history_count?: number
}

export interface TelaGenerateResponse {
  ok: boolean
  queued: number
  tasks: TelaTask[]
  queue: TelaQueueSnapshot
}

export interface TelaRecipe {
  id: string
  name: string
  builtin?: boolean
  badge?: string
  source?: string
  desc?: string
  saved_at?: string
  params: Record<string, unknown>
}

export interface TelaRecipesResponse {
  recipes: TelaRecipe[]
}

/**
 * /api/status → env.doctor.tela_caps：由 tela.exe doctor 探测出的**引擎真实能力位**。
 * 注意：/api/status 的 version 是 Studio（FastAPI 服务）的版本，不等于引擎版本，
 * 判断采样器/超分是否可用只能看这里的布尔位，不能拿版本号比。
 */
export interface TelaCaps {
  res_multistep?: boolean
  res_2s?: boolean
  multistep_samplers?: boolean
  upscaler?: boolean
  window_warmup?: boolean
  gpu_limit?: boolean
  text_4bit?: boolean
  doctor_abi_v5?: boolean
  /** tela v0.5.20 起才有位：relayvsr x4 / 潜空间放大 / SelfLift / ControlNet / Dial / :match :max / :prompt / spark-reblock-reuse */
  relayvsr_x4?: boolean
  latent_upscaler?: boolean
  selflift?: boolean
  controlnet?: boolean
  dial?: boolean
  ref_match_max?: boolean
  ref_prompt_only?: boolean
  spark_reblock_reuse?: boolean
  turing_sm75?: boolean
  shots_upscaler_fixed?: boolean
  attn_fp4?: boolean
  /** tela v0.5.24 起才有位：LiteCa 步缓存 / TaoMate-RefVSR 2K / --spectral speed */
  step_cache?: boolean
  /** Studio 0.5.4 实际下发的名字（tela_caps.step_cache_liteca），由 mergeTelaCaps 归一化到 step_cache */
  step_cache_liteca?: boolean
  refvsr_2k?: boolean
  spectral_speed?: boolean
  /** tela v0.5.23+：--spectral on（粗到细频谱轨迹） */
  spectral?: boolean
  /** tela v0.5.24+：TaoMate-RefVSR 2K 潜空间放大器权重/能力可用 */
  taomate_refvsr?: boolean
  /** 本机检出 TAEH3 实时预览解码器 */
  preview_taeh3?: boolean
  /** tela v0.5.24+：支持 --video-codec h264_nvenc / --video-preset */
  video_codec_nvenc?: boolean
  /** 引擎是否编入 CodecOPSD 码流分析器（Windows 直到 v0.5.24 才带；引擎未上报时为 null） */
  codec_gazer?: boolean | null
  best_version?: string
  recommended_version?: string
  needs_upgrade?: boolean
  [k: string]: unknown
}

/** 显存流式安全线预设（/api/status env.vram_presets，由 doctor 实测总/空闲显存算出） */
export interface TelaVramPresets {
  vram_total_gb?: number
  safe_vram_gb?: number
  low_gb?: number
  low_flag?: string
  recommended_gb?: number
  recommended_flag?: string
  high_gb?: number
  high_flag?: string
  min_custom_gb?: number
  max_custom_gb?: number
}

/** POST /api/settings 可写字段（与后端 SettingsReq 对齐，只传需要改的项） */
export interface TelaSettingsBody {
  models_dir?: string
  /** tela v0.4.12+：额外（只读）模型根目录，多盘 / 外部目录一起扫 */
  extra_models_dirs?: string[]
  gpu_device?: number
  vram_policy?: 'auto' | 'quality' | 'speed' | 'low_vram'
  /** tela v0.5.23+：新增 unlimited（不设显存上限，仅受物理显存约束） */
  vram_budget_mode?: 'recommended' | 'low' | 'high' | 'custom' | 'unlimited'
  vram_budget_custom_gb?: number
  ram_budget_mode?: 'auto' | 'custom'
  ram_budget_custom_gb?: number
  spill_dir?: string
  text_quant?: 'auto' | 'w4a8' | 'w4a16' | 'int4' | 'nvfp4a8' | 'nvfp4' | 'int8'
  /** 预览解码：auto=有 TAEH3 就用神经预览，未装回落 linear（tela v0.5.22+） */
  preview_mode?: 'auto' | 'taeh3_12' | 'taeh3_24' | 'linear' | 'off'
  gpu_limit?: number
  /** 输出视频编码器（tela v0.5.24+ 可选 NVENC；Studio 只在引擎上报 video_codec_nvenc 时启用） */
  video_codec?: 'libx264' | 'auto' | 'h264_nvenc'
  /** 输出视频编码 preset：libx264 用 ultrafast..placebo；NVENC 用 p1..p7；空串 = 引擎默认 */
  video_preset?: string
}

export interface TelaStatusResponse {
  version: string
  config?: Record<string, unknown>
  llm_enabled?: boolean
  env?: {
    root_dir?: string
    tela_exe_ok?: boolean
    ffmpeg_ok?: boolean
    ffmpeg_path?: string
    gpus?: Array<{ index: number; name: string; vram_total_gb?: number; vram_free_gb?: number; gpu_cc?: number }>
    active_gpu_device?: number
    vram_presets?: TelaVramPresets
    doctor?: {
      tela_caps?: TelaCaps
      ram_total_gb?: number
      ram_avail_gb?: number
      vram_total_gb?: number
      vram_free_gb?: number
      gpu_cc?: number
    } & Record<string, unknown>
  }
  models?: unknown
  queue?: TelaQueueSnapshot
  task?: Record<string, unknown>
}

export interface TelaUploadResponse {
  ok: boolean
  path: string
  url: string
  filename: string
  orig_name?: string
  media_type?: 'image' | 'video' | 'audio'
  meta?: Record<string, unknown>
}

// ---------- 模型管家 / 更新 / 任务 ----------

/** Tela 引擎（tela.exe / dll）最新版检查结果：来源 sfumato-ai/tela 的正式 Release */
export interface EngineCheckResult {
  ok: boolean
  current: string
  latest: string
  updateAvailable: boolean
  assetName: string
  assetUrl: string
  assetSize: number
  sha256: string
  publishedAt?: string
  notes?: string
  binDir: string
  error?: string
  /** 这次版本信息是从哪条通道读到的（代理 / 直连+DoH / 本地缓存 / Release feed） */
  channel?: string
}

export interface EngineProgress {
  phase: 'check' | 'download' | 'verify' | 'extract' | 'selfcheck' | 'swap' | 'stop' | 'done' | 'error'
  pct: number
  text: string
}

export interface EngineUpdateResult {
  ok: boolean
  from: string
  to: string
  backups: string[]
  alreadyLatest?: boolean
  message: string
}

/** Studio 更新/回滚：主进程应用完并确认新版本是否在线后的结果 */
export interface TelaStudioApplyResult {
  ok: boolean
  from: string
  to: string
  verified: boolean
  message: string
}

export interface TelaModelEntry {
  id: string
  name: string
  category: 'diffusion_models' | 'text_encoders' | 'vae' | 'loras' | 'refmods' | string
  filename: string
  alt_filenames?: string[]
  size_gb?: number
  group?: string
  precision?: string
  badge?: string
  desc?: string
  installed?: boolean
  matched_file?: string
  from_fallback?: boolean
  /** Tela 清单里带的下载源（极速下载用它拼直链） */
  hf_repo?: string | null
  hf_path?: string | null
  ms_repo?: string | null
  ms_path?: string | null
  role?: string
}

export interface TelaScan {
  models_dir: string
  exists: boolean
  catalog: TelaModelEntry[]
  available_dit: string[]
  available_loras: string[]
  /** 扫描到的 LoRA 详情：abs_path 用于在画布侧寻找同目录同名缩略图（.png/.jpg/.webp…） */
  available_loras_detail?: Array<{ filename: string; abs_path?: string; role?: string; from_fallback?: boolean }>
  available_dwd_adapters: string[]
  available_text_encoders: string[]
  available_image_vaes: string[]
  available_refmods?: string[]
  /** tela v0.5.20：超分 / 潜空间放大 / ControlNet / 转向向量 可用权重 */
  available_upscalers?: string[]
  available_latent_upscalers?: string[]
  available_controlnets?: string[]
  available_dials?: string[]
  /** tela v0.5.26：Plato Key（小 Qwen3-VL 2B/4B/8B 投影到 H3 5120 维） */
  available_plato_keys?: string[]
  ready_for_upscale?: boolean
  ready_for_latent_upscaler?: boolean
  ready_for_controlnet?: boolean
  search_roots?: Array<{ path?: string; exists?: boolean }>
  /**
   * fork 引擎（MOSS-Image / Qwen-Image 2.1 / Krea 2）的专用清单。
   * 单独一栏、不并进上面那几组：H3 图片/视频节点只该看到 H3 自己的模型，
   * fork 节点也只该看到自己三族，混在一起两边都不好找。
   */
  fork?: {
    checkpoints: string[]
    loras: string[]
    vaes: string[]
    textEncoders: string[]
    /** 底模体检结果：实际精度（int8/bf16/fp16/fp8）与能不能跑，界面据此禁用并给原因 */
    checkpointInfo?: Array<{ file: string; family: string; format: string; ok: boolean; reason?: string }>
  }
  core_ready?: boolean
  ready_for_video?: boolean
  ready_for_image?: boolean
  ready_for_swap?: boolean
}

/** POST /api/video/detect-cuts：硬切镜检测 */
export interface TelaCutDetectResult {
  ok: boolean
  duration: number
  fps: number
  cuts: number[]
  segments: Array<{ start: number; end: number; seconds?: number; index?: number }>
}

/** POST /api/swap/watch-prompt：看片写词（参考图 + 视频帧网格 → 提示词） */
export interface TelaWatchPromptResult {
  ok?: boolean
  prompt?: string
  text?: string
  [k: string]: unknown
}

/** POST /api/storyboard/concat：分镜片段无损拼接 */
export interface TelaConcatResult {
  ok: boolean
  path?: string
  url?: string
  output_url?: string
  output_path?: string
  reencoded?: boolean
  [k: string]: unknown
}

export interface TelaTaskState {
  running: boolean
  task_type?: string
  title?: string
  progress_text?: string
  elapsed_sec?: number
  elapsed_text?: string
  last_error?: string
  last_result?: unknown
}

/**
 * 模型下载实时进度。
 * Tela 的 tqdm 进度条写 stderr，子进程 stderr 是管道（非 TTY）时被自动禁用，
 * 所以 /api/task 的 progress_text 会一直停在前面的 [ENV] 行。
 * 这里不依赖它的文本，直接读磁盘上 .incomplete 的真实字节数，速度/ETA 由两次采样差值算。
 */
export interface TelaDownloadProgress {
  /** 是否有下载任务在跑 */
  active: boolean
  taskType?: string
  title?: string
  stage: 'idle' | 'prepare' | 'downloading' | 'verifying' | 'paused' | 'done' | 'failed'
  /** 当前第几项 / 共几项 */
  itemIndex: number
  itemTotal: number
  itemName?: string
  bytesDone: number
  bytesTotal: number
  /** 当前模型进度 0-100 */
  percent: number
  /** 整批进度 0-100 */
  overallPercent: number
  /** 字节/秒 */
  speedBps: number
  /** 预计剩余秒数，-1 表示算不出来 */
  etaSec: number
  /** 超过 60 秒没有任何字节增长 */
  stalled: boolean
  modelsDir?: string
  /** 给用户看的一句话状态 */
  message?: string
  lastError?: string
  /** 上一轮下载的结局（任务结束后仍保留，避免"看不出到底成没成"） */
  lastResult?: { ok: boolean; message: string; at: number } | null
}

/**
 * 画布自建的极速下载通道（多线程分段）。
 * 与 Tela 队列无关，直接落到 <models_dir>/<category>/<filename>。
 */
export interface TelaFastDownloadState {
  active: boolean
  /** 本机是否找得到下载器 */
  aria2: boolean
  status: 'idle' | 'running' | 'done' | 'failed'
  index: number
  total: number
  itemName: string
  bytesDone: number
  bytesTotal: number
  percent: number
  speedBps: number
  etaSec: number
  doneItems: string[]
  message: string
}

export interface TelaUpdateStatus {
  current_version: string
  git_managed: boolean
  supervised: boolean
  /** Tela 进程自报的 supervised（外部启动/孤儿进程也可能自称 true，界面判断请用 supervised） */
  supervised_reported?: boolean
  /** 服务是不是本应用拉起的 supervisor */
  owned?: boolean
  pending_apply: boolean
  auto_check_update?: boolean
  update_mirror?: string
  skipped_update_version?: string
  /** 备份列表：Studio 返回的是对象数组（name/version/created_at/size_kb），旧版才可能是纯文件名 */
  backups?: Array<{ name: string; version?: string; created_at?: string; size_kb?: number }> | string[]
  releases_url?: string
  tela_releases_url?: string
  tela_compat?: Record<string, unknown>
  last_check?: (Record<string, unknown> & {
    latest_version?: string
    update_available?: boolean
    can_self_update?: boolean
    block_reason?: string
    asset_name?: string
    notes?: string
  }) | null
}
