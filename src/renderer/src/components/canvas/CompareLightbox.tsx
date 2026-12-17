import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { OverlayCloseButton } from '../ui'
import { assetUrl } from '../../lib/store'
import { VIDEO_EXT, probeMediaSize } from '../../lib/media'

const MIN_S = 1
const MAX_S = 8
const STEP = 1.15

function fileName(path: string, fallback: string): string {
  return path.split(/[\\/]/).pop() || fallback
}

/** 对比节点放大：画布上只挂 720 缩略图省显存，点放大按钮才进这里加载 A/B 原图。
 *  - 舞台按 A 的原始画幅做 1:1 适配（再大就要滚轮），分割线可在原图上拖动
 *  - A 铺底 + B 布局裁剪（不用 clip-path），和画布上的裁剪方式保持一致 */
export function CompareLightbox({
  a,
  b,
  aName,
  bName,
  onClose
}: {
  a: string
  b: string
  aName?: string
  bName?: string
  onClose: () => void
}): JSX.Element {
  const aIsVideo = VIDEO_EXT.test(a)
  const bIsVideo = VIDEO_EXT.test(b)
  /** A 的原始像素尺寸：后面所有显示尺寸都按它算，B 用同框 object-cover 裁到同一画幅 */
  const [nat, setNat] = useState<{ w: number; h: number } | null>(null)
  const [s, setS] = useState(1)
  const [off, setOff] = useState({ x: 0, y: 0 })
  const [split, setSplit] = useState(50)
  const [dragging, setDragging] = useState(false)
  const stageRef = useRef<HTMLDivElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const aVidRef = useRef<HTMLVideoElement>(null)
  const bVidRef = useRef<HTMLVideoElement>(null)
  const panRef = useRef<{ px: number; py: number; ox: number; oy: number; moved: boolean } | null>(null)
  const cutting = useRef(false)
  const syncing = useRef(false)

  // 先用 ffprobe 预填尺寸免得空窗；图片 onLoad / 视频 metadata 到了再以真实值覆盖
  useEffect(() => {
    let alive = true
    setNat(null)
    void probeMediaSize(a).then((sz) => {
      if (alive && sz) setNat({ w: sz.w, h: sz.h })
    })
    return () => {
      alive = false
    }
  }, [a])

  // 换素材时把视图复位（split 保留，方便连着比同一处位置）
  useEffect(() => {
    setS(1)
    setOff({ x: 0, y: 0 })
  }, [a, b])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
      if (e.key === '0') {
        setS(1)
        setOff({ x: 0, y: 0 })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  // 滚轮必须非 passive 才能 preventDefault（否则会把画布/页面一起缩放）
  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault()
      const r = el.getBoundingClientRect()
      const mx = e.clientX - r.left - r.width / 2
      const my = e.clientY - r.top - r.height / 2
      const f = e.deltaY < 0 ? STEP : 1 / STEP
      setS((cur) => {
        const next = Math.min(MAX_S, Math.max(MIN_S, cur * f))
        const k = next / cur
        // 围绕鼠标位置缩放，别让画面从指针下面跑掉
        setOff((o) => ({ x: mx + k * (o.x - mx), y: my + k * (o.y - my) }))
        return next
      })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  /** B 跟着 A 的播放进度走：两边各播各的，对比时会有前后错位 */
  const syncVid = (from: HTMLVideoElement | null, to: HTMLVideoElement | null): void => {
    if (!from || !to || syncing.current) return
    if (Math.abs(to.currentTime - from.currentTime) < 0.25) return
    syncing.current = true
    try {
      to.currentTime = from.currentTime
    } catch {
      /* 元数据还没就绪，下一帧再对齐 */
    }
    syncing.current = false
  }

  const fit = nat ? Math.min((window.innerWidth * 0.86) / nat.w, (window.innerHeight * 0.7) / nat.h, 1) : 0.5
  const boxW = nat ? Math.round(nat.w * fit) : 960
  const boxH = nat ? Math.round(nat.h * fit) : 540

  const setFromX = (clientX: number): void => {
    const r = wrapRef.current?.getBoundingClientRect()
    if (!r || r.width <= 0) return
    setSplit(Math.min(100, Math.max(0, ((clientX - r.left) / r.width) * 100)))
  }

  const layer = (path: string, isVideo: boolean, ref: React.MutableRefObject<HTMLVideoElement | null>, isA: boolean): JSX.Element =>
    isVideo ? (
      <video
        ref={ref}
        src={assetUrl(path)}
        muted
        loop
        autoPlay
        playsInline
        className="pointer-events-none h-full w-full object-cover"
        onLoadedMetadata={(e) => {
          if (isA) {
            const v = e.currentTarget
            if (v.videoWidth && v.videoHeight) setNat({ w: v.videoWidth, h: v.videoHeight })
          }
        }}
        onTimeUpdate={() => syncVid(ref.current, isA ? bVidRef.current : aVidRef.current)}
      />
    ) : (
      <img
        src={assetUrl(path)}
        draggable={false}
        alt={fileName(path, '素材')}
        className="h-full w-full select-none object-cover"
        onLoad={(e) => {
          if (isA) {
            const v = e.currentTarget
            if (v.naturalWidth && v.naturalHeight) setNat({ w: v.naturalWidth, h: v.naturalHeight })
          }
        }}
      />
    )

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex flex-col bg-[#0a0a0a]"
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="flex h-12 shrink-0 items-center gap-3 px-4">
        <span className="flex items-center gap-1.5 truncate text-[12.5px] text-white/75">
          <span className="rounded bg-[#13d5ff]/20 px-1.5 py-0.5 text-[10.5px] text-[#13d5ff]">A</span>
          {aName ?? fileName(a, '素材')}
        </span>
        <span className="flex items-center gap-1.5 truncate text-[12.5px] text-white/75">
          <span className="rounded bg-white/12 px-1.5 py-0.5 text-[10.5px] text-white/60">B</span>
          {bName ?? fileName(b, '素材')}
        </span>
        {nat && (
          <span className="mono text-[11px] text-white/35">
            {nat.w}×{nat.h}
          </span>
        )}
        <span className="flex items-center gap-1">
          <button
            onClick={() => setS((v) => Math.max(MIN_S, v / STEP))}
            title="缩小（-）"
            className="flex h-6 w-6 items-center justify-center rounded-md bg-white/8 text-[13px] text-white/70 hover:bg-white/16"
          >
            −
          </button>
          <button
            onClick={() => {
              setS(1)
              setOff({ x: 0, y: 0 })
            }}
            title="复位（0 / 双击画面）"
            className="mono min-w-[52px] rounded-md bg-white/8 px-1.5 py-0.5 text-[11px] tabular-nums text-white/70 hover:bg-white/16"
          >
            {Math.round(s * 100)}%
          </button>
          <button
            onClick={() => setS((v) => Math.min(MAX_S, v * STEP))}
            title="放大（+）"
            className="flex h-6 w-6 items-center justify-center rounded-md bg-white/8 text-[13px] text-white/70 hover:bg-white/16"
          >
            +
          </button>
          <span className="ml-1 text-[10.5px] text-white/25">滚轮缩放 · 拖动平移 · 拖中线对比 · Esc 退出</span>
        </span>
        <OverlayCloseButton className="ml-auto" onClick={onClose} hint="Esc" />
      </div>

      <div
        ref={stageRef}
        className={`relative flex min-h-0 flex-1 items-center justify-center overflow-hidden px-6 pb-6 ${
          dragging ? 'cursor-grabbing' : 'cursor-grab'
        }`}
        onPointerDown={(e) => {
          if (e.button !== 0) return
          panRef.current = { px: e.clientX, py: e.clientY, ox: off.x, oy: off.y, moved: false }
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          const d = panRef.current
          if (!d) return
          const dx = e.clientX - d.px
          const dy = e.clientY - d.py
          if (!d.moved) {
            if (Math.hypot(dx, dy) < 4) return
            d.moved = true
            setDragging(true)
          }
          setOff({ x: d.ox + dx, y: d.oy + dy })
        }}
        onPointerUp={(e) => {
          panRef.current = null
          setDragging(false)
          try {
            e.currentTarget.releasePointerCapture(e.pointerId)
          } catch {
            /* 已经释放 */
          }
        }}
        onPointerCancel={() => {
          panRef.current = null
          setDragging(false)
        }}
        onDoubleClick={() => {
          setS(1)
          setOff({ x: 0, y: 0 })
        }}
      >
        <div
          ref={wrapRef}
          className="relative shrink-0 overflow-hidden rounded-lg shadow-2xl ring-1 ring-white/10"
          style={{
            width: boxW,
            height: boxH,
            transform: `translate(${off.x}px, ${off.y}px) scale(${s})`,
            transformOrigin: 'center center',
            willChange: 'transform'
          }}
        >
          <div className="absolute inset-0">{layer(a, aIsVideo, aVidRef, true)}</div>
          <div className="absolute inset-y-0 left-0 overflow-hidden" style={{ width: `${split}%` }}>
            <div className="absolute left-0 top-0 h-full" style={{ width: boxW }}>
              {layer(b, bIsVideo, bVidRef, false)}
            </div>
          </div>

          <span className="pointer-events-none absolute bottom-2 left-2 rounded bg-black/65 px-1.5 py-0.5 text-[11px] text-white/85">
            A
          </span>
          <span className="pointer-events-none absolute bottom-2 right-2 rounded bg-black/65 px-1.5 py-0.5 text-[11px] text-white/85">
            B
          </span>

          <div
            onPointerDown={(e) => {
              e.stopPropagation()
              cutting.current = true
              ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
              setFromX(e.clientX)
            }}
            onPointerMove={(e) => {
              if (cutting.current) setFromX(e.clientX)
            }}
            onPointerUp={(e) => {
              cutting.current = false
              try {
                ;(e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId)
              } catch {
                /* 指针已释放 */
              }
            }}
            className="absolute inset-y-0 z-10 w-6 -translate-x-1/2 cursor-ew-resize"
            style={{ left: `${split}%` }}
          >
            <div className="absolute inset-y-0 left-1/2 w-[2px] -translate-x-1/2 bg-[#13d5ff]/85 shadow-[0_0_10px_rgba(19,213,255,.65)]" />
            <div className="absolute left-1/2 top-1/2 flex h-8 w-8 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-[#13d5ff]/70 bg-black/70 text-[11px] text-[#13d5ff]">
              ⇄
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}
