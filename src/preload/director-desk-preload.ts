import { contextBridge, ipcRenderer } from 'electron'
import { IPC } from '@shared/ipc'

/**
 * 3D 导演台独立窗口的 preload
 *
 * 接口契约与 TWY 画布主进程对齐：导演台窗口里暴露 `window.api.director`，
 * 与主窗口的 `window.api.*` 同一套命名与通道前缀（不再有宿主私有桥）。
 * 导演台 bundle 只认 `window.api.director`，不认 Electron。
 */
const invoke = (channel: string, payload?: unknown): Promise<unknown> =>
  ipcRenderer.invoke(channel, payload)

export type DeskApi = {
  isElectron: boolean
  project: {
    info: () => Promise<unknown>
    load: () => Promise<unknown>
    save: (payload: unknown) => Promise<unknown>
  }
  library: {
    all: (name: string) => Promise<unknown>
    get: (name: string, key: string) => Promise<unknown>
    put: (name: string, value: unknown) => Promise<unknown>
    del: (name: string, key: string) => Promise<unknown>
    clear: (name: string) => Promise<unknown>
  }
  scenes: {
    indexRead: () => Promise<unknown>
    indexWrite: (index: unknown, projectPath: string) => Promise<unknown>
    list: () => Promise<unknown>
    read: (id: string) => Promise<unknown>
    write: (id: string, project: unknown, projectPath: string) => Promise<unknown>
    del: (id: string, projectPath: string) => Promise<unknown>
  }
  ui: { load: () => Promise<unknown>; save: (prefs: unknown) => Promise<unknown> }
  /** AI 接口：请求走主进程转发，配置（网址/模型/密钥/协议）单独持久化 */
  aiRequest: (payload: {
    url: string
    body: string
    headers?: Record<string, string>
  }) => Promise<{ status: number; statusText: string; text: string }>
  aiConfig: {
    load: () => Promise<{ url: string; model: string; key: string; protocol: string }>
    save: (value: {
      url: string
      model: string
      key: string
      protocol: string
    }) => Promise<unknown>
  }
  /** 拉取该接口可用的模型 id 列表 */
  aiModels: (payload: { url: string; key: string }) => Promise<{ models: string[] }>
  saveFile: (name: string, bytes: Uint8Array) => Promise<unknown>
  exportImageToCanvas: (payload: {
    name: string
    width: number
    height: number
    bytes: Uint8Array
  }) => Promise<unknown>
  exportVideoToCanvas: (payload: {
    name: string
    ext: string
    width: number
    height: number
    seconds: number
    bytes: Uint8Array
  }) => Promise<unknown>
  onProjectChanged: (callback: () => void) => () => void
}

const director: DeskApi = {
  isElectron: true,
  // 项目：读写「当前项目 / 导演台 / 项目.json」
  project: {
    info: () => invoke(IPC.directorHostProjectInfo),
    load: () => invoke(IPC.directorHostProjectLoad),
    save: (payload: unknown) => invoke(IPC.directorHostProjectSave, payload)
  },
  // 资产库（导入的模型 / 角色 / 预设）：导演台/资产库/<分区>/<id>.json
  library: {
    all: (name: string) => invoke(IPC.directorHostLibrary, { op: 'all', name }),
    get: (name: string, key: string) => invoke(IPC.directorHostLibrary, { op: 'get', name, key }),
    put: (name: string, value: unknown) => invoke(IPC.directorHostLibrary, { op: 'put', name, value }),
    del: (name: string, key: string) => invoke(IPC.directorHostLibrary, { op: 'del', name, key }),
    clear: (name: string) => invoke(IPC.directorHostLibrary, { op: 'clear', name })
  },
  // 子场景：一场景一文件 + 一份索引
  scenes: {
    indexRead: () => invoke(IPC.directorHostScenes, { op: 'index-read' }),
    indexWrite: (index: unknown, projectPath: string) =>
      invoke(IPC.directorHostScenes, { op: 'index-write', index, projectPath }),
    list: () => invoke(IPC.directorHostScenes, { op: 'list' }),
    read: (id: string) => invoke(IPC.directorHostScenes, { op: 'read', id }),
    write: (id: string, project: unknown, projectPath: string) =>
      invoke(IPC.directorHostScenes, { op: 'write', id, project, projectPath }),
    del: (id: string, projectPath: string) =>
      invoke(IPC.directorHostScenes, { op: 'del', id, projectPath })
  },
  // 通用设置（面板高度、当前标签、水印开关）：全局共用
  ui: {
    load: () => invoke(IPC.directorHostUiLoad),
    save: (prefs: unknown) => invoke(IPC.directorHostUiSave, { prefs })
  },
  aiRequest: (payload) => invoke(IPC.directorHostAi, payload) as Promise<{ status: number; statusText: string; text: string }>,
  aiConfig: {
    load: () => invoke(IPC.directorHostAiConfig, { op: 'load' }) as Promise<{ url: string; model: string; key: string; protocol: string }>,
    save: (value) => invoke(IPC.directorHostAiConfig, { op: 'save', value })
  },
  aiModels: (payload) => invoke(IPC.directorHostAiModels, payload) as Promise<{ models: string[] }>,
  // 导出：走主进程的「另存为」
  saveFile: (name: string, bytes: Uint8Array) => invoke(IPC.directorHostSaveFile, { name, bytes }),
  // 导出图片 / 视频到画布：落项目 assets 目录，再由画布建节点
  exportImageToCanvas: (payload) => invoke(IPC.directorHostExportImage, payload),
  exportVideoToCanvas: (payload) => invoke(IPC.directorHostExportVideo, payload),
  // 主窗口打开另一个项目的导演台时，主进程通知导演台重新载入
  onProjectChanged: (callback: () => void) => {
    const listener = (): void => callback?.()
    ipcRenderer.on(IPC.directorHostProjectChanged, listener)
    return () => ipcRenderer.removeListener(IPC.directorHostProjectChanged, listener)
  }
}

contextBridge.exposeInMainWorld('api', { director })
