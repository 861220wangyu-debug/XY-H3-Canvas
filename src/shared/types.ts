import type { CustomWorkflow } from './workflow'
import type { TelaGenerateArgs } from './ipc'

export type ProviderKind = 'openai-compatible'
export interface Provider {
  id: string
  name: string
  kind: ProviderKind
  baseUrl: string
  apiKey: string
  /** 额外请求头，例如某些网关需要的鉴权头 */
  headers?: Record<string, string>
  /** 手工补录的模型（拉取失败时兜底） */
  manualModels?: string[]
  /** 最近一次拉取到的模型列表（缓存） */
  models?: string[]
  modelsFetchedAt?: number
  /** 该提供商默认聊天模型 */
  chatModel?: string
  /** 该提供商默认图像模型 */
  imageModel?: string
  createdAt: number
}

/** 画布自带的大模型通道（OpenAI 兼容）：提示词优化 / Agent 操控共用 */
export interface LlmConfig {
  baseUrl: string
  apiKey: string
  /** 文本模型 */
  model: string
  /** 视觉模型（带参考图优化时用；空 = 回落 model） */
  visionModel: string
  temperature: number
  timeoutMs: number
}

/** 一次 LLM 调用：system + user，可选本地图片（走视觉模型） */
export interface LlmCompleteArgs {
  system: string
  user: string
  /** 本地绝对路径，按顺序作为 <Picture 1..N> */
  images?: string[]
  /** 要求返回 JSON（部分网关不支持时自动降级） */
  json?: boolean
  temperature?: number
  maxTokens?: number
  model?: string
}

export interface LlmResult {
  text: string
  model: string
  elapsedMs: number
}

export interface ComfyConfig {
  baseUrl: string
  clientId: string
  /** 选中的 H3 主模型 */
  videoUnet: string
  videoLora: string
  videoClip?: string
  videoWidth: number
  videoHeight: number
  videoSeconds: number
  videoFps: number
  /** MOSS 文生图默认值 */
  imageUnet: string
  imageLora: string
  imageClip: string
  imageVae: string
  imageSteps: number
  imageCfg: number
  imageSampler: string
  imageScheduler: string
  imageUpscale: boolean
  imageAspect: string
  imageMegapixels: number
  timeoutMs: number
}

export interface UiPrefs {
  theme: 'dark' | 'darker'
  accent: string
  reduceMotion: boolean
  language: 'zh-CN' | 'en-US'
}

/** 生成后端：tela = 本地 Tela 引擎（默认）；comfy = ComfyUI（预留通道） */
export type BackendId = 'tela' | 'comfy'

export interface TelaConfig {
  /** Tela Studio 本地服务地址（run_tela.py 默认 17860，自动顺延端口） */
  baseUrl: string
  enabled: boolean
  /** 任务轮询间隔（毫秒） */
  pollMs: number
  /** 连续无法联系后端的判定上限（毫秒）；排队与正常渲染不设总等待上限 */
  timeoutMs: number
  /** 参考素材先走 /api/upload 换成绝对路径再提交 */
  autoUploadRefs: boolean
  /** 上次在画布里手动选的模型目录（空 = 默认使用应用目录下的 models） */
  modelsDir?: string
  /** 附加只读模型目录（自定义模型路径，避免重复下载；Tela / fork 引擎与画布扫描共用） */
  extraModelsDirs?: string[]
  /** 启动画布时自动拉起内置 Tela 服务 */
  launchOnStart?: boolean
  /** H3 全局 QKV 分块参数（Tela /api/settings 未持久化该字段，由画布追加到图片/视频请求） */
  engineQkvChunk?: string
  /** H3 全局编解码器预加载策略（Tela /api/settings 未持久化该字段，由画布追加到图片/视频请求） */
  enginePreloadCodecs?: '' | 'on' | 'off'
}

/** 提示词历史条目（节点设置卡「历史提示词」用） */
export interface PromptHistoryEntry {
  id: string
  text: string
  /** 毫秒时间戳 */
  at: number
  nodeId?: string
  /** image / video，仅用于列表分组显示 */
  kind?: string
}

