import { useEffect, useRef, useState } from 'react'

interface AppUpdateInfo {
  mode: 'source' | 'installed'
  version: string
  remoteVersion: string
  remoteMessage: string
  releaseUrl: string
  updateAvailable: boolean
  canAutoUpdate: boolean
  reason: string
}

type CapsuleState =
  | { phase: 'available'; info: AppUpdateInfo }
  | { phase: 'working'; info: AppUpdateInfo; pct: number; text: string }
  | { phase: 'ready'; info: AppUpdateInfo; text: string }
  | { phase: 'error'; info: AppUpdateInfo; message: string }

const DISMISS_KEY = 'h3:update-capsule-dismissed'

function updateKey(info: AppUpdateInfo): string {
  return info.mode === 'installed' ? info.remoteVersion || info.version : info.remoteMessage || info.remoteVersion
}

/** 全局更新胶囊：任何页面都在标题栏下方居中提示；下载完成后等待用户确认重启。 */
export function UpdateCapsule(): JSX.Element | null {
  const [state, setState] = useState<CapsuleState | null>(null)
  const dismissedRef = useRef<string>(sessionStorage.getItem(DISMISS_KEY) ?? '')

  useEffect(() => {
    let alive = true

    const check = (): void => {
      void window.api.system
        .updateCheck()
        .then((info) => {
          if (!alive || !info.updateAvailable) return
          const key = updateKey(info)
          if (dismissedRef.current === key) return
          setState((current) => (current ? current : { phase: 'available', info }))
        })
        .catch(() => undefined)
    }

    const timer = window.setTimeout(check, 3500)
    const pollTimer = window.setInterval(check, 60 * 60 * 1000)

    const offProgress = window.api.system.onUpdateProgress?.((p) => {
      if (!alive) return
      setState((current) => {
        if (!current || current.phase === 'ready') return current
        if (current.phase === 'available' || current.phase === 'error') {
          return { phase: 'working', info: current.info, pct: p.pct, text: p.text }
        }
        return { ...current, pct: p.pct, text: p.text }
      })
    })

    return () => {
      alive = false
      window.clearTimeout(timer)
      window.clearInterval(pollTimer)
      offProgress?.()
    }
  }, [])

  // 普通更新提示 4 秒后自动消失；下载中、失败和等待重启不能自动消失。
  useEffect(() => {
    if (state?.phase !== 'available') return
    const timer = window.setTimeout(() => {
      dismissedRef.current = updateKey(state.info)
      sessionStorage.setItem(DISMISS_KEY, dismissedRef.current)
      setState(null)
    }, 4000)
    return () => window.clearTimeout(timer)
  }, [state])

  const dismiss = (): void => {
    if (state) {
      dismissedRef.current = updateKey(state.info)
      sessionStorage.setItem(DISMISS_KEY, dismissedRef.current)
    }
    setState(null)
  }

  const startUpdate = async (): Promise<void> => {
    if (!state || state.phase === 'working' || state.phase === 'ready') return
    const { info } = state
    setState({ phase: 'working', info, pct: 0, text: '正在准备后台更新…' })
    try {
      if (info.mode === 'installed') {
        const res = await window.api.system.updateDownload()
        if (!res.ok) throw new Error(res.message)
        setState({ phase: 'ready', info, text: res.message || '更新包已下载完成，重启画布后生效。' })
      } else {
        // 源码模式仍沿用“拉取 → 构建 → 自动重启”；主进程会在构建脚本启动后退出。
        const res = await window.api.system.updateInstall()
        if (!res.ok) throw new Error(res.message)
        setState({ phase: 'working', info, pct: 100, text: res.message })
      }
    } catch (e) {
      setState({
        phase: 'error',
        info,
        message: e instanceof Error ? e.message : String(e)
      })
    }
  }

  const restartToInstall = async (): Promise<void> => {
    if (!state || state.phase !== 'ready') return
    setState({ phase: 'working', info: state.info, pct: 100, text: '正在退出并安装更新…' })
    try {
      const res = await window.api.system.updateApplyDownloaded()
      if (!res.ok) throw new Error(res.message)
    } catch (e) {
      setState({ phase: 'error', info: state.info, message: e instanceof Error ? e.message : String(e) })
    }
  }

  if (!state) return null

  const versionText =
    state.info.mode === 'installed'
      ? state.info.remoteVersion
        ? `v${state.info.remoteVersion}`
        : '新版本'
      : '新提交'

  return (
    <div className="pointer-events-none fixed inset-x-0 top-14 z-[130] flex justify-center px-4">
      <div className="pointer-events-auto flex max-w-[min(720px,94vw)] items-center gap-3 rounded-full border border-[#7c5cff]/30 bg-[#15131f]/95 py-2 pl-4 pr-2 shadow-[0_18px_60px_rgba(0,0,0,.55)] backdrop-blur-xl">
        <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-[#8b7cff]" />

        {state.phase === 'available' ? (
          <>
            <div className="min-w-0 text-[12px] text-white/82">
              发现画布新版本 <span className="font-semibold text-white">{versionText}</span>，建议尽快更新
            </div>
            <button
              className="shrink-0 rounded-full bg-gradient-to-r from-[#7c5cff] to-[#5b8cff] px-3 py-1 text-[11.5px] font-medium text-white hover:brightness-110"
              onClick={() => void startUpdate()}
            >
              一键更新
            </button>
          </>
        ) : null}

        {state.phase === 'working' ? (
          <>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[11.5px] text-white/82">{state.text || '正在后台更新…'}</div>
              <div className="mt-1 h-1 w-44 overflow-hidden rounded-full bg-white/10">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-[#7c5cff] to-[#4df2c8] transition-[width] duration-200"
                  style={{ width: `${Math.max(4, Math.min(100, state.pct))}%` }}
                />
              </div>
            </div>
            <span className="shrink-0 text-[10.5px] tabular-nums text-white/45">{Math.round(state.pct)}%</span>
          </>
        ) : null}

        {state.phase === 'ready' ? (
          <>
            <div className="min-w-0 truncate text-[11.5px] text-white/82">{state.text}</div>
            <button
              className="shrink-0 rounded-full bg-[#4df2c8] px-3 py-1 text-[11.5px] font-semibold text-[#08201b] hover:brightness-105"
              onClick={() => void restartToInstall()}
            >
              重启画布
            </button>
          </>
        ) : null}

        {state.phase === 'error' ? (
          <>
            <div className="min-w-0 truncate text-[11.5px] text-rose-200" title={state.message}>
              更新失败：{state.message}
            </div>
            <button
              className="shrink-0 rounded-full bg-white/10 px-3 py-1 text-[11.5px] text-white/85 hover:bg-white/16"
              onClick={() => void startUpdate()}
            >
              重试
            </button>
          </>
        ) : null}

        <button
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-white/40 hover:bg-white/10 hover:text-white/85"
          onClick={dismiss}
          title="关闭提示"
        >
          ×
        </button>
      </div>
    </div>
  )
}
