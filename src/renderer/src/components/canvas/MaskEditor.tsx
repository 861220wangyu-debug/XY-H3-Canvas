import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Icon } from '../Icon'
import { OverlayCloseButton } from '../ui'
import { assetUrl } from '../../lib/store'

type Stroke = { erase: boolean; size: number; pts: { x: number; y: number }[] }

/**
 * 局部重绘遮罩编辑器。
 * 底图是节点产物，涂抹出的白色区域就是让模型重绘的地方；导出成黑底白笔的 PNG 交给 Tela 当 mask。
 * 坐标一律存归一化值（0..1），所以预览缩放和最终导出分辨率互不影响。
 */
export function MaskEditor({
  projectId,
  imagePath,
  onSaved,
  onClose
}: {
  projectId: string
  imagePath: string
  onSaved: (maskPath: string) => void
  onClose: () => void
}): JSX.Element {
  const imgRef = useRef<HTMLImageElement | null>(null)
  const vidRef = useRef<HTMLVideoElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  /** 底图是视频时，直接用视频元素当底板（遮罩对全片生效） */
  const isVid = /\.(mp4|mov|webm|mkv)$/i.test(imagePath)
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null)
  const [strokes, setStrokes] = useState<Stroke[]>([])
  /** 笔刷粗细：按画面短边的百分比算，存成 1..30 */
  const [brush, setBrush] = useState(6)
  const [erase, setErase] = useState(false)
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState('')
  const drawing = useRef<Stroke | null>(null)
  const [, forceTick] = useState(0)

  // Esc 退出：全屏层统一的口径（关闭按钮上标的也是它）
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  /** 把当前 strokes 画到任意 canvas 上（按给定像素尺寸等比换算） */
  const paint = useCallback(
    (cv: HTMLCanvasElement, w: number, h: number, list: Stroke[], withBase: boolean): void => {
      const ctx = cv.getContext('2d')
      if (!ctx) return
      ctx.clearRect(0, 0, w, h)
      if (withBase) {
        // 遮罩底色：全黑（不改），白笔 = 重绘区
        ctx.fillStyle = '#000'
        ctx.fillRect(0, 0, w, h)
      }
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      for (const s of list) {
        ctx.strokeStyle = s.erase ? (withBase ? '#000' : 'rgba(0,0,0,0)') : '#fff'
        ctx.globalCompositeOperation = withBase ? 'source-over' : s.erase ? 'destination-out' : 'source-over'
        ctx.lineWidth = (s.size / 100) * Math.min(w, h)
        ctx.beginPath()
        if (s.pts.length === 1) {
          const p = s.pts[0]
          ctx.arc(p.x * w, p.y * h, ctx.lineWidth / 2, 0, Math.PI * 2)
          ctx.fillStyle = ctx.strokeStyle as string
          ctx.fill()
        } else {
          s.pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x * w, p.y * h) : ctx.lineTo(p.x * w, p.y * h)))
          ctx.stroke()
        }
      }
      ctx.globalCompositeOperation = 'source-over'
    },
    []
  )

  /** 预览层尺寸跟随图片显示尺寸 */
  useEffect(() => {
    const fit = (): void => {
      const img = imgRef.current ?? vidRef.current
      const cv = canvasRef.current
      if (!img || !cv) return
      const r = img.getBoundingClientRect()
      if (r.width < 2 || r.height < 2) return
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      cv.width = Math.round(r.width * dpr)
      cv.height = Math.round(r.height * dpr)
      cv.style.width = `${r.width}px`
      cv.style.height = `${r.height}px`
      paint(cv, cv.width, cv.height, strokes, false)
    }
    fit()
    window.addEventListener('resize', fit)
    const t = setTimeout(fit, 60)
    return () => {
      window.removeEventListener('resize', fit)
      clearTimeout(t)
    }
  }, [natural, strokes, paint])

  const toNorm = (e: React.PointerEvent): { x: number; y: number } => {
    const cv = canvasRef.current as HTMLCanvasElement
    const r = cv.getBoundingClientRect()
    return {
      x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
      y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))
    }
  }

  const down = (e: React.PointerEvent): void => {
    if (e.button !== 0) return
    ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
    drawing.current = { erase, size: brush, pts: [toNorm(e)] }
    setStrokes((p) => [...p, drawing.current as Stroke])
  }

  const move = (e: React.PointerEvent): void => {
    const d = drawing.current
    if (!d) return
    d.pts.push(toNorm(e))
    const cv = canvasRef.current
    if (cv) paint(cv, cv.width, cv.height, strokes, false)
    forceTick((v) => v + 1)
  }

  const up = (e: React.PointerEvent): void => {
    if (!drawing.current) return
    try {
      ;(e.target as HTMLElement).releasePointerCapture(e.pointerId)
    } catch {
      /* 捕获已释放 */
    }
    drawing.current = null
  }

  const save = async (): Promise<void> => {
    const n = natural
    if (!n) return
    if (!strokes.length) {
      setErr('还没有涂抹任何区域')
      return
    }
    setSaving(true)
    setErr('')
    try {
      // 导出到原图分辨率，保证 mask 与底图逐像素对齐
      const cv = document.createElement('canvas')
      cv.width = n.w
      cv.height = n.h
      paint(cv, n.w, n.h, strokes, true)
      const res = await window.api.tela.saveMask({ projectId, dataUrl: cv.toDataURL('image/png') })
      if (!res?.ok) throw new Error('遮罩保存失败')
      onSaved(res.path)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[95] flex flex-col bg-black/92 backdrop-blur-sm" onPointerDown={(e) => e.stopPropagation()}>
      <div className="flex h-12 shrink-0 items-center gap-3 px-4">
        <Icon name="wand" size={14} className="text-[#13d5ff]" />
        <span className="text-[13px] text-white/85">局部重绘 · 涂抹要重画的地方</span>
        <span className="text-[11px] text-white/35">
          {isVid ? '白色区域会被重新生成（遮罩对整段视频生效），其余保持不变' : '白色区域会被重新生成，其余保持不变'}
        </span>
        <OverlayCloseButton className="ml-auto" onClick={onClose} hint="Esc" />
      </div>

      <div className="flex min-h-0 flex-1 items-center justify-center p-4">
        <div className="relative inline-block max-h-full">
          {isVid ? (
            <video
              ref={vidRef}
              src={assetUrl(imagePath)}
              className="block max-h-[calc(100vh-13rem)] max-w-[92vw] select-none object-contain"
              muted
              playsInline
              preload="auto"
              onLoadedMetadata={(e) => {
                const v = e.currentTarget
                setNatural({ w: v.videoWidth, h: v.videoHeight })
                v.currentTime = Math.min(0.05, (v.duration || 1) / 2)
              }}
            />
          ) : (
            <img
              ref={imgRef}
              src={assetUrl(imagePath)}
              className="block max-h-[calc(100vh-13rem)] max-w-[92vw] select-none object-contain"
              draggable={false}
              onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
            />
          )}
          <canvas
            ref={canvasRef}
            className={`absolute left-0 top-0 touch-none ${erase ? 'cursor-cell' : 'cursor-crosshair'}`}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={up}
          />
        </div>
      </div>

      <div className="flex h-14 shrink-0 items-center gap-3 border-t border-white/8 px-4">
        <button
          className={`flex h-8 items-center gap-1.5 rounded-lg px-3 text-[12px] ${
            erase ? 'bg-white/12 text-white' : 'bg-white/8 text-white/70 hover:bg-white/12'
          }`}
          onClick={() => setErase((v) => !v)}
        >
          {erase ? '橡皮擦' : '画笔'}
        </button>
        <div className="flex items-center gap-2 text-[11.5px] text-white/50">
          笔刷
          <input
            type="range"
            min={1}
            max={30}
            value={brush}
            onChange={(e) => setBrush(Number(e.target.value))}
            className="w-28 accent-[#13d5ff]"
          />
          <span className="w-8 tabular-nums text-white/70">{brush}%</span>
        </div>
        <button
          className="flex h-8 items-center gap-1.5 rounded-lg bg-white/8 px-3 text-[12px] text-white/70 hover:bg-white/12"
          onClick={() => setStrokes([])}
        >
          清空涂抹
        </button>
        {err && <span className="text-[11.5px] text-rose-300/90">{err}</span>}
        <div className="ml-auto flex items-center gap-2">
          <button className="h-8 rounded-lg px-3 text-[12px] text-white/55 hover:bg-white/8" onClick={onClose}>
            取消
          </button>
          <button
            className="h-8 rounded-lg bg-[#13d5ff] px-4 text-[12px] font-medium text-black hover:bg-[#3ce0ff] disabled:opacity-50"
            disabled={saving}
            onClick={() => void save()}
          >
            {saving ? '保存中…' : '保存遮罩'}
          </button>
        </div>
      </div>
    </div>
  )
}