export type TelaVideoSubmode = 'standard' | 'multiref' | 'fl2va' | 'inpaint' | 'shots' | 'dub' | 'extend'
export type TelaImageSubmode = 'standard' | 'inpaint'
export type SeedMode = 'random' | 'increment' | 'same'

/** 节点级生成参数（缺省值从设置里的生成默认值继承） */
export interface NodeGen {
  backend?: BackendId
  /** 视频子模式 / 图片子模式 / 换人引擎，按节点类型解释 */
  submode?: string
  aspect?: string
  mp?: string
  seconds?: number
  sampler?: string
  steps?: number
  cfg?: number
  denoise?: number
  lora?: string
  loraStrength?: number
  seed?: number
  batchCount?: number
  batchSeedMode?: SeedMode
  recipeId?: string
  /**
   * 选中的「我的配方」id（面板里自己存的一套参数快照，存在渲染层 localStorage）。
   * 只用于面板回显，不进 CLI，也不透传给后端。
   */
  customRecipeId?: string
  /** 采样配方原始参数（knots / spark_* / step_cache / window_* 等）原样透传给 Tela */
  recipeParams?: Record<string, unknown>
  negative?: string
  /** fork 图片节点（MOSS/Qwen/Krea）专用：是否开家族自带加速，MOSS = spectrum + 负向跳层 */
  accelerate?: boolean
  /**
   * fork 图片节点专用生成模式：t2i = 文生图（默认），edit = 改图（用参考图跑 --ref，MOSS 1 张 / Krea 3 张 / Qwen 8 张），
   * inpaint = 图片原生局部重绘（--canvas + --mask + --denoise）。MOSS 改图会自动挂官方 Edit LoRA。
   */
  forkMode?: 't2i' | 'edit' | 'inpaint'
  /**
   * fork 图片节点：改图模式下是否也把「画面辅助」的风格句拼进提示词。默认 false ——
   * 改图以「保持原图」为主，风格句容易盖掉改图指令，只在用户显式勾选时才拼。
   */
  visionInEdit?: boolean
  /**
   * fork 图片节点：多 LoRA 列表（最多 4 个）。file = 模型目录里的 LoRA 文件名，strength 0–2。
   * 旧工程只有单值 lora/loraStrength，主进程按「单值 = 一行」兼容读取。
   */
  loras?: Array<{ file: string; strength: number }>
  /** 超分节点专用（Tela --upscaler） */
  upscaler?: string
  upscalerScale?: number
  upscalerQuant?: string
  upscalerDetail?: number
  upscalerInterval?: number
  upscalerColorFix?: string
  upscalerTile?: number
  /** SeedVR2 族的分片/时序参数（UpscaleReq 同名，留空走引擎默认） */
  upscalerOverlap?: number
  upscalerTileOverlap?: number
  upscalerNoise?: number
  upscalerBatchSize?: number
  /** 超分输出封装（仅视频）：CRF 与像素格式 */
  upscalerCrf?: number
  upscalerPixFmt?: string
  /** 生成后像素超分：视频/图片节点勾上就把 upscaler* 一起发给后端（生成完直接出放大结果） */
  postUpscale?: boolean
  /** 音轨模式（仅视频）：generate=AI 生成 32kHz 立体声 / forced=继承参考视频原声 / custom_file=外部音轨 / none=静音 */
  audioMode?: 'generate' | 'forced' | 'custom_file' | 'none'
  /** 结构控制引导素材（已上传到 Tela 的绝对路径）：空 = 用节点连入的首张参考图 / 视频 */
  controlnetMedia?: string
  controlnetMediaName?: string
  /** 局部重绘遮罩微调（像素） */
  maskGrow?: number
  maskFeather?: number
  maskInvert?: boolean
  /** 局部重绘的遮罩 PNG 绝对路径（节点上一次涂抹保存的结果） */
  maskPath?: string

