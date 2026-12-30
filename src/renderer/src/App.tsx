import React, { useEffect, useState } from 'react'
import { Icon, Logo } from './components/Icon'
import { Toaster } from './components/ui'
import { useApp } from './lib/store'
import Home from './pages/Home'
import Workspace from './pages/Workspace'
import MultiShotWorkbench from './pages/MultiShotWorkbench'
import { primeModelScan } from './pages/SettingsTelaExtras'
import Settings from './pages/Settings'
import { UpdateCapsule } from './components/UpdateCapsule'

export type View = 'home' | 'canvas' | 'workbench' | 'settings'

function TitleBar({ onHome }: { onHome: () => void }): JSX.Element {
  const tela = useApp((s) => s.tela)
  const config = useApp((s) => s.config)

  return (
    <div className="drag-region relative flex h-12 shrink-0 items-center justify-between bg-[#121212] px-3">
      <button className="no-drag flex items-center gap-2" onClick={onHome} title="返回首页">
        <Logo size={20} />
        <span className="text-[14px] font-semibold tracking-wide text-white">H3-Canvas</span>
      </button>

      <div className="no-drag flex items-center gap-1.5">
        <div className="flex h-7 items-center gap-1.5 rounded-lg bg-white/5 px-2.5" title={tela?.baseUrl}>
          <span className={`h-1.5 w-1.5 rounded-full ${tela?.online ? 'bg-[#4df2c8]' : 'bg-rose-500'}`} />
          <span className="text-[11.5px] text-white/55">
            Tela {tela?.online ? tela.version ?? '在线' : '离线'}
          </span>
        </div>
        {tela?.modelsDir && (
          <div className="flex h-7 max-w-[280px] items-center gap-1.5 rounded-lg bg-white/5 px-2.5" title={tela.modelsDir}>
            <Icon name="folder" size={11} className="shrink-0 text-white/40" />
            <span className="truncate text-[11px] text-white/45">{tela.modelsDir}</span>
          </div>
        )}
        {config?.tela.launchOnStart && (
          <div className="flex h-7 items-center rounded-lg bg-white/5 px-2.5 text-[11px] text-white/40">自启</div>
        )}
        <div className="mx-1 h-4 w-px bg-white/10" />
        <button
          className="flex h-7 w-8 items-center justify-center rounded-lg text-white/45 hover:bg-white/8 hover:text-white"
          onClick={() => void window.api.system.window('minimize')}
        >
          <Icon name="minimize" size={13} />
        </button>
        <button
          className="flex h-7 w-8 items-center justify-center rounded-lg text-white/45 hover:bg-white/8 hover:text-white"
          onClick={() => void window.api.system.window('maximize')}
        >
          <Icon name="maximize" size={12} />
        </button>
        <button
          className="flex h-7 w-8 items-center justify-center rounded-lg text-white/45 hover:bg-rose-500 hover:text-white"
          onClick={() => void window.api.system.window('close')}
        >
          <Icon name="x" size={13} />
        </button>
      </div>
    </div>
  )
}

export default function App(): JSX.Element {
  const [view, setView] = useState<View>('home')
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const init = useApp((s) => s.init)
  const patchJob = useApp((s) => s.patchJob)
  const refreshAssets = useApp((s) => s.refreshAssets)
  const currentProjectId = useApp((s) => s.currentProjectId)
  const hardwareAutoApplied = useApp((s) => !!s.config?.hardwareProfile?.autoApplied)
  const telaOnline = useApp((s) => !!s.tela?.online)

  const openWorkbench = async (): Promise<void> => {
    // 必须已有明确项目才进入工作台；首页入口会先弹项目选择，选定后再调用这里
    if (!useApp.getState().currentProjectId) return
    setView('workbench')
  }

  useEffect(() => {
    init()
      .then(() => {
        setReady(true)
        // 模型清单只在启动时探测这一次，之后进设置页不再自动重扫
        primeModelScan()
      })
      .catch((e) => {
        setError(e instanceof Error ? e.message : String(e))
        setReady(true)
      })
  }, [init])

  useEffect(() => {
    // 只在启动时探测后端状态：init 已经问过一次，这里仅在后端还没起来时补几次，之后不再主动探测
    // （/api/status 会扫一遍模型目录，几秒一次没必要）
    const setTelaStatus = useApp.getState().setTelaStatus
    let stop = false
    let timer: ReturnType<typeof setTimeout> | null = null
    let tries = 0
    const tick = async (): Promise<void> => {
      const s = await window.api.tela.status().catch(() => null)
      if (stop || !s) return
      setTelaStatus(s)
      tries += 1
      if (!s.online && tries < 6) timer = setTimeout(() => void tick(), 4000)
    }
    if (!useApp.getState().tela?.online) void tick()
    return () => {
      stop = true
      if (timer) clearTimeout(timer)
    }
  }, [])

  // 首次启动（配置里还没有 hardwareProfile）自动按本机硬件写入推荐配置；之后不再自动改动，设置页可一键重新应用
  useEffect(() => {
    if (!ready || hardwareAutoApplied || !telaOnline) return
    void useApp.getState().applyHardwareRecommendation({ source: 'startup' })
  }, [ready, hardwareAutoApplied, telaOnline])

  useEffect(() => {
    const off = window.api.tela.on((e) => {
      if (e.type === 'progress' || e.type === 'queued') {
        patchJob(e.jobId, { status: 'running', progress: { value: e.progress ?? 0.1, max: 1 } })
      } else if (e.type === 'succeeded') {
        patchJob(e.jobId, { status: 'succeeded', progress: { value: 1, max: 1 } })
        void refreshAssets()
      } else if (e.type === 'failed' || e.type === 'canceled') {
        patchJob(e.jobId, { status: e.type === 'failed' ? 'failed' : 'canceled', error: e.error })
      }
    })
    return off
  }, [patchJob, refreshAssets])

  return (
    <div className="flex h-full flex-col bg-[#141414] text-white">
      <TitleBar onHome={() => setView('home')} />
      <UpdateCapsule />
      <div className="min-h-0 flex-1">
        {!ready ? (
          <div className="flex h-full items-center justify-center text-[13px] text-dim">正在启动 H3-Canvas…</div>
        ) : error ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-rose-300">
            <Icon name="alert" size={20} />
            <div className="text-[13px]">启动失败：{error}</div>
          </div>
        ) : view === 'home' ? (
          <div key="home" className="view-anim h-full">
            <Home onOpenCanvas={() => setView('canvas')} onOpenWorkbench={() => void openWorkbench()} onOpenSettings={() => setView('settings')} />
          </div>
        ) : view === 'canvas' ? (
          <div key="canvas" className="view-anim h-full">
            <Workspace onExit={() => setView('home')} onSettings={() => setView('settings')} onOpenWorkbench={() => void openWorkbench()} />
          </div>
        ) : view === 'workbench' ? (
          <div key="workbench" className="view-anim h-full">
            <MultiShotWorkbench projectId={currentProjectId || ''} onBack={() => setView('canvas')} />
          </div>
        ) : (
          <div key="settings" className="view-anim h-full">
            <Settings onBack={() => setView('home')} />
          </div>
        )}
      </div>
      <Toaster />
    </div>
  )
}
