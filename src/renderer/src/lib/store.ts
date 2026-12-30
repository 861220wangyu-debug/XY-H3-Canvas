import { create } from 'zustand'
import type { Asset, AppConfig, BackendStatus, ComfyStatus, Job, Project } from '@shared/types'

export interface Toast {
  id: string
  kind: 'info' | 'ok' | 'warn' | 'error'
  text: string
}

interface AppState {
  config: AppConfig | null
  projects: Project[]
  currentProjectId: string | null
  assets: Asset[]
  /** 原始文件已被删除的资产/引用路径（保留节点、连线和分镜结构，只做提示） */
  missingAssets: string[]
  jobs: Job[]
  comfy: ComfyStatus | null
  tela: BackendStatus | null
  toasts: Toast[]
  busy: Record<string, boolean>

  init: () => Promise<void>
  refreshConfig: () => Promise<void>
  patchConfig: (patch: Partial<AppConfig>) => Promise<void>
  setComfyStatus: (s: ComfyStatus) => void
  setTelaStatus: (s: BackendStatus) => void
  refreshProjects: () => Promise<void>
  createProject: (name: string) => Promise<Project>
  selectProject: (id: string) => Promise<void>
  refreshAssets: () => Promise<void>
  refreshJobs: () => Promise<void>
  upsertJob: (job: Job) => void
  patchJob: (id: string, patch: Partial<Job>) => void
  toast: (text: string, kind?: Toast['kind']) => void
  dismissToast: (id: string) => void
  setBusy: (key: string, value: boolean) => void
}

const LAST_PROJECT_KEY = 'twy.lastProject'

export const useApp = create<AppState>((set, get) => ({
  config: null,
  projects: [],
  currentProjectId: null,
  assets: [],
  missingAssets: [],
  jobs: [],
  comfy: null,
  tela: null,
  toasts: [],
  busy: {},

  init: async () => {
    const config = await window.api.config.get()
    set({ config })
    await get().refreshProjects()
    const projects = get().projects
    const remembered = localStorage.getItem(LAST_PROJECT_KEY)
    const target = projects.find((p) => p.id === remembered) ?? projects[0]
    if (target) {
      await get().selectProject(target.id)
    } else {
      const created = await get().createProject('我的第一个项目')
      await get().selectProject(created.id)
    }
    const status = await window.api.comfy.status()
    set({ comfy: status })
    try {
      set({ tela: await window.api.tela.status() })
    } catch {
      set({ tela: { backend: 'tela', online: false, baseUrl: config.tela?.baseUrl ?? '', error: '状态获取失败' } })
    }
  },

  refreshConfig: async () => {
    const config = await window.api.config.get()
    set({ config })
  },

  patchConfig: async (patch) => {
    const config = await window.api.config.patch(patch)
    set({ config })
  },

  setComfyStatus: (s) => set({ comfy: s }),

  setTelaStatus: (s) => set({ tela: s }),

  refreshProjects: async () => {
    const projects = await window.api.project.list()
    set({ projects })
  },

  createProject: async (name) => {
    const p = await window.api.project.create(name)
    set((s) => ({ projects: [p, ...s.projects] }))
    return p
  },

  selectProject: async (id) => {
    localStorage.setItem(LAST_PROJECT_KEY, id)
    set({ currentProjectId: id, assets: [], missingAssets: [], jobs: [] })
    await Promise.all([get().refreshAssets(), get().refreshJobs()])
  },

  refreshAssets: async () => {
    const id = get().currentProjectId
    if (!id) return
    try {
      const pruned = await window.api.asset.pruneMissing(id)
      // 清理期间可能已切换项目，避免把旧项目的缺失清单写到新项目上
      if (get().currentProjectId !== id) return
      const assets = await window.api.asset.list(id)
      if (get().currentProjectId !== id) return
      set({ assets, missingAssets: pruned.missing || [] })
    } catch {
      const assets = await window.api.asset.list(id)
      if (get().currentProjectId !== id) return
      set({ assets })
    }
  },

  refreshJobs: async () => {
    const id = get().currentProjectId
    if (!id) return
    const jobs = await window.api.job.list(id)
    set({ jobs })
  },

  upsertJob: (job) =>
    set((s) => {
      const idx = s.jobs.findIndex((j) => j.id === job.id)
      const jobs = [...s.jobs]
      if (idx >= 0) jobs[idx] = job
      else jobs.unshift(job)
      return { jobs }
    }),

  patchJob: (id, patch) =>
    set((s) => ({ jobs: s.jobs.map((j) => (j.id === id ? { ...j, ...patch } : j)) })),

  toast: (text, kind = 'info') => {
    const id = Math.random().toString(36).slice(2)
    set((s) => ({ toasts: [...s.toasts, { id, kind, text }] }))
    setTimeout(() => get().dismissToast(id), 4200)
  },

  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  setBusy: (key, value) => set((s) => ({ busy: { ...s.busy, [key]: value } }))
}))

export const assetUrl = (filePath: string): string =>
  `twyasset://local/${encodeURIComponent(filePath).replace(/%5C/g, '/')}`