  // ── tela v0.5.20 新增能力（节点级，选中即透传）──
  /** 潜空间放大：off | <权重文件名> | selflift */
  latentUpscaler?: string
  latentUpscalerMode?: 'split' | 'refine' | 'upscale_only'
  latentUpscalerS1?: number
  latentUpscalerS2?: number
  latentUpscalerDenoise?: number
  latentUpscalerScale?: number
  /** 潜空间放大的精炼步数（tela v0.5.23+/Studio latent_upscaler_steps）：1 或 2；空/0 = 引擎默认（split 按 S1+S2 自动拆） */
  latentUpscalerSteps?: number
  /** split 二采的分界 sigma（空 = 引擎按步数自动挑） */
  latentUpscalerSplitSigma?: number
  /** 结构控制：off | ref1（用第 1 张参考图）| video（用连入视频） */
  controlnetMode?: 'off' | 'ref1' | 'video' | 'custom'
  controlnetFile?: string
  controlnetStrength?: number
  controlnetStart?: number
  controlnetEnd?: number
  /** 转向向量，一行一条 "<file>[:strength[:hold]]" */
  dials?: string
  /** 无限多 LoRA 叠加（可选 v0.6.3 sigma / blocks 门控） */
  extraLoras?: Array<{ file: string; strength: number; mode?: string; sigma?: string; blocks?: string }>
  /** Spark block 复用：on/off（空 = 交给引擎自动） */
  sparkReblockReuse?: 'on' | 'off'
  /** 色彩迁移：off | reinhard */
  colorMatch?: 'off' | 'reinhard'
  /** 自定义输出尺寸（留空 = 用画幅 + 像素档） */
  sizeW?: number
  sizeH?: number
  /** 分镜渲染后按镜头拆成多段 */
  shotsSplitExport?: boolean
  /** 分镜只重跑第 N 镜（0 = 全部） */
  shotOnly?: number
  /** 分镜计划（秒/镜），由「检测切镜」写入；提示词仍按 || 逐镜拆分 */
  shotsPlan?: Array<{ seconds: number; prompt?: string; chain?: boolean; ref?: string[] }>
  /**
   * 首帧软锁（续拍用）：把这张图的绝对路径以 `--first-frame` 追加到 CLI。
   * Ref2VA / 多参考路线没有原生 first_frame 字段，只能这样把「上一镜尾帧」送进去，
   * 这样首帧引导和参考对象可以同时生效（FL2VA 路线的参考图会被引擎丢弃）。
   */
  softFirstFrame?: string

  // ── RefMod 参考调制器（studio 的 refmods）──
  /**
   * 参考模块：engines 会把它们的潜空间特征并进参考集。
   * strength 0–1；copies 1–10 = 同一模块在参考串里重复几次（权重更强）。
   */
  refmods?: Array<{ name: string; strength?: number; copies?: number }>
  /**
   * 参考图分辨率修饰符（写给每一条 `--ref` 的后缀）：
   * auto=不加后缀（引擎按像素上限自己夹）| max=跟随输出分辨率 | match=跟随参考图自身 | 0.92mp=固定上限。
   */
  refSizeMode?: 'auto' | 'max' | 'match' | '0.92mp'

  /** 潜空间放大的目标尺寸（"WxH"，32 对齐；空 = 由 scale 推导） */
  latentUpscalerSize?: string
  /** 分镜多段：后续镜头是否继承第一镜的采样参数（studio 的 shots_follow_first） */
  shotsFollowFirst?: boolean

  // ── 视频子模式 dub（无损配音）/ extend（视频续写），studio VideoGenReq 同名 ──
  /** 源视频绝对路径（配音的原片 / 续写的底片）；空 = 用节点连入的视频 */
  srcVideo?: string
  /** extend：续写帧数（0 = 引擎按 auto 决定） */
  extendFrames?: number
  /** extend：在第几帧处续写（-1 或空 = 末尾追加） */
  extendAt?: number
  /** extend：续写段不带音轨 */
  extendNoAudio?: boolean
  /** extend：软拼接（不做边界重编码，速度快但接缝可能可见） */
  extendSoft?: boolean

