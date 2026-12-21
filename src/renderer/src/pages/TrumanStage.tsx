import { useEffect, useRef, useState } from 'react'
import { Icon } from '../components/Icon'

interface TrumanContext {
  projectId?: string
  shotId?: string
  shotTitle: string
  prompt: string
  duration: number
  aspect: string
  fps?: number
  sceneHint?: string
  referenceImage?: string
}

function selectSceneReference(assets: unknown, prompt: string): { hint: string; filePath?: string } {
  if (!Array.isArray(assets)) return { hint: '' }
  const text = String(prompt || '')
  const location = text.match(/(?:场景|空间)[^。\n]{0,30}?([\u4e00-\u9fa5]{2,12}(?:客厅|卧室|厨房|餐厅|办公室|街道|庭院|房间))/)?.[1] ?? ''
  let best: { score: number; prompt: string; filePath?: string } | null = null
  for (const item of assets as Array<Record<string, unknown>>) {
    if (!item || item.kind !== 'image' || typeof item.prompt !== 'string') continue
    const scenePrompt = item.prompt
    let score = 0
    if (/场景主图|空间主图|【地标】|左右前后关系/.test(scenePrompt)) score += 12
    if (/没有人|画面里没有人物|空镜/.test(scenePrompt)) score += 3
    if (/客厅|卧室|厨房|餐厅|办公室|街道|庭院/.test(scenePrompt)) score += 3
    if (location && scenePrompt.includes(location)) score += 8
    if (/落地窗|沙发|茶几|床|桌|窗|门/.test(scenePrompt)) score += 2
    if (score > (best?.score ?? 0)) {
      best = {
        score,
        prompt: scenePrompt,
        filePath: typeof item.filePath === 'string' ? item.filePath : undefined
      }
    }
  }
  return best && best.score >= 12
    ? { hint: `【H3场景参考图素材词】\n${best.prompt.slice(0, 4000)}`, filePath: best.filePath }
    : { hint: '' }
}

interface TrumanInitPayload {
  document: unknown
  context: TrumanContext
}

interface TrumanStageProps extends TrumanContext {
  projectId: string
  shotId: string
  onClose: () => void
  onSaved?: (updatedAt: number) => void
  onExported?: (videoPath: string) => void
}

type BridgeMessage = Record<string, any> & { type: string; id?: string }

function trumanEntryUrl(): string {
  return new URL('trumanmap/index.html', window.location.href).toString()
}

