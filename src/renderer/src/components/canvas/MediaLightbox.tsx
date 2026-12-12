import React, { useEffect, useRef, useState } from 'react'
import { OverlayCloseButton } from '../ui'
import { assetUrl } from '../../lib/store'
import { VIDEO_EXT, aspectOf, probeMediaSize } from '../../lib/media'

const MIN_SCALE = 0.2
const MAX_SCALE = 8
const STEP = 1.12

/** 节点内全屏：图片/视频按原始画幅铺满屏幕观看；图片支持滚轮缩放 + 拖拽平移 + 双击复位 */
export function MediaLightbox({
  path,
  name,
  onClose
}: {
  path: string
  name?: string
  onClose: () => void
}): JSX.Element {
  const isVideo = VIDEO_EXT.test(path)
  const [meta, setMeta] = useState('')
  const [view, setView] = useState({ s: 1, x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const stageRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let alive = true
    void probeMediaSize(path).then((s) => {
      if (!alive || !s) return
      setMeta(`${s.w}×${s.h} · ${aspectOf(s.w, s.h)}`)
    })
    return () => {
      alive = false
    }
  }, [path])

  // 换图时复位
  useEffect(() => {
    setView({ s: 1, x: 0, y: 0 })
  }, [path])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
      if (isVideo) return
      if (e.key === '0') setView({ s: 1, x: 0, y: 0 })
      if (e.key === '+' || e.key === '=') setView((v) => ({ ...v, s: Math.min(MAX_SCALE, v.s * STEP) }))
      if (e.key === '-' || e.key === '_') setView((v) => ({ ...v, s: Math.max(MIN_SCALE, v.s / STEP) }))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, isVideo])

  // wheel 必须非 passive 才能 preventDefault（阻止整页/画布一起缩放）
  useEffect(() => {
    const el = stageRef.current
    if (!el || isVideo) return
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault()
      const rect = el.getBoundingClientRect()
      const mx = e.clientX - rect.left - rect.width / 2
      const my = e.clientY - rect.top - rect.height / 2
      setView((v) => {
        const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, v.s * (e.deltaY < 0 ? STEP : 1 / STEP)))
        const k = next / v.s
        return { s: next, x: mx + k * (v.x - mx), y: my + k * (v.y - my) }
      })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [isVideo])

  const zoomBy = (f: number): void => setView((v) => ({ ...v, s: Math.min(MAX_SCALE, Math.max(MIN_SCALE, v.s * f)) }))
  const reset = (): void => setView({ s: 1, x: 0, y: 0 })

  /** 按下开始的一次手势：moved 为真表示发生过拖动（拖动只移动图片，不关闭） */
  const downRef = useRef<{ px: number; py: number; ox: number; oy: number; moved: boolean; button: number } | null>(null)
  const clickTimer = useRef<number | null>(null)
  const lastClickRef = useRef(0)

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    // 视频交给原生控件（播放条/进度条）
    if (isVideo || (e.target as HTMLElement).closest('video')) return
    e.stopPropagation()
    downRef.current = { px: e.clientX, py: e.clientY, ox: view.x, oy: view.y, moved: false, button: e.button }
    e.currentTarget.setPointerCapture(e.pointerId)
  }

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    const d = downRef.current
    if (!d) return
    const dx = e.clientX - d.px
    const dy = e.clientY - d.py
    if (!d.moved) {
      if (Math.hypot(dx, dy) < 4) return
      d.moved = true
      setDragging(true)
    }
    setView((v) => ({ ...v, x: d.ox + dx, y: d.oy + dy }))
  }

  const endDrag = (e: React.PointerEvent<HTMLDivElement>): void => {
    const d = downRef.current
    downRef.current = null
    setDragging(false)
    try {
      e.currentTarget.releasePointerCapture(e.pointerId)
    } catch {
      /* 已经释放 */
    }
    if (!d) return
    // 拖过 = 只是挪了位置，保留当前停留点，绝不关闭；右键同样不关闭
    if (d.moved || d.button !== 0) return
    const now = Date.now()
    // 两次快速单击 = 双击复位，不关闭
    if (now - lastClickRef.current < 280) {
      lastClickRef.current = 0
      if (clickTimer.current) window.clearTimeout(clickTimer.current)
      clickTimer.current = null
      reset()
      return
    }
    lastClickRef.current = now
    if (clickTimer.current) window.clearTimeout(clickTimer.current)
    clickTimer.current = window.setTimeout(() => {
      clickTimer.current = null
      onClose()
    }, 260)
  }

  /** 视频全屏：只有点在画面外的空白处才退出（点画面本身是播放/暂停 + 原生控件） */
  const onStageClick = (e: React.MouseEvent<HTMLDivElement>): void => {
    if (!isVideo) return
    if ((e.target as HTMLElement).closest('video')) return
    onClose()
  }

  useEffect(
    () => () => {
      if (clickTimer.current) window.clearTimeout(clickTimer.current)
    },
    []
  )

  return (
    <div
      className="fixed inset-0 z-[95] flex flex-col bg-black/88 backdrop-blur-sm"
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="flex h-12 shrink-0 items-center gap-3 px-4" onClick={(e) => e.stopPropagation()}>
        <span className="truncate text-[12.5px] text-white/70">{name ?? path.split(/[\\/]/).pop()}</span>
        {meta && <span className="mono text-[11px] text-white/35">{meta}</span>}
        {!isVideo && (
          <span className="flex items-center gap-1">
            <button
              onClick={() => zoomBy(1 / STEP)}
              title="缩小（-）"
              className="flex h-6 w-6 items-center justify-center rounded-md bg-white/8 text-[13px] text-white/70 hover:bg-white/16"
            >
              −
            </button>
            <button
              onClick={reset}
              title="复位（0 / 双击图片）"
              className="mono min-w-[52px] rounded-md bg-white/8 px-1.5 py-0.5 text-[11px] tabular-nums text-white/70 hover:bg-white/16"
            >
              {Math.round(view.s * 100)}%
            </button>
            <button
              onClick={() => zoomBy(STEP)}
              title="放大（+）"
              className="flex h-6 w-6 items-center justify-center rounded-md bg-white/8 text-[13px] text-white/70 hover:bg-white/16"
            >
              +
            </button>
            <span className="ml-1 text-[10.5px] text-white/25">滚轮缩放 · 拖动移动 · 单击关闭</span>
          </span>
        )}
        {isVideo && (
          <span className="rounded-md bg-white/8 px-2 py-0.5 text-[10.5px] text-white/45">点空白处 / Esc 退出全屏</span>
        )}
        <OverlayCloseButton className="ml-auto" onClick={onClose} hint="Esc" />
      </div>
      <div
        ref={stageRef}
        className={`flex min-h-0 flex-1 items-center justify-center overflow-hidden px-6 pb-6 ${
          !isVideo ? (dragging ? 'cursor-grabbing' : 'cursor-grab') : ''
        }`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onClick={onStageClick}
      >
        {isVideo ? (
          <video
            src={assetUrl(path)}
            controls
            autoPlay
            loop
            className="max-h-full max-w-full rounded-lg shadow-2xl"
            onPointerDown={(e) => e.stopPropagation()}
          />
        ) : (
          <img
            src={assetUrl(path)}
            alt={name}
            draggable={false}
            className="max-h-full max-w-full select-none rounded-lg object-contain shadow-2xl"
            style={{
              transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})`,
              transition: dragging ? 'none' : 'transform 60ms linear',
              willChange: 'transform'
            }}
          />
        )}
      </div>
    </div>
  )
}