  // ── 换人（SwapGenReq）进阶参数，studio 同名 ──
  /** 参考 token 策略：full | codec | pcrg… */
  swapRefTokens?: string
  /** 关键帧锁定到视频的百分之几（0–1，仅 Viggle 重制） */
  swapKeyframeUntil?: number
  /** 指定关键帧号（逗号分隔，仅 Viggle 重制） */
  swapPins?: string
  /** 角色类型：realistic | cartoon_3d（影响提示词写法与引导像素） */
  swapCharType?: string
  /** 提示词风格：concise | h3_6section */
  swapPromptStyle?: string
  /** 是否保留原视频背景 */
  swapKeepBg?: boolean
  /** 虚化原主体：none | head_only | full_body */
  swapBlurMode?: string
  /** 从引导视频第几秒开始用 */
  swapStartSec?: number
  /** 引导视频像素档：auto | 0.23 | 0.46 | … */
  swapGuideMp?: string
  /** 走 CodecOPSD 参考编码 */
  swapUseCodecopsd?: boolean
  /** 角色图是三视图（正/侧/背）：引擎会按三视图拆参考，而不是当单张人像 */
  swapIsTurnaround?: boolean
  /** 新角色特征描述（studio「新角色特征」）：留空由引擎自己看角色图写 */
  swapRoleDesc?: string
  /** 原视频内容描述（studio「原视频描述」）：留空由引擎按抽帧理解 */
  swapTargetDesc?: string
  /** 参考区域遮罩（白=换，黑=留）的绝对路径 */
  swapRefMask?: string
  /**
   * 输出时长档：preview_5s 只出 5.17 秒试片，full 跟原视频同长（长片自动分窗）。
   * 与 Tela SwapGenReq.duration_mode 同名；以前是拿 seconds 猜的，分段/续跑都会误判。
   */
  swapDurMode?: 'preview_5s' | 'full'
  /** 主角色图来自哪个上游节点：上游连了多张图时，指哪张当 role_image，其余当额外参考 */
  swapRoleId?: string
  /**
   * 每张上游图的用途，按节点 id 存（不是按下标）：
   * 按下标一旦上游顺序变了或主角切换，用途就会串到别的图上，这是之前「选中的属性跑偏」的根因。
   * 取值与引擎 extra_ref_roles 同一套：role（主角色）| outfit | prop | bg | symbol | face | other | none
   */
  swapImgRoles?: Record<string, string>
  /** 额外参考图的语义（顺序对应额外图），提交时由 swapImgRoles 按 refs 顺序算出：outfit | prop | bg | symbol | face | other */
  swapExtraRoles?: string[]
  /** 场景补充说明，随提示词一起进 --swap-scene-note */
  swapSceneNote?: string
  /**
   * 音轨策略（换人独立：auto | generate | none）。
   * 换人默认必须是 auto（继承原声），跟 studio「自动继承原声」一致；
   * 走通用的 audioMode 会带回文生视频的 generate，等于给换好的片子重新配一遍音。
   */
  swapAudioMode?: 'auto' | 'generate' | 'none'
}