export default function TrumanStage({
  projectId,
  shotId,
  shotTitle,
  prompt,
  duration,
  aspect,
  fps = 24,
  onClose,
  onSaved,
  onExported
}: TrumanStageProps): JSX.Element {
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const initRef = useRef<TrumanInitPayload | null>(null)
  const onCloseRef = useRef(onClose)
  const onSavedRef = useRef(onSaved)
  const onExportedRef = useRef(onExported)
  const [childReady, setChildReady] = useState(false)
  const [sceneLoaded, setSceneLoaded] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [bridgeError, setBridgeError] = useState<string | null>(null)
  const [savedAt, setSavedAt] = useState<number | null>(null)

  onCloseRef.current = onClose
  onSavedRef.current = onSaved
  onExportedRef.current = onExported

  useEffect(() => {
    let cancelled = false
    setChildReady(false)
    setSceneLoaded(false)
    setLoadError(null)

    Promise.all([
      window.api.truman.loadScene(projectId, shotId),
      window.api.asset.list(projectId).catch(() => [])
    ])
      .then(([res, assets]) => {
        if (cancelled) return
        if (!res.ok) throw new Error(res.error || '读取预演场景失败')
        const reference = selectSceneReference(assets, prompt)
        initRef.current = {
          document: res.document ?? null,
          context: {
            projectId,
            shotId,
            shotTitle,
            prompt,
            duration,
            aspect,
            fps,
            sceneHint: reference.hint,
            referenceImage: reference.filePath ? window.api.assetUrl(reference.filePath) : undefined
          }
        }
        setSceneLoaded(true)
      })
      .catch((error) => {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : String(error))
      })

    return () => {
      cancelled = true
    }
  }, [projectId, shotId, shotTitle, prompt, duration, aspect, fps])

  useEffect(() => {
    if (!childReady || !sceneLoaded || !initRef.current || !iframeRef.current?.contentWindow) return
    iframeRef.current.contentWindow.postMessage({ type: 'h3:init', ...initRef.current }, '*')
  }, [childReady, sceneLoaded])

  useEffect(() => {
    const respond = (source: MessageEventSource | null, id: string | undefined, ok: boolean, data?: unknown, error?: string) => {
      if (!source || !id) return
      ;(source as Window).postMessage({ type: 'h3:response', id, ok, data, error }, '*')
    }

    const onMessage = async (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return
      const msg = event.data as BridgeMessage | null
      if (!msg || typeof msg !== 'object') return

      if (msg.type === 'h3:ready') {
        setChildReady(true)
        return
      }

      if (msg.type === 'h3:save-error') {
        setBridgeError(String(msg.error || '自动保存失败'))
        return
      }

      if (msg.type === 'h3:close') {
        if (msg.ok) {
          onCloseRef.current()
        } else {
          setBridgeError(String(msg.error || '保存失败，暂不能关闭'))
        }
        return
      }

      if (msg.type === 'h3:save') {
        try {
          const res = await window.api.truman.saveScene(projectId, shotId, {
            document: msg.document,
            files: msg.files
          })
          if (!res.ok) throw new Error(res.error || '保存失败')
          const at = Date.now()
          setSavedAt(at)
          setBridgeError(null)
          onSavedRef.current?.(at)
          respond(event.source, msg.id, true, res)
        } catch (error) {
          const text = error instanceof Error ? error.message : String(error)
          setBridgeError(text)
          respond(event.source, msg.id, false, undefined, text)
        }
        return
      }

      if (msg.type === 'h3:read-asset') {
        try {
          const res = await window.api.truman.readAsset(projectId, shotId, String(msg.path || ''))
          if (!res.ok) throw new Error(res.error || '模型读取失败')
          respond(event.source, msg.id, true, res)
        } catch (error) {
          respond(event.source, msg.id, false, undefined, error instanceof Error ? error.message : String(error))
        }
        return
      }

      if (msg.type === 'h3:export-bundle') {
        try {
          const res = await window.api.truman.exportBundle(projectId, shotId, {
            folder: msg.folder,
            files: msg.files
          })
          if (!res.ok) throw new Error(res.error || '导出失败')
          if (res.videoPath) onExportedRef.current?.(res.videoPath)
          respond(event.source, msg.id, true, res)
        } catch (error) {
          respond(event.source, msg.id, false, undefined, error instanceof Error ? error.message : String(error))
        }
        return
      }

      if (msg.type === 'h3:llm-complete') {
        try {
          const args = msg.args as Parameters<typeof window.api.llm.complete>[0]
          if (!args || typeof args.system !== 'string' || typeof args.user !== 'string') {
            throw new Error('H3 AI 请求参数无效')
          }
          const res = await window.api.llm.complete(args)
          respond(event.source, msg.id, true, res)
        } catch (error) {
          respond(event.source, msg.id, false, undefined, error instanceof Error ? error.message : String(error))
        }
      }
    }

    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [projectId, shotId])

  return (
    <div className="fixed inset-0 z-[230] flex flex-col bg-[#0b0d10]">
      <iframe
        ref={iframeRef}
        title="TrumanMap 白模预演台"
        src={trumanEntryUrl()}
        className="h-full w-full flex-1 border-0"
        allow="clipboard-read; clipboard-write; fullscreen"
      />

      {(!childReady || !sceneLoaded) && !loadError ? (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[#0b0d10] text-white/55">
          <Icon name="compass" size={26} className="animate-pulse text-[#7c5cff]" />
          <div className="text-[13px]">正在加载 TrumanMap 白模预演台…</div>
          <div className="text-[11px] text-white/28">首次加载约需数秒，场景和模型保存在当前分镜工程内</div>
        </div>
      ) : null}

      {loadError ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[#0b0d10] px-6 text-center">
          <Icon name="alert" size={26} className="text-rose-400" />
          <div className="max-w-[560px] text-[13px] leading-relaxed text-rose-200/90">{loadError}</div>
          <button
            onClick={onClose}
            className="mt-2 rounded-lg border border-white/12 bg-white/[0.06] px-4 py-2 text-[12px] text-white/80 hover:bg-white/10"
          >
            返回分镜工作台
          </button>
        </div>
      ) : null}

      {bridgeError ? (
        <div className="pointer-events-none absolute bottom-4 left-4 z-10 max-w-[min(620px,calc(100vw-32px))] rounded-lg border border-rose-400/35 bg-[rgba(80,18,28,.94)] px-3 py-2 text-[11px] leading-relaxed text-rose-100 shadow-xl">
          {bridgeError}
        </div>
      ) : null}

      {savedAt && childReady ? (
        <div className="pointer-events-none absolute bottom-4 right-4 z-10 rounded-md border border-white/10 bg-black/65 px-2 py-1 text-[10px] text-white/45">
          H3 工程已保存 {new Date(savedAt).toLocaleTimeString('zh-CN', { hour12: false })}
        </div>
      ) : null}
    </div>
  )
}
