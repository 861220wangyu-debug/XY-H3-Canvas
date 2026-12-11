import React, { useState, useMemo, useRef } from 'react'
import { KIND_META, type CanvasNodeData } from './CanvasNode'

/** 缩略图绘制区尺寸（外框 140×92 + 6px 内边距，对齐 LibTV 小地图比例） */
const MAP_W = 140
const MAP_H = 92
const TITLE_H = 24

/** LibTV 小地图：节点统一灰块，只有选中的节点高亮 */
const NODE_FILL = '#5c5c5c'
const NODE_FILL_ACTIVE = '#13d5ff'

/** 节点在世界坐标里的整体高度（含标题栏），与 Workspace 的 nodeWorldH 保持一致 */
function nodeH(n: CanvasNodeData): number {
  const body =
    n.assetPath && n.assetWidth && n.assetHeight
      ? n.w * (n.assetHeight / n.assetWidth)
      : n.h || n.w * KIND_META[n.kind].ratio
  return body + TITLE_H + 6
}

/**
 * 画布地图（复刻 LibTV 小地图）：无标题栏的纯缩略图方块，节点画成灰色小块，
 * 当前视口用一枚淡色细框标出；点击或拖动即把该点移到视口中心。
 */
export function CanvasMiniMap({
  open,
  nodes,
  view,
  selectedId,
  areaW,
  areaH,
  onJump
}: {
  open: boolean
  nodes: CanvasNodeData[]
  view: { x: number; y: number; k: number }
  selectedId?: string | null
  areaW: number
  areaH: number
  onJump: (worldX: number, worldY: number) => void
}): JSX.Element | null {
  const dragging = useRef(false)
  const [hover, setHover] = useState(false)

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
    <div
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      className="rounded-md border bg-[#1b1b1b] p-1.5 transition-colors"
      style={{ borderColor: hover ? 'rgba(255,255,255,0.26)' : 'rgba(255,255,255,0.13)' }}
    >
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
        className="relative cursor-pointer overflow-hidden rounded-[3px] bg-[#111111]"
        style={{ width: MAP_W, height: MAP_H }}
      >
        {nodes.map((n) => {
          const w = Math.max(3, n.w * scale)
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
              className="absolute rounded-[1px] transition-colors"
              style={{
                left: sx(n.x),
                top: sy(n.y),
                width: w,
                height: h,
                background: on ? NODE_FILL_ACTIVE : NODE_FILL
              }}
            />
          )
        })}
        {/* 当前视口：LibTV 式的淡色细框，不抢节点的视觉 */}
        <div
          className="pointer-events-none absolute rounded-[2px] border"
          style={{
            left: viewRect.left,
            top: viewRect.top,
            width: viewRect.width,
            height: viewRect.height,
            borderColor: hover ? 'rgba(255,255,255,0.45)' : 'rgba(255,255,255,0.22)',
            background: 'rgba(255,255,255,0.03)'
          }}
        />
        {!nodes.length && (
          <div className="absolute inset-0 flex items-center justify-center text-[10px] text-white/25">
            空画布
          </div>
        )}
      </div>
    </div>
  )
}