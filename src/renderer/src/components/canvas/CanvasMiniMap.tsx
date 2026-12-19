import React, { useState, useMemo, useRef } from 'react'
import { KIND_META, type CanvasNodeData } from './CanvasNode'

/** 缩略图绘制区尺寸（外框 148×111 含 6px 内边距，对齐 LibTV 小地图） */
const MAP_W = 194
const MAP_H = 142
const TITLE_H = 24

/** LibTV 小地图：节点统一灰块，只有选中的节点高亮 */
const NODE_FILL = '#4a4a4a'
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

  /**
   * 世界包围盒 = 所有节点范围 ∪ 当前视口，再留 8% 呼吸边。
   * LibTV 的行为就是这样自适应的：视口拖到空白处时整体缩得更小、
   * 节点块被缩到几乎看不见，视口框则随平移在面板里移动。
   */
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
    const k = Math.max(view.k, 0.01)
    const vx = -view.x / k
    const vy = -view.y / k
    const vw = areaW / k
    const vh = areaH / k
    if (Number.isFinite(minX) && Number.isFinite(minY)) {
      minX = Math.min(minX, vx)
      minY = Math.min(minY, vy)
      maxX = Math.max(maxX, vx + vw)
      maxY = Math.max(maxY, vy + vh)
    } else {
      minX = vx
      minY = vy
      maxX = vx + vw
      maxY = vy + vh
    }
    const padX = (maxX - minX) * 0.08
    const padY = (maxY - minY) * 0.08
    return {
      x: minX - padX,
      y: minY - padY,
      w: Math.max(1, maxX - minX + padX * 2),
      h: Math.max(1, maxY - minY + padY * 2)
    }
  }, [nodes, view, areaW, areaH])

  const scale = Math.min(MAP_W / bounds.w, MAP_H / bounds.h)
  const offX = (MAP_W - bounds.w * scale) / 2
  const offY = (MAP_H - bounds.h * scale) / 2
  const sx = (wx: number): number => offX + (wx - bounds.x) * scale
  const sy = (wy: number): number => offY + (wy - bounds.y) * scale

  const vk = Math.max(view.k, 0.01)
  // 视口框按真实位置画，超出面板的部分交给 overflow 裁掉（LibTV 抬到空白处时框会移出面板）
  const viewRect = {
    left: sx(-view.x / vk),
    top: sy(-view.y / vk),
    width: (areaW / vk) * scale,
    height: (areaH / vk) * scale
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
      className="rounded-2xl border bg-gradient-to-b from-[#171b28] to-[#0d1017] p-2 shadow-[0_16px_46px_rgba(0,0,0,.55)] backdrop-blur-md transition-colors"
      style={{ borderColor: hover ? 'rgba(53,230,194,0.42)' : 'rgba(255,255,255,0.12)' }}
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
        className="relative cursor-pointer overflow-hidden rounded-lg bg-[#0a0c11] ring-1 ring-inset ring-white/[0.04]"
        style={{ width: MAP_W, height: MAP_H }}
      >
        {nodes.map((n) => {
          const w = Math.max(1.5, n.w * scale)
          const h = Math.max(1.5, nodeH(n) * scale)
          const on = selectedId === n.id
          return (
            <button
              key={n.id}
              title={n.assetName ?? KIND_META[n.kind].label}
              onClick={(e) => {
                e.stopPropagation()
                onJump(n.x + n.w / 2, n.y + nodeH(n) / 2)
              }}
              className="absolute rounded-[1px]"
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
        {/* 当前视口：LibTV 式灰色细描边，随平移在面板内滑动 */}
        <div
          className="pointer-events-none absolute"
          style={{
            left: viewRect.left,
            top: viewRect.top,
            width: viewRect.width,
            height: viewRect.height,
            border: `1px solid ${hover ? 'rgba(255,255,255,0.5)' : 'rgba(255,255,255,0.32)'}`
          }}
        />
        {!nodes.length && (
          <div className="absolute inset-0 flex items-center justify-center text-[11px] text-white/25">
            空画布
          </div>
        )}
      </div>
    </div>
  )
}