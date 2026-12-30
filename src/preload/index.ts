import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { IPC, type ChatEvent, type ComfyEvent, type TelaEvent, type TelaGenerateArgs, type TelaLastFrameResult, type TelaTailFramesResult, type TelaNotice } from '@shared/ipc'
import type {
  Asset,
  AppConfig,
  ChatRequest,
  ComboOptions,
  ComfyStatus,
  BackendStatus,
  GenerationImageRequest,
  Job,
  LibraryItem,
  LlmCompleteArgs,
  LlmResult,
  Project,
  PromptHistoryEntry,
  Provider
} from '@shared/types'
import type { TelaQueueSnapshot, TelaRecipe, TelaTask, TelaUploadResponse } from '@shared/tela'

const api = {
  config: {
    get: (): Promise<AppConfig> => ipcRenderer.invoke(IPC.configGet),
    patch: (patch: Partial<AppConfig>): Promise<AppConfig> => ipcRenderer.invoke(IPC.configPatch, patch),
    setProvider: (p: Provider): Promise<Provider> => ipcRenderer.invoke(IPC.configSetProvider, p),
    removeProvider: (id: string): Promise<AppConfig> => ipcRenderer.invoke(IPC.configRemoveProvider, id)
  },
  provider: {
    test: (p: Provider): Promise<{ ok: boolean; count?: number; sample?: string[]; error?: string }> =>
      ipcRenderer.invoke(IPC.providerTest, p),
    models: (p: Provider): Promise<string[]> => ipcRenderer.invoke(IPC.providerModels, p)
  },
  chat: {
    start: (req: ChatRequest): Promise<boolean> => ipcRenderer.invoke(IPC.chatStart, req),
    abort: (streamId: string): Promise<boolean> => ipcRenderer.invoke(IPC.chatAbort, streamId),
    on: (cb: (e: ChatEvent) => void): (() => void) => {
      const handler = (_: unknown, e: ChatEvent): void => cb(e)
      ipcRenderer.on(IPC.chatEvent, handler)
      return () => ipcRenderer.removeListener(IPC.chatEvent, handler)
    }
  },
  image: {
    generate: (req: GenerationImageRequest): Promise<Asset[]> => ipcRenderer.invoke(IPC.imageGenerate, req)
  },
  /** 画布自带 LLM 通道 */
  llm: {
    complete: (args: LlmCompleteArgs): Promise<LlmResult> => ipcRenderer.invoke(IPC.llmComplete, args),
    models: (): Promise<string[]> => ipcRenderer.invoke(IPC.llmModels),
    test: (model?: string): Promise<{ ok: boolean; model?: string; reply?: string; latencyMs?: number; error?: string }> =>
      ipcRenderer.invoke(IPC.llmTest, model)
  },
  /** 画布 Agent 的内置技能库（随包分发，只读） */
  agent: {
    skills: (): Promise<{
      ok: boolean
      base: string
      skills: Array<{ id: string; title: string; desc: string; files: string[] }>
    }> => ipcRenderer.invoke(IPC.agentSkill, { list: true }),
    skill: (args: {
      id: string
      file?: string
      maxChars?: number
    }): Promise<{
      ok: boolean
      base: string
      skills: Array<{ id: string; title: string; desc: string; files: string[] }>
      text?: string
      file?: string
    }> => ipcRenderer.invoke(IPC.agentSkill, args)
  },
  comfy: {
    status: (): Promise<ComfyStatus> => ipcRenderer.invoke(IPC.comfyStatus),
    options: (force?: boolean): Promise<ComboOptions> => ipcRenderer.invoke(IPC.comfyOptions, force),
    files: (node: string, key: string, force?: boolean): Promise<string[]> =>
      ipcRenderer.invoke(IPC.comfyFiles, node, key, force),
    queue: (args: { kind: 'h3' | 'moss' | 'custom'; projectId: string; params: unknown }): Promise<Job> =>
      ipcRenderer.invoke(IPC.comfyQueue, args),
    cancel: (jobId: string): Promise<boolean> => ipcRenderer.invoke(IPC.comfyCancel, jobId),
    interrupt: (): Promise<boolean> => ipcRenderer.invoke(IPC.comfyInterrupt),
    upload: (filePath: string): Promise<string> => ipcRenderer.invoke(IPC.comfyUpload, filePath),
    on: (cb: (e: ComfyEvent) => void): (() => void) => {
      const handler = (_: unknown, e: ComfyEvent): void => cb(e)
      ipcRenderer.on(IPC.comfyEvent, handler)
      return () => ipcRenderer.removeListener(IPC.comfyEvent, handler)
    }
  },
  /** Tela 本地后端（生成模型 / 工作流接口） */
  tela: {
    status: (): Promise<BackendStatus> => ipcRenderer.invoke(IPC.telaStatus),
    recipes: (): Promise<TelaRecipe[]> => ipcRenderer.invoke(IPC.telaRecipes),
    saveRecipe: (body: { name: string; params: Record<string, unknown>; desc?: string; id?: string }): Promise<{
      ok: boolean
      recipe: TelaRecipe
      recipes: TelaRecipe[]
    }> => ipcRenderer.invoke(IPC.telaRecipeSave, body),
    queue: (): Promise<TelaQueueSnapshot> => ipcRenderer.invoke(IPC.telaQueue),
    generate: (args: TelaGenerateArgs): Promise<Job> => ipcRenderer.invoke(IPC.telaGenerate, args),
    cancel: (jobId: string): Promise<{ ok: boolean; reason?: string }> => ipcRenderer.invoke(IPC.telaCancel, jobId),
    upload: (filePath: string): Promise<TelaUploadResponse> => ipcRenderer.invoke(IPC.telaUpload, filePath),
    saveSettings: (body: import('@shared/tela').TelaSettingsBody): Promise<BackendStatus> =>
      ipcRenderer.invoke(IPC.telaSettings, body),
    launch: (): Promise<{ ok: boolean; message: string; root?: string; lifecycle?: { root: string | null; running: boolean } }> =>
      ipcRenderer.invoke(IPC.telaLaunch),
    lifecycle: (): Promise<{ root: string | null; running: boolean; baseUrl: string }> =>
      ipcRenderer.invoke(IPC.telaLifecycle),
    openWorkbench: (): Promise<boolean> => ipcRenderer.invoke(IPC.telaWorkbench),
    models: (force = false): Promise<import('@shared/tela').TelaScan> => ipcRenderer.invoke(IPC.telaModels, force),
    downloadModels: (ids: string[]): Promise<{ ok: boolean }> => ipcRenderer.invoke(IPC.telaDownloadModels, ids),
    downloadBundle: (body: {
      path?: string
      precision?: 'auto' | 'nvfp4' | 'int4' | 'int8'
      playstyles?: Array<'swap' | 'image' | 'video'>
    }): Promise<Record<string, unknown>> => ipcRenderer.invoke(IPC.telaDownloadBundle, body),
    task: (): Promise<import('@shared/tela').TelaTaskState> => ipcRenderer.invoke(IPC.telaTask),
    downloadProgress: (): Promise<import('@shared/tela').TelaDownloadProgress> =>
      ipcRenderer.invoke(IPC.telaDownloadProgress),
    fastDownload: (args: { ids: string[]; modelsDir?: string }): Promise<{ ok: boolean; total: number }> =>
      ipcRenderer.invoke(IPC.telaFastDownload, args),
    fastDownloadState: (): Promise<import('@shared/tela').TelaFastDownloadState> =>
      ipcRenderer.invoke(IPC.telaFastDownloadState),
    fastDownloadCancel: (): Promise<{ ok: boolean }> => ipcRenderer.invoke(IPC.telaFastDownloadCancel),
    /** 中止当前正在跑的任务（Tela 全局取消，不带 task_id） */
    taskCancel: (): Promise<{ ok: boolean; message?: string }> => ipcRenderer.invoke(IPC.telaTaskCancel),
    /** 队列控制：暂停 / 调序 / 清空 */
    queuePause: (paused: boolean): Promise<{ ok: boolean; paused: boolean; queue: TelaQueueSnapshot }> =>
      ipcRenderer.invoke(IPC.telaQueuePause, paused),
    queueReorder: (taskId: string, direction: 'up' | 'down' | 'top'): Promise<{ ok: boolean; queue?: TelaQueueSnapshot }> =>
      ipcRenderer.invoke(IPC.telaQueueReorder, taskId, direction),
    queueCancel: (taskId: string): Promise<{ ok: boolean; reason?: string }> =>
      ipcRenderer.invoke(IPC.telaQueueCancel, taskId),
    queueClear: (): Promise<{ ok: boolean; queue?: TelaQueueSnapshot }> => ipcRenderer.invoke(IPC.telaQueueClear),
    /** 抽视频最后一帧（落项目资产），用于「尾帧续拍」 */
    lastFrame: (args: { projectId: string; videoPath: string }): Promise<TelaLastFrameResult> =>
      ipcRenderer.invoke(IPC.telaLastFrame, args),
    /** 抽取上一镜最后 22/5 帧为裁剪片段，作为 Tela 原生 --extend 抽帧续接的输入 clip */
    tailFrames: (args: { projectId: string; videoPath: string; frames: 5 | 22 }): Promise<TelaTailFramesResult> =>
      ipcRenderer.invoke(IPC.telaTailFrames, args),
    /** 保存局部重绘遮罩（dataURL → 项目内 PNG），返回绝对路径 */
    saveMask: (args: { projectId: string; dataUrl: string }): Promise<{ ok: boolean; path: string }> =>
      ipcRenderer.invoke(IPC.telaSaveMask, args),
    detectCuts: (args: { videoPath: string; threshold?: number }) =>
      ipcRenderer.invoke(IPC.telaDetectCuts, args) as Promise<import('@shared/tela').TelaCutDetectResult>,
    watchPrompt: (args: {
      videoPath: string
      roleImage?: string
      swapEngine?: string
      extraImages?: string[]
      extraRoles?: string[]
      sceneNote?: string
      promptStyle?: string
      keepBg?: boolean
      blurMode?: string
      seconds?: number
      notes?: string
    }) => ipcRenderer.invoke(IPC.telaWatchPrompt, args) as Promise<import('@shared/tela').TelaWatchPromptResult>,
    concat: (args: { clips: string[]; outName?: string; reencode?: boolean; projectId?: string }) =>
      ipcRenderer.invoke(IPC.telaConcat, args) as Promise<import('@shared/tela').TelaConcatResult>,
    logsFull: (): Promise<{ lines: string[] }> => ipcRenderer.invoke(IPC.telaLogsFull),
    logsStart: (): Promise<boolean> => ipcRenderer.invoke(IPC.telaLogsStart),
    logsStop: (): Promise<boolean> => ipcRenderer.invoke(IPC.telaLogsStop),
    onLog: (cb: (line: string) => void): (() => void) => {
      const handler = (_: unknown, e: TelaEvent): void => {
        if (e.type === 'logline' && e.line) cb(e.line)
      }
      ipcRenderer.on(IPC.telaEvent, handler)
      return () => ipcRenderer.removeListener(IPC.telaEvent, handler)
    },
    onHud: (cb: (lines: string[]) => void): (() => void) => {
      const handler = (_: unknown, e: TelaEvent): void => {
        if (e.type === 'hud' && Array.isArray(e.hudLines)) cb(e.hudLines)
      }
      ipcRenderer.on(IPC.telaEvent, handler)
      return () => ipcRenderer.removeListener(IPC.telaEvent, handler)
    },
    /** 主进程的 Tela 运维提示（签名清单自愈结果等），由界面弹 toast */
    onNotice: (cb: (n: TelaNotice) => void): (() => void) => {
      const handler = (_: unknown, n: TelaNotice): void => cb(n)
      ipcRenderer.on(IPC.telaNotice, handler)
      return () => ipcRenderer.removeListener(IPC.telaNotice, handler)
    },
    updateStatus: (): Promise<import('@shared/tela').TelaUpdateStatus> => ipcRenderer.invoke(IPC.telaUpdateStatus),
    updateCheck: (force?: boolean): Promise<Record<string, unknown>> => ipcRenderer.invoke(IPC.telaUpdateCheck, force),
    updatePrepare: (mirror?: string): Promise<Record<string, unknown>> => ipcRenderer.invoke(IPC.telaUpdatePrepare, mirror),
    updateRestart: (): Promise<import('@shared/tela').TelaStudioApplyResult> => ipcRenderer.invoke(IPC.telaUpdateRestart),
    updateRollback: (backupName?: string): Promise<import('@shared/tela').TelaStudioApplyResult> =>
      ipcRenderer.invoke(IPC.telaUpdateRollback, backupName),
    updateSkip: (version: string): Promise<Record<string, unknown>> => ipcRenderer.invoke(IPC.telaUpdateSkip, version),
    /** 引擎（tela.exe + dll）自更新：查最新版 / 下载替换 */
    engineCheck: (): Promise<import('@shared/tela').EngineCheckResult> => ipcRenderer.invoke(IPC.telaEngineCheck),
    engineUpdate: (mirror?: string): Promise<import('@shared/tela').EngineUpdateResult & { status?: BackendStatus }> =>
      ipcRenderer.invoke(IPC.telaEngineUpdate, mirror),
    onEngine: (cb: (p: import('@shared/tela').EngineProgress) => void): (() => void) => {
      const handler = (_: unknown, p: import('@shared/tela').EngineProgress): void => cb(p)
      ipcRenderer.on(IPC.telaEngineEvent, handler)
      return () => ipcRenderer.removeListener(IPC.telaEngineEvent, handler)
    },
    on: (cb: (e: TelaEvent) => void): (() => void) => {
      const handler = (_: unknown, e: TelaEvent): void => cb(e)
      ipcRenderer.on(IPC.telaEvent, handler)
      return () => ipcRenderer.removeListener(IPC.telaEvent, handler)
    }
  },
  director: {
    /** 白模预演视频导出：renderer 用 MediaRecorder 录下 WebGL 画布为 WebM，主进程转码 MP4 并写入项目资产 */
    exportPreviz: (args: { projectId: string; fileName?: string; webmBase64: string }): Promise<{ ok: boolean; path?: string; assetId?: string; error?: string }> =>
      ipcRenderer.invoke(IPC.directorExport, args),
    /** 保存导入/转换后的 360 全景图到项目素材库 */
    savePanorama: (args: { projectId: string; fileName?: string; dataUrl: string }): Promise<{ ok: boolean; path?: string; assetId?: string; error?: string }> =>
      ipcRenderer.invoke(IPC.directorSavePanorama, args)
  },
  truman: {
    loadScene: (projectId: string, shotId: string): Promise<{ ok: boolean; document?: unknown; error?: string }> =>
      ipcRenderer.invoke(IPC.trumanLoadScene, projectId, shotId),
    saveScene: (
      projectId: string,
      shotId: string,
      args: import('@shared/ipc').TrumanSaveSceneArgs
    ): Promise<{ ok: boolean; fileCount?: number; error?: string }> =>
      ipcRenderer.invoke(IPC.trumanSaveScene, projectId, shotId, args),
    saveSceneSync: (
      projectId: string,
      shotId: string,
      args: import('@shared/ipc').TrumanSaveSceneArgs
    ): { ok: boolean; error?: string } =>
      ipcRenderer.sendSync(IPC.trumanSaveSceneSync, projectId, shotId, args),
    readAsset: (
      projectId: string,
      shotId: string,
      relativePath: string
    ): Promise<{ ok: boolean; data?: Uint8Array; error?: string }> =>
      ipcRenderer.invoke(IPC.trumanReadAsset, projectId, shotId, relativePath),
    exportBundle: (
      projectId: string,
      shotId: string,
      args: import('@shared/ipc').TrumanExportBundleArgs
    ): Promise<import('@shared/ipc').TrumanExportResult & { error?: string }> =>
      ipcRenderer.invoke(IPC.trumanExportBundle, projectId, shotId, args)
  },
  project: {
    list: (): Promise<Project[]> => ipcRenderer.invoke(IPC.projectList),
    create: (name: string): Promise<Project> => ipcRenderer.invoke(IPC.projectCreate, name),
    update: (id: string, patch: Partial<Project>): Promise<Project | null> =>
      ipcRenderer.invoke(IPC.projectUpdate, id, patch),
    remove: (id: string): Promise<boolean> => ipcRenderer.invoke(IPC.projectDelete, id),
    saveCanvas: (id: string, canvas: unknown): Promise<boolean> => ipcRenderer.invoke(IPC.projectSaveCanvas, id, canvas),
    loadCanvas: (id: string): Promise<unknown> => ipcRenderer.invoke(IPC.projectLoadCanvas, id),
    /** Agent 附件（剧本）按项目记：不传 data 读，传 null 清掉 */
    loadAgentAttach: (id: string): Promise<unknown> => ipcRenderer.invoke(IPC.projectAgentAttach, id),
    saveAgentAttach: (id: string, data: unknown | null): Promise<boolean> =>
      ipcRenderer.invoke(IPC.projectAgentAttach, id, data),
    loadTimeline: (id: string): Promise<unknown> => ipcRenderer.invoke(IPC.projectLoadTimeline, id),
    saveTimeline: (id: string, timeline: unknown): Promise<boolean> =>
      ipcRenderer.invoke(IPC.projectSaveTimeline, id, timeline)
  },
  asset: {
    list: (projectId: string): Promise<Asset[]> => ipcRenderer.invoke(IPC.assetList, projectId),
    import: (projectId: string, filePath: string): Promise<Asset> => ipcRenderer.invoke(IPC.assetImport, projectId, filePath),
    remove: (projectId: string, assetId: string): Promise<boolean> =>
      ipcRenderer.invoke(IPC.assetDelete, projectId, assetId),
    removeMany: (projectId: string, assetIds: string[]): Promise<{ removed: number; failed: Array<{ id: string; error: string }> }> =>
      ipcRenderer.invoke(IPC.assetDeleteMany, projectId, assetIds),
    pruneMissing: (projectId: string): Promise<{ removed: number; missing: string[] }> =>
      ipcRenderer.invoke(IPC.assetPruneMissing, projectId)
  },
  library: {
    list: (): Promise<LibraryItem[]> => ipcRenderer.invoke(IPC.libraryList),
    importPaths: (paths: string[], sourceProjectId?: string): Promise<{ items: LibraryItem[]; added: LibraryItem[]; skipped: number }> =>
      ipcRenderer.invoke(IPC.libraryImportPaths, paths, sourceProjectId),
    remove: (ids: string[]): Promise<{ removed: number; failed: Array<{ id: string; error: string }> }> =>
      ipcRenderer.invoke(IPC.libraryDelete, ids)
  },
  job: {
    list: (projectId?: string): Promise<Job[]> => ipcRenderer.invoke(IPC.jobList, projectId)
  },
  promptHistory: {
    /** kind: 'video' | 'image' —— 两套历史各自独立存盘 */
    list: (projectId: string, kind: string): Promise<PromptHistoryEntry[]> =>
      ipcRenderer.invoke(IPC.promptHistoryList, projectId, kind),
    add: (projectId: string, entry: { text: string; nodeId?: string; kind?: string }): Promise<PromptHistoryEntry[]> =>
      ipcRenderer.invoke(IPC.promptHistoryAdd, projectId, entry),
    remove: (projectId: string, kind: string, ids: string[]): Promise<PromptHistoryEntry[]> =>
      ipcRenderer.invoke(IPC.promptHistoryRemove, projectId, kind, ids),
    clear: (projectId: string, kind: string): Promise<PromptHistoryEntry[]> =>
      ipcRenderer.invoke(IPC.promptHistoryClear, projectId, kind)
  },
  system: {
    open: (target: string): Promise<boolean> => ipcRenderer.invoke(IPC.shellOpen, target),
    showItem: (target: string): Promise<boolean> => ipcRenderer.invoke(IPC.shellShowItem, target),
    openFile: (opts?: { filters?: { name: string; extensions: string[] }[]; multi?: boolean; defaultPath?: string }): Promise<string[]> =>
      ipcRenderer.invoke(IPC.dialogOpenFile, opts ?? {}),
    /** 短剧工厂分镜 JSON 默认目录（文档\\H3-Canvas\\storyboards，自动创建） */
    storyboardDir: (): Promise<string> => ipcRenderer.invoke(IPC.storyboardDir),
    writeText: (filePath: string, text: string): Promise<boolean> => ipcRenderer.invoke(IPC.fileWriteText, filePath, text),
    saveFile: (opts?: { defaultPath?: string; filters?: { name: string; extensions: string[] }[] }): Promise<string | null> =>
      ipcRenderer.invoke(IPC.dialogSaveFile, opts ?? {}),
    pickDirectory: (): Promise<string | null> => ipcRenderer.invoke(IPC.dialogDirectory),
    /**
     * 拖进画布的文件 → 真实磁盘路径。
     * Electron 32 之后 File.path 已移除，必须走 webUtils.getPathForFile，否则拖入拿不到路径。
     */
    pathForFile: (file: File): string => {
      try {
        return webUtils.getPathForFile(file) || ''
      } catch {
        return ''
      }
    },
    /** 取缩略图（大图只在这里解码一次，返回可直接给 img 的小图路径） */
    thumb: (filePath: string, size?: number): Promise<{ ok: boolean; path: string; video?: boolean }> =>
      ipcRenderer.invoke(IPC.thumbGet, { path: filePath, size }),
    info: (): Promise<{
      name: string
      version: string
      userData: string
      dataRoot: string
      defaultOutputDir: string
      defaultModelsDir: string
      outputDir: string
      isDev: boolean
      electron: string
      node: string
    }> => ipcRenderer.invoke(IPC.appInfo),
    window: (action: 'minimize' | 'maximize' | 'close'): Promise<void> => ipcRenderer.invoke(IPC.windowControl, action),
    probe: (filePath: string): Promise<{ kind: string; width?: number; height?: number; size: number }> =>
      ipcRenderer.invoke(IPC.fileProbe, filePath),
    readText: (filePath: string): Promise<string> => ipcRenderer.invoke(IPC.fileReadText, filePath),
    exportTimeline: (args: { ffmpeg: string; args: string[]; output: string }): Promise<{ ok: boolean; log: string }> =>
      ipcRenderer.invoke(IPC.editorExport, args),
    /** 画布本体是否落后于 GitHub 仓库 */
    updateCheck: (): Promise<{
      mode: 'source' | 'installed'
      root: string
      version: string
      localCommit: string
      remoteCommit: string
      /** 最新 Release 的版本号（去掉 v 前缀），分发版靠它比对 */
      remoteVersion: string
      /** 最新 Release 页面，分发版「下载新版」直接打开 */
      releaseUrl: string
      remoteMessage: string
      remoteDate: string
      remoteUrl: string
      /** 这次是从哪条通道读到的（提交 feed / 接口缓存） */
      remoteChannel: string
      updateAvailable: boolean
      canAutoUpdate: boolean
      reason: string
    }> => ipcRenderer.invoke(IPC.appUpdateCheck),
    /** 分发版：画布内下载新版并自动覆盖重启；源码版：拉取仓库最新代码 → 重建 → 自动重启 */
    updateInstall: (): Promise<{ ok: boolean; message: string }> => ipcRenderer.invoke(IPC.appUpdateInstall),
    /** 分发版：只在后台下载并校验更新包，完成后由用户确认重启 */
    updateDownload: (): Promise<{ ok: boolean; message: string; readyToRestart?: boolean }> =>
      ipcRenderer.invoke(IPC.appUpdateDownload),
    /** 应用已下载的更新包并重启 */
    updateApplyDownloaded: (): Promise<{ ok: boolean; message: string }> => ipcRenderer.invoke(IPC.appUpdateApply),
    /** 画布本体自更新进度（分发版下载/校验/准备安装） */
    onUpdateProgress: (
      cb: (p: { phase: 'download' | 'verify' | 'install' | 'error'; pct: number; text: string }) => void
    ): (() => void) => {
      const handler = (_e: unknown, p: { phase: 'download' | 'verify' | 'install' | 'error'; pct: number; text: string }): void => cb(p)
      ipcRenderer.on(IPC.appUpdateProgress, handler)
      return () => ipcRenderer.removeListener(IPC.appUpdateProgress, handler)
    }
  },
  /** 本地资产文件 → 可被 <img>/<video> 读取的 URL */
  assetUrl: (filePath: string): string => `twyasset://local/${encodeURIComponent(filePath).replace(/%5C/g, '/')}`
}

export type TwyApi = typeof api

contextBridge.exposeInMainWorld('api', api)