/** 设置页「生成默认值」 */
export interface GenDefaults
  extends Required<
    Omit<
      NodeGen,
      | 'backend'
      | 'submode'
      | 'recipeParams'
      // 自定义配方 id 只给面板回显，不是可下发的生成参数
      | 'customRecipeId'
      // 换人节点专属：时长档、角色图槽位、额外参考语义、场景补充都是节点级选择，不进全局默认
      | 'swapDurMode'
      | 'swapRoleId'
      | 'swapImgRoles'
      | 'swapExtraRoles'
      | 'swapSceneNote'
      // fork 图片节点专属：生成模式与「改图是否拼风格句」都是节点级选择，不进全局默认
      | 'forkMode'
      | 'visionInEdit'
      // 超分与遮罩参数是节点级选择，不进全局默认值
      | 'upscaler'
      | 'upscalerScale'
      | 'upscalerQuant'
      | 'upscalerDetail'
      | 'upscalerInterval'
      | 'upscalerColorFix'
      | 'upscalerTile'
      | 'upscalerOverlap'
      | 'upscalerTileOverlap'
      | 'upscalerNoise'
      | 'upscalerBatchSize'
      | 'upscalerCrf'
      | 'upscalerPixFmt'
      | 'postUpscale'
      | 'audioMode'
      | 'controlnetMedia'
      | 'controlnetMediaName'
      | 'maskGrow'
      | 'maskFeather'
      | 'maskInvert'
      | 'maskPath'
      // v0.5.20 新能力的开关也是节点级选择，不进全局默认
      | 'latentUpscaler'
      | 'latentUpscalerMode'
      | 'latentUpscalerS1'
      | 'latentUpscalerS2'
      | 'latentUpscalerDenoise'
      | 'latentUpscalerScale'
      | 'latentUpscalerSplitSigma'
      | 'controlnetMode'
      | 'controlnetFile'
      | 'controlnetStrength'
      | 'controlnetStart'
      | 'controlnetEnd'
      | 'dials'
      | 'extraLoras'
      | 'sparkReblockReuse'
      | 'colorMatch'
      | 'sizeW'
      | 'sizeH'
      // fork 图片节点的加速开关是节点级选择（MOSS 专用），不进全局默认
      | 'accelerate'
      // fork 图片节点的多 LoRA 列表是节点级选择，不进全局默认
      | 'loras'
      | 'shotsSplitExport'
      | 'shotOnly'
      | 'shotsPlan'
      // 续拍的首帧软锁是节点级选择（带具体路径），不进全局默认值
      | 'softFirstFrame'
      // dub / extend 的源片与续写控制也是节点级
      | 'srcVideo'
      | 'extendFrames'
      | 'extendAt'
      | 'extendNoAudio'
      | 'extendSoft'
      // RefMod / 参考分辨率 / 潜放大目标尺寸 / 分镜跟随 / 换人进阶：全是节点级选择
      | 'refmods'
      | 'refSizeMode'
      | 'latentUpscalerSize'
      | 'shotsFollowFirst'
      | 'swapRefTokens'
      | 'swapKeyframeUntil'
      | 'swapPins'
      | 'swapCharType'
      | 'swapPromptStyle'
      | 'swapKeepBg'
      | 'swapBlurMode'
      | 'swapStartSec'
      | 'swapGuideMp'
      | 'swapUseCodecopsd'
      | 'swapIsTurnaround'
      | 'swapRoleDesc'
      | 'swapTargetDesc'
      | 'swapRefMask'
      | 'swapAudioMode'
    >
  > {
  backend: BackendId
  /** 专家模式：节点上暴露模型与全部采样/窗口/量化参数 */
  expertMode: boolean
  videoSubmode: TelaVideoSubmode
  imageSubmode: TelaImageSubmode
}

export interface BackendStatus {
  backend: BackendId
  online: boolean
  baseUrl: string
  version?: string
  detail?: string
  error?: string
  /** Tela 当前生效的模型目录（来自 /api/status config.models_dir） */
  modelsDir?: string
  /** Tela 原始配置（/api/status config）：显存策略 / 预算档位 / 文本精度 / 温控等，设置页直接回显 */
  config?: Record<string, unknown>
  /** Tela 环境信息（/api/status env）：显卡清单、显存预设、doctor 实测内存 */
  env?: import('./tela').TelaStatusResponse['env']
  /** 引擎真实能力位（env.doctor.tela_caps）；version 是 Studio 版本，别混用 */
  caps?: import('./tela').TelaCaps
  queue?: { pending: number; active: string }
}

/** 首次启动自动套用（也可在设置页重新一键应用）的硬件推荐配置快照 */
export interface HardwareProfile {
  autoApplied: boolean
  appliedAt: number
  gpuName: string
  vramTotalGb: number
  gpuCc?: number
  ramTotalGb: number
  tier: 'low' | 'mid' | 'high' | 'ultra'
  summary: string
  /** 视频节点缺省专家参数（节点自己填过的项优先） */
  recipeParams: Record<string, unknown>
  /** 图片节点缺省专家参数 */
  imageRecipeParams?: Record<string, unknown>
}

export interface AppConfig {
  version: number
  providers: Provider[]
  /** 画布自带 LLM 通道 */
  llm: LlmConfig
  comfy: ComfyConfig
  tela: TelaConfig
  gen: GenDefaults
  ui: UiPrefs
  /** 视频/图像生成默认落盘目录，空则用项目目录 */
  outputDir?: string
  /** 删除资产库条目时是否同步删除本地文件；默认关闭，避免误删原文件 */
  syncLocalAssets: boolean
  /** 资产原始文件不存在时，自动清理资产库失效残留（不删画布节点/连线/分镜结构，只提示替换或重新生成）；默认开启 */
  autoCleanMissingAssets?: boolean
  /** ffmpeg 路径（剪辑导出用） */
  ffmpegPath?: string
  /** 第一次启动自动应用的硬件推荐配置；存在即不再自动改动，设置页仍可手动一键重应用 */
  hardwareProfile?: HardwareProfile
  /** 用户上传的自定义工作流 */
  customWorkflows?: CustomWorkflow[]
}

