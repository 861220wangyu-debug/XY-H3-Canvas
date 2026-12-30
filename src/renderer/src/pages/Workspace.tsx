import React, { startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Icon } from '../components/Icon'
import { Button, Modal, Tag } from '../components/ui'
import { CanvasAgent } from '../components/canvas/CanvasAgent'
import { AnimatedSelects } from '../components/canvas/AnimatedSelects'
import { GRAPH_MAX_NODES, type AgentOp } from '../lib/agent-ops'
import { AddNodeMenu, type AddableKind } from '../components/canvas/AddNodeMenu'
import { TextOverlay } from '../components/canvas/NodePanel'
import { CanvasLogsPanel } from './SettingsTelaExtras'
import { NodeCard, KIND_META, type CanvasNodeData, type NodeKind } from '../components/canvas/CanvasNode'
import { NodePanel } from '../components/canvas/NodePanel'
import { ShortcutsPanel } from '../components/canvas/ShortcutsPanel'
import { SponsorDialog } from '../components/SponsorDialog'
import { EffectsPanel } from '../components/canvas/EffectsPanel'
import { QueueDrawer } from '../components/canvas/QueueDrawer'
import { CanvasMiniMap } from '../components/canvas/CanvasMiniMap'
import FlowCanvas, { type FlowCanvasHandle } from '../components/canvas/FlowCanvas'
import { useAnimatedPresence } from '../lib/useAnimatedPresence'
import { buildVisionPrefix } from '../components/canvas/presets'
import { defaultImageData, defaultVideoData } from '../components/ParamPanels'
import { MOTION_PRESETS } from '../lib/motions'
import { MediaLightbox } from '../components/canvas/MediaLightbox'
import { CompareLightbox } from '../components/canvas/CompareLightbox'
import { CONFIG_NODE_ENABLED, EDITOR_ENABLED } from '../lib/features'
import { swapRolePlan } from '../lib/swap-roles'
import { IMAGE_EXT, VIDEO_EXT, aspectOf, fitNodeSize, probeMediaSize } from '../lib/media'
import { assetUrl, useApp } from '../lib/store'
import { recipeParamsWithHardware } from '@shared/hardwareProfile'
import { suggestBeats } from '../lib/prompt-segments'
import { collectRefs } from '../lib/ai'
import {
  getGenerationResourceNodes,
  findRetrySourceNode,
  buildGeneratedNodeLineage,
  mergeReferencePaths,
  resolveH3TaskType,
  resourceKindOf,
  uidEdge,
  type CanvasEdge
} from '../lib/canvas-core'
import type { Asset, Job } from '@shared/types'
import Editor from './Editor'
import { Thumb } from '../components/Thumb'

interface Edge extends CanvasEdge {}
interface CanvasState {
  nodes: CanvasNodeData[]
  edges: Edge[]
  view: { x: number; y: number; k: number }
}

/** IPC 错误前缀剥除：主进程抛上来的 Error 带 `Error invoking remote method 'xxx': Error: 中文原因`，
 *  落节点 error / toast 前统一只留后面的原因 */
function cleanApiError(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e)
  return raw.replace(/^Error invoking remote method '[^']+':\s*Error:\s*/, '').trim() || raw
}


const TITLE_H = 24
/** 组框：左右下外扩 PAD，顶部留出 HEAD 给标题栏，让标题栏落在节点上方空白处、不压节点 */
const GROUP_PAD = 14
const GROUP_HEAD = 34
/** 节点外层从 (x,y) 起先是标题栏 + 6px 间距，卡片本体在它下面
 *  —— 组框算包围盒时必须把这段算进去，否则框底会短一截、露出节点下沿 */
const NODE_HEAD = TITLE_H + 6
/** 节点卡片的真实可视高度：与 CanvasNode 里的 h 同一套算法（素材比例优先） */
const nodeVisH = (n: CanvasNodeData): number =>
  n.assetWidth && n.assetHeight ? n.w * (n.assetHeight / n.assetWidth) : n.h || n.w * KIND_META[n.kind].ratio
/** 连接点圆心与节点边框重合，连线直接贴住节点 */
const PORT_GAP = 0
const PANEL_W = 660
const RATIO = (k: NodeKind): number => KIND_META[k].ratio
const WIDTH = (k: NodeKind): number => KIND_META[k].width
const uid = (p: string): string => `${p}_${Math.random().toString(36).slice(2, 9)}`

/**
 * 节点序号：以前一律按 `nodes.length + 1` 算，只要删过节点就会算出已经存在的号，
 * 复制/粘贴之后画布上就出现两个「视频节点 27」，拼接列表根本分不清谁是谁。
 * 取当前最大号 + 1，新节点永远排在最后，也就等于按创建时间顺延。
 */
function nextSeq(nodes: Array<{ seq?: number }>): number {
  let max = 0
  for (const n of nodes) if (typeof n.seq === 'number' && n.seq > max) max = n.seq
  return max + 1
}

/**
 * 打开项目时修一遍历史重号：先到先得保留原号，重号的顺延到当前最大号之后。
 * 只改内存里的 seq，下一次保存自然落盘，老画布不用手动整理。
 */
function reconcileSeq<T extends { seq?: number }>(nodes: T[]): T[] {
  const used = new Set<number>()
  let max = 0
  for (const n of nodes) if (typeof n.seq === 'number' && n.seq > 0) max = Math.max(max, n.seq)
  const keep = nodes.map((n) => {
    const s = Number(n.seq)
    if (!Number.isFinite(s) || s <= 0 || used.has(s)) return false
    used.add(s)
    return true
  })
  let cursor = max
  return nodes.map((n, i) => (keep[i] ? n : { ...n, seq: (cursor += 1) }))
}
/** 没有上游的节点共用这一个空数组：引用稳定，节点 memo 比较不用每次重建 */
const NO_UP: string[] = []

/**
 * 自动排布：按连线算层级（列），列内竖排，列间距取该列最宽节点。
 * flow = 左到右分层（剧本流水线默认）；column = 一竖列；row = 一横排。
 * 只算坐标，不碰节点数据 —— 建图与「重排」都用它，保证两种入口排出来一样。
 */
function planLayout(
  items: Array<{ key: string; kind: NodeKind }>,
  edges: Array<{ from: string; to: string }>,
  origin: { x: number; y: number },
  mode: 'flow' | 'column' | 'row'
): Map<string, { x: number; y: number }> {
  const COL_GAP = 150
  const ROW_GAP = 80
  const keys = items.map((i) => i.key)
  const depth = new Map<string, number>(keys.map((k) => [k, 0]))
  if (mode === 'flow') {
    // 松弛算层级：最多 N 轮，带环也能停（环上的节点会一直 +1，靠轮数兜住）
    for (let round = 0; round < keys.length; round++) {
      let changed = false
      for (const e of edges) {
        const d = depth.get(e.from)
        const t = depth.get(e.to)
        if (d == null || t == null) continue
        if (t < d + 1) {
          depth.set(e.to, d + 1)
          changed = true
        }
      }
      if (!changed) break
    }
  }
  const slots = new Map<number, Array<{ key: string; kind: NodeKind }>>()
  items.forEach((it) => {
    const col = mode === 'flow' ? (depth.get(it.key) ?? 0) : 0
    const arr = slots.get(col) ?? []
    arr.push(it)
    slots.set(col, arr)
  })
  const out = new Map<string, { x: number; y: number }>()
  let cursorX = origin.x
  for (const col of [...slots.keys()].sort((a, b) => a - b)) {
    const list = slots.get(col) ?? []
    if (mode === 'row') {
      // 横排：一行从左往右
      let x = origin.x
      for (const it of list) {
        out.set(it.key, { x, y: origin.y })
        x += WIDTH(it.kind) + COL_GAP
      }
      continue
    }
    let y = origin.y
    for (const it of list) {
      out.set(it.key, { x: cursorX, y })
      y += WIDTH(it.kind) * RATIO(it.kind) + ROW_GAP
    }
    const widest = list.reduce((m, it) => Math.max(m, WIDTH(it.kind)), 0)
    cursorX += widest + COL_GAP
  }
  return out
}

/**
 * 拖线过程中的临时曲线。
 * 控制点方向按「目标在起点哪一侧」决定，而不是按端口朝向：
 * 从输入端口往右拉时若仍朝端口外侧弯，线会先甩出一个反向大钩，看起来就是「方向乱」。
 */
function draftLinkPath(p1: { x: number; y: number }, p2: { x: number; y: number }): string {
  const dir = p2.x >= p1.x ? 1 : -1
  const dx = Math.min(Math.max(Math.abs(p2.x - p1.x) * 0.4, 18), 160)
  const c1 = { x: p1.x + dir * dx, y: p1.y }
  const c2 = { x: p2.x - dir * dx, y: p2.y }
  return `M ${p1.x} ${p1.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${p2.x} ${p2.y}`
}

type PanelSide = 'below'

/** 卡片与节点底边的固定间距（屏幕像素） */
const PANEL_GAP = 10

/** 节点在世界坐标里的整体高度（含标题栏 + 标题下边距 6px） */
function nodeWorldH(n: CanvasNodeData): number {
  const bodyH = n.assetPath && n.assetWidth && n.assetHeight ? n.w * (n.assetHeight / n.assetWidth) : n.h || n.w * RATIO(n.kind)
  return bodyH + TITLE_H + 6
}

/**
 * 节点卡片在屏幕上的真实矩形（相对画布容器左上角）。
 * 卡片距节点多远必须按真实渲染高度算：nodeWorldH 是按 n.h / 素材比例估的，
 * 图还没出、或比例与实际渲染不一致时会偏大，卡片就被顶到很远（出现过 150px 的空白）。
 * 找不到元素时返回 null，调用方退回 world 估算。
 */
function nodeCardRect(n: CanvasNodeData, area: HTMLElement | null): { left: number; top: number; w: number; h: number } | null {
  if (!area) return null
  const host = area.querySelector(`[data-node-id="${n.id}"]`) as HTMLElement | null
  const card = (host?.firstElementChild as HTMLElement | null) ?? host
  if (!card) return null
  const r = card.getBoundingClientRect()
  if (r.height < 8 || r.width < 8) return null
  const a = area.getBoundingClientRect()
  return { left: r.left - a.left, top: r.top - a.top, w: r.width, h: r.height }
}

/**
 * 选中节点后控制面板的落位（屏幕像素坐标，1:1 渲染）。
 * 贴节点正下方 PANEL_GAP、水平居中于节点；节点底边用真实渲染矩形，
 * 所以拖动/缩放/图片撑高时都跟着走。
 */
function layoutPanel(
  n: CanvasNodeData,
  v: { x: number; y: number; k: number },
  cw: number,
  _ch: number,
  _ph: number,
  area?: HTMLElement | null
): { left: number; top: number; side: PanelSide } {
  const k = v.k
  const rect = nodeCardRect(n, area ?? null)
  const nodeLeft = rect ? rect.left : n.x * k + v.x
  const nodeTop = rect ? rect.top : n.y * k + v.y
  const nodeW = rect ? rect.w : n.w * k
  const nodeH = rect ? rect.h : nodeWorldH(n) * k
  const centerX = nodeLeft + nodeW / 2
  const left = Math.min(Math.max(8, centerX - PANEL_W / 2), Math.max(8, cw - PANEL_W - 8))
  const top = nodeTop + nodeH + PANEL_GAP
  return { left, top, side: 'below' }
}

/**
 * 聚焦：把「节点 + 完整面板」带进视口。
 * 高度按真实矩形算（不再用可能偏大的 world 预估），所以只在真的放不下时才缩画布；
 * 放得下时整体垂直居中，放不下时节点顶到 PAD 处、卡片紧贴其下方（间距始终是 PANEL_GAP）。
 */
function focusView(
  n: CanvasNodeData,
  v: { x: number; y: number; k: number },
  cw: number,
  ch: number,
  ph: number,
  area?: HTMLElement | null
): { x: number; y: number; k: number } {
  const PAD = 12
  const k0 = Math.max(v.k, 0.01)
  const rect = nodeCardRect(n, area ?? null)
  const worldH = rect ? rect.h / k0 : nodeWorldH(n)
  const panelH = Math.min(Math.max(ph, 120), ch - PAD * 2 - PANEL_GAP)
  const avail = ch - PAD * 2 - PANEL_GAP - panelH
  const k = worldH * k0 > avail ? Math.max(0.12, (avail / worldH)) : k0
  const total = worldH * k + PANEL_GAP + panelH
  const topPad = total >= ch - PAD * 2 ? PAD : Math.max(PAD, (ch - total) / 2)
  return { x: cw / 2 - (n.x + n.w / 2) * k, y: topPad - n.y * k, k }
}

const RAIL: Array<{ id: 'nodes' | 'assets' | 'library' | 'all'; icon: string; label: string }> = [
  { id: 'nodes', icon: 'list', label: '节点列表' },
  { id: 'assets', icon: 'image', label: '素材广场' },
  { id: 'library', icon: 'folder', label: '资产库' },
  { id: 'all', icon: 'grid', label: '全部功能' }
]

