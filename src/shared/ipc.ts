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

  // 画布自带 LLM（提示词优化 / Agent / 导演台）
  llmComplete: 'llm:complete',
  llmModels: 'llm:models',
  llmTest: 'llm:test',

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
  telaSettings: 'tela:settings',
  telaLaunch: 'tela:launch',
  telaLifecycle: 'tela:lifecycle',
  telaWorkbench: 'tela:workbench',
  telaModels: 'tela:models',
  telaDownloadModels: 'tela:downloadModels',
  telaDownloadBundle: 'tela:downloadBundle',
  telaTask: 'tela:task',
  /** 队列控制：暂停 / 排序 / 清空 */
  telaQueuePause: 'tela:queuePause',
  telaQueueReorder: 'tela:queueReorder',
  telaQueueClear: 'tela:queueClear',
  /** 从视频抽最后一帧（ffmpeg 本地抽取，落项目资产） */
  telaLastFrame: 'tela:lastFrame',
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
  assetList: 'asset:list',
  assetImport: 'asset:import',
  assetDelete: 'asset:delete',
  jobList: 'job:list',

  // 3D 导演台（独立窗口）：宿主通道，命名与 tela:* / project:* 同一契约
  directorOpen: 'director:open',
  directorQueryState: 'director:queryState',
  directorCloseByMain: 'director:closeByMain',
  directorState: 'director:state',
  directorImageExported: 'director:imageExported',
  directorVideoExported: 'director:videoExported',

  // 导演台 ↔ 渲染层内部通道（导演台窗口的 preload 用，带 directorHost: 前缀与内部区分）
  directorHostProjectInfo: 'directorHost:projectInfo',
  directorHostProjectLoad: 'directorHost:projectLoad',
  directorHostProjectSave: 'directorHost:projectSave',
  directorHostProjectChanged: 'directorHost:projectChanged',
  directorHostLibrary: 'directorHost:library',
  directorHostScenes: 'directorHost:scenes',
  directorHostUiLoad: 'directorHost:uiLoad',
  directorHostUiSave: 'directorHost:uiSave',
  directorHostSaveFile: 'directorHost:saveFile',
  directorHostExportImage: 'directorHost:exportImage',
  directorHostExportVideo: 'directorHost:exportVideo',
  directorHostWindow: 'directorHost:window',
  /** 导演台 AI 请求：走主进程转发，避开 file:// 的 CORS，并支持自定义协议转换 */
  directorHostAi: 'directorHost:ai',
  /** 导演台 AI 接口配置（网址 / 模型 / 密钥 / 协议）持久化 */
  directorHostAiConfig: 'directorHost:aiConfig',
  /** 拉取该接口可用的模型列表（GET /models） */
  directorHostAiModels: 'directorHost:aiModels',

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
  windowControl: 'window:control',
  editorExport: 'editor:export',
  fileProbe: 'file:probe',
  fileReadText: 'file:readText'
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
  type: 'queued' | 'progress' | 'preview' | 'succeeded' | 'failed' | 'canceled' | 'log' | 'logline'
  progress?: number
  message?: string
  /** Tela 原始日志行（/api/logs/stream 的 line 字段） */
  line?: string
  /** Tela 预览帧（data:image/png;base64） */
  preview?: string
  previewSize?: { w: number; h: number }
  /** 落盘后的项目资产路径 */
  assetPaths?: string[]
  /** 后端本次生成耗时（秒） */
  elapsedSec?: number
  error?: string
}

export interface TelaGenerateArgs {
  projectId: string
  nodeId: string
  kind: 'video' | 'image' | 'swap' | 'upscale'
  prompt: string
  params: Record<string, unknown>
  refs?: string[]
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

/** 保存局部重绘遮罩：dataURL 落成项目内的 PNG，返回绝对路径 */
export interface TelaSaveMaskResult {
  ok: boolean
  path: string
}

/** 打开 3D 导演台窗口：nodeId 缺失时按「项目级导演台」打开 */
export interface DirectorOpenArgs {
  projectId: string
  nodeId?: string
  nodeNo?: number
  nodeTitle?: string
  parentNo?: number
  /** 强制重新同步上级数据 */
  refresh?: boolean
  /** 一次性导入的场景代码（上游文本节点产出的导演台 JSON） */
  importCode?: string
}

/** 导演台导出的图片（已落项目 assets 目录） */
export interface DirectorImageEvent {
  nodeId: string | null
  projectId: string
  assetId: string
  filePath: string
  name: string
  width: number
  height: number
}/** 导演台导出的视频（已落项目 assets 目录） */
export interface DirectorVideoEvent {
  nodeId: string | null
  projectId: string
  assetId: string
  filePath: string
  name: string
  width: number
  height: number
  seconds: number
}
