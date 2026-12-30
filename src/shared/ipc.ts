export const IPC = {
  // 配置
  configGet: 'config:get',
  configPatch: 'config:patch',
  configSetProvider: 'config:setProvider',
  configRemoveProvider: 'config:removeProvider',

  // 提供商 / 模型
  providerTest: 'provider:test',
  providerModels: 'provider:models',
  chatStart: 'chat:start',
  chatAbort: 'chat:abort',
  chatEvent: 'chat:event',
  imageGenerate: 'image:generate',

  // 画布自带 LLM（提示词优化 / Agent）
  llmComplete: 'llm:complete',
  llmModels: 'llm:models',
  llmTest: 'llm:test',
  /** 内置 Agent skill（剧本解析 / H3 全流程）文本，随包分发 */
  agentSkill: 'agent:skill',

  // ComfyUI
  comfyStatus: 'comfy:status',
  comfyOptions: 'comfy:options',
  comfyFiles: 'comfy:files',
  comfyQueue: 'comfy:queue',
  comfyCancel: 'comfy:cancel',
  comfyInterrupt: 'comfy:interrupt',
  comfyUpload: 'comfy:upload',
  comfyEvent: 'comfy:event',
  comfyView: 'comfy:view',

  // Tela 后端（生成模型 / 工作流接口）
  telaStatus: 'tela:status',
  telaRecipes: 'tela:recipes',
  telaRecipeSave: 'tela:recipeSave',
  telaQueue: 'tela:queue',
  telaGenerate: 'tela:generate',
  telaCancel: 'tela:cancel',
  telaUpload: 'tela:upload',
  telaEvent: 'tela:event',
  /** 主进程 Tela 运维提示（如：签名清单自愈结果）→ 渲染层 toast */
  telaNotice: 'tela:notice',
  telaSettings: 'tela:settings',
  telaLaunch: 'tela:launch',
  telaLifecycle: 'tela:lifecycle',
  telaWorkbench: 'tela:workbench',
  telaModels: 'tela:models',
  telaDownloadModels: 'tela:downloadModels',
  telaDownloadBundle: 'tela:downloadBundle',
  telaDownloadProgress: 'tela:downloadProgress',
  telaFastDownload: 'tela:fastDownload',
  telaFastDownloadState: 'tela:fastDownloadState',
  telaFastDownloadCancel: 'tela:fastDownloadCancel',
  telaTask: 'tela:task',
  /** 取消当前正在跑的任务（Tela 的 /api/task/cancel 是全局取消，不带 task_id） */
  telaTaskCancel: 'tela:taskCancel',
  /** 队列控制：暂停 / 排序 / 清空 / 取消单个任务 */
  telaQueuePause: 'tela:queuePause',
  telaQueueReorder: 'tela:queueReorder',
  telaQueueCancel: 'tela:queueCancel',
  telaQueueClear: 'tela:queueClear',
  /** 从视频抽最后一帧（ffmpeg 本地抽取，落项目资产） */
  telaLastFrame: 'tela:lastFrame',
  telaTailFrames: 'tela:tailFrames',
  /** 硬切镜检测 / 看片写词 / 分镜无损拼接（Tela v0.4.12+ 的辅助接口） */
  telaDetectCuts: 'tela:detectCuts',
  telaWatchPrompt: 'tela:watchPrompt',
  telaConcat: 'tela:concat',
  telaSaveMask: 'tela:saveMask',
  telaLogsStart: 'tela:logsStart',
  telaLogsStop: 'tela:logsStop',
  telaLogsFull: 'tela:logsFull',
  telaLog: 'tela:log',
  telaUpdateStatus: 'tela:updateStatus',
  telaUpdateCheck: 'tela:updateCheck',
  telaUpdatePrepare: 'tela:updatePrepare',
  telaUpdateRestart: 'tela:updateRestart',
  telaUpdateRollback: 'tela:updateRollback',
  telaUpdateSkip: 'tela:updateSkip',
  /** Tela 引擎（tela.exe / dll）自更新：只走官方 GitHub Release */
  telaEngineCheck: 'tela:engineCheck',
  telaEngineUpdate: 'tela:engineUpdate',
  telaEngineEvent: 'tela:engineEvent',

  // 项目 / 资产
  projectList: 'project:list',
  projectCreate: 'project:create',
  projectUpdate: 'project:update',
  projectDelete: 'project:delete',
  projectSaveCanvas: 'project:saveCanvas',
  projectSaveTimeline: 'project:saveTimeline',
  projectLoadCanvas: 'project:loadCanvas',
  projectLoadTimeline: 'project:loadTimeline',
  projectAgentAttach: 'project:agentAttach',
  assetList: 'asset:list',
  assetImport: 'asset:import',
  assetDelete: 'asset:delete',
  assetDeleteMany: 'asset:deleteMany',
  assetPruneMissing: 'asset:pruneMissing',
  libraryList: 'library:list',
  libraryImportPaths: 'library:importPaths',
  libraryDelete: 'library:delete',
  jobList: 'job:list',

  // 提示词历史（每个项目一份，上限 9999 条）
  promptHistoryList: 'promptHistory:list',
  promptHistoryAdd: 'promptHistory:add',
  promptHistoryRemove: 'promptHistory:remove',
  promptHistoryClear: 'promptHistory:clear',

  // 系统
  shellOpen: 'shell:open',
  shellShowItem: 'shell:showItem',
  dialogOpenFile: 'dialog:openFile',
  dialogSaveFile: 'dialog:saveFile',
  dialogDirectory: 'dialog:directory',
  /** 缩略图：大图预览一律走它，避免原图解码卡渲染层 */
  thumbGet: 'thumb:get',
  appInfo: 'app:info',
  /** 画布本体更新：检查 GitHub 仓库 / 拉取并重启 */
  appUpdateCheck: 'app:updateCheck',
  appUpdateInstall: 'app:updateInstall',
  appUpdateDownload: 'app:updateDownload',
  appUpdateApply: 'app:updateApply',
  appUpdateProgress: 'app:updateProgress',
  windowControl: 'window:control',
  editorExport: 'editor:export',
  fileProbe: 'file:probe',
  fileReadText: 'file:readText',
  fileWriteText: 'file:writeText',
  storyboardDir: 'file:storyboardDir',
  directorExport: 'director:exportPreviz',
  directorSavePanorama: 'director:savePanorama',

  // TrumanMap 白模预演台（按分镜持久化场景 / GLB / 导出包）
  trumanLoadScene: 'truman:loadScene',
  trumanSaveScene: 'truman:saveScene',
  trumanSaveSceneSync: 'truman:saveSceneSync',
  trumanReadAsset: 'truman:readAsset',
  trumanExportBundle: 'truman:exportBundle'
} as const