export type AssetKind = 'image' | 'video' | 'audio' | 'text' | 'other'

export interface Asset {
  id: string
  projectId: string
  kind: AssetKind
  filePath: string
  fileName: string
  /** 相对项目目录的路径，便于搬家 */
  relPath?: string
  width?: number
  height?: number
  duration?: number
  size?: number
  prompt?: string
  negativePrompt?: string
  model?: string
  seed?: number
  source: 'h3' | 'moss' | 'upload' | 'canvas' | 'editor' | 'external' | 'tela'
  createdAt: number
  meta?: Record<string, unknown>
}

export interface LibraryItem {
  id: string
  kind: AssetKind
  /** 全局库内的托管副本绝对路径 */
  filePath: string
  fileName: string
  size?: number
  createdAt: number
  /** 入库前的原始文件路径（扫描/复制来源） */
  sourcePath?: string
  sourceProjectId?: string
  width?: number
  height?: number
  duration?: number
}

export interface Project {
  id: string
  name: string
  /** 磁盘目录名：跟随画布项目名称生成（中文可见，重名自动加序号） */
  dir?: string
  coverAssetId?: string
  createdAt: number
  updatedAt: number
  /** 画布状态 */
  canvas?: unknown
  /** 时间线状态 */
  timeline?: unknown
}

export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled'

export interface JobProgress {
  value: number
  max: number
  node?: string
  label?: string
}

export interface Job {
  id: string
  kind: 'h3-ref2va' | 'moss-t2i' | 'tela-video' | 'tela-image' | 'tela-swap' | 'tela-upscale'
  /** 发起任务的画布节点（Tela 通道回写用） */
  nodeId?: string
  backend?: BackendId
  /** 远端任务 id（Tela task id） */
  remoteId?: string
  /** fork 引擎本地子进程任务：不经 Tela Studio 队列，无 remoteId */
  local?: boolean
  /** 尚未开始执行的画布队列参数（应用重启后恢复排队用；开始执行后清空） */
  queueArgs?: TelaGenerateArgs
  /** 结果文件路径（Tela 通道） */
  resultPaths?: string[]
  /** 本次实际下发的参考图（绝对路径，顺序即 <image1…N>）；fork 直连时落盘存证，便于核对 --ref */
  refs?: string[]
  projectId: string
  status: JobStatus
  prompt: string
  negative?: string
  model?: string
  seed: number
  params: Record<string, unknown>
  promptId?: string
  progress?: JobProgress
  /** 任务进度说明（Tela 原始 progress_text 等） */
  message?: string
  assetIds: string[]
  error?: string
  createdAt: number
  updatedAt: number
  log: string[]
  /** 后端本次生成耗时（秒），成功时写入 */
  elapsedSec?: number
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
  images?: string[]
}

export interface ChatRequest {
  providerId: string
  model: string
  messages: ChatMessage[]
  temperature?: number
  streamId: string
}

export interface ComboOptions {
  checkpoints: string[]
  unets: string[]
  loras: string[]
  clips: string[]
  vaes: string[]
  samplers: string[]
  schedulers: string[]
  /** PDD 8 步节点专属 LoRA（*_comfyui_pdd.safetensors），与普通 loras 不通用 */
  pddLoras: string[]
  videoVaes: string[]
  upscalers: string[]
  raw?: Record<string, string[]>
}

export interface ComfyStatus {
  online: boolean
  baseUrl: string
  version?: string
  devices?: string[]
  error?: string
}

export interface ModelInfo {
  id: string
  owned_by?: string
  created?: number
}

export interface GenerationImageRequest {
  providerId: string
  model: string
  prompt: string
  negative?: string
  size?: string
  n?: number
  projectId: string
}