export default function Workspace({
  onExit,
  onSettings,
  onOpenWorkbench
}: {
  onExit: () => void
  onSettings: () => void
  onOpenWorkbench?: () => void
}): JSX.Element {
  const config = useApp((s) => s.config)
  const tela = useApp((s) => s.tela)
  const projectId = useApp((s) => s.currentProjectId)
  const projects = useApp((s) => s.projects)
  const assets = useApp((s) => s.assets)
  const missingAssets = useApp((s) => s.missingAssets)
  const refreshAssets = useApp((s) => s.refreshAssets)
  const toast = useApp((s) => s.toast)
  const project = projects.find((p) => p.id === projectId)
  const missingSet = useMemo(
    () => new Set((missingAssets ?? []).map((p) => p.toLowerCase())),
    [missingAssets]
  )
  const isAssetMissing = (p?: string): boolean => !!p && missingSet.has(p.toLowerCase())
  /** 节点引用的参考资产（refs/refPick/mentions/compare）中已失效的数量 */
  const nodeMissingRefCount = (n: CanvasNodeData): number => {
    if (missingSet.size === 0) return 0
    const refs: Array<string | undefined> = [
      ...(n.refs ?? []),
      ...(n.refPick ?? []),
      ...((n.mentions ?? []).map((m) => m.path).filter(Boolean) as string[]),
      n.compare?.a,
      n.compare?.b
    ]
    const seen = new Set<string>()
    for (const p of refs) {
      if (!p) continue
      const key = p.toLowerCase()
      if (seen.has(key) || key === (n.assetPath ?? '').toLowerCase()) continue
      if (missingSet.has(key)) seen.add(key)
    }
    return seen.size
  }

  const [nodes, setNodes] = useState<CanvasNodeData[]>([])
  const [previews, setPreviews] = useState<Record<string, string>>({})
  const pendingPreviewsRef = useRef<Map<string, string>>(new Map())
  const previewTimerRef = useRef<number | null>(null)
  const previewLastFlushRef = useRef(0)
  const [edges, setEdges] = useState<Edge[]>([])
  const [view, setView] = useState({ x: 0, y: 0, k: 1 })
  /** 主画布固定使用 React Flow 实现，旧版画布已停用，不再提供回退切换 */
  const flowMode = true
  const [sponsorOpen, setSponsorOpen] = useState(false)
  const flowRef = useRef<FlowCanvasHandle>(null)
  const [selected, setSelected] = useState<string | null>(null)
  /** 拖过节点的这一下不要再被当成点击：浏览器 pointerup 之后还会补一个 click，会把刚收起的卡片又弹出来 */
  const suppressClickRef = useRef(false)
  /** 组标题栏的上一次按下（用来自己认双击：pointerdown 的 preventDefault 会吞掉 dblclick） */
  const lastGroupTapRef = useRef<{ id: string; t: number }>({ id: '', t: 0 })
  const [multiSelected, setMultiSelected] = useState<Set<string>>(new Set())
  /** 叠层大编辑器正在编辑的节点 id（null = 关闭） */
  const [editTextId, setEditTextId] = useState<string | null>(null)
  /** 画布左下角日志面板展开态 */
  const [logsOpen, setLogsOpen] = useState(false)
  /** 画布左下角画布地图（缩略导航）展开态 */
  const [mapOpen, setMapOpen] = useState(flowMode)
  /** 日志/地图关闭时保留到收起动画结束再卸载（否则内容瞬间消失，看不到关闭动画） */
  const logsShown = useAnimatedPresence(logsOpen, 290)
  const mapShown = useAnimatedPresence(mapOpen, 210)
  /** Tela 队列抽屉 */
  const [queueOpen, setQueueOpen] = useState(false)
  /** 节点全屏查看（生成结果放大看原始画幅） */
  const [lightbox, setLightbox] = useState<{ path: string; name?: string } | null>(null)
  /** 对比节点放大：存节点 id，打开后才加载 A/B 原图 */
  const [cmpZoom, setCmpZoom] = useState<string | null>(null)
  const [marquee, setMarquee] = useState<null | { x1: number; y1: number; x2: number; y2: number }>(null)
  const [rail, setRail] = useState<'none' | 'nodes' | 'assets' | 'library' | 'all'>('none')
  /** 侧栏抽屉：关闭时保留最后内容 270ms 做收回动画 */
  const lastRailRef = useRef<'nodes' | 'assets' | 'library' | 'all'>('nodes')
  if (rail !== 'none') lastRailRef.current = rail
  const railShown = rail !== 'none' ? rail : lastRailRef.current
  const [railMounted, setRailMounted] = useState(false)
  const [libSelect, setLibSelect] = useState(false)
  const [libPicked, setLibPicked] = useState<Set<string>>(new Set())
  const syncLocalAssets = config?.syncLocalAssets === true
  useEffect(() => {
    if (rail !== 'none') {
      setRailMounted(true)
      return
    }
    const t = window.setTimeout(() => setRailMounted(false), 270)
    return () => window.clearTimeout(t)
  }, [rail])
  useEffect(() => {
    setLibSelect(false)
    setLibPicked(new Set())
  }, [rail, projectId])
  const deleteLibraryAssets = async (ids: string[]): Promise<void> => {
    if (!projectId || !ids.length) return
    const name = ids.length === 1 ? `「${assets.find((a) => a.id === ids[0])?.fileName ?? '素材'}」` : `选中的 ${ids.length} 项`
    const effect = syncLocalAssets ? '同时删除对应的本地文件，已引用这些路径的节点可能失效。' : '只移除资产库记录，本地文件会保留。'
    if (!window.confirm(`确定从资产库删除${name}？${effect}`)) return
    try {
      const res = await window.api.asset.removeMany(projectId, ids)
      await refreshAssets()
      setLibPicked(new Set())
      setLibSelect(false)
      toast(`已删除 ${res.removed} 项${res.failed.length ? `，${res.failed.length} 项失败` : ''}`, res.failed.length ? 'warn' : 'ok')
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    }
  }
  const [addMenu, setAddMenu] = useState<null | { x: number; y: number; link?: { from: string; side: 'left' | 'right' } }>(null)
  const [pendingPoint, setPendingPoint] = useState<{ x: number; y: number } | null>(null)
  const [editorOpen, setEditorOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [canvasRefFor, setCanvasRefFor] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)
  /**
   * 拖线状态只记录「从哪个节点、哪一侧」。
   * 终点**不进 state**：每帧改 state 会重渲染整页（33 节点 + 缩略图），线必然滞后；
   * 而且一旦 React 重新渲染受控的 `d` 属性，会把命令式画好的线覆盖回起点 —— 这正是
   * 「线头不跟手 / 方向乱」反复复发的根因。终点改由 rAF 每帧直接写 path。
   */
  const [linking, setLinking] = useState<null | { from: string; side: 'left' | 'right' }>(null)

  const areaRef = useRef<HTMLDivElement>(null)
  /** 拖线专用叠加层：**不加画布变换、不绑受控 d**，坐标直接用屏幕像素，和缩放/平移完全解耦 */
  const linkRef = useRef<SVGPathElement>(null)
  /** 最近一次指针位置（屏幕像素）：rAF 兜底重绘用，某帧事件丢了也不会停在原地 */
  const linkPtRef = useRef<{ x: number; y: number } | null>(null)
  const linkRafRef = useRef(0)
  const linkDoneRef = useRef(true)
  const panelRef = useRef<HTMLDivElement>(null)
  /** 选中节点在世界坐标里的真实高度（由真实矩形反算），供动画逐帧贴卡片用 */
  const worldHRef = useRef<{ id: string; h: number }>({ id: '', h: 0 })
  /** 控制面板实测高度（决定面板放节点下方还是翻到上方） */
  const [panelH, setPanelH] = useState(480)
  /** 同一高度的 ref 副本：聚焦动画读取用，不参与 effect 依赖，避免高度变化重启动画 */
  const panelHRef = useRef(480)
  panelHRef.current = panelH
  const animRef = useRef<number | null>(null)
  /** 最近一次换选中节点的时间（只在换节点后的窗口内自动平移，避免后续布局变化让画布乱动） */
  const focusAtRef = useRef(0)
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** Space 临时平移标记：keyup 时只回收 Space 触发的 pan，不覆盖手动按 H */
  const spacePanRef = useRef(false)
  /** 多角度：变体连发的目标节点 id（供 MultiAngle 标签回读） */
  const multiAngleRef = useRef<{ sourceId: string; count: number } | null>(null)
  const jobNodeMap = useRef<Map<string, string>>(new Map())
  /** 对账：某节点连续两轮不在后端队列才判中断（见下面 30 秒对账 effect） */
  const reconcileMissRef = useRef<Map<string, number>>(new Map())
  /** 提交请求在途中的节点 id：防同一节点连点并发起第二个任务 */
  const submittingRef = useRef<Set<string>>(new Set())
  const stateRef = useRef({ nodes, edges, view })
  // React Flow 自己维护视口；把当前视口同步回旧逻辑读取的 stateRef，派发/粘贴/聚焦都用最新视图
  if (flowMode && flowRef.current) {
    stateRef.current = { nodes, edges, view: flowRef.current.getViewport() }
  } else {
    stateRef.current = { nodes, edges, view }
  }
  /** 修改视口的统一入口：React Flow 模式下要同步驱动节点实例，旧模式只改旧画布 */
  const applyViewport = useCallback((next: { x: number; y: number; k: number }, duration = 0): void => {
    stateRef.current = { ...stateRef.current, view: next }
    setView(next)
    if (flowMode) flowRef.current?.setViewport(next, { duration })
  }, [flowMode])
  const historyRef = useRef<{ past: Array<{ nodes: CanvasNodeData[]; edges: Edge[] }>; future: Array<{ nodes: CanvasNodeData[]; edges: Edge[] }> }>({
    past: [],
    future: []
  })
  const mouseRef = useRef({ x: 0, y: 0 })
  /**
   * 剪贴板：节点 + 内部连线（两端都在选中集内，重建到副本之间）
   * + 入边（外部节点 → 选中节点，粘贴/复制时指向同一外部上游，让单个下游节点也能“保持连线”）。
   * 出边（选中节点 → 外部节点）不复制，避免新副本反向挂到原来的下游。
   */
  const clipboardRef = useRef<{ nodes: CanvasNodeData[]; edges: Edge[]; incoming: Edge[] }>({ nodes: [], edges: [], incoming: [] })
  const pasteTick = useRef(0)
  const [showShortcuts, setShowShortcuts] = useState(false)
  const [toolMode, setToolMode] = useState<'select' | 'pan'>('select')
  const [searchOpen, setSearchOpen] = useState(false)
  stateRef.current = { nodes, edges, view }
  /** 选中的节点 id 的 ref 副本（卡片逐帧定位用，避免进 effect 依赖） */
  const panelSelRef = useRef<string | null>(null)
  panelSelRef.current = selected

  /* ---------- 加载 ---------- */
  useEffect(() => {
    if (!projectId) return
    setLoaded(false)
    void (async () => {
      try {
        const remote = (await window.api.project.loadCanvas(projectId)) as CanvasState | null
        if (remote && Array.isArray(remote.nodes)) {
          let restored = reconcileSeq(
            remote.nodes.map((n, i) => ({
              ...n,
              seq: n.seq ?? i + 1,
              h: n.h ?? n.w * RATIO(n.kind),
              w: n.w ?? WIDTH(n.kind)
            }))
          )
          // P0-1 对账：上次退出时还在 running 的节点，查任务真实状态；任务已死则落回 error/idle
          // 同时给所有节点回填生成时长徽标（job 成功记录的 elapsedSec / 时间差估算）
          try {
            const jobs = (await window.api.job.list(projectId)) as Job[]
            const byId = new Map(jobs.map((j) => [j.id, j]))
            const byNode = new Map<string, Job>()
            for (const j of jobs) if (j.nodeId && j.status === 'succeeded' && !byNode.has(j.nodeId)) byNode.set(j.nodeId, j)
            restored = restored.map((n) => {
              const j = n.jobId ? byId.get(n.jobId) : byNode.get(n.id)
              // elapsedSec 是秒，updatedAt-createdAt 是毫秒：以前混着除 1000，徽标才会显示「1秒」
              const secs =
                j && j.status === 'succeeded'
                  ? typeof j.elapsedSec === 'number'
                    ? j.elapsedSec
                    : Math.max(0, Math.round((j.updatedAt - j.createdAt) / 1000))
                  : undefined
              // running / queued 都按未终态处理：重启后留在排队的节点以前会永远卡在「排队」
              const busy = n.status === 'running' || (n.status as string) === 'queued'
              if (!busy) {
                if (!j || j.status !== 'succeeded') return n
                const patch: Partial<CanvasNodeData> = {}
                // 耗时以任务记录为准：节点上残留的旧值（历史 bug 写进去的「1秒」）要能纠正
                if (secs) patch.genElapsedSec = secs
                // 任务其实成功了，只是结果事件没赶上（窗口重建/切项目那一刻）：把 job 记的产物补回节点，
                // 否则产物躺在 assets 里，节点却空着——用户只能重跑一遍
                const path = j.resultPaths?.[0]
                if (path && !n.assetPath) {
                  patch.assetPath = path
                  patch.assetName = path.split(/[\\/]/).pop()
                  patch.status = 'done'
                  patch.progress = 1
                }
                return Object.keys(patch).length ? { ...n, ...patch } : n
              }
              if (!n.jobId) return { ...n, status: 'error' as const, error: '应用重启时任务中断，请重新生成' }
              if (!j) return { ...n, status: 'error' as const, error: '应用重启时任务中断，请重新生成' }
              if (j.status === 'succeeded') {
                const path = j.resultPaths?.[0]
                if (path) {
                  return {
                    ...n,
                    status: 'done' as const,
                    progress: 1,
                    assetPath: path,
                    assetName: path.split(/[\\/]/).pop(),
                    ...(secs ? { genElapsedSec: secs } : {})
                  }
                }
                return { ...n, status: 'idle' as const, progress: 0, ...(secs ? { genElapsedSec: secs } : {}) }
              }
              if (j.status === 'failed') return { ...n, status: 'error' as const, error: j.error ?? '任务失败' }
              return n
            })
          } catch {
            /* 任务索引读取失败就保持原状态 */
          }
          // 统一尺寸兜底：不管 canvas.json 里存的是什么尺寸，加载时就把媒体类节点（图片/视频/超分）
          // 按「最长边 340」归一：横图 340×191、竖图 191×340，一边长按素材自身比例算。
          // 这样同比例的素材在画布上一定一样大，也不会出现超分节点比图片节点宽一圈、竖图拉成长条。
          const sized = restored.map((n) => {
            if (n.kind !== 'image' && n.kind !== 'video' && n.kind !== 'upscale' && n.kind !== 'swap') return n
            const am = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(String(n.tela?.aspect ?? ''))
            const fitAspect = am && Number(am[1]) > 0 && Number(am[2]) > 0 ? fitNodeSize(Number(am[1]), Number(am[2])) : null
            // 未生成 / 生成中 / 尚无真实产物尺寸：按所选画幅统一最长边 340 定框（9:16→191×340）。
            // 原逻辑对没有 assetPath 的节点调用 fitNodeSize(undefined,undefined) 得到 340×191 横框，
            // 再被 CanvasNode 按 aspect 算成 340×604 长条 → 重开画布后节点忽大忽小。
            const preferAspect = !!fitAspect && (n.status === 'running' || !(n.assetWidth && n.assetHeight))
            const fit = preferAspect
              ? fitAspect!
              : n.assetWidth && n.assetHeight
                ? fitNodeSize(n.assetWidth, n.assetHeight)
                : fitNodeSize(n.assetPath ? n.w : undefined, n.assetPath ? n.h : undefined)
            return n.w === fit.w && n.h === fit.h ? n : { ...n, w: fit.w, h: fit.h }
          })
          setNodes(sized)
          setEdges(Array.isArray(remote.edges) ? remote.edges : [])
          setView(remote.view ?? { x: 0, y: 0, k: 1 })
          probeNodeSizes(sized as CanvasNodeData[])
          // 重号节点在加载时被顺延过：结果立刻落一次盘。
          // 否则每次重启都只靠内存修正，磁盘里还留着两个「视频节点 27」，
          // 复制节点、拼接列表、外部脚本读到的编号都对不上。
          const beforeSeqs = remote.nodes.map((n, i) => n.seq ?? i + 1)
          if (sized.some((n, i) => n.seq !== beforeSeqs[i])) {
            void window.api.project.saveCanvas(projectId, {
              nodes: sized,
              edges: Array.isArray(remote.edges) ? remote.edges : [],
              view: remote.view ?? { x: 0, y: 0, k: 1 }
            })
          }
        } else {
          setNodes([])
          setEdges([])
        }
      } catch {
        setNodes([])
        setEdges([])
      }
      setLoaded(true)
    })()
  }, [projectId])

  const persist = useCallback(
    (list: CanvasNodeData[], e: Edge[], v: { x: number; y: number; k: number }) => {
      if (!projectId) return
      if (saveTimer.current) clearTimeout(saveTimer.current)
      saveTimer.current = setTimeout(() => {
        void window.api.project.saveCanvas(projectId, { nodes: list, edges: e, view: v })
      }, 450)
    },
    [projectId]
  )

  // P0-2：关闭窗口/切项目时立即落盘，防止 450ms 防抖窗口内的修改丢失
  useEffect(() => {
    const flush = (): void => {
      if (saveTimer.current) {
        clearTimeout(saveTimer.current)
        saveTimer.current = null
      }
      if (!projectId) return
      const s = stateRef.current
      void window.api.project.saveCanvas(projectId, { nodes: s.nodes, edges: s.edges, view: s.view })
    }
    const onUnload = (): void => flush()
    window.addEventListener('beforeunload', onUnload)
    return () => {
      window.removeEventListener('beforeunload', onUnload)
      flush()
    }
  }, [projectId])

  const commit = useCallback(
    (updater: (list: CanvasNodeData[]) => CanvasNodeData[]) => {
      setNodes((prev) => {
        const next = updater(prev)
        const { edges: e, view: v } = stateRef.current
        persist(next, e, v)
        stateRef.current = { ...stateRef.current, nodes: next }
        return next
      })
    },
    [persist]
  )

  /** 记录一次可撤销快照（结构性操作前调用） */
  const pushHistory = useCallback(() => {
    const snap = { nodes: stateRef.current.nodes, edges: stateRef.current.edges }
    historyRef.current.past.push(JSON.parse(JSON.stringify(snap)))
    if (historyRef.current.past.length > 80) historyRef.current.past.shift()
    historyRef.current.future = []
  }, [])

  const applySnapshot = useCallback(
    (snap: { nodes: CanvasNodeData[]; edges: Edge[] }) => {
      const copy = JSON.parse(JSON.stringify(snap)) as { nodes: CanvasNodeData[]; edges: Edge[] }
      setNodes(copy.nodes)
      setEdges(copy.edges)
      stateRef.current = { ...stateRef.current, nodes: copy.nodes, edges: copy.edges }
      persist(copy.nodes, copy.edges, stateRef.current.view)
      setSelected((prev) => (prev && copy.nodes.some((n) => n.id === prev) ? prev : null))
    },
    [persist]
  )

  const undo = useCallback(() => {
    const prev = historyRef.current.past.pop()
    if (!prev) return
    historyRef.current.future.push(JSON.parse(JSON.stringify({ nodes: stateRef.current.nodes, edges: stateRef.current.edges })))
    applySnapshot(prev)
  }, [applySnapshot])

  const redo = useCallback(() => {
    const next = historyRef.current.future.pop()
    if (!next) return
    historyRef.current.past.push(JSON.parse(JSON.stringify({ nodes: stateRef.current.nodes, edges: stateRef.current.edges })))
    applySnapshot(next)
  }, [applySnapshot])

  const patchNode = useCallback(
    (id: string, patch: Partial<CanvasNodeData>) => {
      commit((list) => list.map((n) => (n.id === id ? { ...n, ...patch } : n)))
    },
    [commit]
  )

  /** 实时进度只改内存状态，不走画布落盘：每 300ms 一次 saveCanvas 会把主进程和 UI 一起拖顿 */
  const patchNodeLive = useCallback((id: string, patch: Partial<CanvasNodeData>) => {
    const next = stateRef.current.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n))
    stateRef.current = { ...stateRef.current, nodes: next }
    setNodes(next)
  }, [])

  /** 预览帧合批 + 节流到约 15fps，并用 transition 降到低优先级，避免 24fps 预览刷新抢占画布拖动/缩放 */
  const queuePreview = useCallback((nodeId: string, dataUrl: string) => {
    pendingPreviewsRef.current.set(nodeId, dataUrl)
    if (previewTimerRef.current != null) return
    const wait = Math.max(0, 66 - (performance.now() - previewLastFlushRef.current))
    previewTimerRef.current = window.setTimeout(() => {
      previewTimerRef.current = null
      const batch = pendingPreviewsRef.current
      if (!batch.size) return
      pendingPreviewsRef.current = new Map()
      previewLastFlushRef.current = performance.now()
      startTransition(() => {
        setPreviews((prev) => {
          let next: Record<string, string> | null = null
          for (const [id, frame] of batch) {
            if (prev[id] === frame) continue
            if (!next) next = { ...prev }
            next[id] = frame
          }
          return next ?? prev
        })
      })
    }, wait)
  }, [])

  const clearPreview = useCallback((nodeId: string) => {
    pendingPreviewsRef.current.delete(nodeId)
    setPreviews((prev) => {
      if (!(nodeId in prev)) return prev
      const next = { ...prev }
      delete next[nodeId]
      return next
    })
  }, [])

  useEffect(() => () => {
    if (previewTimerRef.current != null) window.clearTimeout(previewTimerRef.current)
  }, [])

  /** 尺寸兜底探测：图片读 naturalWidth、视频读 videoWidth，补 assetWidth/Height 并按真实画幅重排节点 */
  const probeNodeSizes = useCallback(
    (list: CanvasNodeData[], opts: { syncAspect?: boolean } = {}) => {
      // 注意：不能用 stateRef 里查 live —— 加载项目时 setNodes 刚提交、stateRef 还没刷新，
      // live 会查不到，静默 return 导致老节点永远不会被归一（这正是「节点大小不一」的成因）。
      const applyFit = (n: CanvasNodeData, w?: number, h?: number, syncAspect?: boolean): void => {
        const aw = w && w > 0 ? w : n.assetWidth
        const ah = h && h > 0 ? h : n.assetHeight
        const fit = fitNodeSize(aw, ah)
        const patch: Partial<CanvasNodeData> = { w: fit.w, h: fit.h }
        if (aw && ah) {
          patch.assetWidth = aw
          patch.assetHeight = ah
        }
        if (syncAspect && aw && ah) patch.tela = { ...(n.tela ?? {}), aspect: aspectOf(aw, ah) }
        patchNode(n.id, patch)
      }
      for (const n of list) {
        // 媒体类（图片/视频/超分）一律按同一规则归一；超分产物可能是 png/mp4 之外的格式，
        // 所以按 kind 判断而不是按扩展名判断
        if (!(n.kind === 'image' || n.kind === 'video' || n.kind === 'upscale' || n.kind === 'swap')) continue
        const am = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(String(n.tela?.aspect ?? ''))
        const fitAspect = am && Number(am[1]) > 0 && Number(am[2]) > 0 ? fitNodeSize(Number(am[1]), Number(am[2])) : null
        // 生成中 / 没有真实产物尺寸：按所选画幅统一最长边 340 定框，不被旧产物宽高或旧 w/h 带偏
        if (fitAspect && (n.status === 'running' || !(n.assetWidth && n.assetHeight))) {
          if (Math.abs(n.w - fitAspect.w) > 1 || Math.abs(n.h - fitAspect.h) > 1) patchNode(n.id, { w: fitAspect.w, h: fitAspect.h })
          continue
        }
        if (!n.assetPath) continue
        const sync = opts.syncAspect !== false && n.kind === 'image'
        if (n.assetWidth && n.assetHeight) {
          // 统一尺寸：宽度一律 340、高度按素材自身比例；已建好的老节点也按这条规则归一
          const want = fitNodeSize(n.assetWidth, n.assetHeight)
          if (Math.abs(n.w - want.w) > 1 || Math.abs(n.h - want.h) > 1) applyFit(n, n.assetWidth, n.assetHeight, sync)
          continue
        }
        // 没有真实像素：先按现有框比例把宽度归一到 340（立刻统一），探测回真实尺寸再精修
        const guess = fitNodeSize(n.w, n.h)
        if (Math.abs(n.w - guess.w) > 1) applyFit(n, undefined, undefined, false)
        const path = n.assetPath
        void probeMediaSize(path).then((size) => {
          if (!size) return
          const live = stateRef.current.nodes.find((x) => x.id === n.id) ?? n
          const fit = fitNodeSize(size.w, size.h)
          const patch: Partial<CanvasNodeData> = {
            assetWidth: size.w,
            assetHeight: size.h,
            assetName: live.assetName ?? path.split(/[\\/]/).pop(),
            w: fit.w,
            h: fit.h
          }
          if (sync) patch.tela = { ...(live.tela ?? {}), aspect: aspectOf(size.w, size.h) }
          patchNode(n.id, patch)
        })
      }
    },
    [patchNode]
  )

  /** 生成结果落节点后：按产物真实画幅改节点尺寸，并把画幅回写到节点参数（视频/图片都适用） */
  const applyNodeGeometry = useCallback(
    async (id: string, path: string, opts: { syncAspect?: boolean } = {}) => {
      const size = await probeMediaSize(path)
      if (!size) return
      const live = stateRef.current.nodes.find((n) => n.id === id)
      if (!live) return
      const fit = fitNodeSize(size.w, size.h)
      // 产物落地：同样按统一规则定尺寸（宽 340、高按素材比例）
      const patch: Partial<CanvasNodeData> = { assetWidth: size.w, assetHeight: size.h, w: fit.w, h: fit.h }
      if (opts.syncAspect !== false && live.kind === 'image') patch.tela = { ...(live.tela ?? {}), aspect: aspectOf(size.w, size.h) }
      patchNode(id, patch)
    },
    [patchNode]
  )

  /** 节点内容 → 尺寸：有原始像素尺寸时按图片宽高比自动缩放（LibTV 行为），面积贴近 480px 宽档，宽钳制 260~560 */
  const autoSizeFor = useCallback((asset?: Asset): Partial<CanvasNodeData> => {
    if (!asset) return {}
    const patch: Partial<CanvasNodeData> = {
      assetPath: asset.filePath,
      assetName: asset.fileName,
      assetWidth: asset.width,
      assetHeight: asset.height
    }
    // 产物类型纠正：Config 枢纽等节点收到的产物可能改变节点形态（mp4→视频节点 / 图→图片节点）
    if (/\.(mp4|mov|webm|mkv)$/i.test(asset.filePath ?? '')) patch.kind = 'video'
    else if (/\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(asset.filePath ?? '')) patch.kind = 'image'
    if (asset.width && asset.height) {
      const fit = fitNodeSize(asset.width, asset.height)
      patch.w = fit.w
      patch.h = fit.h
    }
    return patch
  }, [])

  /** 上传/选图后立即应用内容与自适应尺寸；尺寸缺失时兜底探测（图片读 naturalWidth、视频读 videoWidth） */
  const applyContent = useCallback(
    (id: string, asset: Asset) => {
      const patch = autoSizeFor(asset)
      const live = stateRef.current.nodes.find((n) => n.id === id)
      if (live && asset.width && asset.height && (live.kind === 'image' || live.kind === 'video' || live.kind === 'config')) {
        patch.tela = { ...(live.tela ?? {}), aspect: aspectOf(asset.width, asset.height) }
      }
      // fork 节点（MOSS/Qwen/Krea）的形态由底模 + 参数卡决定：素材导入只换内容，
      // 不能像 H3 图片节点那样把 kind 改成 image，否则整张 fork 设置卡会被换成 H3 面板
      if (live?.kind === 'fork') delete patch.kind
      patchNode(id, { ...patch, status: 'idle', progress: 0 })
      if (!(asset.width && asset.height) && asset.filePath) {
        probeNodeSizes([{ id, assetPath: asset.filePath } as CanvasNodeData])
      }
    },
    [autoSizeFor, patchNode, probeNodeSizes]
  )

  /* ---------- 生成事件 ---------- */
  /* 主进程 Tela 运维提示（签名清单自愈成功/失败等）直接弹 toast */
  useEffect(() => {
    const off = window.api.tela.onNotice((n) => {
      if (n?.text) useApp.getState().toast(n.text, n.level === 'error' ? 'error' : 'ok')
    })
    return off
  }, [])

  useEffect(() => {
    const off = window.api.comfy.on((e) => {
      const nodeId = jobNodeMap.current.get(e.jobId)
      if (!nodeId) return
      if (e.type === 'progress' && e.progress) patchNode(nodeId, { status: 'running', progress: e.progress.value })
      else if (e.type === 'succeeded') {
        const assetId = e.assetIds?.[0]
        void (async () => {
          await refreshAssets()
          if (!projectId) return
          const list = await window.api.asset.list(projectId)
          const asset = list.find((a) => a.id === assetId)
          if (asset) applyContent(nodeId, asset)
          else patchNode(nodeId, { status: 'done', progress: 1 })
        })()
      } else if (e.type === 'failed') patchNode(nodeId, { status: 'error', error: e.error })
    })
    return off
  }, [projectId, refreshAssets, applyContent])

  /* ---------- Tela 任务事件（进度 / 预览 / 结果回写节点） ---------- */
  useEffect(() => {
    const off = window.api.tela.on((e) => {
      const nodeId = e.nodeId || jobNodeMap.current.get(e.jobId) || ''
      if (!nodeId) return
      if (e.type === 'preview' && e.preview) {
        // 只接受「正在生成/排队」节点的预览帧：已完成/失败/空闲节点上的晚到帧一律丢弃，避免残像回填
        const cur = stateRef.current.nodes.find((x) => x.id === nodeId)
        if (!cur || (cur.status !== 'running' && (cur.status as string) !== 'queued')) return
        queuePreview(nodeId, e.preview as string)
      } else if (e.type === 'queued' || e.type === 'progress') {
        const p = e.progress ?? 0.2
        const cur = stateRef.current.nodes.find((x) => x.id === nodeId)
        // 进度没实际变化就不 setNodes：一次 setNodes 会重渲染整张画布；
        // 但进度文本变了要跟着更新（step 3/4 · 34s 在动，才不像卡死）
        if (
          !cur ||
          cur.status !== 'running' ||
          Math.abs((cur.progress ?? 0) - p) >= 0.003 ||
          cur.progressText !== e.message ||
          (typeof e.stepsTotal === 'number' && e.stepsTotal !== cur.genStepsTotal)
        ) {
          ;(e.type === 'progress' ? patchNodeLive : patchNode)(nodeId, {
            status: 'running',
            progress: p,
            progressText: e.message,
            ...(typeof e.stepsTotal === 'number' && e.stepsTotal > 0 ? { genStepsTotal: e.stepsTotal } : {})
          })
        }
      } else if (e.type === 'succeeded') {
        const path = e.assetPaths?.[0]
        // 产物写回 assetPath：H3 的 collectRefs 第一顺位就是它，
        // 所以本节点这次出的图，下次切改图不用再导入就能直接当第一张 --ref
        patchNode(nodeId, {
          status: 'done',
          progress: 1,
          ...(path ? { assetPath: path, assetName: path.split(/[\\/]/).pop() } : {}),
          ...(typeof e.elapsedSec === 'number' ? { genElapsedSec: e.elapsedSec } : {}),
          ...(typeof e.stepsTotal === 'number' && e.stepsTotal > 0 ? { genStepsTotal: e.stepsTotal } : {})
        })
        // 9:16 / 3:4 这类竖版产物：按真实像素重排节点，否则会被 16:9 的固定框裁掉
        if (path) void applyNodeGeometry(nodeId, path)
        clearPreview(nodeId)
        void refreshAssets()
      } else if (e.type === 'canceled') {
        // 主动取消不是失败：回到空闲态，别在节点上留一条红字
        patchNode(nodeId, { status: 'idle', progress: 0, error: undefined })
        clearPreview(nodeId)
      } else if (e.type === 'failed') {
        patchNode(nodeId, { status: 'error', error: e.error ?? '任务失败' })
        // 失败必须有主动提示：以前只有节点上一行「失败」两个字，用户根本不知道后端说了什么
        const short = (e.error ?? '任务失败').replace(/^HTTP\s+\d+\s+\S+\n/, '')
        useApp.getState().toast(`生成失败：${short.slice(0, 120)}`, 'error')
        clearPreview(nodeId)
      }
    })
    return off
  }, [patchNode, patchNodeLive, queuePreview, clearPreview, refreshAssets, applyNodeGeometry])

  /* ---------- 运行中/排队节点 vs 后端队列周期对账（意外退出的残留 running/queued） ---------- */
  useEffect(() => {
    const missRef = reconcileMissRef.current
    const t = setInterval(() => {
      const busy = stateRef.current.nodes.filter(
        (n) => n.status === 'running' || (n.status as string) === 'queued'
      )
      if (!busy.length) return
      void (async () => {
        let jobs: Job[] = []
        try {
          jobs = (await window.api.job.list(projectId ?? undefined)) as Job[]
        } catch {
          /* 任务索引读取失败：本轮不动节点状态，等下一轮 */
          return
        }
        const byId = new Map(jobs.map((j) => [j.id, j]))
        const latestByNode = new Map<string, Job>()
        for (const j of jobs) {
          if (!j.nodeId) continue
          const prev = latestByNode.get(j.nodeId)
          if (!prev || j.createdAt > prev.createdAt) latestByNode.set(j.nodeId, j)
        }
        // 先探后端队列：任一步查询异常（后端离线/重启）就不要动任何节点状态
        let snapshot: { activeId?: string; pendingIds: Set<string> } | null = null
        try {
          const st = (await window.api.tela.task()) as { running?: boolean }
          const q = (await window.api.tela.queue?.().catch(() => null)) as {
            active?: { id?: string } | null
            pending?: Array<{ id?: string }>
          } | null
          if (q) {
            snapshot = {
              activeId: q.active?.id ?? undefined,
              pendingIds: new Set((q.pending ?? []).map((x) => x.id).filter((id): id is string => !!id))
            }
          } else if (!st) {
            snapshot = null
          }
        } catch {
          /* 后端未起 / 查询异常：保持节点状态，下一轮再看 */
          return
        }
        if (!snapshot) return
        const now = Date.now()
        for (const n of busy) {
          const j = n.jobId ? byId.get(n.jobId) : latestByNode.get(n.id)
          // 没有 jobId 或 job 记录不存在：应用重启时中断的残留
          if (!j) {
            missRef.delete(n.id)
            patchNode(n.id, { status: 'error', error: '应用重启时任务中断，请重新生成' })
            continue
          }
          // 本地 fork 任务由本地子进程跑、不进 Studio 队列：终态由主进程事件回写，对账一律跳过
          if ((j as { local?: boolean }).local === true) {
            missRef.delete(n.id)
            continue
          }
          // 画布统一队列里尚未派发的 H3 任务：没有远端 id 是正常的，等主进程按队列顺序启动
          if (j.status === 'queued' && (j as { queueArgs?: unknown }).queueArgs) {
            missRef.delete(n.id)
            continue
          }
          if (j.status === 'failed') {
            missRef.delete(n.id)
            patchNode(n.id, { status: 'error', error: j.error ?? '任务失败' })
            continue
          }
          if (j.status === 'canceled') {
            missRef.delete(n.id)
            // 主动取消不是失败：回到空闲态，别在节点上留一条红字
            patchNode(n.id, { status: 'idle', progress: 0, error: undefined })
            continue
          }
          const rid = (j as { remoteId?: string }).remoteId
          // 任务刚提交、还没拿到远端 id：5 分钟内视为提交/加载中，跳过
          if (!rid && now - j.createdAt < 5 * 60 * 1000) {
            missRef.delete(n.id)
            continue
          }
          // 超过 5 分钟仍没拿到远端 id：后端一直没接上队列，不能再挂着 running/queued，判中断
          if (!rid) {
            if (now - j.createdAt >= 5 * 60 * 1000) {
              missRef.delete(n.id)
              patchNode(n.id, { status: 'error', error: '应用重启时任务中断（未进入后端队列），请重新生成' })
            }
            continue
          }
          if (rid && snapshot.activeId !== rid && !snapshot.pendingIds.has(rid)) {
            const miss = (missRef.get(n.id) ?? 0) + 1
            if (miss < 2) {
              missRef.set(n.id, miss)
              continue
            }
            missRef.delete(n.id)
            patchNode(n.id, { status: 'error', error: '任务已不在后端队列（可能被删除或后端重启），请重新生成' })
            continue
          }
          missRef.delete(n.id)
        }
      })()
    }, 30000)
    return () => clearInterval(t)
  }, [projectId, patchNode])

  /* ---------- 视图缩放 / 平移 ---------- */
  /** 滚轮平移/缩放的存盘计时器：每帧 persist 会把 canvas.json 连同 .bak 各写一遍，滚轮会明显发涩 */
  const wheelSaveRef = useRef<number | null>(null)
  /** 滚轮事件的 rAF 合并句柄：同一帧里的多个 wheel 事件只同步一次 view 给 React */
  const wheelRafRef = useRef(0)
  const onWheel = (e: React.WheelEvent): void => {
    e.preventDefault()
    if (animRef.current) {
      cancelAnimationFrame(animRef.current)
      animRef.current = null
    }
    const rect = areaRef.current?.getBoundingClientRect()
    if (!rect) return
    /**
     * 滚轮/触控板事件的频率可以高于屏幕刷新率（触控板 120Hz、连续滚轮一串事件）。
     * 原来每个事件都 setView 一次，等于同一帧里重渲染整块画布好几次；
     * 这里把 view 先写进 stateRef，再用 rAF 每帧只同步一次给 React。
     */
    const applyView = (next: { x: number; y: number; k: number }): void => {
      stateRef.current = { ...stateRef.current, view: next }
      placePanelAt(next)
      if (wheelRafRef.current) return
      wheelRafRef.current = requestAnimationFrame(() => {
        wheelRafRef.current = 0
        setView(stateRef.current.view)
      })
    }
    const cur = stateRef.current.view
    const flushView = (): void => {
      if (wheelSaveRef.current) window.clearTimeout(wheelSaveRef.current)
      wheelSaveRef.current = window.setTimeout(() => {
        wheelSaveRef.current = null
        persist(stateRef.current.nodes, stateRef.current.edges, stateRef.current.view)
      }, 450)
    }
    if (!e.ctrlKey && !e.metaKey) {
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? rect.height : 1
      const dy = e.shiftKey ? 0 : -e.deltaY * unit
      const dx = e.shiftKey ? -e.deltaY * unit : -e.deltaX * unit
      if (!dx && !dy) return
      applyView({ x: cur.x + dx, y: cur.y + dy, k: cur.k })
      flushView()
      return
    }
    const mx = e.clientX - rect.left
    const my = e.clientY - rect.top
    const factor = e.deltaY < 0 ? 1.08 : 1 / 1.08
    // 统一缩放范围 0.2-2.2（与快捷键缩放一致，P2-4）
    const k = Math.min(2.2, Math.max(0.2, cur.k * factor))
    const scale = k / cur.k
    applyView({ x: mx - (mx - cur.x) * scale, y: my - (my - cur.y) * scale, k })
    flushView()
  }

  /* ---------- 通用的窗口级拖拽 ---------- */
  const dragWithWindow = (
    onMove: (ev: PointerEvent) => void,
    onEnd: () => void
  ): void => {
    let done = false
    let pressedAt = Date.now()
    const finish = (): void => {
      if (done) return
      done = true
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      window.removeEventListener('blur', finish)
      onEnd()
    }
    const move = (ev: PointerEvent): void => {
      // 指针已经松开（松开事件被视频控件/系统吃掉时）立即收尾，避免节点黏在鼠标上。
      // 但必须滞后确认：真实拖动中偶发的 buttons=0 单帧（高回报率鼠标、跨元素、窗口边缘）不能算松手，
      // 否则拖动会在半路被误判结束，节点当场停在原地，看起来就是「脱离指针不跟手」。
      if (ev.buttons === 0) {
        if (Date.now() - pressedAt > 220) {
          finish()
          return
        }
      } else {
        pressedAt = Date.now()
      }
      onMove(ev)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
    window.addEventListener('blur', finish)
    // 兜底：pointerup 被 shadow DOM / 合成事件吞掉时，click 捕获阶段也能收尾
    const clickFinish = (): void => {
      window.removeEventListener('click', clickFinish, true)
      finish()
    }
    window.addEventListener('click', clickFinish, true)
  }

  const startPan = (e: React.PointerEvent): void => {
    // 中键永远平移；抓手模式下左键也能平移
    const okMiddle = e.button === 1
    const okHand = toolMode === 'pan' && e.button === 0
    if (!okMiddle && !okHand) return
    e.preventDefault()
    if (animRef.current) {
      cancelAnimationFrame(animRef.current)
      animRef.current = null
    }
    setSelected(null)
    setMultiSelected(new Set())
    setAddMenu(null)
    const sx = e.clientX
    const sy = e.clientY
    const v0 = { ...view }
    dragWithWindow(
      (ev) => {
        const next = { ...v0, x: v0.x + (ev.clientX - sx), y: v0.y + (ev.clientY - sy) }
        setView(next)
        stateRef.current = { ...stateRef.current, view: next }
        placePanelAt(next)
      },
      () => persist(stateRef.current.nodes, stateRef.current.edges, stateRef.current.view)
    )
  }

  /** 左键在空白处拖动 = 框选节点 */
  const startMarquee = (e: React.PointerEvent): void => {
    if (e.button !== 0) return
    const rect = areaRef.current?.getBoundingClientRect()
    if (!rect) return
    const toCanvas = (ev: { clientX: number; clientY: number }): { x: number; y: number } => ({
      x: (ev.clientX - rect.left - view.x) / view.k,
      y: (ev.clientY - rect.top - view.y) / view.k
    })
    const p0 = toCanvas(e)
    setAddMenu(null)
    setSelected(null)
    setMultiSelected(new Set())
    setMarquee({ x1: p0.x, y1: p0.y, x2: p0.x, y2: p0.y })

    let moved = false
    let last = p0
    dragWithWindow(
      (ev) => {
        const p = toCanvas(ev)
        last = p
        if (Math.abs(p.x - p0.x) > 4 || Math.abs(p.y - p0.y) > 4) moved = true
        setMarquee({ x1: p0.x, y1: p0.y, x2: p.x, y2: p.y })
      },
      () => {
        setMarquee(null)
        if (!moved) return
        const minX = Math.min(p0.x, last.x)
        const maxX = Math.max(p0.x, last.x)
        const minY = Math.min(p0.y, last.y)
        const maxY = Math.max(p0.y, last.y)
        const hits = stateRef.current.nodes.filter(
          (n) => n.x < maxX && n.x + n.w > minX && n.y < maxY && n.y + n.h > minY
        )
        if (hits.length) {
          setMultiSelected(new Set(hits.map((n) => n.id)))
          // 框选只更新多选集合，不弹设置卡片
          setSelected(null)
        }
      }
    )
  }

  /** 批量删除 */
  const deleteNodes = (ids: string[]): void => {
    if (!ids.length) return
    pushHistory()
    const set = new Set(ids)
    setEdges((prev) => {
      const next = prev.filter((e) => !set.has(e.from) && !set.has(e.to))
      stateRef.current = { ...stateRef.current, edges: next }
      return next
    })
    commit((l) => l.filter((n) => !ids.includes(n.id)))
    setMultiSelected(new Set())
    setSelected(null)
  }

  /** 拖动结束后抑制紧随其后的那一下 click；600ms 兜底复位，避免标志残留把后面的正常点击吃掉 */
  const armClickSuppress = (): void => {
    suppressClickRef.current = true
    window.setTimeout(() => {
      suppressClickRef.current = false
    }, 600)
  }

  /** 拖动一批节点的公共实现。
   *  拖动期**完全不走 React**：只写节点 DOM 的 transform 与连线的 d（GPU/Canvas 层），
   *  组框由成员 bbox 派生，也每帧重算尺寸，否则框会「松手才跳到新位置」；
   *  松手时一次性写回坐标并落盘。 */
  const dragMany = (
    e: React.PointerEvent,
    ids: Set<string>,
    opts: { pointerEl?: HTMLElement | null; onClick?: () => void }
  ): void => {
    const sx = e.clientX
    const sy = e.clientY
    let moved = false
    let dx = 0
    let dy = 0
    /** 按下时的坐标快照：拖动期间只做加法，不再读 state（状态可能被别处改写） */
    const baseById = new Map<string, CanvasNodeData>(
      stateRef.current.nodes.filter((n) => ids.has(n.id)).map((n) => [n.id, { ...n }])
    )
    /** 节点在拖动途中可能被 React 重新挂载（选中态切换、状态回填都会重建子树），
     *  一旦拿到的是脱离文档的旧元素，写进去的 transform 就没人看得见 —— 表现就是「节点脱离指针」。
     *  所以每次都验一次 isConnected，失效就重新查回来。 */
    const elCache = new Map<string, HTMLElement>()
    const resolveEl = (id: string): HTMLElement | null => {
      const hit = elCache.get(id)
      if (hit && hit.isConnected) return hit
      const q = (areaRef.current?.querySelector(`[data-node-id="${id}"]`) as HTMLElement) || null
      if (q) elCache.set(id, q)
      return q
    }
    /** 被移动的节点属于哪个组，那个组的框就得跟手：整组拖时框平移，只拖其中一个时框跟着伸缩 */
    const groupEls = new Map<string, HTMLElement>()
    for (const id of ids) {
      const gid = baseById.get(id)?.groupId
      if (!gid || groupEls.has(gid)) continue
      const gel = (areaRef.current?.querySelector(`[data-group-id="${gid}"]`) as HTMLElement) || null
      if (gel) groupEls.set(gid, gel)
    }
    // 指针捕获：拖动期间即使划过 <video> 控件、其他节点或画布外沿，pointermove 也只送到这里
    try {
      opts.pointerEl?.setPointerCapture(e.pointerId)
    } catch {
      /* 合成事件或已捕获过，忽略 */
    }
    const prevUserSelect = document.body.style.userSelect
    document.body.style.userSelect = 'none'
    /** 只重绘「连着被移动节点」的边，其余边的位置没变，不用碰 */
    const relPaths: Array<{ el: SVGPathElement; from: string; to: string }> = []
    if (areaRef.current) {
      areaRef.current.querySelectorAll<SVGPathElement>('path[data-edge-id]').forEach((p) => {
        const eid = p.getAttribute('data-edge-id')
        const edge = edges.find((x) => x.id === eid)
        if (edge && (ids.has(edge.from) || ids.has(edge.to))) {
          relPaths.push({ el: p, from: edge.from, to: edge.to })
        }
      })
    }
    let paintId = 0
    const posNode = (id: string): CanvasNodeData | undefined => {
      const b = baseById.get(id)
      if (b) return { ...b, x: b.x + dx, y: b.y + dy }
      return stateRef.current.nodes.find((n) => n.id === id)
    }
    const paintGroupBoxes = (): void => {
      for (const [gid, el] of groupEls) {
        let x0 = Infinity
        let y0 = Infinity
        let x1 = -Infinity
        let y1 = -Infinity
        for (const n of stateRef.current.nodes) {
          if (n.groupId !== gid) continue
          const b = baseById.get(n.id)
          const nx = b ? b.x + dx : n.x
          const ny = b ? b.y + dy : n.y
          const nb = ny + NODE_HEAD + nodeVisH(n)
          if (nx < x0) x0 = nx
          if (ny < y0) y0 = ny
          if (nx + n.w > x1) x1 = nx + n.w
          if (nb > y1) y1 = nb
        }
        if (!isFinite(x0)) continue
        el.style.left = `${x0 - GROUP_PAD}px`
        el.style.top = `${y0 - GROUP_HEAD}px`
        el.style.width = `${x1 - x0 + GROUP_PAD * 2}px`
        el.style.height = `${y1 - y0 + GROUP_HEAD + GROUP_PAD}px`
      }
    }
    const paint = (): void => {
      paintId = 0
      for (const r of relPaths) {
        const a = posNode(r.from)
        const b = posNode(r.to)
        if (!a || !b) continue
        r.el.setAttribute('d', buildPath(portPos(a, 'right'), portPos(b, 'left')))
      }
      paintGroupBoxes()
    }
    dragWithWindow(
      (ev) => {
        // 缩放比例每帧取实时的：拖动途中滚轮缩放/键盘缩放改过 view.k，用按下时的旧值会让位移比例失真
        const kNow = stateRef.current.view.k || 1
        dx = (ev.clientX - sx) / kNow
        dy = (ev.clientY - sy) / kNow
        if (!moved && Math.abs(dx) < 4 && Math.abs(dy) < 4) return
        if (!moved) {
          moved = true
          // 一旦开拖就把设置卡片收起来（左键右键一致）
          setSelected(null)
          armClickSuppress()
        }
        for (const id of ids) {
          const el = resolveEl(id)
          if (!el) continue
          el.style.transform = `translate3d(${dx}px, ${dy}px, 0)`
          el.style.willChange = 'transform'
          // 拖起来的节点压在最上面，避免被别的节点盖住而看起来「丢了」
          el.style.zIndex = '999'
        }
        // 连线与组框用 rAF 合并，指针 200Hz 时也不会狂写 SVG
        if (!paintId) paintId = requestAnimationFrame(paint)
      },
      () => {
        if (paintId) {
          cancelAnimationFrame(paintId)
          paintId = 0
        }
        document.body.style.userSelect = prevUserSelect
        try {
          opts.pointerEl?.releasePointerCapture(e.pointerId)
        } catch {
          /* 已释放 */
        }
        if (!moved) {
          opts.onClick?.()
          return
        }
        paint()
        // 同一帧里：先把最终位置提交进 React（flushSync 保证 DOM 已更新到新坐标），
        // 再撤掉临时 transform。顺序反了会看到节点闪回起点或双倍位移。
        const finalList = stateRef.current.nodes.map((n) =>
          ids.has(n.id) ? { ...n, x: n.x + dx, y: n.y + dy } : n
        )
        flushSync(() => {
          setNodes(finalList)
        })
        stateRef.current = { ...stateRef.current, nodes: finalList }
        for (const id of ids) {
          const el = resolveEl(id)
          if (!el) continue
          el.style.transform = ''
          el.style.willChange = ''
          el.style.zIndex = ''
        }
        armClickSuppress()
        persist(finalList, stateRef.current.edges, stateRef.current.view)
      }
    )
  }

  const startNodeDrag = (e: React.PointerEvent, node: CanvasNodeData): void => {
    // 中键交给画布平移；左键/右键都能拖节点，右键只移动、不弹设置卡片
    if (e.button !== 0 && e.button !== 2) return
    const hit = e.target as HTMLElement
    if (hit.closest('video') || hit.closest('[data-nodrag]')) return
    e.stopPropagation()
    // 阻止文本选择/原生图片拖拽：否则拖动几千像素后会变成选字或 ghost image，指针事件被系统接管
    e.preventDefault()
    const rightBtn = e.button === 2
    if (rightBtn) e.preventDefault()

    // Alt + 拖动 = 复制一份并拖副本（Ctrl+Alt 同样）
    let target = node
    if (e.altKey) {
      pushHistory()
      const copy: CanvasNodeData = {
        ...JSON.parse(JSON.stringify(node)),
        id: uid('n'),
        x: node.x + 26,
        y: node.y + 26,
        seq: nextSeq(nodes),
        assetPath: undefined,
        assetName: undefined,
        assetWidth: undefined,
        assetHeight: undefined,
        status: 'idle',
        progress: 0
      }
      commit((l) => [...l, copy])
      target = copy
    }

    // 不在这里选中：等松手确认没有拖动再弹面板，拖动过程中面板保持关闭
    if (rightBtn) setSelected(null)
    /** 一起移动的只有「自身 + 多选集」：组不再给拖动节点兜底 ——
     *  要整组动就拖组的标题栏，这样组内节点还能各自摆位置。 */
    const movingIds = new Set<string>([target.id])
    if (multiSelected.size > 1 && multiSelected.has(node.id)) for (const id of multiSelected) movingIds.add(id)
    dragMany(e, movingIds, {
      pointerEl: (areaRef.current?.querySelector(`[data-node-id="${target.id}"]`) as HTMLElement) || null,
      onClick: () => {
        // 纯点击（无拖动）才弹面板：视频节点切到选中态（显示原生控件），其余节点普通选中
        if (!rightBtn) setSelected(target.id)
      }
    })
  }

  /** 拖组的标题栏：组内节点与组框同一帧位移，框不会滞后；只点一下等于选中全组 */
  const startGroupDrag = (e: React.PointerEvent, gid: string): void => {
    if (e.button !== 0) return
    e.stopPropagation()
    e.preventDefault()
    const members = stateRef.current.nodes.filter((n) => n.groupId === gid)
    if (!members.length) return
    // 双击进改名：pointerdown 上的 preventDefault 会吃掉 dblclick，只能自己按时间差认双击
    const now = Date.now()
    const last = lastGroupTapRef.current
    lastGroupTapRef.current = { id: gid, t: now }
    if (last.id === gid && now - last.t < 320) {
      setGroupRename({ id: gid, text: members[0].groupName ?? '' })
      return
    }
    const ids = new Set(members.map((n) => n.id))
    dragMany(e, ids, {
      pointerEl: e.currentTarget as HTMLElement,
      onClick: () => setMultiSelected(ids)
    })
  }

  const startLink = (node: CanvasNodeData, side: 'left' | 'right', e: React.PointerEvent): void => {
    const area = areaRef.current
    if (!area) return
    const handleEl = e.currentTarget as HTMLElement | null
    e.preventDefault()
    e.stopPropagation()

    const pid = e.pointerId
    const downX = e.clientX
    const downY = e.clientY
    let done = false
    let moved = false
    linkDoneRef.current = false
    linkPtRef.current = { x: e.clientX, y: e.clientY }
    setLinking({ from: node.id, side })

    /**
     * 画布区内的屏幕坐标画线。
     * 起点每帧用 stateRef 里最新的 view 重算 —— 拖线途中缩放/平移时，起点跟着节点走，不会错位；
     * 终点直接用 clientX/Y，除以/乘以任何东西都不需要，天然免疫坐标误差。
     */
    const draw = (): void => {
      const path = linkRef.current
      const pt = linkPtRef.current
      if (!path || !pt) return
      const v = stateRef.current.view
      const live = stateRef.current.nodes.find((n) => n.id === node.id) ?? node
      const p0 = portPos(live, side)
      const rect = area.getBoundingClientRect()
      path.setAttribute(
        'd',
        draftLinkPath(
          { x: p0.x * v.k + v.x, y: p0.y * v.k + v.y },
          { x: pt.x - rect.left, y: pt.y - rect.top }
        )
      )
    }

    // rAF 兜底：真机上一帧 pointermove 可能被合成器合并/丢弃（高刷屏、拖出窗口、系统弹窗），
    // 只靠事件驱动会出现「线卡在半路不动」。这里每帧都把线重画到最新指针位置。
    const tick = (): void => {
      if (linkDoneRef.current) return
      draw()
      linkRafRef.current = requestAnimationFrame(tick)
    }
    linkRafRef.current = requestAnimationFrame(tick)

    // 指针捕获：拖出窗口边界（或划过 iframe / 原生控件）时 pointermove 仍然回到这个端口按钮，
    // 不会出现「拖快了线头直接失联」。
    try {
      handleEl?.setPointerCapture(pid)
    } catch {
      /* 部分环境不支持 pointer capture，window 监听仍能兜底 */
    }

    let move: (ev: PointerEvent) => void
    let up: (ev: PointerEvent) => void
    let cancel: () => void

    const stop = (): void => {
      done = true
      linkDoneRef.current = true
      if (linkRafRef.current) cancelAnimationFrame(linkRafRef.current)
      linkRafRef.current = 0
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('blur', cancel)
      // 这条 path 的 d 是命令式写的（React 不知道它），松手必须自己擦掉，否则会留一条死线
      try {
        linkRef.current?.setAttribute('d', '')
      } catch {
        /* ignore */
      }
      try {
        handleEl?.releasePointerCapture(pid)
      } catch {
        /* ignore */
      }
    }

    const finish = (ev?: PointerEvent, cancelled = false): void => {
      if (done) return
      stop()
      setLinking(null)
      if (cancelled) return

      const cx = ev?.clientX ?? linkPtRef.current?.x ?? downX
      const cy = ev?.clientY ?? linkPtRef.current?.y ?? downY
      const el = document.elementFromPoint(cx, cy) as HTMLElement | null
      const host = el?.closest('[data-node-id]') as HTMLElement | null
      const targetId = host?.dataset.nodeId

      if (targetId && targetId !== node.id) {
        const from = side === 'right' ? node.id : targetId
        const to = side === 'right' ? targetId : node.id
        // 环路防护：A→B 已存在时禁止 B→A
        if (stateRef.current.edges.some((x) => x.from === to && x.to === from)) {
          toast('已存在反向连线，会形成环路，已阻止', 'warn')
          return
        }
        // 连线语义：资源节点→生成节点 = input；其余（产物→衍生）= lineage
        const fromNode = stateRef.current.nodes.find((n) => n.id === from)
        const isInput = !!fromNode && resourceKindOf(fromNode) !== null
        // 对比节点第一次接进素材：按这份素材的比例定节点尺寸，免得竖屏内容被默认的 340×211 裁掉
        const targetNode = stateRef.current.nodes.find((n) => n.id === targetId)
        if (targetNode?.kind === 'compare' && fromNode?.assetPath) {
          const inCount = stateRef.current.edges.filter((x) => x.to === targetId).length
          const cmp = targetNode.compare ?? {}
          if (inCount === 0 && !cmp.a && !cmp.b) {
            void probeMediaSize(fromNode.assetPath).then((s) => {
              if (!s) return
              const fit = fitNodeSize(s.w, s.h)
              patchNode(targetId, { w: fit.w, h: fit.h })
            })
          }
        }
        pushHistory()
        setEdges((prev) => {
          if (prev.some((x) => x.from === from && x.to === to)) return prev
          const next: Edge[] = [...prev, { id: uid('e'), from, to, kind: isInput ? 'input' : 'lineage' }]
          stateRef.current = { ...stateRef.current, edges: next }
          persist(stateRef.current.nodes, next, stateRef.current.view)
          return next
        })
        toast(isInput ? '已连接（参考输入）' : '已连接（生成谱系）', 'ok')
        return
      }

      const rect = area.getBoundingClientRect()
      const v = stateRef.current.view
      const onCanvas = !!el?.closest('.canvas-dots') && !host && !el?.closest('[data-panel]')
      // 只是点了一下端口（没有拖）不该弹「新建节点」菜单
      if (onCanvas && moved) {
        setPendingPoint({ x: (cx - rect.left - v.x) / v.k, y: (cy - rect.top - v.y) / v.k })
        setAddMenu({ x: cx, y: cy, link: { from: node.id, side } })
      }
    }

    // 事件只负责更新「指针在哪」，画由 rAF 统一做：不会因为丢帧停在旧位置
    move = (ev: PointerEvent): void => {
      if (ev.buttons === 0) {
        // 松开事件被节点/系统吞掉时，用这一帧的位置收尾
        linkPtRef.current = { x: ev.clientX, y: ev.clientY }
        finish(ev)
        return
      }
      linkPtRef.current = { x: ev.clientX, y: ev.clientY }
      if (Math.abs(ev.clientX - downX) > 3 || Math.abs(ev.clientY - downY) > 3) moved = true
      draw()
    }
    up = (ev: PointerEvent): void => {
      linkPtRef.current = { x: ev.clientX, y: ev.clientY }
      finish(ev)
    }
    cancel = (): void => finish(undefined, true)

    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('blur', cancel)
  }

  const removeEdge = (id: string): void => {
    // 断线是双击误触率最高的操作，必须先记快照，否则 Ctrl+Z 救不回来
    pushHistory()
    setEdges((prev) => {
      const next = prev.filter((e) => e.id !== id)
      stateRef.current = { ...stateRef.current, edges: next }
      persist(stateRef.current.nodes, next, stateRef.current.view)
      return next
    })
  }

  /** React Flow 连线落下：沿用旧画布的连线语义（资源节点→生成节点=input，其余=lineage）与环路保护 */
  const connectFlow = (from: string, to: string): void => {
    if (!from || !to || from === to) return
    const fromNode = stateRef.current.nodes.find((n) => n.id === from)
    const targetNode = stateRef.current.nodes.find((n) => n.id === to)
    if (!fromNode || !targetNode) return
    if (stateRef.current.edges.some((x) => x.from === to && x.to === from)) {
      toast('已存在反向连线，会形成环路，已阻止', 'warn')
      return
    }
    if (stateRef.current.edges.some((x) => x.from === from && x.to === to)) {
      toast('这两个节点已经连过了', 'warn')
      return
    }
    // 对比节点第一次接进素材：按这份素材的比例定节点尺寸，免得竖屏内容被默认框裁掉
    if (targetNode.kind === 'compare' && fromNode.assetPath) {
      const inCount = stateRef.current.edges.filter((x) => x.to === to).length
      const cmp = targetNode.compare ?? {}
      if (inCount === 0 && !cmp.a && !cmp.b) {
        void probeMediaSize(fromNode.assetPath).then((s) => {
          if (!s) return
          const fit = fitNodeSize(s.w, s.h)
          patchNode(to, { w: fit.w, h: fit.h })
        })
      }
    }
    const isInput = resourceKindOf(fromNode) !== null
    pushHistory()
    setEdges((prev) => {
      if (prev.some((x) => x.from === from && x.to === to)) return prev
      const next: Edge[] = [...prev, { id: uid('e'), from, to, kind: isInput ? 'input' : 'lineage' }]
      stateRef.current = { ...stateRef.current, edges: next }
      persist(stateRef.current.nodes, next, stateRef.current.view)
      return next
    })
    toast(isInput ? '已连接（参考输入）' : '已连接（生成谱系）', 'ok')
  }

  /* ---------- 节点操作 ---------- */
  const spawn = (
    kind: NodeKind,
    at?: { x: number; y: number },
    link?: { from: string; side: 'left' | 'right' }
  ): CanvasNodeData => {
    const rect = areaRef.current?.getBoundingClientRect()
    const cascade = (nodes.length % 6) * 46
    const curView = stateRef.current.view
    const pos = at ?? {
      x: ((rect?.width ?? 900) / 2 - curView.x) / curView.k - 160 + cascade,
      y: ((rect?.height ?? 700) / 2 - curView.y) / curView.k - 120 + cascade
    }
    const c = config?.comfy
    const seq = nextSeq(nodes)
    const base: CanvasNodeData = {
      id: uid('n'),
      kind,
      x: pos.x,
      y: pos.y,
      w: WIDTH(kind),
      h: WIDTH(kind) * RATIO(kind),
      seq,
      status: 'idle'
    }
    if (kind === 'image') base.image = defaultImageData(c)
    if (kind === 'fork') {
      // fork 家族：提示词与 H3 图片节点同一个字段，参数只留家族关心的几项（底模在面板里选）
      base.image = defaultImageData(c)
      base.tela = { steps: 25, cfg: 2.5, seed: -1, sizeW: 1024, sizeH: 1024, accelerate: true, recipeParams: {} }
    }
    if (kind === 'video') base.video = defaultVideoData(c)
    if (kind === 'swap') {
      // 换人默认档位：经典 Ref2VA + 5 秒试片 + 保留原背景。先花十几分钟验证像不像，再跑全长
      base.video = defaultVideoData(c)
      base.tela = { submode: 'ref2va', swapDurMode: 'preview_5s', swapKeepBg: true, swapBlurMode: 'none', seconds: 5, aspect: 'auto' }
    }
    if (kind === 'text' || kind === 'script') base.text = ''
    if (kind === 'compare') base.compare = {}
    if (kind === 'config') {
      base.text = ''
      base.genMode = 'video'
      base.genCount = 1
    }
    pushHistory()
    commit((l) => [...l, base])
    setMultiSelected(new Set())
    setSelected(base.id)
    setAddMenu(null)

    // 从连接点拖到空白处再创建节点 → 自动建立连线（语义：资源→生成节点 = input；拖出方向决定 from/to）
    if (link) {
      const from = link.side === 'right' ? link.from : base.id
      const to = link.side === 'right' ? base.id : link.from
      const fromNode = stateRef.current.nodes.find((n) => n.id === from)
      const isInput = !!fromNode && resourceKindOf(fromNode) !== null
      setEdges((prev) => {
        const next: Edge[] = [...prev, { id: uid('e'), from, to, kind: isInput ? 'input' : 'lineage' }]
        stateRef.current = { ...stateRef.current, edges: next }
        persist(stateRef.current.nodes, next, stateRef.current.view)
        return next
      })
    }
    return base
  }

  /* ---------- 对比节点：A/B 两份素材 ---------- */
  /** 填某一侧的素材；两边本来都空时按新素材比例定节点尺寸，之后换素材不再跳变 */
  const fillCompare = (nodeId: string, slot: 'a' | 'b', path: string): void => {
    const live = stateRef.current.nodes.find((x) => x.id === nodeId)
    if (!live) return
    const name = path.split(/[\\/]/).pop() ?? '素材'
    const prev = live.compare ?? {}
    const hadAny = !!(prev.a || prev.b)
    patchNode(nodeId, { compare: slot === 'a' ? { ...prev, a: path, aName: name } : { ...prev, b: path, bName: name } })
    if (hadAny) return
    void probeMediaSize(path).then((size) => {
      if (!size) return
      const fit = fitNodeSize(size.w, size.h)
      patchNode(nodeId, { w: fit.w, h: fit.h })
    })
  }

  const pickCompareMedia = async (nodeId: string, slot: 'a' | 'b'): Promise<void> => {
    const picked = await window.api.system.openFile({
      multi: false,
      filters: [
        { name: '图片或视频', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif', 'mp4', 'mov', 'webm', 'mkv'] }
      ]
    })
    if (!picked[0]) return
    fillCompare(nodeId, slot, picked[0])
  }

  /* ---------- 从系统直接拖入图片 / 视频 ---------- */
  const [dropHot, setDropHot] = useState(false)
  const onCanvasDragOver = (e: React.DragEvent): void => {
    const types = e.dataTransfer?.types ?? []
    // Files = 系统文件；application/x-h3-asset = 项目素材；application/x-h3-library-path = 全局库素材
    if (
      !types.includes('Files') &&
      !types.includes('application/x-h3-asset') &&
      !types.includes('application/x-h3-library-path')
    )
      return
    // 不 preventDefault 的话浏览器会拒收，画布拿不到 drop
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
    if (!dropHot) setDropHot(true)
  }
  const onCanvasDragLeave = (e: React.DragEvent): void => {
    if (e.currentTarget === e.target) setDropHot(false)
  }
  /** 落点即节点位置；同一次拖多个文件按 34px 阶梯错开，不叠成一坨 */
  const onCanvasDrop = (e: React.DragEvent): void => {
    e.preventDefault()
    setDropHot(false)
    const rect = areaRef.current?.getBoundingClientRect()
    if (!rect) return
    const curView = stateRef.current.view
    const dropAt = (dx = 0, dy = 0): { x: number; y: number } => ({
      x: (e.clientX - rect.left - curView.x) / curView.k + dx,
      y: (e.clientY - rect.top - curView.y) / curView.k + dy
    })

    // 落在已有的对比节点上 → 填进 A/B，不再新建节点（标题也算命中区）
    const wx = (e.clientX - rect.left - curView.x) / curView.k
    const wy = (e.clientY - rect.top - curView.y) / curView.k
    const hitCompare = nodes.find(
      (n) => n.kind === 'compare' && wx >= n.x && wx <= n.x + n.w && wy >= n.y - 28 && wy <= n.y + (n.h || n.w * RATIO('compare'))
    )
    if (hitCompare) {
      const dropAssetId = e.dataTransfer?.getData('application/x-h3-asset') ?? ''
      const dropLibraryPath = e.dataTransfer?.getData('application/x-h3-library-path') ?? ''
      let path = ''
      if (dropAssetId) {
        path = assets.find((x) => x.id === dropAssetId)?.filePath ?? ''
      } else if (dropLibraryPath) {
        path = dropLibraryPath
      } else {
        for (const f of Array.from(e.dataTransfer?.files ?? [])) {
          const p = window.api.system.pathForFile(f)
          if (p && (IMAGE_EXT.test(p) || VIDEO_EXT.test(p))) {
            path = p
            break
          }
        }
      }
      if (!path) {
        toast('没读到素材路径：先用「上传」按钮添加', 'warn')
        return
      }
      const slot: 'a' | 'b' = hitCompare.compare?.a ? 'b' : 'a'
      fillCompare(hitCompare.id, slot, path)
      toast(`已填入对比节点的 ${slot.toUpperCase()}`, 'ok')
      return
    }

    // 全局素材库拖入：路径已经是库内托管副本，直接落节点，不依赖当前项目 assets 索引。
    const libraryPath = e.dataTransfer?.getData('application/x-h3-library-path') ?? ''
    if (libraryPath) {
      const isVideo = VIDEO_EXT.test(libraryPath)
      const isImage = IMAGE_EXT.test(libraryPath)
      const isAudio = /\.(mp3|wav|flac|m4a|ogg)$/i.test(libraryPath)
      const nodeKind: NodeKind = isVideo ? 'video' : isImage ? 'image' : isAudio ? 'audio' : 'asset'
      const n = spawn(nodeKind, dropAt())
      patchNode(n.id, { assetPath: libraryPath, assetName: libraryPath.split(/[\\/]/).pop() ?? '全局素材' })
      if (isImage || isVideo) {
        void probeMediaSize(libraryPath).then((size) => {
          if (!size) return
          const fit = fitNodeSize(size.w, size.h)
          patchNode(n.id, {
            assetWidth: size.w,
            assetHeight: size.h,
            w: fit.w,
            h: fit.h,
            tela: { ...(n.tela ?? {}), aspect: aspectOf(size.w, size.h) }
          })
        })
      }
      toast('已从全局素材库拖入', 'ok')
      return
    }

    // 素材广场拖入：按素材类型落成对应节点（图片/视频/音频/文本/其他）
    const assetId = e.dataTransfer?.getData('application/x-h3-asset') ?? ''
    if (assetId) {
      const a = assets.find((x) => x.id === assetId)
      if (!a) {
        toast('素材库里找不到这条素材了', 'warn')
        return
      }
      const kind: NodeKind =
        a.kind === 'video'
          ? 'video'
          : a.kind === 'audio'
            ? 'audio'
            : a.kind === 'text'
              ? 'text'
              : a.kind === 'image'
                ? 'image'
                : 'asset'
      const n = spawn(kind, dropAt())
      patchNode(n.id, { assetPath: a.filePath, assetName: a.fileName })
      const applySize = (w: number, h: number): void => {
        const fit = fitNodeSize(w, h)
        patchNode(n.id, {
          assetWidth: w,
          assetHeight: h,
          w: fit.w,
          h: fit.h,
          tela: { ...(n.tela ?? {}), aspect: aspectOf(w, h) }
        })
      }
      if (a.width && a.height) applySize(a.width, a.height)
      else void probeMediaSize(a.filePath).then((size) => (size ? applySize(size.w, size.h) : undefined))
      toast(`已从素材广场拖入「${a.fileName}」`, 'ok')
      return
    }

    const files = Array.from(e.dataTransfer?.files ?? [])
    if (!files.length) return
    let placed = 0
    for (const f of files) {
      const path = window.api.system.pathForFile(f)
      if (!path) continue
      const isVideo = VIDEO_EXT.test(path)
      const isImage = IMAGE_EXT.test(path)
      if (!isVideo && !isImage) continue
      const n = spawn(isVideo ? 'video' : 'image', dropAt(placed * 34, placed * 34))
      patchNode(n.id, { assetPath: path, assetName: path.split(/[\\/]/).pop() ?? '素材' })
      void probeMediaSize(path).then((size) => {
        if (!size) return
        const fit = fitNodeSize(size.w, size.h)
        const live = stateRef.current.nodes.find((x) => x.id === n.id)
        patchNode(n.id, {
          assetWidth: size.w,
          assetHeight: size.h,
          w: fit.w,
          h: fit.h,
          tela: { ...(live?.tela ?? {}), aspect: aspectOf(size.w, size.h) }
        })
      })
      placed++
    }
    if (placed) toast(`已拖入 ${placed} 个素材`, 'ok')
    else toast('没读到文件路径：先用「素材导入」按钮添加', 'warn')
  }

  /** 整理画布：按连线依赖分层，从左到右排列 */
  const autoLayout = (): void => {
    if (!nodes.length) return
    pushHistory()
    const indeg = new Map<string, number>()
    nodes.forEach((n) => indeg.set(n.id, 0))
    edges.forEach((e) => indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1))

    const level = new Map<string, number>()
    const queue = nodes.filter((n) => (indeg.get(n.id) ?? 0) === 0).map((n) => n.id)
    queue.forEach((id) => level.set(id, 0))
    let guard = 0
    while (queue.length && guard++ < 5000) {
      const id = queue.shift() as string
      const lv = level.get(id) ?? 0
      for (const e of edges.filter((x) => x.from === id)) {
        const cur = level.get(e.to)
        if (cur === undefined || cur <= lv) {
          level.set(e.to, lv + 1)
          queue.push(e.to)
        }
      }
    }
    nodes.forEach((n) => {
      if (!level.has(n.id)) level.set(n.id, 0)
    })

    const COL = 420
    const ROW = 40
    const byLevel = new Map<number, CanvasNodeData[]>()
    nodes.forEach((n) => {
      const lv = level.get(n.id) ?? 0
      if (!byLevel.has(lv)) byLevel.set(lv, [])
      byLevel.get(lv)!.push(n)
    })
    const pos = new Map<string, { x: number; y: number }>()
    for (const [lv, list] of [...byLevel.entries()].sort((a, b) => a[0] - b[0])) {
      let y = 80
      list.forEach((n) => {
        pos.set(n.id, { x: 80 + lv * COL, y })
        y += n.h + ROW
      })
    }
    commit((list) => list.map((n) => ({ ...n, ...(pos.get(n.id) ?? {}) })))
    toast('画布已整理', 'ok')
  }

  const deleteNode = (id: string): void => {
    pushHistory()
    setEdges((prev) => {
      const next = prev.filter((e) => e.from !== id && e.to !== id)
      stateRef.current = { ...stateRef.current, edges: next }
      return next
    })
    commit((l) => l.filter((n) => n.id !== id))
    setMultiSelected(new Set())
    setSelected(null)
  }

  const duplicateNode = (node: CanvasNodeData): void => {
    pushHistory()
    const copy: CanvasNodeData = {
      ...JSON.parse(JSON.stringify(node)),
      id: uid('n'),
      x: node.x + 40,
      y: node.y + 40,
      seq: nextSeq(nodes),
      assetPath: undefined,
      assetName: undefined,
      assetWidth: undefined,
      assetHeight: undefined,
      status: 'idle',
      progress: 0
    }
    commit((l) => [...l, copy])
    setMultiSelected(new Set())
    setSelected(copy.id)
  }

  /** 多角度：固定提示词/参考，换 3 个新 seed 连出变体节点（LibTV「多角度」语义） */
  const multiAngle = async (sourceId: string): Promise<void> => {
    const src = nodes.find((n) => n.id === sourceId)
    if (!src || !(src.image || src.video)) return toast('先让节点有提示词再用多角度', 'warn')
    pushHistory()
    const variants: CanvasNodeData[] = []
    for (let i = 0; i < 3; i++) {
      const base = JSON.parse(JSON.stringify(src)) as CanvasNodeData
      variants.push({
        ...base,
        id: uid('n'),
        x: src.x + src.w + 60 + (i % 2) * (src.w + 30),
        y: src.y + Math.floor(i / 2) * (src.h + 30),
        seq: nextSeq(nodes) + i,
        status: 'idle',
        progress: 0,
        error: undefined,
        jobId: undefined,
        assetPath: undefined,
        assetName: undefined,
        assetWidth: undefined,
        assetHeight: undefined,
        ...(base.image ? { image: { ...base.image, seed: Math.floor(Math.random() * 2147483647) } } : {}),
        ...(base.video ? { video: { ...base.video, seed: Math.floor(Math.random() * 2147483647) } } : {})
      })
    }
    // 源节点 → 3 个变体自动连线（lineage 谱系：变体可沿谱系 retry 源配置）
    const newEdges: Edge[] = variants.map((v) => ({ id: uidEdge(), from: src.id, to: v.id, kind: 'lineage' }))
    commit((l) => [...l, ...variants])
    setEdges((prev) => {
      const next = [...prev, ...newEdges]
      stateRef.current = { ...stateRef.current, edges: next }
      persist(stateRef.current.nodes, next, stateRef.current.view)
      return next
    })
    toast('已生成 3 个变体节点（新 seed），可逐个生成', 'ok')
  }

  /**
   * 点击生成的一瞬间就把该节点的实时预览清掉（并清掉上一轮留在角标上的耗时/步数）：
   * 新任务从第一帧到第一帧之间，预览窗口是空的（显示占位文案），绝不显示上一次任务的残影。
   */
  const armGeneration = (nodeId: string): void => {
    clearPreview(nodeId)
    patchNode(nodeId, {
      status: 'running',
      progress: 0.02,
      error: undefined,
      genElapsedSec: undefined,
      genStepsTotal: undefined
    })
  }

  const runNode = async (nodeArg: CanvasNodeData): Promise<void> => {
    if (!projectId) return
    // 同一节点防连点：提交请求在途期间重复点击直接拦截，不并发起第二个任务
    if (submittingRef.current.has(nodeArg.id)) return toast('该节点正在提交中，请稍候', 'warn')
    // 后端在线状态只在启动时拉过一次：后端晚于画布启动或中途重启，内存里仍是离线。
    // 生成前先重新探一次，仍离线再提示，避免用户只看到「后端没启动」
    if (!tela?.online) {
      try {
        const s = await window.api.tela.status()
        useApp.getState().setTelaStatus(s)
        if (!s.online) {
          return toast(`Tela 后端未连接：${s.baseUrl ?? config?.tela.baseUrl ?? ''}（设置 → Tela 后端 查看启动状态）`, 'error')
        }
      } catch {
        return toast('Tela 后端未连接：请到「设置 → Tela 后端」查看启动状态', 'error')
      }
    }
    // 按 id 重新查最新节点（防止面板/撤销后引用陈旧快照）
    const node = nodes.find((n) => n.id === nodeArg.id) ?? nodeArg
    if (submittingRef.current.has(node.id)) return toast('该节点正在提交中，请稍候', 'warn')
    if (node.status === 'running') return toast('该节点正在生成中，请等当前任务完成', 'warn')
    // 对比节点只负责显示 A/B 两路结果，不产生新内容
    if (node.kind === 'compare') return toast('对比节点不参与生成：接两个结果进来对比即可', 'info')
    submittingRef.current.add(node.id)
    const releaseSubmit = (): void => {
      submittingRef.current.delete(node.id)
    }
    // 画面辅助预设（风格/构图/光影…）作为后缀追加到用户提示词之后：
    // 用户的主体与族裔描述（如“亚洲人/东亚女性”）优先占住文本编码窗口前段，预设只做风格修饰，不再抢在主体之前。
    const visionSuffix = buildVisionPrefix(node.vision).trim()
    // ── canvas-core 资源解析（infinite-canvas getGenerationResourceNodes 同构）──
    // 本节点作为资源流入 Config 时，复用 Config 的全部输入；否则用直连本节点的 input 资源
    const resources = getGenerationResourceNodes(node.id, nodes, edges)
    const resourcePaths = resources.filter((r) => r.assetPath).map((r) => r.assetPath as string)
    /** @ 引用素材路径（chip 顺序 = 参考图顺序，用户口径：并入参考图） */
    const mentionPaths = (node.mentions ?? []).map((m) => m.path).filter((p): p is string => !!p)
    /** 提示词里的 {{Image N}} 占位符去掉，正文才是模型提示词 */
    const stripPlaceholders = (s: string): string => s.replace(/\{\{(Image|Video|Audio|Mixed)\s+\d+\}\}/g, '').replace(/\s{2,}/g, ' ').trim()
    /** 参考图合并：上游资源 → @ chips → refs；上限 8（节点自身 assetPath 不再隐式并入） */
    const mergeRefs = (extra: string[]): string[] => mergeReferencePaths(resources.map((r) => ({ id: r.id, path: r.assetPath })), [...mentionPaths, ...extra])
    const upstreamNodes = resources

    // ── Tela 通道：节点 → Tela /api/generate/{video|image|swap}，任务事件回写节点 ──
    {
      if (
        node.kind !== 'image' &&
        node.kind !== 'fork' &&
        node.kind !== 'video' &&
        node.kind !== 'config' &&
        node.kind !== 'upscale' &&
        node.kind !== 'swap'
      ) {
        releaseSubmit()
        return toast('这个节点类型不需要生成', 'info')
      }
      // ── fork 引擎图片节点（MOSS-Image / Krea 2）：不管 H3 那套参数，只发底模+家族参数，
      //    主进程按底模判定家族后直连 fork 引擎（TelaService.runFork）──
      if (node.kind === 'fork') {
        const basePrompt = stripPlaceholders(node.image?.prompt ?? '').trim()
        if (!basePrompt) {
          releaseSubmit()
          return toast('请填写提示词', 'warn')
        }
        const ckpt = String((node.tela?.recipeParams ?? {})['checkpoint'] ?? '').trim()
        if (!ckpt) {
          releaseSubmit()
          return toast('请先选择底模（MOSS-Image / Qwen-Image 2.1 / Krea 2）', 'warn')
        }
        // 生成模式：t2i 文生图 / edit 参考改图（--ref）/ inpaint 图片原生局部重绘（--canvas + --mask + --denoise）
        const ckptBase = ckpt.split(/[\\/]/).pop() ?? ckpt
        const mossFork = /moss_image/i.test(ckptBase)
        const kreaFork = /krea[_\s-]?2/i.test(ckptBase)
        const forkMaxRefs = mossFork ? 1 : kreaFork ? 3 : 8
        const rawForkMode = node.tela?.forkMode
        const existingMaskPath = String(node.tela?.maskPath ?? '').trim()
        // 残留 inpaint 状态但没有遮罩文件时按文生图处理，与设置卡呈现一致
        const forkMode: 't2i' | 'edit' | 'inpaint' =
          rawForkMode === 'inpaint' && existingMaskPath ? 'inpaint' : rawForkMode === 'edit' ? 'edit' : 't2i'
        let sendW = Number(node.tela?.sizeW ?? 1024)
        let sendH = Number(node.tela?.sizeH ?? 1024)
        let canvasPath: string | undefined
        let maskPath: string | undefined
        let forkRefs: string[] = []
        if (forkMode === 'inpaint') {
          if (!node.assetPath) {
            releaseSubmit()
            return toast('局部重绘需要节点里先有一张图：先文生图/导入素材，或从上游接一张图', 'warn')
          }
          const mp = existingMaskPath
          canvasPath = node.assetPath
          maskPath = mp
          // 局部重绘跟随原图尺寸：宽高按 16 对齐（引擎要求），不按节点面板里上次选的档位
          const size =
            node.assetWidth && node.assetHeight
              ? { w: node.assetWidth, h: node.assetHeight }
              : await probeMediaSize(node.assetPath)
          if (size && size.w > 0 && size.h > 0) {
            sendW = Math.max(64, Math.round(size.w / 16) * 16)
            sendH = Math.max(64, Math.round(size.h / 16) * 16)
          }
        } else {
          // 改图参考图：与 H3 节点同一份 collectRefs（本节点内容 assetPath → 上游连线 → refs → @引用），
          // 去重、只留图片、候选收 8 张，实际下发按家族上限截断（MOSS 1 / Krea 3 / Qwen 8）。顺序就是 <image1…N>
          const refAll = collectRefs(node, resources, 8)
          const kept = (node.refPick ?? []).filter((p) => refAll.includes(p))
          const refPicked = kept.length ? refAll.filter((p) => kept.includes(p)) : refAll
          forkRefs = forkMode === 'edit' ? mergeReferencePaths([], refPicked).slice(0, forkMaxRefs) : []
          if (forkMode === 'edit' && !forkRefs.length) {
            releaseSubmit()
            return toast(`改图需要至少 1 张参考图（${mossFork ? 'MOSS' : kreaFork ? 'Krea 2' : 'Qwen'} 最多 ${forkMaxRefs} 张）：素材导入、上游连线，或本节点先出一张图`, 'warn')
          }
          // MOSS 参考改图按官方编辑预设跟随参考图约 1MP（宽高 16 对齐）；其余家族用面板所选档位
          if (forkMode === 'edit' && mossFork && forkRefs[0]) {
            const srcSize = await probeMediaSize(forkRefs[0])
            if (srcSize && srcSize.w > 0 && srcSize.h > 0) {
              const factor = Math.sqrt((1024 * 1024) / (srcSize.w * srcSize.h))
              sendW = Math.max(64, Math.round((srcSize.w * factor) / 16) * 16)
              sendH = Math.max(64, Math.round((srcSize.h * factor) / 16) * 16)
            }
          }
        }
        // 画面辅助：与 H3 同一份 buildVisionPrefix。文生图追加在提示词后面（预设只做风格修饰，
        // 不抢主体描述的前段窗口）；改图默认不拼——风格句会盖掉「保持原图」的指令，面板里勾了才拼
        const forkVision = forkMode === 'edit' && node.tela?.visionInEdit !== true ? '' : visionSuffix
        const forkPrompt = [basePrompt, forkVision].filter(Boolean).join(', ')
        // 不再按本机显存/内存预判分辨率上限或自动降档：真遇到 OOM / 主机内存不足时由 fork 引擎失败并把日志回传到任务错误中
        void window.api.promptHistory
          .add(projectId, { text: basePrompt, nodeId: node.id, kind: 'image' })
          .catch(() => undefined)
        try {
          armGeneration(node.id)
          const job = (await window.api.tela.generate({
            projectId,
            nodeId: node.id,
            // 走图片通道：主进程见到 fork 家族底模就改道 fork 引擎
            kind: 'image',
            prompt: forkPrompt,
            params: { ...(node.tela ?? {}), forkMode, sizeW: sendW, sizeH: sendH },
            refs: forkRefs,
            ...(canvasPath ? { canvasPath } : {}),
            ...(maskPath ? { maskPath } : {}),
            title: `MOSS/Qwen/Krea 图片节点 ${node.seq}`
          })) as Job
          jobNodeMap.current.set(job.id, node.id)
          patchNode(node.id, { jobId: job.id })
        } catch (e) {
          patchNode(node.id, { status: 'error', error: cleanApiError(e) })
        } finally {
          releaseSubmit()
        }
        return
      }
      // ── 人物替换节点：上游图片=角色图（第一张当 role_image）+ 上游视频=引导视频 → /api/generate/swap ──
      if (node.kind === 'swap') {
        const upImgs = resources.filter((r) => r.assetPath && r.kind === 'image')
        const guide = resources.find((r) => r.assetPath && r.kind === 'video')
        if (!guide?.assetPath) {
          releaseSubmit()
          return toast('人物替换需要上游连入一段视频：动作、镜头、背景都取自它', 'warn')
        }
        if (!upImgs.length) {
          releaseSubmit()
          return toast('人物替换需要上游连入角色参考图', 'warn')
        }
        // 主角色排第一（后端把 refs[0] 当 role_image），其余按面板顺序当额外参考；
        // 「哪张是角色、各自什么用途」统一由 swap-roles 判定，面板显示什么就发什么
        const plan = swapRolePlan(node.tela, upImgs)
        const role = upImgs.find((r) => r.id === plan.roleId) ?? upImgs[0]
        const extra = plan.extraIds
          .map((id) => upImgs.find((r) => r.id === id))
          .filter((r): r is CanvasNodeData => !!r?.assetPath)
        const refs = [role.assetPath as string, ...extra.map((r) => r.assetPath as string)].slice(0, 9)
        const swapPrompt = stripPlaceholders(node.video?.prompt ?? '').trim()
        if ((node.tela?.submode ?? 'ref2va') === 'viggle_edit' && !swapPrompt) {
          releaseSubmit()
          return toast('Viggle 视频编辑模式必须填写编辑指令', 'warn')
        }
        void window.api.promptHistory.add(projectId, { text: swapPrompt, nodeId: node.id, kind: 'video' }).catch(() => undefined)
        try {
          armGeneration(node.id)
          const job = (await window.api.tela.generate({
            projectId,
            nodeId: node.id,
            kind: 'swap',
            prompt: swapPrompt,
            // swapExtraRoles 跟着 refs 顺序一起下发（数组下标必须与 extra_ref_images 对齐）
            params: { ...(node.tela ?? {}), swapExtraRoles: plan.extraRoles.slice(0, Math.max(0, refs.length - 1)) },
            refs,
            videoFile: guide.assetPath,
            title: `人物替换 ${node.seq}`
          })) as Job
          jobNodeMap.current.set(job.id, node.id)
          patchNode(node.id, { jobId: job.id })
        } catch (e) {
          patchNode(node.id, { status: 'error', error: cleanApiError(e) })
        } finally {
          releaseSubmit()
        }
        return
      }
      // ── 超分节点：不吃提示词，只把上游的图/视频送去放大（Tela /api/generate/upscale）──
      if (node.kind === 'upscale') {
        // fork 图片节点在资源内核中归类为 image；不能再按 node.kind 写死白名单，否则面板看得到产物、提交却判无输入
        const input = resources.find(
          (r) => r.assetPath && (resourceKindOf(r) === 'image' || resourceKindOf(r) === 'video')
        )?.assetPath
        if (!input) {
          releaseSubmit()
          return toast('超分节点需要上游连入一张图片或一段视频', 'warn')
        }
        try {
          armGeneration(node.id)
          const job = (await window.api.tela.generate({
            projectId,
            nodeId: node.id,
            kind: 'upscale',
            prompt: '',
            params: { ...(node.tela ?? {}) },
            refs: [input],
            title: `超分节点 ${node.seq}`
          })) as Job
          jobNodeMap.current.set(job.id, node.id)
          patchNode(node.id, { jobId: job.id })
        } catch (e) {
          patchNode(node.id, { status: 'error', error: cleanApiError(e) })
        } finally {
          releaseSubmit()
        }
        return
      }
      const kind: 'video' | 'image' =
        node.kind === 'config' ? ((node.genMode ?? 'video') === 'image' ? 'image' : 'video') : node.kind === 'image' ? 'image' : 'video'
      const rawPrompt =
        node.kind === 'image'
          ? stripPlaceholders(node.image?.prompt ?? '')
          : node.kind === 'video'
            ? stripPlaceholders(node.video?.prompt ?? '')
            : (node.text ?? '')
      const latentDecodeInputs =
        node.kind === 'video' ? String((node.tela?.recipeParams ?? {})['latent_decode_inputs'] ?? '').trim() : ''
      if (!rawPrompt.trim() && !latentDecodeInputs) {
        releaseSubmit()
        return toast('请填写提示词', 'warn')
      }
      // 历史提示词：按项目留一份（上限 9999），面板右上角「历史提示词」可填回
      if (rawPrompt.trim()) void window.api.promptHistory.add(projectId, { text: rawPrompt, nodeId: node.id, kind }).catch(() => undefined)
      // 长视频：单窗约 8.7s、硬上限 22.1s。Tela 引擎自己不认 `||`（--prompt 原样进模型），
      // 真正决定分窗的是 --window-frames，所以这里只做提示，绝不改写用户提示词。
      let finalPrompt = rawPrompt.replace(/\s*\|\|\s*/g, ' ').trim()
      // 运镜预设：之前只存了 id 做选中态，prompt 从没进过模型，选了等于没选。
      // 这里把它作为尾部运动指令追加（影视提示词惯例：机位运动放在正文之后）。
      const motionPrompt =
        node.kind === 'video' ? (MOTION_PRESETS.find((m) => m.id === node.video?.motion)?.prompt ?? '') : ''
      if (motionPrompt) finalPrompt = `${finalPrompt} Camera move: ${motionPrompt}`
      if (kind === 'video') {
        const sec = Number(node.tela?.seconds ?? 5)
        const beats = suggestBeats(sec)
        if (beats > 1) toast(`时长 ${sec}s 将由 Tela 自动分 ${beats} 个窗口渲染`, 'info')
      }
      // 上游视频/音频要走各自的专用字段（videoFile / audioFile），不能混进参考图数组，
      // 否则 http 上传后会被当成 ref_image 塞给模型（甚至是第一张），生成必然跑偏
      const onlyImages = (list: string[]): string[] =>
        list.filter((p) => !!p && IMAGE_EXT.test(p) && !/\.gif$/i.test(p))
      let refs =
        node.kind === 'config'
          ? onlyImages(resourcePaths)
          : node.kind === 'video'
            ? onlyImages(mergeRefs([...(node.video?.refImages ?? []), ...(node.refs ?? [])]))
            : onlyImages(mergeRefs(node.refs ?? []))
      /**
       * 续拍的首帧软锁：尾帧已经以 `--first-frame` 强引导发出去了，不能再占一个参考槽。
       * 否则用户连进来的人物图会被挤到 `<Picture 2>`，提示词里的 `<Picture 1>` 静默改义。
       */
      const softFF = (node.tela?.softFirstFrame ?? '').trim()
      if (softFF) refs = refs.filter((p) => p !== softFF)
      // 音频节点只把选择的文件存在 refs[0]（没有 assetPath），不回退就永远是空音轨
      const audioRes = resources.find((r) => r.kind === 'audio')
      const audioFile = audioRes?.assetPath || (audioRes as { refs?: string[] } | undefined)?.refs?.[0] || undefined
      const videoFile = resources.find((r) => r.kind === 'video')?.assetPath
      // 局部重绘：节点上存过遮罩才走 inpaint，原图/原视频当 canvas 底板一并上传
      const inpaintMask = node.tela?.submode === 'inpaint' ? node.tela?.maskPath : undefined
      if (kind === 'image' && node.tela?.submode === 'inpaint') {
        if (!node.assetPath) {
          releaseSubmit()
          return toast('局部重绘需要先有节点当前图片，请先生成、导入或选择一张图片。', 'warn')
        }
        if (!inpaintMask) {
          releaseSubmit()
          return toast('请先点击「涂抹遮罩」并保存涂抹区域，或退出局部重绘后再生成。', 'warn')
        }
      }
      // 画幅自动识别：节点没手动定过 aspect 时，跟随首张参考图的真实比例（9:16 竖图不再被 16:9 裁）
      // 面板每一栏都是「节点值 ?? 设置里的默认值」显示的，所以这里必须先把默认值补齐：
      // 否则节点上没单独设过的项（尤其 steps / lora）会以空值发出去，后端按原生 25 步跑，
      // 面板显示 4 步 / 某个加速 LoRA，实际完全没生效。
      const gd = config?.gen
      /**
       * 视频与图片的像素档不是同一套：视频是 0.4/0.5/0.7/0.98/1.5/2.0（百万像素），
       * 图片是 4mp/8mp/16mp。以前两条都用 gd.mp（0.98），图片节点拿到的 0.98 后端查不到映射，
       * 会兜底成 1536x2720 —— 面板没选过像素档的图片节点，出来永远是竖图 4MP。
       */
      const imageMpAllowed = ['4mp', '8mp', '16mp']
      const fallbackMp = kind === 'image'
        ? (imageMpAllowed.includes(String(gd?.mp ?? '')) ? String(gd?.mp) : '4mp')
        : gd?.mp
      const genDefaults: Record<string, unknown> = gd
        ? {
            aspect: gd.aspect,
            mp: fallbackMp,
            seconds: gd.seconds,
            sampler: gd.sampler,
            steps: gd.steps,
            cfg: gd.cfg,
            lora: gd.lora,
            loraStrength: gd.loraStrength,
            seed: gd.seed,
            batchCount: gd.batchCount,
            batchSeedMode: gd.batchSeedMode,
            negative: gd.negative
          }
        : {}
      const nodeTela = node.tela ?? {}
      const hwRecipe = recipeParamsWithHardware(config?.hardwareProfile, nodeTela.recipeParams, kind)
      const params: Record<string, unknown> = {
        ...genDefaults,
        ...nodeTela,
        ...(Object.keys(hwRecipe).length ? { recipeParams: hwRecipe } : {})
      }
      // 生成配置节点的「张数」真正落到 batch_count（Tela 只在图像端消费，视频端忽略）
      if (kind === 'image' && Number(node.genCount) > 1) params.batchCount = Number(node.genCount)
      // 只有节点自己没定过画幅时才自动识别，别把用户/默认值显式选的画幅再改掉
      if (node.tela?.aspect === undefined) {
        // 局部重绘的底板是节点当前图，不一定在 node.refs 上游列表里；自动画幅要优先跟随它。
        const inpaintCanvasForAspect =
          kind === 'image' && inpaintMask && node.assetPath && IMAGE_EXT.test(node.assetPath)
            ? node.assetPath
            : ''
        const firstImage = inpaintCanvasForAspect || refs.find((p) => IMAGE_EXT.test(p))
        if (firstImage) {
          const size = await probeMediaSize(firstImage)
          if (size) {
            params.aspect = aspectOf(size.w, size.h)
            patchNode(node.id, { tela: { ...(node.tela ?? {}), aspect: params.aspect as string } })
          }
        }
      }
      if (kind === 'image' || kind === 'video') {
        // 开始生成前把节点框对齐到本次所选画幅：旧产物可能是 16:9，选 9:16 后它的 assetWidth/Height 还挂在节点上，
        // CanvasNode 会继续按旧比例算框 → 预览显示在旧框里。这里在提交前清掉旧尺寸并按所选比例复位节点框。
        const aspectStr = typeof params.aspect === 'string' ? params.aspect : ''
        const am = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(aspectStr)
        if (am) {
          const aw = Number(am[1])
          const ah = Number(am[2])
          if (aw > 0 && ah > 0) {
            const fitFrame = fitNodeSize(aw, ah)
            const liveNode = stateRef.current.nodes.find((n) => n.id === node.id)
            const wantAspect = aw / ah
            const oldAspect = liveNode?.assetWidth && liveNode?.assetHeight ? liveNode.assetWidth / liveNode.assetHeight : null
            const mismatch =
              !!liveNode &&
              (Math.abs(liveNode.w / liveNode.h - wantAspect) > 0.02 || (oldAspect !== null && Math.abs(oldAspect - wantAspect) > 0.02))
            if (mismatch) {
              patchNode(node.id, { w: fitFrame.w, h: fitFrame.h, assetWidth: undefined, assetHeight: undefined })
            }
          }
        }
      }
      if (kind === 'video') {
        const sub = String((params as { submode?: string }).submode ?? '')
        const wantsMulti = sub === 'multiref' || /<Picture\s*\d+>|<Subject\s*\d+>/i.test(finalPrompt)
        if (wantsMulti && refs.length === 0) {
          releaseSubmit()
          return toast(
            '多参模式需要参考素材：上游图片还没生成出图片（或没有连入带图片的节点）。请先运行上游资产图节点，生成完成后再回来运行这个视频节点',
            'warn'
          )
        }
      }
      try {
        armGeneration(node.id)
        const job = (await window.api.tela.generate({
          projectId,
          nodeId: node.id,
          kind,
          prompt: visionSuffix ? `${finalPrompt} ${visionSuffix}` : finalPrompt,
          params,
          refs,
          audioFile,
          videoFile,
          canvasPath: inpaintMask ? node.assetPath : undefined,
          maskPath: inpaintMask,
          title: `${node.kind === 'video' ? '视频' : node.kind === 'image' ? '图片' : '配置'}节点 ${node.seq}`
        })) as Job
        jobNodeMap.current.set(job.id, node.id)
        patchNode(node.id, { jobId: job.id })
      } catch (e) {
        patchNode(node.id, { status: 'error', error: cleanApiError(e) })
      } finally {
        releaseSubmit()
      }
      return
    }

    // ── Config 枢纽（infinite-canvas 内核）：自身无参数面板，聚合 input 资源，
    //    用 genMode 派发内置工作流，产物以 lineage 连线落到新节点 ──
  }

  /** 画布 Agent 指令执行：协议层已做白名单，这里只校验节点存在性与节点类型 */
  const applyAgentOps = async (ops: AgentOp[]): Promise<{ applied: number; errors: string[] }> => {
    const errors: string[] = []
    let applied = 0
    if (!ops.length) return { applied, errors }
    pushHistory()
    const list = ops.slice(0, 20)
    for (const op of list) {
      const cur = stateRef.current.nodes
      const node = 'nodeId' in op ? cur.find((n) => n.id === op.nodeId) : undefined
      try {
        if (op.op === 'set_prompt') {
          if (!node) {
            errors.push(`节点不存在：${op.nodeId}`)
            continue
          }
          if (node.kind === 'image' && node.image) patchNode(node.id, { image: { ...node.image, prompt: op.text } })
          else if (node.kind === 'video' && node.video) patchNode(node.id, { video: { ...node.video, prompt: op.text } })
          else if (node.kind === 'config' || node.kind === 'text' || node.kind === 'script') patchNode(node.id, { text: op.text })
          else {
            errors.push(`${node.kind} 节点没有提示词字段`)
            continue
          }
          applied++
          continue
        }
        if (op.op === 'set_tela') {
          if (!node) {
            errors.push(`节点不存在：${op.nodeId}`)
            continue
          }
          if (!['image', 'video', 'config', 'upscale'].includes(node.kind)) {
            errors.push(`${node.kind} 节点不支持生成参数`)
            continue
          }
          patchNode(node.id, { tela: { ...(node.tela ?? {}), ...op.patch } })
          applied++
          continue
        }
        if (op.op === 'set_vision') {
          if (!node) {
            errors.push(`节点不存在：${op.nodeId}`)
            continue
          }
          patchNode(node.id, { vision: { ...(node.vision ?? {}), [op.key]: op.value } })
          applied++
          continue
        }
        if (op.op === 'create_node') {
          if (op.kind === 'config' && !CONFIG_NODE_ENABLED) {
            errors.push('生成配置（枢纽）节点已停用')
            continue
          }
          const near = op.near ? cur.find((n) => n.id === op.near) : undefined
          const rect = areaRef.current?.getBoundingClientRect()
          const pos =
            op.x != null && op.y != null
              ? { x: op.x, y: op.y }
              : near
                ? { x: near.x + near.w + 80, y: near.y }
                : {
                    x: ((rect?.width ?? 900) / 2 - stateRef.current.view.x) / stateRef.current.view.k - 160,
                    y: ((rect?.height ?? 700) / 2 - stateRef.current.view.y) / stateRef.current.view.k - 120
                  }
          const c = config?.comfy
          const created: CanvasNodeData = {
            id: uid('n'),
            kind: op.kind,
            x: pos.x,
            y: pos.y,
            w: WIDTH(op.kind),
            h: WIDTH(op.kind) * RATIO(op.kind),
            seq: nextSeq(cur),
            status: 'idle'
          }
          if (op.kind === 'image') created.image = { ...defaultImageData(c), prompt: op.prompt ?? '' }
          if (op.kind === 'video') created.video = { ...defaultVideoData(c), prompt: op.prompt ?? '' }
          if (op.kind === 'swap') {
            created.video = { ...defaultVideoData(c), prompt: op.prompt ?? '' }
            created.tela = { submode: 'ref2va', swapDurMode: 'preview_5s', swapKeepBg: true, swapBlurMode: 'none', seconds: 5, aspect: 'auto' }
          }
          if (op.kind === 'text' || op.kind === 'script') created.text = op.prompt ?? ''
          if (op.kind === 'config') {
            created.text = op.prompt ?? ''
            created.genMode = 'video'
            created.genCount = 1
          }
          commit((l) => [...l, created])
          setSelected(created.id)
          if (near) {
            const isInput = resourceKindOf(near) !== null
            setEdges((prev) => {
              const next: Edge[] = [...prev, { id: uidEdge(), from: near.id, to: created.id, kind: isInput ? 'input' : 'lineage' }]
              stateRef.current = { ...stateRef.current, edges: next }
              persist(stateRef.current.nodes, next, stateRef.current.view)
              return next
            })
          }
          applied++
          continue
        }
        if (op.op === 'connect') {
          const from = cur.find((n) => n.id === op.from)
          const to = cur.find((n) => n.id === op.to)
          if (!from || !to) {
            errors.push(`连线失败：${!from ? op.from : op.to} 不存在`)
            continue
          }
          const exists = stateRef.current.edges.some((e) => e.from === op.from && e.to === op.to)
          if (exists) {
            errors.push('这条连线已存在')
            continue
          }
          const kind = resourceKindOf(from) !== null ? 'input' : 'lineage'
          setEdges((prev) => {
            const next: Edge[] = [...prev, { id: uidEdge(), from: op.from, to: op.to, kind }]
            stateRef.current = { ...stateRef.current, edges: next }
            persist(stateRef.current.nodes, next, stateRef.current.view)
            return next
          })
          applied++
          continue
        }
        if (op.op === 'delete_node') {
          if (!node) {
            errors.push(`节点不存在：${op.nodeId}`)
            continue
          }
          const nextNodes = stateRef.current.nodes.filter((n) => n.id !== node.id)
          const nextEdges = stateRef.current.edges.filter((e) => e.from !== node.id && e.to !== node.id)
          stateRef.current = { ...stateRef.current, nodes: nextNodes, edges: nextEdges }
          setNodes(nextNodes)
          setEdges(nextEdges)
          persist(nextNodes, nextEdges, stateRef.current.view)
          setSelected((prev) => (prev === node.id ? null : prev))
          applied++
          continue
        }
        if (op.op === 'run_node') {
          if (!node) {
            errors.push(`节点不存在：${op.nodeId}`)
            continue
          }
          if (!['image', 'video', 'config', 'upscale'].includes(node.kind)) {
            errors.push(`${node.kind} 节点不能生成`)
            continue
          }
          if (node.status === 'running') {
            errors.push('该节点正在生成，先等它跑完')
            continue
          }
          await runNode(node)
          applied++
          continue
        }
        if (op.op === 'create_graph') {
          const specs = op.nodes.slice(0, GRAPH_MAX_NODES)
          if (!specs.length) {
            errors.push('create_graph 没有可用节点')
            continue
          }
          const c = config?.comfy
          const rect = areaRef.current?.getBoundingClientRect()
          const origin = {
            x: op.at?.x ?? ((rect?.width ?? 900) / 2 - stateRef.current.view.x) / stateRef.current.view.k - 200,
            y: op.at?.y ?? ((rect?.height ?? 700) / 2 - stateRef.current.view.y) / stateRef.current.view.k - 160
          }
          // 1) 先算坐标（按 key 引用连线），再一次性落盘，避免边建边画导致画布抖动
          const pos = planLayout(
            specs.map((s) => ({ key: s.key, kind: s.kind as NodeKind })),
            op.edges,
            origin,
            op.layout ?? 'flow'
          )
          const seqBase = nextSeq(cur)
          const byKey = new Map<string, CanvasNodeData>()
          const created: CanvasNodeData[] = []
          for (const [i, s] of specs.entries()) {
            const p = pos.get(s.key) ?? { x: origin.x + i * 60, y: origin.y + i * 60 }
            const specKind = s.kind as NodeKind
            let frameW = WIDTH(specKind)
            let frameH = WIDTH(specKind) * RATIO(specKind)
            // 节点框按节点自己的 tela.aspect 定（短剧工厂的 9:16 分镜 / 16:9 资产都一样）；
            // 否则 create_graph 一律套 KIND_META 默认框，高宽比与所选画幅不一致，预览/成片就被裁。
            const aspSpec = typeof s.tela?.aspect === 'string' ? s.tela.aspect : ''
            const aspMatch = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(aspSpec)
            if ((specKind === 'image' || specKind === 'video') && aspMatch) {
              const aw = Number(aspMatch[1])
              const ah = Number(aspMatch[2])
              if (aw > 0 && ah > 0) {
                const f = fitNodeSize(aw, ah)
                frameW = f.w
                frameH = f.h
              }
            }
            const newNode: CanvasNodeData = {
              id: uid('n'),
              kind: specKind,
              x: p.x,
              y: p.y,
              w: frameW,
              h: frameH,
              seq: seqBase + i + 1,
              status: 'idle',
              alias: s.title ?? s.key
            }
            if (s.kind === 'image') newNode.image = { ...defaultImageData(c), prompt: s.prompt ?? '' }
            if (s.kind === 'video') newNode.video = { ...defaultVideoData(c), prompt: s.prompt ?? '' }
            if (s.kind === 'text' || s.kind === 'script') newNode.text = s.prompt ?? s.text ?? ''
            if (s.kind === 'compare') newNode.compare = {}
            if (s.kind === 'config') {
              newNode.text = s.prompt ?? s.text ?? ''
              newNode.genMode = 'video'
              newNode.genCount = 1
            }
            if (s.tela) newNode.tela = { ...(newNode.tela ?? {}), ...(s.tela as CanvasNodeData['tela']) }
            byKey.set(s.key, newNode)
            created.push(newNode)
          }
          // 2) 编组：op.group 把所有节点收进一组；节点自己的 group 字段按组名再分
          const groupSeeds: Array<{ nodes: CanvasNodeData[]; name: string }> = []
          if (op.group) groupSeeds.push({ nodes: created, name: op.group })
          const byGroupName = new Map<string, CanvasNodeData[]>()
          for (const [i, s] of specs.entries()) {
            if (!s.group) continue
            const arr = byGroupName.get(s.group) ?? []
            arr.push(created[i])
            byGroupName.set(s.group, arr)
          }
          for (const [name, list] of byGroupName) {
            if (list.length >= 2) groupSeeds.push({ nodes: list, name })
          }
          for (const seed of groupSeeds) {
            const gid = uid('g')
            for (const n of seed.nodes) {
              if (n.groupId) continue
              n.groupId = gid
              n.groupName = seed.name
            }
          }
          // 3) 连线：key → 真实 id；资源节点出发的边算 input，其余算 lineage
          const newEdges: Edge[] = []
          for (const e of op.edges) {
            const fromNode = byKey.get(e.from)
            const toNode = byKey.get(e.to)
            if (!fromNode || !toNode) {
              errors.push(`连线跳过：${e.from} → ${e.to} 的 key 不存在`)
              continue
            }
            // image/video/audio/text 节点天生是资源位：建图时它可能还是空节点（如短剧工厂的资产图先建后跑），
            // 仍按 input 记边；空节点在 runNode 时会被 resourceKindOf 过滤掉，生成出产物后自动生效。
            const inputCapable = fromNode.kind === 'image' || fromNode.kind === 'video' || fromNode.kind === 'audio' || fromNode.kind === 'text'
            const kind = inputCapable || resourceKindOf(fromNode) !== null ? 'input' : 'lineage'
            newEdges.push({ id: uidEdge(), from: fromNode.id, to: toNode.id, kind })
          }
          const nextNodes = [...stateRef.current.nodes, ...created]
          const nextEdges = [...stateRef.current.edges, ...newEdges]
          stateRef.current = { ...stateRef.current, nodes: nextNodes, edges: nextEdges }
          setNodes(nextNodes)
          setEdges(nextEdges)
          persist(nextNodes, nextEdges, stateRef.current.view)
          // 不自动选中：铺完一段后立刻弹参数面板会把刚排好的图挡住，让用户自己点
          // 4) 视图飞到这一段：铺完几十个节点还停在原地等于让用户自己找
          if (created.length) {
            const bx0 = Math.min(...created.map((n) => n.x))
            const by0 = Math.min(...created.map((n) => n.y))
            const bx1 = Math.max(...created.map((n) => n.x + n.w))
            const by1 = Math.max(...created.map((n) => n.y + n.h))
            const areaW = rect?.width ?? 900
            const areaH = rect?.height ?? 700
            const k = Math.min(stateRef.current.view.k, Math.min(areaW / (bx1 - bx0 + 160), areaH / (by1 - by0 + 160), 1))
            const nx = areaW / 2 - ((bx0 + bx1) / 2) * k
            const ny = areaH / 2 - ((by0 + by1) / 2) * k
            const nextView = { x: nx, y: ny, k }
            stateRef.current = { ...stateRef.current, view: nextView }
            setView(nextView)
            if (flowMode) flowRef.current?.setViewport(nextView, { duration: 0 })
            persist(nextNodes, nextEdges, nextView)
          }
          applied++
          continue
        }
        if (op.op === 'layout') {
          const ids = op.ids?.length ? op.ids : cur.map((n) => n.id)
          const picked = cur.filter((n) => ids.includes(n.id))
          if (!picked.length) {
            errors.push('layout：没有可重排的节点')
            continue
          }
          const anchor = {
            x: Math.min(...picked.map((n) => n.x)),
            y: Math.min(...picked.map((n) => n.y))
          }
          const innerEdges = stateRef.current.edges.filter((e) => ids.includes(e.from) && ids.includes(e.to))
          const pos = planLayout(
            picked.map((n) => ({ key: n.id, kind: n.kind })),
            innerEdges,
            anchor,
            op.mode
          )
          const moved: CanvasNodeData[] = cur.map((n) => {
            const p = pos.get(n.id)
            return p ? { ...n, x: p.x, y: p.y } : n
          })
          commit(() => moved)
          applied++
          continue
        }
        if (op.op === 'group') {
          const ids = op.ids.filter((id) => cur.some((n) => n.id === id))
          if (ids.length < 2) {
            errors.push('group：至少要有 2 个存在的节点')
            continue
          }
          const gid = uid('g')
          commit((list) => list.map((n) => (ids.includes(n.id) ? { ...n, groupId: gid, groupName: op.name } : n)))
          applied++
          continue
        }
        if (op.op === 'focus') {
          const target = cur.find((n) => n.id === op.nodeId)
          if (!target) {
            errors.push(`节点不存在：${op.nodeId}`)
            continue
          }
          const rect = areaRef.current?.getBoundingClientRect()
          const k = stateRef.current.view.k
          const nextView = {
            x: (rect?.width ?? 900) / 2 - (target.x + target.w / 2) * k,
            y: (rect?.height ?? 700) / 2 - (target.y + target.h / 2) * k,
            k
          }
          stateRef.current = { ...stateRef.current, view: nextView }
          setView(nextView)
          if (flowMode) flowRef.current?.setViewport(nextView, { duration: 0 })
          persist(stateRef.current.nodes, stateRef.current.edges, nextView)
          setSelected(target.id)
          applied++
          continue
        }
        if (op.op === 'rename_node') {
          if (!node) {
            errors.push(`节点不存在：${op.nodeId}`)
            continue
          }
          patchNode(node.id, { alias: op.name })
          applied++
          continue
        }
        if (op.op === 'move_node') {
          if (!node) {
            errors.push(`节点不存在：${op.nodeId}`)
            continue
          }
          patchNode(node.id, { x: op.x, y: op.y })
          applied++
          continue
        }
      } catch (e) {
        errors.push(e instanceof Error ? e.message : String(e))
      }
    }
    if (applied) toast(`Agent 已执行 ${applied} 项操作`, 'ok')
    return { applied, errors }
  }

  /**
   * 尾帧续拍：抽本段视频的最后一帧，作为下一段的首帧。
   *
   * 这里刻意**不用 fl2va 子模式**：FL2VA 路线在 Tela 里只有首/尾帧两个 keyframe 槽，
   * 参考图会被引擎直接丢掉（实测 fl2va 的 CLI 里根本没有 --ref），人物/场景一致性会散。
   * 改走「多参考 + 首帧软锁」：参考对象照常生效，尾帧用 softFirstFrame 以 `--first-frame`
   * 追加到 CLI 末尾做强引导。代价是首帧不保证像素级等于上一镜尾帧，接缝可能轻微跳一下。
   */
  const extendFrom = async (node: CanvasNodeData): Promise<void> => {
    if (!projectId || !node.assetPath) return
    try {
      const res = await window.api.tela.lastFrame({ projectId, videoPath: node.assetPath })
      if (!res?.ok || !res.path) throw new Error('没有取到尾帧')
      const created = spawn('video', { x: node.x + node.w + 120, y: node.y })
      patchNode(created.id, {
        assetPath: res.path,
        assetName: '尾帧',
        assetWidth: res.width,
        assetHeight: res.height,
        video: { ...defaultVideoData(config?.comfy), prompt: '', refImages: [] },
        tela: {
          ...(created.tela ?? {}),
          submode: 'multiref',
          softFirstFrame: res.path
        } as CanvasNodeData['tela']
      })
      setEdges((prev) => {
        const next: Edge[] = [...prev, { id: uid('e'), from: node.id, to: created.id, kind: 'input' }]
        stateRef.current = { ...stateRef.current, edges: next }
        persist(stateRef.current.nodes, next, stateRef.current.view)
        return next
      })
      toast('已用尾帧建好下一段，填好提示词即可接着拍', 'ok')
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    }
  }

  /**
   * 上游素材排序：只改连到该节点的入边相对顺序，
   * 顺序即提交时的参考图编号（<Picture 1..N>），Tela 按这个顺序吃参考。
   */
  const reorderUpstream = (targetId: string, sourceIds: string[]): void => {
    setEdges((prev) => {
      const incoming = prev.filter((e) => e.to === targetId)
      if (incoming.length < 2) return prev
      const rank = new Map(sourceIds.map((id, i) => [id, i]))
      const ordered = [...incoming].sort((a, b) => (rank.get(a.from) ?? 999) - (rank.get(b.from) ?? 999))
      let k = 0
      const next: Edge[] = prev.map((e) => (e.to === targetId ? ordered[k++] : e))
      stateRef.current = { ...stateRef.current, edges: next }
      persist(stateRef.current.nodes, next, stateRef.current.view)
      return next
    })
  }

  const pickRefs = async (node: CanvasNodeData): Promise<void> => {
    const files = await window.api.system.openFile({
      multi: true,
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }]
    })
    if (!files.length) return
    const LIMIT = 8
    if (node.kind === 'video' && node.video) {
      const merged = [...node.video.refImages, ...files]
      if (merged.length > LIMIT) toast(`参考图上限 ${LIMIT} 张，已保留前 ${LIMIT} 张`, 'warn')
      patchNode(node.id, { video: { ...node.video, refImages: merged.slice(0, LIMIT) } })
    } else {
      const merged = [...(node.refs ?? []), ...files]
      if (merged.length > LIMIT) toast(`参考图上限 ${LIMIT} 张，已保留前 ${LIMIT} 张`, 'warn')
      patchNode(node.id, { refs: merged.slice(0, LIMIT) })
    }
    toast(`已添加 ${files.length} 张参考图`, 'ok')
  }

  const uploadAsNode = async (): Promise<void> => {
    const files = await window.api.system.openFile({
      multi: false,
      filters: [{ name: '素材', extensions: ['png', 'jpg', 'jpeg', 'webp', 'mp4', 'mov', 'webm'] }]
    })
    if (!files[0] || !projectId) return
    const asset = await window.api.asset.import(projectId, files[0])
    await refreshAssets()
    const n = spawn('asset')
    applyContent(n.id, asset)
    setAddMenu(null)
  }

  /** 上传 = 设置节点内容（铺满节点显示 + 按图片比例自动缩放），区别于「参考图」（refs） */
  const uploadContent = async (node: CanvasNodeData): Promise<void> => {
    const isVideoNode = node.kind === 'video'
    const files = await window.api.system.openFile({
      multi: false,
      filters: [
        isVideoNode
          ? { name: '视频', extensions: ['mp4', 'mov', 'webm', 'mkv'] }
          : { name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }
      ]
    })
    if (!files[0]) return
    if (!projectId) return
    const asset = await window.api.asset.import(projectId, files[0])
    await refreshAssets()
    applyContent(node.id, asset)
    toast(isVideoNode ? '已设为节点视频' : '已设为节点图片', 'ok')
  }

  const addFromHistory = (a: Asset): void => {
    const n = spawn('asset')
    applyContent(n.id, a)
    setHistoryOpen(false)
  }

  /* ---------- 几何 ---------- */
  const portPos = (n: CanvasNodeData, side: 'left' | 'right'): { x: number; y: number } => {
    // 内容区高度与 NodeCard 渲染公式保持一致；端口 = 标题栏下方 + 内容区垂直中点
    const bodyH = n.assetPath && n.assetWidth && n.assetHeight ? (n.w * n.assetHeight) / n.assetWidth : n.h || n.w * RATIO(n.kind)
    return {
      x: side === 'left' ? n.x - PORT_GAP : n.x + n.w + PORT_GAP,
      y: n.y + TITLE_H + bodyH / 2
    }
  }

  /** 贝塞尔连线路径：控制点按两点间距约束，水平距离近时不会甩出钩子 */
  const buildPath = useCallback((p1: { x: number; y: number }, p2: { x: number; y: number }): string => {
    const gap = p2.x - p1.x
    // 正向：dx 不超过间距的一半，保证 c1.x <= c2.x，曲线单调不折返
    // 反向（目标在左侧）：固定绕行量，形成标准 S 弯
    const dx = gap > 0 ? Math.min(Math.max(gap * 0.45, 12), 220, gap * 0.5) : Math.min(Math.max(-gap * 0.5, 70), 220)
    return `M ${p1.x} ${p1.y} C ${p1.x + dx} ${p1.y}, ${p2.x - dx} ${p2.y}, ${p2.x} ${p2.y}`
  }, [])

  const edgePaths = useMemo(
    () =>
      edges
        .map((e) => {
          const a = nodes.find((n) => n.id === e.from)
          const b = nodes.find((n) => n.id === e.to)
          if (!a || !b) return null
          return {
            id: e.id,
            d: buildPath(portPos(a, 'right'), portPos(b, 'left')),
            active: selected === e.from || selected === e.to
          }
        })
        .filter(Boolean) as Array<{ id: string; d: string; active: boolean }>,
    [edges, nodes, selected, buildPath]
  )

  // 拖线路径不再由 React 计算：屏幕上那条临时线由 startLink 内的 rAF 直接写 d。

  /** 选中节点的控制面板位置（屏幕像素，不受画布缩放影响）
   *  刻意不依赖 view：画布动画期间位置由下面的 effect 直接写 DOM，
   *  避免每帧重渲染整块面板（卡顿的主要来源） */
  const panelBase = useMemo(() => {
    const n = nodes.find((x) => x.id === selected)
    if (!n) return null
    const cw = areaRef.current?.clientWidth ?? 1000
    const ch = areaRef.current?.clientHeight ?? 800
    return layoutPanel(n, stateRef.current.view, cw, ch, panelH, areaRef.current)
  }, [nodes, selected, panelH])

  /** 面板位置跟随画布：直接改 style，不触发 React 渲染，和画布动画同帧对齐 */
  useEffect(() => {
    const el = panelRef.current
    if (!el || flowMode) return
    const n = nodes.find((x) => x.id === selected)
    if (!n) return
    const cw = areaRef.current?.clientWidth ?? 1000
    const ch = areaRef.current?.clientHeight ?? 800
    const lay = layoutPanel(n, view, cw, ch, panelH, areaRef.current)
    const left = `${lay.left}px`
    const top = `${lay.top}px`
    if (el.style.left !== left) el.style.left = left
    if (el.style.top !== top) el.style.top = top
    // 记下节点在世界坐标里的真实高度：动画/滚轮那几帧 DOM 还没提交，用它纯算卡片位置，不会落后一帧
    const mm = nodeCardRect(n, areaRef.current)
    if (mm && view.k > 0.001) worldHRef.current = { id: n.id, h: mm.h / view.k }
  }, [view, nodes, selected, panelH])

  /** 节点自身的渲染高度变了（图片加载完、内容撑开）时也重贴一次卡片，别等状态变化 */
  useEffect(() => {
    if (!selected || flowMode) return
    const area = areaRef.current
    const host = area?.querySelector(`[data-node-id="${selected}"]`) as HTMLElement | null
    const card = (host?.firstElementChild as HTMLElement | null) ?? host
    const el = panelRef.current
    if (!card || !el || !area) return
    const place = (): void => {
      const n = stateRef.current.nodes.find((x) => x.id === selected)
      const p = panelRef.current
      if (!n || !p) return
      const lay = layoutPanel(n, stateRef.current.view, area.clientWidth, area.clientHeight, panelHRef.current, area)
      p.style.left = `${lay.left}px`
      p.style.top = `${lay.top}px`
    }
    const ro = new ResizeObserver(place)
    ro.observe(card)
    return () => ro.disconnect()
  }, [selected, nodes])

  /** 按给定 view 立刻把卡片贴到节点下方（纯算，不读 DOM）：缩放/平移/聚焦动画逐帧调用，
   *  避免「视口已经动了、卡片还停在上一帧」 */
  const placePanelAt = useCallback((v: { x: number; y: number; k: number }): void => {
    if (flowMode) return
    const el = panelRef.current
    const id = panelSelRef.current
    if (!el || !id) return
    const n = stateRef.current.nodes.find((x) => x.id === id)
    if (!n) return
    const m = worldHRef.current
    const worldH = m.id === n.id && m.h > 0 ? m.h : nodeWorldH(n)
    const area = areaRef.current
    const cw = area?.clientWidth ?? 1000
    const centerX = (n.x + n.w / 2) * v.k + v.x
    const left = Math.min(Math.max(8, centerX - PANEL_W / 2), Math.max(8, cw - PANEL_W - 8))
    const top = (n.y + worldH) * v.k + v.y + PANEL_GAP
    const l = `${left}px`
    const t = `${top}px`
    if (el.style.left !== l) el.style.left = l
    if (el.style.top !== t) el.style.top = t
  }, [flowMode])

  /** 面板内容高度实测（取可视高度：max-h 已经夹住，再拿 scrollHeight 会让聚焦把画布缩得过头）
   *  layout effect 保证绘制前就拿到真实高度，选中瞬间不会有错位帧 */
  useLayoutEffect(() => {
    const el = panelRef.current
    if (!el) return
    const sync = (): void => setPanelH(el.clientHeight)
    sync()
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    return () => ro.disconnect()
  }, [selected])

  /** 视图平滑过渡（点击节点后把控制面板带进视野）
   *  anchor 给了世界坐标锚点（一般用节点底边）时，锚点在屏幕上走直线、缩放同步插值，
   *  路径严格单调 —— 位置和缩放不会互相打架，绝不会出现中途回弹 */
  const animateView = (target: { x: number; y: number; k: number }, anchor?: { wx: number; wy: number }): void => {
    if (animRef.current) cancelAnimationFrame(animRef.current)
    if (flowMode) {
      // React Flow 自己跑视口过渡；面板由 FlowCanvas 的 onMove 回调逐帧贴边
      stateRef.current = { ...stateRef.current, view: target }
      setView(target)
      flowRef.current?.setViewport(target, { duration: 260 })
      persist(stateRef.current.nodes, stateRef.current.edges, target)
      return
    }
    const el = areaRef.current
    const cw = el?.clientWidth ?? 1200
    const ch = el?.clientHeight ?? 800
    const from = { ...stateRef.current.view }
    const k0 = Math.max(from.k, 0.01)
    const k1 = Math.max(target.k, 0.01)
    const c0 = { x: (cw / 2 - from.x) / k0, y: (ch / 2 - from.y) / k0 }
    const c1 = { x: (cw / 2 - target.x) / k1, y: (ch / 2 - target.y) / k1 }
    const p0 = anchor ? { x: anchor.wx * k0 + from.x, y: anchor.wy * k0 + from.y } : null
    const p1 = anchor ? { x: anchor.wx * k1 + target.x, y: anchor.wy * k1 + target.y } : null
    const t0 = performance.now()
    const dur = 260
    const step = (t: number): void => {
      const p = Math.min(1, (t - t0) / dur)
      const e = 1 - Math.pow(1 - p, 3)
      const k = k0 + (k1 - k0) * e
      let next
      if (anchor && p0 && p1) {
        const px = p0.x + (p1.x - p0.x) * e
        const py = p0.y + (p1.y - p0.y) * e
        next = { k, x: px - anchor.wx * k, y: py - anchor.wy * k }
      } else {
        const cxw = c0.x + (c1.x - c0.x) * e
        const cyw = c0.y + (c1.y - c0.y) * e
        next = { k, x: cw / 2 - cxw * k, y: ch / 2 - cyw * k }
      }
      setView(next)
      stateRef.current = { ...stateRef.current, view: next }
      placePanelAt(next)
      if (p < 1) animRef.current = requestAnimationFrame(step)
      else {
        animRef.current = null
        persist(stateRef.current.nodes, stateRef.current.edges, next)
      }
    }
    animRef.current = requestAnimationFrame(step)
  }

  /** 选中任一节点即聚焦：面板会被窗口底边挡住时，平滑平移画布把它带进来
   *  只在换节点时触发一次（下一帧，等面板布局稳定），面板高度变化不再二次触发动画，
   *  避免动画中途被重启造成顿挫 */
  useEffect(() => {
    focusAtRef.current = selected ? Date.now() : 0
    // React Flow 预览风皮肤下面板固定在右侧，不再把画布缩放/平移到节点下方
    if (!selected || flowMode) return
    const el = areaRef.current
    const n = stateRef.current.nodes.find((x) => x.id === selected)
    if (!el || !n) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const raf = requestAnimationFrame(() => {
      const ch = el.clientHeight
      const cw = el.clientWidth
      const v = stateRef.current.view
      const r0 = nodeCardRect(n, el)
      const anchor = { wx: n.x + n.w / 2, wy: r0 ? n.y + r0.h / Math.max(v.k, 0.01) : n.y + nodeWorldH(n) }
      const next = focusView(n, v, cw, ch, panelHRef.current, el)
      if (Math.abs(next.x - v.x) > 1 || Math.abs(next.y - v.y) > 1 || Math.abs(next.k - v.k) > 0.002)
        animateView(next, anchor)
      // 兜底：图片/chip 撑开高度可能比首帧实测的更高，动画收尾后按真实高度再补一次（无则不动）
      timer = setTimeout(() => {
        const p = panelRef.current
        if (!p) return
        const limit = el.clientHeight - 4
        if (p.getBoundingClientRect().top - el.getBoundingClientRect().top + p.scrollHeight <= limit) return
        const v2 = stateRef.current.view
        const next2 = focusView(n, v2, el.clientWidth, el.clientHeight, p.clientHeight, el)
        if (Math.abs(next2.y - v2.y) > 1 || Math.abs(next2.k - v2.k) > 0.002)
          animateView(next2, anchor)
      }, 380)
    })
    return () => {
      cancelAnimationFrame(raf)
      if (timer) clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected])

  useEffect(() => () => {
    if (animRef.current) cancelAnimationFrame(animRef.current)
  }, [])

  const contextHint = useMemo(() => {
    const lines = [`项目：${project?.name ?? '未命名'}`, `节点 ${nodes.length} 个 · 连线 ${edges.length} 条`]
    const sel = nodes.find((n) => n.id === selected)
    if (sel?.image?.prompt) lines.push(`选中图片节点提示词：${sel.image.prompt.slice(0, 120)}`)
    if (sel?.video?.prompt) lines.push(`选中视频节点提示词：${sel.video.prompt.slice(0, 120)}`)
    return lines.join('\n')
  }, [project, nodes, edges, selected])

  const selectedNode = nodes.find((n) => n.id === selected)

  /* ---------- 面板回调：引用稳定，画布动画期间面板不重渲染 ---------- */
  const nodeApiRef = useRef({ patchNode, runNode, deleteNode })
  nodeApiRef.current = { patchNode, runNode, deleteNode }

  const patchSelected = useCallback(
    (patch: Partial<CanvasNodeData>) => {
      if (selected) nodeApiRef.current.patchNode(selected, patch)
    },
    [selected]
  )
  const runSelected = useCallback(() => {
    if (!selected) return
    const live = stateRef.current.nodes.find((x) => x.id === selected)
    if (live) void nodeApiRef.current.runNode(live)
  }, [selected])
  const deleteSelected = useCallback(() => {
    if (selected) nodeApiRef.current.deleteNode(selected)
  }, [selected])
  const closePanel = useCallback(() => setSelected(null), [])
  // 面板回调必须稳定（否则 NodePanel 的 React.memo 每次都失效）：用 ref 拿最新实现，回调本身零依赖
  const selectedRef = useRef(selected)
  selectedRef.current = selected
  const upstreamApiRef = useRef({ reorderUpstream, uploadContent })
  upstreamApiRef.current = { reorderUpstream, uploadContent }
  const reorderUpstreamCb = useCallback((ids: string[]) => {
    const s = selectedRef.current
    if (s) upstreamApiRef.current.reorderUpstream(s, ids)
  }, [])
  const importLocalCb = useCallback(() => {
    const s = selectedRef.current
    if (!s) return
    const live = stateRef.current.nodes.find((x) => x.id === s)
    if (live) void upstreamApiRef.current.uploadContent(live)
  }, [])
  // style 用 memo：每帧新建对象会让 NodePanel 的 React.memo 直接失效
  const panelStyle = useMemo<React.CSSProperties>(
    () => (panelBase ? { left: panelBase.left, top: panelBase.top } : {}),
    [panelBase]
  )

  /**
   * 每个节点的上游产物路径（按连线顺序）。
   * 原来写在 nodes.map 里：对每个节点都 filter 一遍 edges 再 nodes.find，
   * 拖动画布时节点状态每帧变，几十个节点就是 O(节点×连线) 的重复查找——改成一次遍历建表。
   */
  const upByNode = useMemo(() => {
    const pathOf = new Map(nodes.map((n) => [n.id, n.assetPath] as const))
    const m = new Map<string, string[]>()
    for (const e of edges) {
      const p = pathOf.get(e.from)
      if (!p) continue
      const arr = m.get(e.to)
      if (arr) arr.push(p)
      else m.set(e.to, [p])
    }
    return m
  }, [nodes, edges])

  /** 编组的包围框：按 groupId 合并成员的 bbox，给画布一个「这几个是一伙」的视觉反馈。
   *  bbox 用的是「节点在画布上真正占的矩形」：从标题栏顶到卡片底，不是数据里的 w/h。 */
  const groups = useMemo(() => {
    const m = new Map<string, { id: string; x: number; y: number; w: number; h: number; count: number; name?: string }>()
    for (const n of nodes) {
      if (!n.groupId) continue
      const top = n.y
      const bot = n.y + NODE_HEAD + nodeVisH(n)
      const g = m.get(n.groupId)
      if (!g) {
        m.set(n.groupId, { id: n.groupId, x: n.x, y: top, w: n.w, h: bot - top, count: 1, name: n.groupName })
      } else {
        const r = Math.max(g.x + g.w, n.x + n.w)
        const bo = Math.max(g.y + g.h, bot)
        g.x = Math.min(g.x, n.x)
        g.y = Math.min(g.y, top)
        g.w = r - g.x
        g.h = bo - g.y
        g.count += 1
        if (!g.name && n.groupName) g.name = n.groupName
      }
    }
    return [...m.values()]
  }, [nodes])

  /** 组的改名草稿：双击标题栏进入编辑，回车/失焦提交，Esc 放弃 */
  const [groupRename, setGroupRename] = useState<{ id: string; text: string } | null>(null)
  const commitGroupName = useCallback(
    (gid: string, text: string) => {
      const name = text.trim()
      pushHistory()
      commit((l) => l.map((n) => (n.groupId === gid ? { ...n, groupName: name || undefined } : n)))
      setGroupRename(null)
    },
    [commit, pushHistory]
  )

  /** 面板 @ 候选来源：只跟连线结构走，不随画布视图变化。
   *  上游节点的身份用字段签名比对：节点对象每次 patch 都会换引用（进度、提示词），
   *  但候选只关心资产/参考图，签名没变就不该让 NodePanel 重渲染。 */
  const panelUpstreamSig = useMemo(() => {
    if (!selected) return ''
    return edges
      .filter((e) => e.to === selected)
      .map((e) => {
        const n = nodes.find((x) => x.id === e.from)
        if (!n) return ''
        return [n.id, n.kind, n.seq, n.assetPath ?? '', n.assetName ?? '', (n.refs ?? []).join('|'), (n.video?.refImages ?? []).join('|')].join('~')
      })
      .join('#')
  }, [edges, nodes, selected])
  const panelUpstream = useMemo(
    () =>
      selected
        ? edges
            .filter((e) => e.to === selected)
            .map((e) => nodes.find((n) => n.id === e.from))
            .filter((n): n is CanvasNodeData => !!n)
        : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [panelUpstreamSig]
  )

  /* ---------- 快捷键 ---------- */
  const zoomStep = (factor: number): void => {
    const rect = areaRef.current?.getBoundingClientRect()
    const px = (rect?.width ?? 900) / 2
    const py = (rect?.height ?? 700) / 2
    if (flowMode) {
      const cur = flowRef.current?.getViewport() ?? stateRef.current.view
      const k = Math.min(2.2, Math.max(0.2, cur.k * factor))
      const s = k / cur.k
      applyViewport({ k, x: px - (px - cur.x) * s, y: py - (py - cur.y) * s }, 180)
      persist(stateRef.current.nodes, stateRef.current.edges, { k, x: px - (px - cur.x) * s, y: py - (py - cur.y) * s })
      return
    }
    setView((v) => {
      const k = Math.min(2.2, Math.max(0.2, v.k * factor))
      const s = k / v.k
      const next = { k, x: px - (px - v.x) * s, y: py - (py - v.y) * s }
      stateRef.current = { ...stateRef.current, view: next }
      persist(stateRef.current.nodes, stateRef.current.edges, next)
      return next
    })
  }

  const fitView = (): void => {
    const rect = areaRef.current?.getBoundingClientRect()
    if (!rect) return
    if (!nodes.length) {
      applyViewport({ x: 0, y: 0, k: 1 }, 260)
      persist(nodes, edges, { x: 0, y: 0, k: 1 })
      return
    }
    const minX = Math.min(...nodes.map((n) => n.x))
    const maxX = Math.max(...nodes.map((n) => n.x + n.w))
    const minY = Math.min(...nodes.map((n) => n.y))
    const maxY = Math.max(...nodes.map((n) => n.y + n.h))
    const pad = 120
    const w = maxX - minX + pad * 2
    const h = maxY - minY + pad * 2
    const k = Math.min(1.4, Math.max(0.2, Math.min(rect.width / w, rect.height / h)))
    const next = {
      k,
      x: (rect.width - w * k) / 2 - (minX - pad) * k,
      y: (rect.height - h * k) / 2 - (minY - pad) * k
    }
    applyViewport(next, 260)
    // P2-4：适应视口结果也要持久化
    persist(nodes, edges, next)
  }

  useEffect(() => {
    const onMove = (e: MouseEvent): void => {
      mouseRef.current = { x: e.clientX, y: e.clientY }
    }
    const onKey = (e: KeyboardEvent): void => {
      const el = e.target as HTMLElement | null
      const typing = !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)
      const mod = e.ctrlKey || e.metaKey
      const k = e.key.toLowerCase()

      if (e.key === 'Escape') {
        setShowShortcuts(false)
        setSearchOpen(false)
        setAddMenu(null)
        return
      }
      if (typing) return

      // 帮助面板
      if (!mod && e.key === '?') {
        e.preventDefault()
        setShowShortcuts((v) => !v)
        return
      }

      if (mod && e.key === 'Enter') {
        e.preventDefault()
        const n = nodes.find((x) => x.id === selected)
        if (n) {
          if (n.status === 'running') toast('该节点正在生成中，请等当前任务完成', 'warn')
          else void runNode(n)
        }
        return
      }
      if (mod && k === 'z') {
        e.preventDefault()
        if (e.shiftKey) redo()
        else undo()
        return
      }
      if (mod && k === 'y') {
        e.preventDefault()
        redo()
        return
      }
      if (mod && k === 'c') {
        e.preventDefault()
        const ids = multiSelected.size ? [...multiSelected] : selected ? [selected] : []
        if (!ids.length) return
        const idSet = new Set(ids)
        const copiedNodes = nodes.filter((n) => idSet.has(n.id)).map((n) => JSON.parse(JSON.stringify(n)) as CanvasNodeData)
        // 两端都在选中集里的连线 → 副本之间重建；外部节点 → 选中节点的入边 → 副本保持指向同一外部上游
        const copiedEdges = edges
          .filter((ed) => idSet.has(ed.from) && idSet.has(ed.to))
          .map((ed) => JSON.parse(JSON.stringify(ed)) as Edge)
        const copiedIncoming = edges
          .filter((ed) => !idSet.has(ed.from) && idSet.has(ed.to))
          .map((ed) => JSON.parse(JSON.stringify(ed)) as Edge)
        clipboardRef.current = { nodes: copiedNodes, edges: copiedEdges, incoming: copiedIncoming }
        pasteTick.current = 0
        const kept = copiedEdges.length + copiedIncoming.length
        toast(`已复制 ${copiedNodes.length} 个节点${kept ? ` + ${kept} 条连线` : ''}`, 'ok')
        return
      }
      if (mod && k === 'v') {
        e.preventDefault()
        const clip = clipboardRef.current
        if (!clip.nodes.length) return
        const rect = areaRef.current?.getBoundingClientRect()
        const mx = rect ? (mouseRef.current.x - rect.left - stateRef.current.view.x) / stateRef.current.view.k : 0
        const my = rect ? (mouseRef.current.y - rect.top - stateRef.current.view.y) / stateRef.current.view.k : 0
        const minX = Math.min(...clip.nodes.map((n) => n.x))
        const minY = Math.min(...clip.nodes.map((n) => n.y))
        const off = pasteTick.current * 28
        pasteTick.current += 1
        pushHistory()
        const idMap = new Map<string, string>()
        const seqBase = nextSeq(stateRef.current.nodes)
        const copies = clip.nodes.map((n, i) => {
          const newId = uid('n')
          idMap.set(n.id, newId)
          return {
            ...(JSON.parse(JSON.stringify(n)) as CanvasNodeData),
            id: newId,
            x: mx + (n.x - minX) + off,
            y: my + (n.y - minY) + off,
            seq: seqBase + i,
            assetPath: undefined,
            assetName: undefined,
            assetWidth: undefined,
            assetHeight: undefined,
            status: 'idle' as const,
            progress: 0
          }
        })
        // 保持连线：
        //  内部边 → 两端 id 都换成新副本；入边（外部 → 选中）→ 仍从同一个外部节点连到新副本
        const existingIds = new Set(stateRef.current.nodes.map((n) => n.id))
        const newEdges: Edge[] = [
          ...clip.edges
            .filter((ed) => idMap.has(ed.from) && idMap.has(ed.to))
            .map((ed) => ({ id: uidEdge(), from: idMap.get(ed.from) as string, to: idMap.get(ed.to) as string, ...(ed.kind ? { kind: ed.kind } : {}) })),
          ...clip.incoming
            .filter((ed) => existingIds.has(ed.from) && idMap.has(ed.to))
            .map((ed) => ({ id: uidEdge(), from: ed.from, to: idMap.get(ed.to) as string, ...(ed.kind ? { kind: ed.kind } : {}) }))
        ]
        const nextNodes = [...stateRef.current.nodes, ...copies]
        const nextEdges = [...stateRef.current.edges, ...newEdges]
        stateRef.current = { ...stateRef.current, nodes: nextNodes, edges: nextEdges }
        setNodes(nextNodes)
        setEdges(nextEdges)
        persist(nextNodes, nextEdges, stateRef.current.view)
        setMultiSelected(new Set(copies.map((c) => c.id)))
        setSelected(copies.length === 1 ? copies[0].id : null)
        toast(`已粘贴 ${copies.length} 个节点${newEdges.length ? ` + 保持 ${newEdges.length} 条连线` : ''}`, 'ok')
        return
      }
      if (mod && k === 'd') {
        e.preventDefault()
        const ids = multiSelected.size ? [...multiSelected] : selected ? [selected] : []
        if (!ids.length) return
        const idSet = new Set(ids)
        pushHistory()
        const idMap = new Map<string, string>()
        const seqBase = nextSeq(stateRef.current.nodes)
        const copies = stateRef.current.nodes
          .filter((n) => idSet.has(n.id))
          .map((n, i) => {
            const newId = uid('n')
            idMap.set(n.id, newId)
            return {
              ...(JSON.parse(JSON.stringify(n)) as CanvasNodeData),
              id: newId,
              x: n.x + 40,
              y: n.y + 40,
              seq: seqBase + i,
              assetPath: undefined,
              assetName: undefined,
              assetWidth: undefined,
              assetHeight: undefined,
              status: 'idle' as const,
              progress: 0
            }
          })
        // Ctrl+D 同样保持连线：内部边绑到新副本，外部→选中的入边仍指回同一上游
        const newEdges: Edge[] = [
          ...stateRef.current.edges
            .filter((ed) => idMap.has(ed.from) && idMap.has(ed.to))
            .map((ed) => ({ id: uidEdge(), from: idMap.get(ed.from) as string, to: idMap.get(ed.to) as string, ...(ed.kind ? { kind: ed.kind } : {}) })),
          ...stateRef.current.edges
            .filter((ed) => !idSet.has(ed.from) && idMap.has(ed.to))
            .map((ed) => ({ id: uidEdge(), from: ed.from, to: idMap.get(ed.to) as string, ...(ed.kind ? { kind: ed.kind } : {}) }))
        ]
        const nextNodes = [...stateRef.current.nodes, ...copies]
        const nextEdges = [...stateRef.current.edges, ...newEdges]
        stateRef.current = { ...stateRef.current, nodes: nextNodes, edges: nextEdges }
        setNodes(nextNodes)
        setEdges(nextEdges)
        persist(nextNodes, nextEdges, stateRef.current.view)
        setMultiSelected(new Set(copies.map((c) => c.id)))
        setSelected(copies.length === 1 ? copies[0].id : null)
        toast(`已原地复制 ${copies.length} 个节点${newEdges.length ? ` + 保持 ${newEdges.length} 条连线` : ''}`, 'ok')
        return
      }
      if (mod && k === 'g') {
        e.preventDefault()
        const ids = multiSelected.size ? [...multiSelected] : selected ? [selected] : []
        if (e.shiftKey) {
          // Ctrl+Shift+G：把选中节点从组里摘出来
          if (!nodes.some((n) => ids.includes(n.id) && n.groupId)) {
            toast('选中的节点还没有编组', 'warn')
            return
          }
          pushHistory()
          commit((l) =>
            l.map((n) => (ids.includes(n.id) ? { ...n, groupId: undefined, groupName: undefined } : n))
          )
          toast('已解组', 'ok')
          return
        }
        if (ids.length < 2) {
          toast('先选中 2 个以上节点（框选或按住 Shift 点选），再按 Ctrl+G 编组', 'warn')
          return
        }
        pushHistory()
        const gid = uid('g')
        // 默认名字按现有组数递增，双击组标题栏可以改
        const gname = `组 ${groups.length + 1}`
        commit((l) => l.map((n) => (ids.includes(n.id) ? { ...n, groupId: gid, groupName: gname } : n)))
        setMultiSelected(new Set(ids))
        toast(`已编组 ${ids.length} 个节点：拖组标题栏整组移动，双击标题栏可改名（Ctrl+Shift+G 解组）`, 'ok')
        return
      }
      if (mod && k === 'l') {
        e.preventDefault()
        const n = nodes.find((x) => x.id === selected)
        if (!n) {
          toast('先选中一个节点再连线', 'warn')
          return
        }
        // fork 节点下游继续接 fork 图片节点（同引擎出图再改），别落到 H3 图片节点上
        const next: NodeKind =
          n.kind === 'image' ? 'video' : n.kind === 'video' ? (EDITOR_ENABLED ? 'editor' : 'image') : n.kind === 'fork' ? 'fork' : 'image'
        spawn(next, { x: n.x + n.w + 90, y: n.y }, { from: n.id, side: 'right' })
        return
      }
      if (mod && k === 'f') {
        e.preventDefault()
        setSearchOpen(true)
        return
      }
      if (mod && (e.key === '=' || e.key === '+')) {
        e.preventDefault()
        zoomStep(1.2)
        return
      }
      if (mod && e.key === '-') {
        e.preventDefault()
        zoomStep(1 / 1.2)
        return
      }
      if (mod && e.key === '0') {
        e.preventDefault()
        fitView()
        return
      }
      if (e.altKey && e.shiftKey && k === 'f') {
        e.preventDefault()
        autoLayout()
        return
      }
      if (!mod && e.key === 'Tab') {
        e.preventDefault()
        setAddMenu({ x: mouseRef.current.x, y: mouseRef.current.y })
        return
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        const ids = multiSelected.size ? [...multiSelected] : selected ? [selected] : []
        if (ids.length) {
          e.preventDefault()
          deleteNodes(ids)
        }
        return
      }
      if (!mod && k === 'v') {
        setToolMode('select')
        return
      }
      if (!mod && k === 'h') {
        setToolMode('pan')
        return
      }
      // 按住空格 = 临时平移（P2-7：接通快捷键面板声明的行为）
      if (e.code === 'Space') {
        e.preventDefault()
        spacePanRef.current = true
        setToolMode('pan')
        return
      }
    }
    const onKeyUp = (e: KeyboardEvent): void => {
      // 只认 spacePanRef（effect 闭包里的 toolMode 是注册时的旧值，不能用）
      if (e.code === 'Space' && spacePanRef.current) {
        spacePanRef.current = false
        setToolMode('select')
      }
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKeyUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKeyUp)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, nodes, edges, view, undo, redo, multiSelected])

  if (!loaded) return <div className="p-6 text-[13px] text-dim">加载画布…</div>

  return (
    <div className={`relative flex h-full overflow-hidden text-white ${flowMode ? 'flow-skin' : 'bg-[#0b0d13]'}`}>
      {/* 左栏 */}
      <div className="flow-old-rail flex w-[60px] shrink-0 flex-col border-r border-white/[0.05] bg-gradient-to-b from-[#10121a] to-[#0a0c11] px-2 pb-3">
        <div className="mt-1 flex flex-col">
          {onOpenWorkbench ? (
            <button
              onClick={onOpenWorkbench}
              title="打开多分镜工作台（时间轴 · 分集 · 提示词）"
              className="flex h-[56px] w-11 flex-col items-center justify-center gap-1 rounded-2xl text-[9px] text-[#a6f4e2]/85 transition-all duration-200 hover:bg-gradient-to-br hover:from-[#8b6cff]/25 hover:to-[#35e6c2]/15 hover:text-white"
            >
              <Icon name="film" size={18} />
              <span className="whitespace-nowrap">多分镜</span>
            </button>
          ) : null}
          {RAIL.filter((t) => t.id !== 'all').map((t) => (
            <button
              key={t.id}
              onClick={() => setRail((p) => (p === t.id ? 'none' : t.id))}
              className={`flex h-[56px] w-11 flex-col items-center justify-center gap-1 rounded-2xl text-[9px] transition-all duration-200 ${
                rail === t.id ? 'bg-gradient-to-br from-[#8b6cff]/30 to-[#35e6c2]/15 text-white shadow-[0_0_18px_rgba(139,108,255,.18)] ring-1 ring-inset ring-white/10' : 'text-white/45 hover:bg-white/[0.07] hover:text-white/85'
              }`}
            >
              <Icon name={t.icon} size={18} />
              <span className="whitespace-nowrap">{t.label}</span>
            </button>
          ))}
          <button
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect()
              setAddMenu({ x: r.right + 10, y: r.top })
            }}
            className={`flex h-[56px] w-11 flex-col items-center justify-center gap-1 rounded-2xl text-[9px] transition-all duration-200 ${
              addMenu ? 'bg-gradient-to-br from-[#8b6cff]/30 to-[#35e6c2]/15 text-white shadow-[0_0_18px_rgba(139,108,255,.18)] ring-1 ring-inset ring-white/10' : 'text-white/45 hover:bg-white/[0.07] hover:text-white/85'
            }`}
          >
            <Icon name="plus" size={18} />
            <span className="whitespace-nowrap">添加节点</span>
          </button>
          <button
            onClick={() => setRail((p) => (p === 'all' ? 'none' : 'all'))}
            className={`flex h-[56px] w-11 flex-col items-center justify-center gap-1 rounded-2xl text-[9px] transition-all duration-200 ${
              rail === 'all' ? 'bg-gradient-to-br from-[#8b6cff]/30 to-[#35e6c2]/15 text-white shadow-[0_0_18px_rgba(139,108,255,.18)] ring-1 ring-inset ring-white/10' : 'text-white/45 hover:bg-white/[0.07] hover:text-white/85'
            }`}
          >
            <Icon name="grid" size={18} />
            <span className="whitespace-nowrap">全部功能</span>
          </button>
          <button
            onClick={() => setShowShortcuts(true)}
            title="快捷键对照表（?）"
            className={`flex h-[56px] w-11 flex-col items-center justify-center gap-1 rounded-2xl text-[9px] transition-all duration-200 ${
              showShortcuts ? 'bg-gradient-to-br from-[#8b6cff]/30 to-[#35e6c2]/15 text-white shadow-[0_0_18px_rgba(139,108,255,.18)] ring-1 ring-inset ring-white/10' : 'text-white/45 hover:bg-white/[0.07] hover:text-white/85'
            }`}
          >
            <span className="flex h-[18px] w-[18px] items-center justify-center rounded-full border border-current text-[12px] leading-none">
              ?
            </span>
            <span className="whitespace-nowrap">快捷键</span>
          </button>
        </div>
        <div className="mt-auto flex flex-col items-center">
          <button
            onClick={onSettings}
            className="flex h-[57px] w-10 flex-col items-center justify-center gap-1 rounded-lg text-[9px] text-white/40 hover:bg-white/5 hover:text-white/80"
          >
            <Icon name="settings" size={18} />
            设置
          </button>
          <button
            onClick={onExit}
            className="flex h-[57px] w-10 flex-col items-center justify-center gap-1 rounded-lg text-[9px] text-white/40 hover:bg-white/5 hover:text-white/80"
          >
            <Icon name="home" size={18} />
            首页
          </button>
        </div>
      </div>

      {/* 主区 */}
      <div className="relative min-w-0 flex-1">
        <div className="flow-old-topbar absolute inset-x-0 top-0 z-30 flex h-12 items-center justify-between px-3">
          <div className="flex items-center gap-2">
            <button className="flex items-center gap-1.5 rounded-lg px-2 py-1 text-[14px] text-white/85 hover:bg-white/5" onClick={onExit}>
              <Icon name="folder" size={14} className="text-white/50" />
              {project?.name ?? '未命名项目'}
            </button>
            <div className="h-4 w-px bg-white/12" />
            <div className="flex items-center gap-1.5 rounded-lg bg-white/8 px-3 py-1.5">
              <Icon name="canvas" size={13} className="text-white/60" />
              <span className="text-[13px] text-white">画布 1</span>
            </div>
            <button
              className="flex h-7 w-7 items-center justify-center rounded-lg text-white/40 hover:bg-white/8"
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect()
                setAddMenu({ x: r.left, y: r.bottom + 8 })
              }}
            >
              <Icon name="plus" size={14} />
            </button>
            <button className="flex h-7 w-7 items-center justify-center rounded-lg text-white/40 hover:bg-white/8" onClick={() => setRail('nodes')}>
              <Icon name="list" size={14} />
            </button>
          </div>
          <div className="flex items-center gap-2">
            <button
              className="flex h-7 items-center gap-1 rounded-lg px-2 text-[12px] text-white/55 hover:bg-white/8 hover:text-white"
              onClick={() => setSponsorOpen(true)}
              title="支持作者"
            >
              <Icon name="heart" size={13} />
              支持作者
            </button>
            <button
              className={`flex h-7 items-center gap-1 rounded-lg px-2 text-[12px] ${
                queueOpen ? 'bg-white/12 text-white' : 'text-white/55 hover:bg-white/8 hover:text-white'
              }`}
              onClick={() => setQueueOpen((v) => !v)}
              title="Tela 队列：暂停 / 调序 / 清空"
            >
              <Icon name="list" size={13} />
              队列
            </button>
            {EDITOR_ENABLED && (
              <>
                <Button icon="scissors" onClick={() => setEditorOpen(true)}>
                  剪辑
                </Button>
                <Button variant="primary" onClick={() => setEditorOpen(true)}>
                  导出
                </Button>
              </>
            )}
          </div>
        </div>

        {/* 画布 */}
        <div
          ref={areaRef}
          className={`canvas-dots absolute inset-x-0 bottom-0 top-12 overflow-hidden ${toolMode === 'pan' ? 'cursor-grab active:cursor-grabbing' : ''}`}
          style={
            flowMode
              ? undefined
              : {
                  backgroundSize: `${26 * view.k}px ${26 * view.k}px`,
                  backgroundPosition: `${view.x}px ${view.y}px`
                }
          }
          onWheel={flowMode ? undefined : onWheel}
          onDragOver={onCanvasDragOver}
          onDragLeave={onCanvasDragLeave}
          onDrop={onCanvasDrop}
          onPointerDown={flowMode ? undefined : (e) => (toolMode === 'pan' || e.button === 1 ? startPan(e) : startMarquee(e))}
          onDoubleClick={
            flowMode
              ? undefined
              : (e) => {
                  const rect = areaRef.current?.getBoundingClientRect()
                  if (!rect) return
                  setAddMenu({ x: e.clientX, y: e.clientY })
                  setPendingPoint({
                    x: (e.clientX - rect.left - view.x) / view.k,
                    y: (e.clientY - rect.top - view.y) / view.k
                  })
                }
          }
        >
          {flowMode ? (
            <>
              <FlowCanvas
                ref={flowRef}
                nodes={nodes}
                edges={edges}
                view={view}
                selected={selected}
                multiSelected={multiSelected}
                previews={previews}
                upByNode={upByNode}
                missingSet={missingSet}
                toolMode={toolMode}
                onSelectionChange={(ids, primary) => {
                  setMultiSelected(new Set(ids))
                  // 只认明确的 primary：框选时 FlowCanvas 会传 null，即使只框到 1 个也不弹设置卡片
                  setSelected(primary && ids.includes(primary) ? primary : null)
                }}
                onSelectGroup={(ids) => {
                  setMultiSelected(new Set(ids))
                  setSelected(null)
                }}
                onDelete={(id) => deleteNode(id)}
                onEditText={(id) => setEditTextId(id)}
                onFullscreen={(n) => {
                  if (!n.assetPath) return
                  setLightbox({ path: n.assetPath, name: n.assetName ?? `${KIND_META[n.kind].label} ${n.seq}` })
                }}
                onExtend={(n) => void extendFrom(n)}
                onComparePick={(id, slot) => void pickCompareMedia(id, slot)}
                onCompareZoom={(id) => setCmpZoom(id)}
                onDragStart={pushHistory}
                onMoveNodes={(updates) => {
                  const map = new Map(updates.map((u) => [u.id, u]))
                  commit((list) =>
                    list.map((n) => {
                      const u = map.get(n.id)
                      return u && (u.x !== n.x || u.y !== n.y) ? { ...n, x: u.x, y: u.y } : n
                    })
                  )
                }}
                onConnect={connectFlow}
                onRemoveEdge={(id) => {
                  removeEdge(id)
                  toast('已切断连线', 'ok')
                }}
                onLinkDrop={(from, side, clientX, clientY, world) => {
                  setPendingPoint(world)
                  setAddMenu({ x: clientX, y: clientY, link: { from, side } })
                }}
                onViewportMove={(vp) => {
                  stateRef.current = { ...stateRef.current, view: vp }
                  setView(vp)
                  placePanelAt(vp)
                }}
                onViewportEnd={(vp) => {
                  stateRef.current = { ...stateRef.current, view: vp }
                  setView(vp)
                  persist(stateRef.current.nodes, stateRef.current.edges, vp)
                }}
                onPaneDoubleClick={(clientX, clientY, world) => {
                  setAddMenu({ x: clientX, y: clientY })
                  setPendingPoint(world)
                }}
                onGroupRename={(gid, name) => commitGroupName(gid, name)}
              />
              {dropHot && (
                <div className="pointer-events-none absolute inset-3 z-10 flex items-center justify-center rounded-xl border-2 border-dashed border-[#4df2c8]/55 bg-[#4df2c8]/[0.05]">
                  <span className="rounded-md bg-black/60 px-3 py-1.5 text-[12px] text-[#8ef7dd]">
                    松手就放进画布：图片 → 图片节点，视频 → 视频节点，素材按类型归类
                  </span>
                </div>
              )}
            </>
          ) : (
            <>
          {dropHot && (
            <div className="pointer-events-none absolute inset-3 z-10 flex items-center justify-center rounded-xl border-2 border-dashed border-[#4df2c8]/55 bg-[#4df2c8]/[0.05]">
              <span className="rounded-md bg-black/60 px-3 py-1.5 text-[12px] text-[#8ef7dd]">
                松手就放进画布：图片 → 图片节点，视频 → 视频节点，素材按类型归类
              </span>
            </div>
          )}
          <svg className="pointer-events-none absolute inset-0 h-full w-full" style={{ overflow: 'visible' }}>
            <g transform={`translate(${view.x}, ${view.y}) scale(${view.k})`}>
              {edgePaths.map((p) => (
                <g key={p.id} className="edge-group">
                  {p.active && (
                    <path
                      d={p.d}
                      fill="none"
                      stroke="#35e6c2"
                      strokeWidth={7}
                      strokeLinecap="round"
                      opacity={0.18}
                      style={{ filter: 'blur(3px)' }}
                    />
                  )}
                  <path
                    data-edge-id={p.id}
                    className={`edge-base ${p.active ? 'edge-on' : ''}`}
                    d={p.d}
                    fill="none"
                    stroke={p.active ? '#35e6c2' : 'rgba(255,255,255,0.35)'}
                    strokeWidth={p.active ? 2 : 1.5}
                    strokeLinecap="round"
                  />
                  {p.active && (
                    <path
                      d={p.d}
                      fill="none"
                      stroke="#ffffff"
                      strokeWidth={2}
                      strokeLinecap="round"
                      strokeDasharray="14 22"
                      className="edge-flow"
                      opacity={0.9}
                    />
                  )}
                  {/* 断线交互：双击连线本身。
                      1.5px 的线太细点不中，垫一条 14px 的透明命中线（pointerEvents stroke 才吃得到事件，
                      外层 svg 是 pointer-events-none）。
                      pathLength=1 + dasharray 把两端各挖空 5%：这条命中线盖在节点端口上方，
                      不挖空就会把端口的 pointerdown 抢走（导致按端口拉不出线）。
                      必须 stopPropagation，否则双击会冒泡到画布触发「新建节点」菜单。 */}
                  <path
                    d={p.d}
                    pathLength={1}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={14}
                    strokeLinecap="butt"
                    strokeDasharray="0.01 0.05 0.88 0.06"
                    style={{ pointerEvents: 'stroke', cursor: 'pointer' }}
                    onPointerDown={(ev) => ev.stopPropagation()}
                    onDoubleClick={(ev) => {
                      ev.stopPropagation()
                      removeEdge(p.id)
                      toast('已切断连线', 'ok')
                    }}
                  />
                </g>
              ))}
              {/*
                拖线临时线已挪到外层独立的叠加 SVG（见下方 svg）：
                这里套着 translate/scale，线一旦由 React 受控就会被重渲染覆盖回起点。
              */}
            </g>
          </svg>

          {/*
            拖线叠加层：固定在画布区左上、**不套画布变换**，d 由 rAF 直接写屏幕像素。
            这样缩放/平移/任何 React 重渲染都不可能让线头偏离鼠标。
          */}
          <svg
            className="pointer-events-none absolute inset-0 h-full w-full"
            style={{ overflow: 'visible', zIndex: 40 }}
          >
            <path
              ref={linkRef}
              className="link-drag"
              fill="none"
              stroke="#35e6c2"
              strokeWidth={2}
              strokeDasharray="6 6"
            />
          </svg>

          <div style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})`, transformOrigin: '0 0' }}>
            {/* 断线不再放按钮，改为双击连线（见上面 svg 里的透明命中线） */}
            {/* 编组包围框：框体本身不参与命中（不挡节点、不挡框选），只有顶部标题栏是「把手」 */}
            {groups.map((g) => {
              const editing = groupRename?.id === g.id
              return (
                <div
                  key={g.id}
                  data-group-id={g.id}
                  className="pointer-events-none absolute rounded-lg border border-dashed border-[#13d5ff]/45 bg-[#13d5ff]/[0.03]"
                  style={{
                    left: g.x - GROUP_PAD,
                    top: g.y - GROUP_HEAD,
                    width: g.w + GROUP_PAD * 2,
                    height: g.h + GROUP_HEAD + GROUP_PAD
                  }}
                >
                  <div
                    className="pointer-events-auto absolute left-0 top-0 flex w-full cursor-move items-center gap-2 rounded-t-lg bg-[#13d5ff]/10 px-2 text-[11px] text-[#13d5ff] hover:bg-[#13d5ff]/20"
                    style={{ height: GROUP_HEAD - 8 }}
                    title="拖动这里整组移动 · 双击改名"
                    onPointerDown={(e) => {
                      if (editing) return
                      startGroupDrag(e, g.id)
                    }}
                    onDoubleClick={(e) => {
                      // 双击事件是单独合成的，pointerdown 的 stopPropagation 拦不住它，
                      // 不掐掉就会冒泡到画布、弹出「添加节点」
                      e.stopPropagation()
                      if (editing) return
                      setGroupRename({ id: g.id, text: g.name ?? '' })
                    }}
                  >
                    {editing ? (
                      <input
                        autoFocus
                        value={groupRename.text}
                        placeholder="组名"
                        onChange={(e) => setGroupRename({ id: g.id, text: e.target.value })}
                        onBlur={() => commitGroupName(g.id, groupRename.text)}
                        onKeyDown={(e) => {
                          // 别让空格/字母冒泡到画布快捷键（空格是平移，Ctrl+G 是编组）
                          e.stopPropagation()
                          if (e.key === 'Enter') commitGroupName(g.id, groupRename.text)
                          else if (e.key === 'Escape') setGroupRename(null)
                        }}
                        className="h-[20px] w-[160px] rounded border border-[#13d5ff]/50 bg-black/70 px-1.5 text-[11px] text-white outline-none"
                      />
                    ) : (
                      <>
                        <span className="truncate font-medium">{g.name || `组 · ${g.count}`}</span>
                        <span className="shrink-0 text-[10px] text-[#13d5ff]/60">{g.count} 个</span>
                      </>
                    )}
                  </div>
                </div>
              )
            })}
            {nodes.map((n) => {
              const upstreamPaths = upByNode.get(n.id) ?? NO_UP
              return (
                <div key={n.id} data-node-id={n.id}>
                  <NodeCard
                    node={n}
                    selected={selected === n.id}
                    multi={multiSelected.has(n.id)}
                    upstream={upstreamPaths}
                    preview={previews[n.id]}
                    missing={isAssetMissing(n.assetPath)}
                    missingRefs={nodeMissingRefCount(n)}
                    onSelect={(ev) => {
                      // 拖动结束后浏览器补发的 click 落在这里：吃掉这一下，卡片保持收起
                      if (suppressClickRef.current) {
                        suppressClickRef.current = false
                        return
                      }
                      // Shift 点选：累加/取消，方便在框选之外凑一批节点再 Ctrl+G
                      if (ev?.shiftKey) {
                        setMultiSelected((prev) => {
                          const next = new Set(prev)
                          if (next.has(n.id)) next.delete(n.id)
                          else next.add(n.id)
                          return next
                        })
                        setSelected(n.id)
                        return
                      }
                      setSelected(n.id)
                      setMultiSelected(new Set([n.id]))
                    }}
                    onPointerDown={(e) => (toolMode === 'pan' ? startPan(e) : startNodeDrag(e, n))}
                    onDelete={() => deleteNode(n.id)}
                    onStartLink={(side, e) => startLink(n, side, e)}
                    onEditText={n.kind === 'text' || n.kind === 'script' ? () => setEditTextId(n.id) : undefined}
                    onFullscreen={
                      n.assetPath
                        ? () => setLightbox({ path: n.assetPath as string, name: n.assetName ?? `${KIND_META[n.kind].label} ${n.seq}` })
                        : undefined
                    }
                    onExtend={n.assetPath ? () => void extendFrom(n) : undefined}
                    onComparePick={n.kind === 'compare' ? (slot) => void pickCompareMedia(n.id, slot) : undefined}
                    onCompareZoom={n.kind === 'compare' ? () => setCmpZoom(n.id) : undefined}
                  />
                </div>
              )
            })}

            {marquee && (
              <div
                className="pointer-events-none absolute rounded-[3px] border border-[#13d5ff] bg-[#13d5ff]/10"
                style={{
                  left: Math.min(marquee.x1, marquee.x2),
                  top: Math.min(marquee.y1, marquee.y2),
                  width: Math.abs(marquee.x2 - marquee.x1),
                  height: Math.abs(marquee.y2 - marquee.y1),
                  zIndex: 999,
                  boxShadow: '0 0 0 1px rgba(19,213,255,0.25) inset'
                }}
              />
            )}
          </div>
            </>
          )}

          {/* 控制面板：缩放层之外，1:1 像素渲染 */}
          {selectedNode && panelBase && (
            <NodePanel
              node={selectedNode}
              inspector={flowMode}
              rootRef={panelRef}
              // 位置只给初值，之后由 effect 逐帧直写，避免 style 每帧变化触发整块面板重渲染
              style={panelStyle}
              onPatch={patchSelected}
              onRun={runSelected}
              onDelete={deleteSelected}
              onClose={closePanel}
              upstreamNodes={panelUpstream}
              onReorderUpstream={reorderUpstreamCb}
              onImportLocal={importLocalCb}
            />
          )}

          {nodes.length === 0 && !addMenu && (
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
              <div className="mb-6 flex items-center gap-1.5 text-[14px] text-white/70">
                双击画布
                <Icon name="wand" size={14} className="text-white/50" />
                创建节点
              </div>
              <div className="pointer-events-auto flex gap-3">
                {[
                  { icon: 'folder', label: '连接本地素材', kind: 'asset' as NodeKind },
                  { icon: 'image', label: '生成图片', kind: 'image' as NodeKind },
                  { icon: 'video', label: '生成视频', kind: 'video' as NodeKind }
                ].map((c) => (
                  <button
                    key={c.label}
                    onClick={() => (c.kind === 'asset' ? void uploadAsNode() : spawn(c.kind))}
                    className="empty-card flex flex-col items-center justify-center gap-2.5 text-white"
                  >
                    <Icon name={c.icon} size={20} className="text-white/70" />
                    <span className="text-[14px]">{c.label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* 底部工具条（旧版画布 / 旧布局） */}
        {!flowMode && (
        <div className="flow-old-toolbar absolute bottom-2 left-2 z-20 flex h-11 items-center gap-2">
          <button
            title="适应画布（显示全部节点）"
            className="group relative flex h-9 w-9 items-center justify-center rounded-xl text-white/55 transition-all hover:bg-white/[0.08] hover:text-white"
            onClick={() => {
              if (!nodes.length) return
              if (flowMode) {
                flowRef.current?.fitView()
                return
              }
              const minX = Math.min(...nodes.map((n) => n.x))
              const minY = Math.min(...nodes.map((n) => n.y))
              const maxX = Math.max(...nodes.map((n) => n.x + n.w))
              const maxY = Math.max(
                ...nodes.map((n) => n.y + (n.assetPath && n.assetWidth && n.assetHeight ? (n.w * n.assetHeight) / n.assetWidth : n.h || n.w * RATIO(n.kind)) + TITLE_H)
              )
              const rect = areaRef.current?.getBoundingClientRect()
              if (!rect) return
              const k = Math.min((rect.width - 200) / (maxX - minX), (rect.height - 200) / (maxY - minY), 1)
              const next = { x: 80 - minX * k, y: 80 - minY * k, k: Math.max(0.25, k) }
              animateView(next)
            }}
          >
            <Icon name="maximize" size={17} />
            <span className="ui-tool-tip pointer-events-none absolute bottom-[calc(100%+8px)] left-1/2 z-40 hidden -translate-x-1/2 whitespace-nowrap rounded-lg border border-white/10 bg-[#0f1118]/95 px-2.5 py-1 text-[11px] text-white/85 shadow-xl backdrop-blur-md group-hover:block">适应画布（显示全部节点）</span>
          </button>
          <button
            title="重置视图（回到原点 100%）"
            className="group relative flex h-9 w-9 items-center justify-center rounded-xl text-white/55 transition-all hover:bg-white/[0.08] hover:text-white"
            onClick={() => {
              if (flowMode) {
                const reset = { x: 0, y: 0, k: 1 }
                applyViewport(reset, 260)
                persist(nodes, edges, reset)
              } else {
                animateView({ x: 0, y: 0, k: 1 })
              }
            }}
          >
            <Icon name="refresh" size={17} />
            <span className="ui-tool-tip pointer-events-none absolute bottom-[calc(100%+8px)] left-1/2 z-40 hidden -translate-x-1/2 whitespace-nowrap rounded-lg border border-white/10 bg-[#0f1118]/95 px-2.5 py-1 text-[11px] text-white/85 shadow-xl backdrop-blur-md group-hover:block">重置视图（回到原点 100%）</span>
          </button>
          <span className="mono text-[12px] text-white/50">{Math.round(view.k * 100)}%</span>

          {/* 画布地图：左下角按钮 + 上滑缩略导航 */}
          <button
            data-panel="map-toggle"
            onClick={() => {
              setMapOpen((v) => !v)
              setLogsOpen(false)
            }}
            title="画布地图（展开 / 收起）"
            className={`group relative flex h-10 w-10 items-center justify-center rounded-xl transition-all duration-200 ${
              mapOpen
                ? 'bg-[#35e6c2]/15 text-[#35e6c2] shadow-[0_0_18px_rgba(53,230,194,.22)] ring-1 ring-inset ring-[#35e6c2]/30'
                : 'text-white/55 hover:bg-white/[0.08] hover:text-white'
            }`}
          >
            <Icon name="map" size={20} />
            <span className="ui-tool-tip pointer-events-none absolute bottom-[calc(100%+8px)] left-1/2 z-40 hidden -translate-x-1/2 whitespace-nowrap rounded-lg border border-white/10 bg-[#0f1118]/95 px-2.5 py-1 text-[11px] text-white/85 shadow-xl backdrop-blur-md group-hover:block">画布地图 · 展开 / 收起</span>
          </button>

          {/* 日志：左下角按钮 + 上滑展开面板（270ms ease-out） */}
          <button
            data-panel="logs-toggle"
            onClick={() => {
              setLogsOpen((v) => !v)
              setMapOpen(false)
            }}
            title="生成日志（展开 / 收起）"
            className={`group relative flex h-10 w-10 items-center justify-center rounded-xl transition-all duration-200 ${
              logsOpen
                ? 'bg-[#35e6c2]/15 text-[#35e6c2] shadow-[0_0_18px_rgba(53,230,194,.22)] ring-1 ring-inset ring-[#35e6c2]/30'
                : 'text-white/55 hover:bg-white/[0.08] hover:text-white'
            }`}
          >
            <Icon name="logs" size={20} />
            <span className="ui-tool-tip pointer-events-none absolute bottom-[calc(100%+8px)] left-1/2 z-40 hidden -translate-x-1/2 whitespace-nowrap rounded-lg border border-white/10 bg-[#0f1118]/95 px-2.5 py-1 text-[11px] text-white/85 shadow-xl backdrop-blur-md group-hover:block">生成日志 · 展开 / 收起</span>
          </button>
        </div>
        )}

        {/* 画布地图面板：锚在左下角工具条上方 */}
        {mapShown && (
          <div className={`flow-map-wrap absolute bottom-16 left-2 z-30 ${mapOpen ? 'ui-map-in' : 'ui-map-out'}`}>
            <CanvasMiniMap
              open={mapShown}
              nodes={nodes}
              view={view}
              selectedId={selected}
              areaW={areaRef.current?.clientWidth ?? 1200}
              areaH={areaRef.current?.clientHeight ?? 800}
              onJump={(wx, wy) => {
                const el = areaRef.current
                const cw = el?.clientWidth ?? 1200
                const ch = el?.clientHeight ?? 800
                const k = stateRef.current.view.k
                const next = { x: cw / 2 - wx * k, y: ch / 2 - wy * k, k }
                applyViewport(next)
                persist(nodes, edges, next)
              }}
            />
          </div>
        )}

        {/* 日志抽屉：锚在左下角工具条上方，展开动画 */}
        <div
          data-panel="logs"
          className={`flow-logs-wrap absolute bottom-16 left-2 z-30 w-[460px] overflow-hidden rounded-2xl border border-white/10 bg-gradient-to-b from-[#121522] to-[#0c0f16] shadow-2xl transition-[height,transform,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
            logsOpen ? 'h-[340px] translate-y-0 opacity-100' : 'pointer-events-none h-0 translate-y-3 opacity-0'
          }`}
        >
          {logsShown && <CanvasLogsPanel onClose={() => setLogsOpen(false)} />}
        </div>

        {/* Tela 队列抽屉 */}
        <QueueDrawer open={queueOpen} onClose={() => setQueueOpen(false)} nodes={nodes} />

        {/* 右下角呼吸智能球：对话式操控画布 */}
        <CanvasAgent
          nodes={nodes}
          edges={edges}
          selectedId={selected}
          onApply={applyAgentOps}
          onOpenSettings={onSettings}
          telaOnline={!!tela?.online}
          projectId={projectId}
          shiftOrb={flowMode && !!selected}
        />

        <SponsorDialog open={sponsorOpen} onClose={() => setSponsorOpen(false)} />

        {/* 节点设置卡的原生 select 统一自绘为带逐步展开/收缩动画的下拉 */}
        <AnimatedSelects />

        {/* 节点全屏：按原始画幅放大观看生成结果 */}
        {lightbox && <MediaLightbox path={lightbox.path} name={lightbox.name} onClose={() => setLightbox(null)} />}

        {/* 对比节点放大：只有点了节点上的放大按钮才在这里加载 A/B 原图 */}
        {cmpZoom &&
          (() => {
            const cn = nodes.find((x) => x.id === cmpZoom)
            if (!cn || cn.kind !== 'compare') return null
            const up = upByNode.get(cn.id) ?? []
            const a = cn.compare?.a || up[0] || ''
            const aUp = !cn.compare?.a && !!up[0]
            const b = cn.compare?.b || (aUp ? up[1] : up.find((p) => p && p !== a)) || ''
            if (!a || !b) return null
            const fname = (path: string): string => path.split(/[\\/]/).pop() || '素材'
            return (
              <CompareLightbox
                a={a}
                b={b}
                aName={cn.compare?.aName ?? (aUp ? `上游 · ${fname(a)}` : fname(a))}
                bName={cn.compare?.bName ?? (!cn.compare?.b ? `上游 · ${fname(b)}` : fname(b))}
                onClose={() => setCmpZoom(null)}
              />
            )
          })()}

        {editTextId && (() => {
        const en = nodes.find((x) => x.id === editTextId)
        if (!en) return null
        const title = en.kind === 'script' ? '编辑脚本' : '编辑节点文本'
        return (
          <TextOverlay
            title={title}
            value={en.text ?? ''}
            onChange={(text) => {
              setNodes((prev) => prev.map((x) => (x.id === en.id ? { ...x, text } : x)))
              stateRef.current = { ...stateRef.current, nodes: stateRef.current.nodes.map((x) => (x.id === en.id ? { ...x, text } : x)) }
            }}
            onClose={() => {
              setEditTextId(null)
              persist(stateRef.current.nodes, stateRef.current.edges, stateRef.current.view)
            }}
          />
        )
      })()}

      {addMenu && (
          <AddNodeMenu
            x={addMenu.x}
            y={addMenu.y}
            onPick={(kind: AddableKind) => {
              if (kind === 'config' && !CONFIG_NODE_ENABLED) {
                setAddMenu(null)
                return
              }
              const link = addMenu?.link
              spawn(kind as NodeKind, pendingPoint ?? undefined, link)
            }}
            onUpload={() => void uploadAsNode()}
            onFromHistory={() => {
              setAddMenu(null)
              setHistoryOpen(true)
            }}
            onClose={() => {
              setAddMenu(null)
            }}
          />
        )}

        {railMounted && (
          <div className={`rail-drawer ui-rail ${rail === 'none' ? 'ui-rail-out' : 'ui-rail-in'}`}>
            {railShown !== 'assets' && (
              <div className="flex items-center justify-between px-3 py-2.5">
                <span className="text-[13px] font-medium text-white/85">
                  {railShown === 'nodes' ? '节点列表' : railShown === 'library' ? '资产库' : '全部功能'}
                </span>
                <button className="text-white/35 hover:text-white" onClick={() => setRail('none')}>
                  <Icon name="x" size={13} />
                </button>
              </div>
            )}
            {/* 素材广场自带头部和滚动区，不能再套一层 padding + 滚动，否则标签条被裁、滚动打架 */}
            <div className={railShown === 'assets' ? 'h-full' : 'scroll-area h-[calc(100%-44px)] p-2'}>
              {railShown === 'nodes' && (
                <div className="space-y-0.5">
                  {nodes.map((n) => (
                    <button
                      key={n.id}
                      onClick={() => setSelected(n.id)}
                      className={`flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-[12.5px] ${
                        selected === n.id ? 'bg-white/10 text-white' : 'text-white/60 hover:bg-white/5'
                      }`}
                    >
                      <Icon name={KIND_META[n.kind].icon} size={13} />
                      <span className="truncate">
                        {KIND_META[n.kind].label} {n.seq}
                      </span>
                    </button>
                  ))}
                  {!nodes.length && <div className="px-2 py-6 text-center text-[12px] text-white/30">画布还没有节点</div>}
                </div>
              )}
              {railShown === 'assets' && (
                <EffectsPanel
                  assets={assets}
                  projectId={projectId ?? undefined}
                  canvasPaths={Array.from(
                    new Set(
                      nodes.flatMap((n) => [
                        typeof n.assetPath === 'string' ? n.assetPath : '',
                        ...(Array.isArray(n.refs) ? n.refs.filter((r): r is string => typeof r === 'string') : [])
                      ])
                    )
                  ).filter(Boolean)}
                  onAssetsChanged={refreshAssets}
                  syncLocalAssets={syncLocalAssets}
                  notify={(message, type) => toast(message, type ?? 'ok')}
                  kind={(selectedNode?.kind as 'image' | 'video' | null) ?? null}
                  activeIds={[
                    ...Object.values(selectedNode?.vision ?? {}).filter(Boolean),
                    MOTION_PRESETS.find((m) => m.id === selectedNode?.video?.motion)?.name ?? ''
                  ] as string[]}
                  onPickEffect={(item, group) => {
                    const target = nodes.find((n) => n.id === selected)
                    if (!target) {
                      toast('先选中一个节点再应用效果', 'warn')
                      return
                    }
                    if (group.key === 'prompt') {
                      if (target.kind === 'video' && target.video) {
                        patchNode(target.id, { video: { ...target.video, prompt: item.prompt } })
                      } else if (target.kind === 'image' && target.image) {
                        patchNode(target.id, { image: { ...target.image, prompt: item.prompt } })
                      } else {
                        patchNode(target.id, { text: item.prompt })
                      }
                    } else if (group.key === 'motion') {
                      if (target.kind === 'video' && target.video) {
                        patchNode(target.id, { video: { ...target.video, motion: item.id } })
                        toast(`已应用运镜「${item.name}」`, 'ok')
                      } else {
                        toast('运镜只适用于视频节点', 'warn')
                      }
                    } else {
                      patchNode(target.id, {
                        vision: { ...(target.vision ?? {}), [group.key]: item.name }
                      })
                    }
                    toast(`已应用「${item.name}」`, 'ok')
                  }}
                  onPickAsset={(a) => {
                    const target = nodes.find((n) => n.id === selected)
                    if (!target) return toast('先选中一个节点', 'warn')
                    if (target.kind === 'video' && target.video) {
                      patchNode(target.id, {
                        video: { ...target.video, refImages: [...target.video.refImages, a.filePath].slice(0, 4) }
                      })
                    } else {
                      patchNode(target.id, { refs: [...(target.refs ?? []), a.filePath].slice(0, 4) })
                    }
                    toast('已加入参考图', 'ok')
                  }}
                  onClose={() => setRail('none')}
                />
              )}
              {railShown === 'library' && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-1">
                    <button
                      onClick={() => {
                        setLibSelect((v) => !v)
                        setLibPicked(new Set())
                      }}
                      className={`h-7 rounded-md px-2 text-[10.5px] ${libSelect ? 'bg-white/[0.14] text-white' : 'bg-white/[0.06] text-white/55 hover:text-white'}`}
                    >
                      {libSelect ? '完成管理' : '批量管理'}
                    </button>
                    {libSelect && (
                      <button
                        disabled={!libPicked.size}
                        onClick={() => void deleteLibraryAssets(Array.from(libPicked))}
                        className="flex h-7 items-center gap-1 rounded-md bg-rose-500/15 px-2 text-[10.5px] text-rose-200 hover:bg-rose-500/25 disabled:opacity-35"
                      >
                        <Icon name="trash" size={11} /> 删除{libPicked.size ? `（${libPicked.size}）` : ''}
                      </button>
                    )}
                  </div>
                  <div className="text-[10px] leading-4 text-white/30">
                    {syncLocalAssets ? '已开启同步管理本地资产：删除会同时移除本地文件。' : '未开启同步管理本地资产：删除只移除资产库记录，本地文件保留。'}
                  </div>
                  <div className="space-y-1">
                    {assets.map((a) => {
                      const active = libSelect && libPicked.has(a.id)
                      return (
                        <div
                          key={a.id}
                          className={`group flex items-center gap-1 rounded-lg ${active ? 'bg-white/10' : 'hover:bg-white/5'}`}
                        >
                          <button
                            onClick={() => {
                              if (libSelect) {
                                setLibPicked((prev) => {
                                  const next = new Set(prev)
                                  if (next.has(a.id)) next.delete(a.id)
                                  else next.add(a.id)
                                  return next
                                })
                              } else {
                                void window.api.system.showItem(a.filePath)
                              }
                            }}
                            className="flex min-w-0 flex-1 items-center gap-2 px-1 py-1.5 text-left text-[12px] text-white/60 hover:text-white/85"
                            title={libSelect ? '选择该资产' : '在文件夹中显示'}
                          >
                            {libSelect && (
                              <span className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[3px] border ${active ? 'border-[#35e6c2] bg-[#35e6c2] text-[#07110f]' : 'border-white/25'}`}>
                                {active && <Icon name="check" size={9} />}
                              </span>
                            )}
                            <span className="h-8 w-8 shrink-0 overflow-hidden rounded bg-white/5">
                              <Thumb path={a.filePath} size={160} className="h-full w-full object-cover" />
                            </span>
                            <span className="truncate">{a.fileName}</span>
                          </button>
                          <button
                            onClick={() => void deleteLibraryAssets([a.id])}
                            className="mr-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-white/25 hover:bg-rose-500/15 hover:text-rose-200"
                            title={syncLocalAssets ? '删除资产并删除本地文件' : '从资产库移除，不删除本地文件'}
                          >
                            <Icon name="trash" size={12} />
                          </button>
                        </div>
                      )
                    })}
                  </div>
                  {!assets.length && <div className="px-2 py-6 text-center text-[12px] text-white/30">资产库为空</div>}
                </div>
              )}
              {railShown === 'all' && (
                <div className="space-y-0.5">
                  {[
                    // 剪辑器未完善，入口整体隐藏（EDITOR_ENABLED 开关控制）
                    ...(EDITOR_ENABLED ? [{ icon: 'scissors', label: '时间线剪辑', action: () => setEditorOpen(true) }] : []),
                    { icon: 'settings', label: '设置', action: onSettings },
                    { icon: 'folder', label: '打开数据目录', action: () => void window.api.system.info().then((i) => void window.api.system.open(i.dataRoot)) },
                    { icon: 'home', label: '返回首页', action: onExit }
                  ].map((x) => (
                    <button
                      key={x.label}
                      onClick={() => {
                        x.action()
                        setRail('none')
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-[12.5px] text-white/60 hover:bg-white/5 hover:text-white"
                    >
                      <Icon name={x.icon} size={13} />
                      {x.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {flowMode && (
          <>
            {/* 预览风画布顶栏：标题 + 节点统计 + 视图切换（保留队列 / 支持作者） */}
            <div className="flow-topstrip">
              <div className="flow-top-left">
                <button className="flow-crumb-btn" onClick={onExit} title="返回首页">
                  <Icon name="folder" size={12} />
                  项目 / {project?.name ?? '未命名项目'}
                </button>
                <span className="flow-crumb-sep">/</span>
                <span className="flow-canvas-title">主画布</span>
                <span className="flow-canvas-sub">{nodes.length} 个节点 · {edges.length} 条连线</span>
                <span className="flow-saved-chip">
                  <Icon name="check" size={10} />
                  已保存
                </span>
              </div>
              <div className="flow-top-right">
                <div className="flow-view-tabs">
                  <span className="flow-view-tab active">画布</span>
                  {onOpenWorkbench && (
                    <button className="flow-view-tab" onClick={onOpenWorkbench} title="打开多分镜工作台（时间轴 · 分集 · 提示词）">
                      多分镜工作台
                    </button>
                  )}
                  <button
                    className={`flow-view-tab${rail === 'library' ? ' active' : ''}`}
                    onClick={() => setRail((p) => (p === 'library' ? 'none' : 'library'))}
                  >
                    素材库
                  </button>
                </div>
                <button
                  className={`flow-top-pill${queueOpen ? ' active' : ''}`}
                  onClick={() => setQueueOpen((v) => !v)}
                  title="Tela 队列：暂停 / 调序 / 清空"
                >
                  <Icon name="list" size={12} />
                  队列
                </button>
                <button className="flow-sponsor-pill" onClick={() => setSponsorOpen(true)} title="支持作者">
                  <Icon name="heart" size={12} />
                  支持作者
                </button>
                {EDITOR_ENABLED && (
                  <>
                    <button className="flow-top-pill" onClick={() => setEditorOpen(true)}>
                      <Icon name="scissors" size={12} />
                      剪辑
                    </button>
                    <button className="flow-top-pill primary" onClick={() => setEditorOpen(true)}>
                      <Icon name="download" size={12} />
                      导出
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* 左侧悬浮胶囊导航：与预览版一致，保留全部旧入口 */}
            <div className="flow-rail" data-panel="flow-rail">
              <button
                className="flow-rail-btn primary"
                title="添加节点"
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect()
                  setAddMenu({ x: r.right + 10, y: r.top })
                }}
              >
                <Icon name="plus" size={16} />
                <span className="flow-rail-tip">添加节点</span>
              </button>
              <div className="flow-rail-divider" />
              <button
                className={`flow-rail-btn${toolMode === 'select' ? ' active' : ''}`}
                title="选择 (V)"
                onClick={() => setToolMode('select')}
              >
                <Icon name="cursor" size={15} />
                <span className="flow-rail-tip">选择 (V)</span>
              </button>
              <button
                className={`flow-rail-btn${toolMode === 'pan' ? ' active' : ''}`}
                title="抓手 (H)"
                onClick={() => setToolMode('pan')}
              >
                <Icon name="hand" size={15} />
                <span className="flow-rail-tip">抓手 (H)</span>
              </button>
              <button
                className="flow-rail-btn"
                title="适应画布（显示全部节点）"
                onClick={() => {
                  if (nodes.length) flowRef.current?.fitView()
                }}
              >
                <Icon name="fit" size={15} />
                <span className="flow-rail-tip">适应画布</span>
              </button>
              <div className="flow-rail-divider" />
              <button
                className={`flow-rail-btn${rail === 'nodes' ? ' active' : ''}`}
                title="节点列表"
                onClick={() => setRail((p) => (p === 'nodes' ? 'none' : 'nodes'))}
              >
                <Icon name="list" size={15} />
                <span className="flow-rail-tip">节点列表</span>
              </button>
              <button
                className={`flow-rail-btn${rail === 'assets' ? ' active' : ''}`}
                title="素材广场"
                onClick={() => setRail((p) => (p === 'assets' ? 'none' : 'assets'))}
              >
                <Icon name="image" size={15} />
                <span className="flow-rail-tip">素材广场</span>
              </button>
              <button
                className={`flow-rail-btn${rail === 'library' ? ' active' : ''}`}
                title="资产库"
                onClick={() => setRail((p) => (p === 'library' ? 'none' : 'library'))}
              >
                <Icon name="folder" size={15} />
                <span className="flow-rail-tip">资产库</span>
              </button>
              <button
                className={`flow-rail-btn${rail === 'all' ? ' active' : ''}`}
                title="全部功能"
                onClick={() => setRail((p) => (p === 'all' ? 'none' : 'all'))}
              >
                <Icon name="grid" size={15} />
                <span className="flow-rail-tip">全部功能</span>
              </button>
              {onOpenWorkbench && (
                <button className="flow-rail-btn" title="打开多分镜工作台（时间轴 · 分集 · 提示词）" onClick={onOpenWorkbench}>
                  <Icon name="film" size={15} />
                  <span className="flow-rail-tip">多分镜工作台</span>
                </button>
              )}
              <div className="flow-rail-divider" />
              <button className="flow-rail-btn" title="快捷键对照表（?）" onClick={() => setShowShortcuts(true)}>
                <span className="flex h-[15px] w-[15px] items-center justify-center rounded-full border border-current text-[10px] leading-none">?</span>
                <span className="flow-rail-tip">快捷键</span>
              </button>
              <button className="flow-rail-btn" title="设置" onClick={onSettings}>
                <Icon name="settings" size={15} />
                <span className="flow-rail-tip">设置</span>
              </button>
              <button className="flow-rail-btn" title="返回首页" onClick={onExit}>
                <Icon name="home" size={15} />
                <span className="flow-rail-tip">首页</span>
              </button>
            </div>

            {/* 底部悬浮 dock：撤销/重做、选择/抓手、缩放、适配、重置、地图、日志、新节点 */}
            <div className="flow-dock" data-panel="flow-dock">
              <button className="flow-dock-btn" title="撤销 (Ctrl+Z)" onClick={undo}>
                <Icon name="undo" size={14} />
              </button>
              <button className="flow-dock-btn" title="重做 (Ctrl+Shift+Z)" onClick={redo}>
                <Icon name="redo" size={14} />
              </button>
              <span className="flow-dock-sep" />
              <button
                className={`flow-dock-btn${toolMode === 'select' ? ' active' : ''}`}
                title="选择 (V)"
                onClick={() => setToolMode('select')}
              >
                <Icon name="cursor" size={13} />
                选择
              </button>
              <button
                className={`flow-dock-btn${toolMode === 'pan' ? ' active' : ''}`}
                title="抓手 (H)"
                onClick={() => setToolMode('pan')}
              >
                <Icon name="hand" size={13} />
                抓手
              </button>
              <span className="flow-dock-sep" />
              <button className="flow-dock-btn" title="缩小 (Ctrl+-)" onClick={() => zoomStep(1 / 1.2)}>
                −
              </button>
              <span className="flow-zoom-text">{Math.round(view.k * 100)}%</span>
              <button className="flow-dock-btn" title="放大 (Ctrl+=)" onClick={() => zoomStep(1.2)}>
                +
              </button>
              <button
                className="flow-dock-btn"
                title="适应画布（显示全部节点）"
                onClick={() => {
                  if (nodes.length) flowRef.current?.fitView()
                }}
              >
                <Icon name="fit" size={14} />
              </button>
              <button
                className="flow-dock-btn"
                title="重置视图（回到原点 100%）"
                onClick={() => {
                  const reset = { x: 0, y: 0, k: 1 }
                  applyViewport(reset, 260)
                  persist(nodes, edges, reset)
                }}
              >
                <Icon name="refresh" size={14} />
              </button>
              <span className="flow-dock-sep" />
              <button
                data-panel="map-toggle"
                className={`flow-dock-btn${mapOpen ? ' active' : ''}`}
                title="画布地图（展开 / 收起）"
                onClick={() => {
                  setMapOpen((v) => !v)
                  setLogsOpen(false)
                }}
              >
                <Icon name="map" size={14} />
              </button>
              <button
                data-panel="logs-toggle"
                className={`flow-dock-btn${logsOpen ? ' active' : ''}`}
                title="生成日志（展开 / 收起）"
                onClick={() => {
                  setLogsOpen((v) => !v)
                  setMapOpen(false)
                }}
              >
                <Icon name="logs" size={14} />
              </button>
              <span className="flow-dock-sep" />
              <button
                className="flow-dock-btn run"
                title="添加新节点"
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect()
                  setAddMenu({ x: r.left - 90, y: r.top - 420 })
                }}
              >
                <Icon name="plus" size={14} />
                新节点
              </button>
            </div>
          </>
        )}

      </div>

      {/* 画布参考 */}
      <Modal open={!!canvasRefFor} onClose={() => setCanvasRefFor(null)} title="从画布中选择参考图" width={640}>
        {(() => {
          const pool = nodes.filter((n) => n.assetPath && n.id !== canvasRefFor)
          if (!pool.length) return <div className="py-10 text-center text-[13px] text-white/40">画布上还没有生成结果可以引用</div>
          return (
            <div className="grid grid-cols-4 gap-2.5">
              {pool.map((n) => (
                <button
                  key={n.id}
                  onClick={() => {
                    const target = nodes.find((x) => x.id === canvasRefFor)
                    if (!target || !n.assetPath) return
                    if (target.kind === 'video' && target.video) {
                      patchNode(target.id, {
                        video: { ...target.video, refImages: [...target.video.refImages, n.assetPath].slice(0, 4) }
                      })
                    } else {
                      patchNode(target.id, { refs: [...(target.refs ?? []), n.assetPath].slice(0, 4) })
                    }
                    setCanvasRefFor(null)
                    toast('已加入参考图', 'ok')
                  }}
                  className="overflow-hidden rounded-lg border border-white/8 hover:border-white/30"
                >
                  <div className="aspect-square bg-black/40">
                    <Thumb path={n.assetPath ?? ''} size={160} className="h-full w-full object-cover" />
                  </div>
                  <div className="truncate px-1.5 py-1 text-[10px] text-white/45">
                    {KIND_META[n.kind].label} {n.seq}
                  </div>
                </button>
              ))}
            </div>
          )
        })()}
      </Modal>

      <Modal open={historyOpen} onClose={() => setHistoryOpen(false)} title="从生成历史选择" width={720}>
        {assets.length === 0 ? (
          <div className="py-10 text-center text-[13px] text-white/40">当前项目还没有素材</div>
        ) : (
          <div className="grid grid-cols-4 gap-2.5">
            {assets.map((a) => (
              <button key={a.id} onClick={() => addFromHistory(a)} className="overflow-hidden rounded-lg border border-white/8 hover:border-white/25">
                <div className="aspect-square bg-black/40">
                  <Thumb path={a.filePath} size={160} className="h-full w-full object-cover" />
                </div>
                <div className="truncate px-1.5 py-1 text-[10px] text-white/50">{a.fileName}</div>
              </button>
            ))}
          </div>
        )}
      </Modal>

      {showShortcuts && <ShortcutsPanel onClose={() => setShowShortcuts(false)} />}

      {searchOpen && (
        <div className="fixed inset-0 z-[79] flex items-start justify-center pt-[18vh]" onClick={() => setSearchOpen(false)}>
          <div className="w-[420px] overflow-hidden rounded-xl border border-white/10 bg-[#1d1d1d] shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <input
              autoFocus
              placeholder="搜索画布节点…"
              onChange={(e) => {
                const q = e.target.value.trim()
                if (!q) return
                const hit = nodes.find((n) => (n.text ?? '').includes(q) || (n.image?.prompt ?? '').includes(q) || (n.video?.prompt ?? '').includes(q))
                if (hit) {
                  setSelected(hit.id)
                  const rect = areaRef.current?.getBoundingClientRect()
                  if (rect) {
                    setView((v) => ({
                      ...v,
                      x: rect.width / 2 - (hit.x + hit.w / 2) * v.k,
                      y: rect.height / 2 - (hit.y + hit.h / 2) * v.k
                    }))
                  }
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') setSearchOpen(false)
              }}
              className="h-11 w-full bg-transparent px-4 text-[13.5px] text-white outline-none placeholder:text-white/30"
            />
            <div className="border-t border-white/[0.07] px-4 py-2 text-[11px] text-white/30">
              回车跳到匹配节点 · Esc 关闭
            </div>
          </div>
        </div>
      )}

      {editorOpen && (
        <div className="absolute inset-0 z-40 flex flex-col bg-[#141414]">
          <div className="flex h-12 items-center justify-between border-b border-white/8 px-4">
            <span className="text-[14px] font-medium">时间线剪辑</span>
            <button className="flex h-7 w-7 items-center justify-center rounded-lg text-white/45 hover:bg-white/8 hover:text-white" onClick={() => setEditorOpen(false)}>
              <Icon name="x" size={15} />
            </button>
          </div>
          <div className="min-h-0 flex-1">
            <Editor />
          </div>
        </div>
      )}
    </div>
  )
}