export interface ChatEvent {
  streamId: string
  type: 'delta' | 'done' | 'error'
  text?: string
  error?: string
}

export interface ComfyEvent {
  jobId: string
  type: 'queued' | 'progress' | 'executing' | 'succeeded' | 'failed' | 'log'
  progress?: { value: number; max: number; node?: string }
  message?: string
  assetIds?: string[]
  error?: string
}

/** Tela 任务事件：进度 / 结果回写画布节点 */
export interface TelaEvent {
  jobId: string
  nodeId: string
  type: 'queued' | 'progress' | 'preview' | 'succeeded' | 'failed' | 'canceled' | 'log' | 'logline' | 'hud'
  progress?: number
  message?: string
  /** Tela 原始日志行（/api/logs/stream 的 line 字段） */
  line?: string
  /** 生成日志面板顶部固定显示的 ANSI 字符 HUD（字符画预览 + 字符进度条） */
  hudLines?: string[]
  /** Tela 预览帧（data:image/png;base64） */
  preview?: string
  previewSize?: { w: number; h: number }
  /** 落盘后的项目资产路径 */
  assetPaths?: string[]
  /** 后端本次生成耗时（秒） */
  elapsedSec?: number
  /** 后端实际解析出的总步数（progress_text 里 step N/M 的 M，蒸馏/加速底座会与面板填的不同） */
  stepsTotal?: number
  error?: string
}

/** 主进程 Tela 运维提示：不需要绑节点，只要一句能弹给用户的话 */
export interface TelaNotice {
  text: string
  level?: 'ok' | 'error'
}

export interface TelaGenerateArgs {
  projectId: string
  nodeId: string
  kind: 'video' | 'image' | 'swap' | 'upscale'
  prompt: string
  params: Record<string, unknown>
  refs?: string[]
  /** 多条参考音频（如 Storyboard 的全局音色 <Audio 1..N>） */
  audioFiles?: string[]
  audioFile?: string
  videoFile?: string
  /** 局部重绘：原图与遮罩（本地绝对路径，提交前由主进程上传到 Tela） */
  canvasPath?: string
  maskPath?: string
  title?: string
}

/** 抽尾帧结果：已落为项目资产 */
export interface TelaLastFrameResult {
  ok: boolean
  path: string
  assetId?: string
  width?: number
  height?: number
}
/** 抽取上一镜最后 N 帧为裁剪片段，作为 Tela --extend 抽帧续接的输入 clip */
export interface TelaTailFramesResult {
  ok: boolean
  path: string
  assetId?: string
  frames?: number
  error?: string
}

/** 保存局部重绘遮罩：dataURL 落成项目内的 PNG，返回绝对路径 */
export interface TelaSaveMaskResult {
  ok: boolean
  path: string
}

export interface TrumanSceneFile {
  /** 相对分镜预演目录的路径，模型只允许 assets/ 下的 GLB */
  path: string
  data: ArrayBuffer | Uint8Array
}

export interface TrumanExportFile {
  /** 导出包内相对路径，可包含子目录 */
  path: string
  data: ArrayBuffer | Uint8Array
}

export interface TrumanSaveSceneArgs {
  document: unknown
  files?: TrumanSceneFile[]
}

export interface TrumanExportBundleArgs {
  folder?: string
  files: TrumanExportFile[]
}

export interface TrumanExportResult {
  ok: boolean
  folder: string
  videoPath?: string
  assetId?: string
  fileCount: number
}
