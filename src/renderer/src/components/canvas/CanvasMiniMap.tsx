import React, { useMemo, useRef } from 'react'
import { Icon } from '../Icon'
import { KIND_META, type CanvasNodeData } from './CanvasNode'

/** 面板可视区域（世界坐标缩略图）尺寸 */
const MAP_W = 240
const MAP_H = 150
const TITLE_H = 24

const KIND_COLOR: Record<string, string> = {
  image: '#13d5ff',
  video: '#a78bfa',
  text: '#34d399',
  script: '#34d399',
  audio: '#f59e0b',
  asset: '#f472b6',
  config: '#94a3b8',
  upscale: '#fbbf24',
  editor: '#60a5fa',
  director: '#64748b'
}

/** 节点在世界坐标里的整体高度（含标题栏），与 Workspace 的 nodeWorldH 保持一致 */
function nodeH(n: CanvasNodeData): number {
  const body =
    n.assetPath && n.assetWidth && n.assetHeight
      ? n.w * (n.assetHeight / n.assetWidth)
      : n.h || n.w * KIND_META[n.kind].ratio
  return body + TITLE_H + 6
}

/**
 * 画布地图：左下角工具条的缩略导航。
 * 等比绘制所有节点的世界位置，叠加当前视口框；点击或拖动即把该点移到视口中心。
 */
export function CanvasMiniMap({
  open,
  nodes,
  view,
  selectedId,
  areaW,
  areaH,
  onJump,
  onClose
}: {
  open: boolean
  nodes: CanvasNodeData[]
  view: { x: number; y: number; k: number }
  selectedId?: string | null
  areaW: number
  areaH: number
  onJump: (worldX: number, worldY: number) => void
  onClose: () => void
}): JSX.Element | null {
  const dragging = useRef(false)

  /** 世界包围盒：只按节点范围算（不随 view 变），拖动地图时比例稳定不抖 */
  const bounds = useMemo(() => {
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const n of nodes) {
      minX = Math.min(minX, n.x)
      minY = Math.min(minY, n.y)
      maxX = Math.max(maxX, n.x + n.w)
      maxY = Math.max(maxY, n.y + nodeH(n))
    }
    if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
      return { x: 0, y: 0, w: 1200, h: 800 }
    }
    const padX = Math.max((maxX - minX) * 0.1, 200)
    const padY = Math.max((maxY - minY) * 0.1, 150)
    return {
      x: minX - padX,
      y: minY - padY,
      w: Math.max(1, maxX - minX + padX * 2),
      h: Math.max(1, maxY - minY + padY * 2)
    }
  }, [nodes])

  const scale = Math.min(MAP_W / bounds.w, MAP_H / bounds.h)
  const offX = (MAP_W - bounds.w * scale) / 2
  const offY = (MAP_H - bounds.h * scale) / 2
  const sx = (wx: number): number => offX + (wx - bounds.x) * scale
  const sy = (wy: number): number => offY + (wy - bounds.y) * scale

  const vk = Math.max(view.k, 0.01)
  const rawRect = {
    left: sx(-view.x / vk),
    top: sy(-view.y / vk),
    width: (areaW / vk) * scale,
    height: (areaH / vk) * scale
  }
  // 视口跑到节点范围外时把框夹在地图内，保证始终能看到自己在哪
  const vw = Math.min(MAP_W, Math.max(6, rawRect.width))
  const vh = Math.min(MAP_H, Math.max(6, rawRect.height))
  const viewRect = {
    left: Math.min(Math.max(0, rawRect.left), MAP_W - vw),
    top: Math.min(Math.max(0, rawRect.top), MAP_H - vh),
    width: vw,
    height: vh
  }

  const jump = (e: React.PointerEvent<HTMLDivElement> | React.MouseEvent<HTMLDivElement>): void => {
    const r = e.currentTarget.getBoundingClientRect()
    const wx = bounds.x + (e.clientX - r.left - offX) / scale
    const wy = bounds.y + (e.clientY - r.top - offY) / scale
    onJump(wx, wy)
  }

  if (!open) return null

  return (
    <div className="w-[256px] overflow-hidden rounded-xl border border-white/10 bg-[#161616] shadow-2xl">
      <div className="flex h-8 items-center justify-between border-b border-white/[0.07] px-2.5">
        <div className="flex items-center gap-1.5 text-[12px] text-white/70">
          <Icon name="compass" size={12} className="text-[#13d5ff]" />
          画布地图
          <span className="text-[11px] text-white/30">{nodes.length} 个节点</span>
        </div>
        <button
          onClick={onClose}
          className="flex h-6 w-6 items-center justify-center rounded-md text-white/40 hover:bg-white/8 hover:text-white"
        >
          <Icon name="x" size={11} />
        </button>
      </div>
      <div className="p-2">
        <div
          onPointerDown={(e) => {
            dragging.current = true
            e.currentTarget.setPointerCapture(e.pointerId)
            jump(e)
          }}
          onPointerMove={(e) => {
            if (!dragging.current) return
            jump(e)
          }}
          onPointerUp={() => {
            dragging.current = false
          }}
          onPointerCancel={() => {
            dragging.current = false
          }}
          onClick={jump}
          className="relative cursor-crosshair overflow-hidden rounded-lg bg-[#0e0e10] ring-1 ring-white/[0.06]"
          style={{ width: MAP_W, height: MAP_H }}
        >
          {/* 节点缩略块 */}
          {nodes.map((n) => {
            const w = Math.max(2, n.w * scale)
            const h = Math.max(2, nodeH(n) * scale)
            const on = selectedId === n.id
            return (
              <button
                key={n.id}
                title={n.assetName ?? KIND_META[n.kind].label}
                onClick={(e) => {
                  e.stopPropagation()
                  onJump(n.x + n.w / 2, n.y + nodeH(n) / 2)
                }}
                className="absolute rounded-[2px] transition-[background-color,box-shadow]"
                style={{
                  left: sx(n.x),
                  top: sy(n.y),
                  width: w,
                  height: h,
                  background: KIND_COLOR[n.kind] ?? '#6b7280',
                  opacity: on ? 0.95 : 0.55,
                  boxShadow: on ? '0 0 0 1.5px rgba(19,213,255,0.9)' : 'none'
                }}
              />
            )
          })}
          {/* 当前视口 */}
          <div
            className="pointer-events-none absolute rounded-[3px] border border-[#13d5ff]"
            style={{
              left: viewRect.left,
              top: viewRect.top,
              width: Math.max(6, viewRect.width),
              height: Math.max(6, viewRect.height),
              background: 'rgba(19,213,255,0.08)',
              boxShadow: '0 0 0 1px rgba(19,213,255,0.25)'
            }}
          />
          {!nodes.length && (
            <div className="absolute inset-0 flex items-center justify-center text-[11px] text-white/25">
              画布还是空的
            </div>
          )}
        </div>
      </div>
    </div>
  )
}