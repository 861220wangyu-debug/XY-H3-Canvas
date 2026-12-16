import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Icon } from '../components/Icon'
import { Button, Modal, Tag } from '../components/ui'
import { CanvasAgent } from '../components/canvas/CanvasAgent'
import { type AgentOp } from '../lib/agent-ops'
import { AddNodeMenu, type AddableKind } from '../components/canvas/AddNodeMenu'
import { TextOverlay } from '../components/canvas/NodePanel'
import { CanvasLogsPanel } from './SettingsTelaExtras'
import { NodeCard, KIND_META, type CanvasNodeData, type NodeKind } from '../components/canvas/CanvasNode'
import { NodePanel } from '../components/canvas/NodePanel'
import { ShortcutsPanel } from '../components/canvas/ShortcutsPanel'
import { EffectsPanel } from '../components/canvas/EffectsPanel'
import { QueueDrawer } from '../components/canvas/QueueDrawer'
import { CanvasMiniMap } from '../components/canvas/CanvasMiniMap'
import { buildVisionPrefix } from '../components/canvas/presets'
import { defaultImageData, defaultVideoData } from '../components/ParamPanels'
import { MOTION_PRESETS } from '../lib/motions'
import { MediaLightbox } from '../components/canvas/MediaLightbox'
import { CONFIG_NODE_ENABLED, EDITOR_ENABLED } from '../lib/features'
import { IMAGE_EXT, VIDEO_EXT, aspectOf, fitNodeSize, probeMediaSize } from '../lib/media'
import { assetUrl, useApp } from '../lib/store'
import { suggestBeats } from '../lib/prompt-segments'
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

const TITLE_H = 24
/** 连接点圆心与节点边框重合，连线直接贴住节点 */
const PORT_GAP = 0
const PANEL_W = 660
const RATIO = (k: NodeKind): number => KIND_META[k].ratio
const WIDTH = (k: NodeKind): number => KIND_META[k].width
const uid = (p: string): string => `${p}_${Math.random().toString(36).slice(2, 9)}`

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

/** 节点在世界坐标里的整体高度（含标题栏 + 标题下边距 6px） */
function nodeWorldH(n: CanvasNodeData): number {
  const bodyH = n.assetPath && n.assetWidth && n.assetHeight ? n.w * (n.assetHeight / n.assetWidth) : n.h || n.w * RATIO(n.kind)
  return bodyH + TITLE_H + 6
}

/**
 * 选中节点后控制面板的落位（屏幕像素坐标，1:1 渲染）。
 * 铁律：面板完整显示、不裁不被压 —— 永远贴在节点正下方 12px、水平居中于节点。
 * 放不下不靠压缩面板解决，交给 focusView 缩放画布腾空间。
 */
function layoutPanel(
  n: CanvasNodeData,
  v: { x: number; y: number; k: number },
  cw: number,
  _ch: number,
  _ph: number
): { left: number; top: number; side: PanelSide } {
  const k = v.k
  const nodeLeft = n.x * k + v.x
  const nodeTop = n.y * k + v.y
  const nodeH = nodeWorldH(n) * k
  const centerX = nodeLeft + (n.w * k) / 2
  const left = Math.min(Math.max(8, centerX - PANEL_W / 2), Math.max(8, cw - PANEL_W - 8))
  const top = nodeTop + nodeH + 12
  return { left, top, side: 'below' }
}

/**
 * 聚焦：让「节点 + 完整面板」整体落在视口内且不被节点遮挡。
 * 面板是 1:1 屏幕像素，高度与缩放无关，所以只能缩小画布给节点腾出竖直空间；
 * 之后把整体垂直居中、节点水平居中（面板跟着居中），节点图始终完整可见。
 */
function focusView(
  n: CanvasNodeData,
  v: { x: number; y: number; k: number },
  cw: number,
  ch: number,
  ph: number
): { x: number; y: number; k: number } {
  const wH = nodeWorldH(n)
  const GAP = 12
  const PAD = 12
  const panelH = Math.min(Math.max(ph, 120), ch - PAD * 2 - GAP)
  const avail = ch - PAD * 2 - GAP - panelH
  let k = v.k
  if (wH * k > avail) k = Math.max(0.12, avail / wH)
  const total = wH * k + GAP + panelH
  const topPad = Math.max(PAD, (ch - total) / 2)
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
  onSettings
}: {
  onExit: () => void
  onSettings: () => void
}): JSX.Element {
  const config = useApp((s) => s.config)
  const tela = useApp((s) => s.tela)
  const projectId = useApp((s) => s.currentProjectId)
  const projects = useApp((s) => s.projects)
  const assets = useApp((s) => s.assets)
  const refreshAssets = useApp((s) => s.refreshAssets)
  const toast = useApp((s) => s.toast)
  const project = projects.find((p) => p.id === projectId)

  const [nodes, setNodes] = useState<CanvasNodeData[]>([])
  const [previews, setPreviews] = useState<Record<string, string>>({})
  const [edges, setEdges] = useState<Edge[]>([])
  const [view, setView] = useState({ x: 0, y: 0, k: 1 })
  const [selected, setSelected] = useState<string | null>(null)
  /** 拖过节点的这一下不要再被当成点击：浏览器 pointerup 之后还会补一个 click，会把刚收起的卡片又弹出来 */
  const suppressClickRef = useRef(false)
  const [multiSelected, setMultiSelected] = useState<Set<string>>(new Set())
  /** 叠层大编辑器正在编辑的节点 id（null = 关闭） */
  const [editTextId, setEditTextId] = useState<string | null>(null)
  /** 画布左下角日志面板展开态 */
  const [logsOpen, setLogsOpen] = useState(false)
  /** 画布左下角画布地图（缩略导航）展开态 */
  const [mapOpen, setMapOpen] = useState(false)
  /** Tela 队列抽屉 */
  const [queueOpen, setQueueOpen] = useState(false)
  /** 节点全屏查看（生成结果放大看原始画幅） */
  const [lightbox, setLightbox] = useState<{ path: string; name?: string } | null>(null)
  const [marquee, setMarquee] = useState<null | { x1: number; y1: number; x2: number; y2: number }>(null)
  const [rail, setRail] = useState<'none' | 'nodes' | 'assets' | 'library' | 'all'>('none')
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
  const stateRef = useRef({ nodes, edges, view })
  const historyRef = useRef<{ past: Array<{ nodes: CanvasNodeData[]; edges: Edge[] }>; future: Array<{ nodes: CanvasNodeData[]; edges: Edge[] }> }>({
    past: [],
    future: []
  })
  const mouseRef = useRef({ x: 0, y: 0 })
  const clipboardRef = useRef<CanvasNodeData[]>([])
  const pasteTick = useRef(0)
  const [showShortcuts, setShowShortcuts] = useState(false)
  const [toolMode, setToolMode] = useState<'select' | 'pan'>('select')
  const [searchOpen, setSearchOpen] = useState(false)
  stateRef.current = { nodes, edges, view }

  /* ---------- 加载 ---------- */
  useEffect(() => {
    if (!projectId) return
    setLoaded(false)
    void (async () => {
      try {
        const remote = (await window.api.project.loadCanvas(projectId)) as CanvasState | null
        if (remote && Array.isArray(remote.nodes)) {
          let restored = remote.nodes.map((n, i) => ({
            ...n,
            seq: n.seq ?? i + 1,
            h: n.h ?? n.w * RATIO(n.kind),
            w: n.w ?? WIDTH(n.kind)
          }))
          // P0-1 对账：上次退出时还在 running 的节点，查任务真实状态；任务已死则落回 error/idle
          // 同时给所有节点回填生成时长徽标（job 成功记录的 elapsedSec / 时间差估算）
          try {
            const jobs = (await window.api.job.list(projectId)) as Job[]
            const byId = new Map(jobs.map((j) => [j.id, j]))
            const byNode = new Map<string, Job>()
            for (const j of jobs) if (j.nodeId && j.status === 'succeeded' && !byNode.has(j.nodeId)) byNode.set(j.nodeId, j)
            restored = restored.map((n) => {
              if (n.status !== 'running') {
                // 非 running 节点：回填最近一次成功任务的耗时
                const j = n.jobId ? byId.get(n.jobId) : byNode.get(n.id)
                if (j && j.status === 'succeeded' && typeof n.genElapsedSec !== 'number') {
                  const elapsed = (j as { elapsedSec?: number }).elapsedSec ?? j.updatedAt - j.createdAt
                  return { ...n, genElapsedSec: Math.round(elapsed / 1000) }
                }
                return n
              }
              if (!n.jobId) return { ...n, status: 'error' as const, error: '应用重启时任务中断，请重新生成' }
              const j = byId.get(n.jobId)
              if (!j) return { ...n, status: 'error' as const, error: '应用重启时任务中断，请重新生成' }
              if (j.status === 'succeeded') {
                const elapsed = (j as { elapsedSec?: number }).elapsedSec ?? j.updatedAt - j.createdAt
                return { ...n, status: 'idle' as const, progress: 0, genElapsedSec: Math.round(elapsed / 1000) }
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
            if (n.kind !== 'image' && n.kind !== 'video' && n.kind !== 'upscale') return n
            const fit =
              n.assetWidth && n.assetHeight
                ? fitNodeSize(n.assetWidth, n.assetHeight)
                : fitNodeSize(n.assetPath ? n.w : undefined, n.assetPath ? n.h : undefined)
            return n.w === fit.w && n.h === fit.h ? n : { ...n, w: fit.w, h: fit.h }
          })
          setNodes(sized)
          setEdges(Array.isArray(remote.edges) ? remote.edges : [])
          setView(remote.view ?? { x: 0, y: 0, k: 1 })
          probeNodeSizes(sized as CanvasNodeData[])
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
        if (!n.assetPath || !(n.kind === 'image' || n.kind === 'video' || n.kind === 'upscale')) continue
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
        setPreviews((prev) => ({ ...prev, [nodeId]: e.preview as string }))
      } else if (e.type === 'queued' || e.type === 'progress') {
        const p = e.progress ?? 0.2
        const cur = stateRef.current.nodes.find((x) => x.id === nodeId)
        // 进度没实际变化就不 setNodes：一次 setNodes 会重渲染整张画布；
        // 但进度文本变了要跟着更新（step 3/4 · 34s 在动，才不像卡死）
        if (
          !cur ||
          cur.status !== 'running' ||
          Math.abs((cur.progress ?? 0) - p) >= 0.01 ||
          cur.progressText !== e.message ||
          (typeof e.stepsTotal === 'number' && e.stepsTotal !== cur.genStepsTotal)
        ) {
          patchNode(nodeId, {
            status: 'running',
            progress: p,
            progressText: e.message,
            ...(typeof e.stepsTotal === 'number' && e.stepsTotal > 0 ? { genStepsTotal: e.stepsTotal } : {})
          })
        }
      } else if (e.type === 'succeeded') {
        const path = e.assetPaths?.[0]
        patchNode(nodeId, {
          status: 'done',
          progress: 1,
          ...(path ? { assetPath: path, assetName: path.split(/[\\/]/).pop() } : {}),
          ...(typeof e.elapsedSec === 'number' ? { genElapsedSec: e.elapsedSec } : {}),
          ...(typeof e.stepsTotal === 'number' && e.stepsTotal > 0 ? { genStepsTotal: e.stepsTotal } : {})
        })
        // 9:16 / 3:4 这类竖版产物：按真实像素重排节点，否则会被 16:9 的固定框裁掉
        if (path) void applyNodeGeometry(nodeId, path)
        setPreviews((prev) => {
          const next = { ...prev }
          delete next[nodeId]
          return next
        })
        void refreshAssets()
      } else if (e.type === 'canceled') {
        // 主动取消不是失败：回到空闲态，别在节点上留一条红字
        patchNode(nodeId, { status: 'idle', progress: 0, error: undefined })
        setPreviews((prev) => {
          const next = { ...prev }
          delete next[nodeId]
          return next
        })
      } else if (e.type === 'failed') {
        patchNode(nodeId, { status: 'error', error: e.error ?? '任务失败' })
        // 失败必须有主动提示：以前只有节点上一行「失败」两个字，用户根本不知道后端说了什么
        const short = (e.error ?? '任务失败').replace(/^HTTP\s+\d+\s+\S+\n/, '')
        useApp.getState().toast(`生成失败：${short.slice(0, 120)}`, 'error')
        setPreviews((prev) => {
          const next = { ...prev }
          delete next[nodeId]
          return next
        })
      }
    })
    return off
  }, [patchNode, refreshAssets, applyNodeGeometry])

  /* ---------- 运行中节点 vs 后端状态周期对账（意外退出的残留 running） ---------- */
  useEffect(() => {
    const t = setInterval(() => {
      const running = stateRef.current.nodes.filter((n) => n.status === 'running')
      if (!running.length) return
      void (async () => {
        try {
          const st = (await window.api.tela.task()) as { running?: boolean }
          const q = (await window.api.tela.queue?.().catch(() => null)) as {
            active?: { id?: string } | null
            pending?: Array<{ id?: string }>
          } | null
          const activeId: string | undefined = q?.active?.id ?? undefined
          const pendingIds = new Set((q?.pending ?? []).map((x) => x.id))
          if (st.running || activeId) {
            // 后端在跑任务：只处理远端已确认消失的 jobId
            const jobs = (await window.api.job.list(projectId ?? undefined)) as Job[]
            for (const n of running) {
              const j = jobs.find((x) => x.id === n.jobId)
              if (!j) continue
              const rid = (j as { remoteId?: string }).remoteId
              if (rid && rid !== activeId && !pendingIds.has(rid) && !pendingIds.size) {
                // 保守：仅在队列快照为空且 rid 不在活动位 → 中断
                patchNode(n.id, { status: 'error', error: '任务已不在后端队列（应用重启中断），请重新生成' })
              }
            }
          } else {
            // 后端空闲但节点还在 running → 全部判中断
            for (const n of running) {
              patchNode(n.id, { status: 'error', error: '后端无进行中的任务（应用重启中断），请重新生成' })
            }
          }
        } catch {
          /* 后端未起，等下一轮 */
        }
      })()
    }, 30000)
    return () => clearInterval(t)
  }, [projectId, patchNode])

  /* ---------- 视图缩放 / 平移 ---------- */
  /** 滚轮平移/缩放的存盘计时器：每帧 persist 会把 canvas.json 连同 .bak 各写一遍，滚轮会明显发涩 */
  const wheelSaveRef = useRef<number | null>(null)
  const onWheel = (e: React.WheelEvent): void => {
    e.preventDefault()
    const rect = areaRef.current?.getBoundingClientRect()
    if (!rect) return
    // 不带修饰键 = 平移（触控板双指滑动同此路）；Ctrl/⌘ 或触控板捏合 = 缩放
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
      const next = { x: view.x + dx, y: view.y + dy, k: view.k }
      setView(next)
      stateRef.current = { ...stateRef.current, view: next }
      flushView()
      return
    }
    const mx = e.clientX - rect.left
    const my = e.clientY - rect.top
    const factor = e.deltaY < 0 ? 1.08 : 1 / 1.08
    // 统一缩放范围 0.2-2.2（与快捷键缩放一致，P2-4）
    const k = Math.min(2.2, Math.max(0.2, view.k * factor))
    const scale = k / view.k
    const next = { x: mx - (mx - view.x) * scale, y: my - (my - view.y) * scale, k }
    setView(next)
    stateRef.current = { ...stateRef.current, view: next }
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
          setSelected(hits.length === 1 ? hits[0].id : null)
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
        seq: nodes.length + 1,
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
    const sx = e.clientX
    const sy = e.clientY
    const ox = target.x
    const oy = target.y
    // 小于 4px 的位移算点击，不算拖动：避免点播放按钮/句柄时节点抖动
    let moved = false
    /**
     * 拖动期间**完全不走 React**：直接改写节点 DOM 的 transform（GPU 合成），
     * 相关连线的 d 也直接写 SVG。这样：
     *  - 指针多久动一次就动一次，不会因为每帧整画布重渲而忽快忽慢；
     *  - 松手时节点就停在指针处，不存在「落后一帧/少一段位移」的漂移。
     * 松手后再把最终坐标一次性写回状态并落盘。
     */
    const el = (areaRef.current?.querySelector(`[data-node-id="${target.id}"]`) as HTMLElement) || null
    /**
     * 节点在拖动途中可能被 React 重新挂载（选中态切换、状态回填都会重建子树），
     * 一旦拿到的是脱离文档的旧元素，写进去的 transform 就没人看得见 —— 表现就是「节点不跟手、脱离指针」。
     * 所以每帧都验一次 isConnected，失效就重新查回来。
     */
    let elRef = el
    const resolveEl = (): HTMLElement | null => {
      if (elRef && elRef.isConnected) return elRef
      elRef = (areaRef.current?.querySelector(`[data-node-id="${target.id}"]`) as HTMLElement) || null
      return elRef
    }
    // 指针捕获：拖动期间即使划过 <video> 控件、其他节点或画布外沿，pointermove 也只送到这里
    try {
      resolveEl()?.setPointerCapture(e.pointerId)
    } catch {
      /* 合成事件或已捕获过，忽略 */
    }
    const prevUserSelect = document.body.style.userSelect
    document.body.style.userSelect = 'none'
    const relPaths: Array<{ el: SVGPathElement; from: string; to: string }> = []
    if (areaRef.current) {
      areaRef.current.querySelectorAll<SVGPathElement>('path[data-edge-id]').forEach((p) => {
        const eid = p.getAttribute('data-edge-id')
        const edge = edges.find((x) => x.id === eid)
        if (edge && (edge.from === target.id || edge.to === target.id)) {
          relPaths.push({ el: p, from: edge.from, to: edge.to })
        }
      })
    }
    let lastX = ox
    let lastY = oy
    let paintId = 0
    const paintEdges = (): void => {
      paintId = 0
      if (!relPaths.length) return
      const now = stateRef.current.nodes
      for (const r of relPaths) {
        const a = r.from === target.id ? { ...target, x: lastX, y: lastY } : now.find((n) => n.id === r.from)
        const b = r.to === target.id ? { ...target, x: lastX, y: lastY } : now.find((n) => n.id === r.to)
        if (!a || !b) continue
        r.el.setAttribute('d', buildPath(portPos(a, 'right'), portPos(b, 'left')))
      }
    }
    dragWithWindow(
      (ev) => {
        // 缩放比例每帧取实时的：拖动途中滚轮缩放/键盘缩放改过 view.k，用按下时的旧值会让位移比例失真
        const kNow = stateRef.current.view.k || 1
        const dx = (ev.clientX - sx) / kNow
        const dy = (ev.clientY - sy) / kNow
        if (!moved && Math.abs(dx) < 4 && Math.abs(dy) < 4) return
        if (!moved) {
          moved = true
          // 一旦开拖就把设置卡片收起来（左键右键一致）
          setSelected(null)
          armClickSuppress()
        }
        lastX = ox + dx
        lastY = oy + dy
        const node = resolveEl()
        if (node) {
          node.style.transform = `translate3d(${lastX - ox}px, ${lastY - oy}px, 0)`
          node.style.willChange = 'transform'
          // 拖起来的节点压在最上面，避免被别的节点盖住而看起来「丢了」
          node.style.zIndex = '999'
        }
        // 连线用 rAF 合并，指针 200Hz 时也不会狂写 SVG
        if (!paintId) paintId = requestAnimationFrame(paintEdges)
      },
      () => {
        if (paintId) {
          cancelAnimationFrame(paintId)
          paintId = 0
        }
        document.body.style.userSelect = prevUserSelect
        const node = resolveEl()
        try {
          node?.releasePointerCapture(e.pointerId)
        } catch {
          /* 已释放 */
        }
        if (!moved) {
          // 纯点击（无拖动）才弹面板：视频节点切到选中态（显示原生控件），其余节点普通选中
          if (!rightBtn) setSelected(target.id)
          return
        }
        paintEdges()
        // 同一帧里：先把最终位置提交进 React（flushSync 保证 DOM 已更新到新坐标），
        // 再撤掉临时 transform。顺序反了会看到节点闪回起点或双倍位移。
        const finalList = stateRef.current.nodes.map((n) => (n.id === target.id ? { ...n, x: lastX, y: lastY } : n))
        flushSync(() => {
          setNodes(finalList)
        })
        stateRef.current = { ...stateRef.current, nodes: finalList }
        const after = resolveEl()
        if (after) {
          after.style.transform = ''
          after.style.willChange = ''
          after.style.zIndex = ''
        }
        armClickSuppress()
        persist(finalList, stateRef.current.edges, stateRef.current.view)
      }
    )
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

  /* ---------- 节点操作 ---------- */
  const spawn = (
    kind: NodeKind,
    at?: { x: number; y: number },
    link?: { from: string; side: 'left' | 'right' }
  ): CanvasNodeData => {
    const rect = areaRef.current?.getBoundingClientRect()
    const cascade = (nodes.length % 6) * 46
    const pos = at ?? {
      x: ((rect?.width ?? 900) / 2 - view.x) / view.k - 160 + cascade,
      y: ((rect?.height ?? 700) / 2 - view.y) / view.k - 120 + cascade
    }
    const c = config?.comfy
    const seq = nodes.length + 1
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
    if (kind === 'video') base.video = defaultVideoData(c)
    if (kind === 'text' || kind === 'script') base.text = ''
    if (kind === 'config') {
      base.text = ''
      base.genMode = 'video'
      base.genCount = 1
    }
    pushHistory()
    commit((l) => [...l, base])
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

  /* ---------- 从系统直接拖入图片 / 视频 ---------- */
  const [dropHot, setDropHot] = useState(false)
  const onCanvasDragOver = (e: React.DragEvent): void => {
    const types = e.dataTransfer?.types ?? []
    // Files = 系统文件；application/x-h3-asset = 素材广场里拖出来的素材
    if (!types.includes('Files') && !types.includes('application/x-h3-asset')) return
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
    const dropAt = (dx = 0, dy = 0): { x: number; y: number } => ({
      x: (e.clientX - rect.left - view.x) / view.k + dx,
      y: (e.clientY - rect.top - view.y) / view.k + dy
    })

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
    setSelected(null)
  }

  const duplicateNode = (node: CanvasNodeData): void => {
    pushHistory()
    const copy: CanvasNodeData = {
      ...JSON.parse(JSON.stringify(node)),
      id: uid('n'),
      x: node.x + 40,
      y: node.y + 40,
      seq: nodes.length + 1,
      assetPath: undefined,
      assetName: undefined,
      assetWidth: undefined,
      assetHeight: undefined,
      status: 'idle',
      progress: 0
    }
    commit((l) => [...l, copy])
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
        seq: nodes.length + 1 + i,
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

  const runNode = async (nodeArg: CanvasNodeData): Promise<void> => {
    if (!projectId) return
    // 生成通道：本地 Tela 服务（ComfyUI 通道已从画布移除）
    if (!tela?.online) {
      return toast(`Tela 后端未连接：${config?.tela.baseUrl ?? ''}（设置 → Tela 后端）`, 'error')
    }
    // 按 id 重新查最新节点（防止面板/撤销后引用陈旧快照）
    const node = nodes.find((n) => n.id === nodeArg.id) ?? nodeArg
    if (node.status === 'running') return toast('该节点正在生成中，请等当前任务完成', 'warn')
    const prefix = buildVisionPrefix(node.vision)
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
      if (node.kind !== 'image' && node.kind !== 'video' && node.kind !== 'config' && node.kind !== 'upscale') {
        return toast('这个节点类型不需要生成', 'info')
      }
      // ── 超分节点：不吃提示词，只把上游的图/视频送去放大（Tela /api/generate/upscale）──
      if (node.kind === 'upscale') {
        const input = resources.find((r) => r.assetPath && (r.kind === 'image' || r.kind === 'video'))?.assetPath
        if (!input) return toast('超分节点需要上游连入一张图片或一段视频', 'warn')
        try {
          patchNode(node.id, { status: 'running', progress: 0.02, error: undefined })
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
          patchNode(node.id, { status: 'error', error: e instanceof Error ? e.message : String(e) })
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
      if (!rawPrompt.trim()) return toast('请填写提示词', 'warn')
      // 历史提示词：按项目留一份（上限 9999），面板右上角「历史提示词」可填回
      void window.api.promptHistory.add(projectId, { text: rawPrompt, nodeId: node.id, kind }).catch(() => undefined)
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
      const params: Record<string, unknown> = { ...genDefaults, ...(node.tela ?? {}) }
      // 生成配置节点的「张数」真正落到 batch_count（Tela 只在图像端消费，视频端忽略）
      if (kind === 'image' && Number(node.genCount) > 1) params.batchCount = Number(node.genCount)
      // 只有节点自己没定过画幅时才自动识别，别把用户/默认值显式选的画幅再改掉
      if (node.tela?.aspect === undefined) {
        const firstImage = refs.find((p) => IMAGE_EXT.test(p))
        if (firstImage) {
          const size = await probeMediaSize(firstImage)
          if (size) {
            params.aspect = aspectOf(size.w, size.h)
            patchNode(node.id, { tela: { ...(node.tela ?? {}), aspect: params.aspect as string } })
          }
        }
      }
      try {
        patchNode(node.id, { status: 'running', progress: 0.02, error: undefined })
        const job = (await window.api.tela.generate({
          projectId,
          nodeId: node.id,
          kind,
          prompt: prefix + finalPrompt,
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
        patchNode(node.id, { status: 'error', error: e instanceof Error ? e.message : String(e) })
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
            seq: cur.length + 1,
            status: 'idle'
          }
          if (op.kind === 'image') created.image = { ...defaultImageData(c), prompt: op.prompt ?? '' }
          if (op.kind === 'video') created.video = { ...defaultVideoData(c), prompt: op.prompt ?? '' }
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
    return layoutPanel(n, stateRef.current.view, cw, ch, panelH)
  }, [nodes, selected, panelH])

  /** 面板位置跟随画布：直接改 style，不触发 React 渲染，和画布动画同帧对齐 */
  useEffect(() => {
    const el = panelRef.current
    if (!el) return
    const n = nodes.find((x) => x.id === selected)
    if (!n) return
    const cw = areaRef.current?.clientWidth ?? 1000
    const ch = areaRef.current?.clientHeight ?? 800
    const lay = layoutPanel(n, view, cw, ch, panelH)
    const left = `${lay.left}px`
    const top = `${lay.top}px`
    if (el.style.left !== left) el.style.left = left
    if (el.style.top !== top) el.style.top = top
  }, [view, nodes, selected, panelH])

  /** 面板内容高度实测：layout effect 保证绘制前就拿到真实高度，选中瞬间不会有错位帧 */
  useLayoutEffect(() => {
    const el = panelRef.current
    if (!el) return
    const sync = (): void => setPanelH(el.scrollHeight)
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
    if (!selected) return
    const el = areaRef.current
    const n = stateRef.current.nodes.find((x) => x.id === selected)
    if (!el || !n) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const raf = requestAnimationFrame(() => {
      const ch = el.clientHeight
      const cw = el.clientWidth
      const v = stateRef.current.view
      const next = focusView(n, v, cw, ch, panelHRef.current)
      if (Math.abs(next.x - v.x) > 1 || Math.abs(next.y - v.y) > 1 || Math.abs(next.k - v.k) > 0.002)
        animateView(next, { wx: n.x + n.w / 2, wy: n.y + nodeWorldH(n) })
      // 兜底：图片/chip 撑开高度可能比首帧实测的更高，动画收尾后按真实高度再补一次（无则不动）
      timer = setTimeout(() => {
        const p = panelRef.current
        if (!p) return
        const limit = el.clientHeight - 4
        if (p.getBoundingClientRect().top - el.getBoundingClientRect().top + p.scrollHeight <= limit) return
        const v2 = stateRef.current.view
        const next2 = focusView(n, v2, el.clientWidth, el.clientHeight, p.scrollHeight)
        if (Math.abs(next2.y - v2.y) > 1 || Math.abs(next2.k - v2.k) > 0.002)
          animateView(next2, { wx: n.x + n.w / 2, wy: n.y + nodeWorldH(n) })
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
      setView({ x: 0, y: 0, k: 1 })
      stateRef.current = { ...stateRef.current, view: { x: 0, y: 0, k: 1 } }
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
    setView(next)
    // P2-4：适应视口结果也要持久化
    stateRef.current = { ...stateRef.current, view: next }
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
        clipboardRef.current = nodes.filter((n) => ids.includes(n.id)).map((n) => JSON.parse(JSON.stringify(n)))
        pasteTick.current = 0
        toast(`已复制 ${clipboardRef.current.length} 个节点`, 'ok')
        return
      }
      if (mod && k === 'v') {
        e.preventDefault()
        if (!clipboardRef.current.length) return
        const rect = areaRef.current?.getBoundingClientRect()
        const mx = rect ? (mouseRef.current.x - rect.left - stateRef.current.view.x) / stateRef.current.view.k : 0
        const my = rect ? (mouseRef.current.y - rect.top - stateRef.current.view.y) / stateRef.current.view.k : 0
        const minX = Math.min(...clipboardRef.current.map((n) => n.x))
        const minY = Math.min(...clipboardRef.current.map((n) => n.y))
        const off = pasteTick.current * 28
        pasteTick.current += 1
        pushHistory()
        const copies = clipboardRef.current.map((n, i) => ({
          ...(JSON.parse(JSON.stringify(n)) as CanvasNodeData),
          id: uid('n'),
          x: mx + (n.x - minX) + off,
          y: my + (n.y - minY) + off,
          seq: nodes.length + 1 + i,
          assetPath: undefined,
          assetName: undefined,
          assetWidth: undefined,
          assetHeight: undefined,
          status: 'idle' as const,
          progress: 0
        }))
        commit((l) => [...l, ...copies])
        setMultiSelected(new Set(copies.map((c) => c.id)))
        setSelected(copies.length === 1 ? copies[0].id : null)
        toast(`已粘贴 ${copies.length} 个节点`, 'ok')
        return
      }
      if (mod && k === 'd') {
        e.preventDefault()
        const ids = multiSelected.size ? [...multiSelected] : selected ? [selected] : []
        if (!ids.length) return
        pushHistory()
        const copies = nodes
          .filter((n) => ids.includes(n.id))
          .map((n, i) => ({
            ...(JSON.parse(JSON.stringify(n)) as CanvasNodeData),
            id: uid('n'),
            x: n.x + 40,
            y: n.y + 40,
            seq: nodes.length + 1 + i,
            assetPath: undefined,
            assetName: undefined,
            assetWidth: undefined,
            assetHeight: undefined,
            status: 'idle' as const,
            progress: 0
          }))
        commit((l) => [...l, ...copies])
        setMultiSelected(new Set(copies.map((c) => c.id)))
        setSelected(copies.length === 1 ? copies[0].id : null)
        return
      }
      if (mod && k === 'l') {
        e.preventDefault()
        const n = nodes.find((x) => x.id === selected)
        if (!n) {
          toast('先选中一个节点再连线', 'warn')
          return
        }
        const next: NodeKind = n.kind === 'image' ? 'video' : n.kind === 'video' ? (EDITOR_ENABLED ? 'editor' : 'image') : 'image'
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
      if (mod && k === 'g') {
        e.preventDefault()
        toast('分组功能未接入（画布暂无分组数据结构）', 'warn')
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
    <div className="relative flex h-full overflow-hidden bg-[#141414]">
      {/* 左栏 */}
      <div className="flex w-14 shrink-0 flex-col bg-[#121212] px-2 pb-3">
        <div className="mt-1 flex flex-col">
          {RAIL.filter((t) => t.id !== 'all').map((t) => (
            <button
              key={t.id}
              onClick={() => setRail((p) => (p === t.id ? 'none' : t.id))}
              className={`flex h-[57px] w-10 flex-col items-center justify-center gap-1 rounded-lg text-[9px] transition-colors ${
                rail === t.id ? 'bg-white/8 text-white' : 'text-white/45 hover:bg-white/5 hover:text-white/80'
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
            className={`flex h-[57px] w-10 flex-col items-center justify-center gap-1 rounded-lg text-[9px] transition-colors ${
              addMenu ? 'bg-white/8 text-white' : 'text-white/45 hover:bg-white/5 hover:text-white/80'
            }`}
          >
            <Icon name="plus" size={18} />
            <span className="whitespace-nowrap">添加节点</span>
          </button>
          <button
            onClick={() => setRail((p) => (p === 'all' ? 'none' : 'all'))}
            className={`flex h-[57px] w-10 flex-col items-center justify-center gap-1 rounded-lg text-[9px] transition-colors ${
              rail === 'all' ? 'bg-white/8 text-white' : 'text-white/45 hover:bg-white/5 hover:text-white/80'
            }`}
          >
            <Icon name="grid" size={18} />
            <span className="whitespace-nowrap">全部功能</span>
          </button>
          <button
            onClick={() => setShowShortcuts(true)}
            title="快捷键对照表（?）"
            className={`flex h-[57px] w-10 flex-col items-center justify-center gap-1 rounded-lg text-[9px] transition-colors ${
              showShortcuts ? 'bg-white/8 text-white' : 'text-white/45 hover:bg-white/5 hover:text-white/80'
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
        <div className="absolute inset-x-0 top-0 z-30 flex h-12 items-center justify-between px-3">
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
          style={{
            backgroundSize: `${26 * view.k}px ${26 * view.k}px`,
            backgroundPosition: `${view.x}px ${view.y}px`
          }}
          onWheel={onWheel}
          onDragOver={onCanvasDragOver}
          onDragLeave={onCanvasDragLeave}
          onDrop={onCanvasDrop}
          onPointerDown={(e) => (toolMode === 'pan' || e.button === 1 ? startPan(e) : startMarquee(e))}
          onDoubleClick={(e) => {
            const rect = areaRef.current?.getBoundingClientRect()
            if (!rect) return
            setAddMenu({ x: e.clientX, y: e.clientY })
            setPendingPoint({
              x: (e.clientX - rect.left - view.x) / view.k,
              y: (e.clientY - rect.top - view.y) / view.k
            })
          }}
        >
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
                <g key={p.id}>
                  {p.active && (
                    <path
                      d={p.d}
                      fill="none"
                      stroke="#13d5ff"
                      strokeWidth={7}
                      strokeLinecap="round"
                      opacity={0.18}
                      style={{ filter: 'blur(3px)' }}
                    />
                  )}
                  <path
                    data-edge-id={p.id}
                    d={p.d}
                    fill="none"
                    stroke={p.active ? '#13d5ff' : 'rgba(255,255,255,0.35)'}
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
              fill="none"
              stroke="#13d5ff"
              strokeWidth={1.5}
              strokeDasharray="4 4"
            />
          </svg>

          <div style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})`, transformOrigin: '0 0' }}>
            {/* 断线不再放按钮，改为双击连线（见上面 svg 里的透明命中线） */}
            {nodes.map((n) => {
              const upstreamPaths = edges
                .filter((e) => e.to === n.id)
                .map((e) => nodes.find((x) => x.id === e.from))
                .filter((x): x is CanvasNodeData => !!x?.assetPath)
                .map((x) => x.assetPath as string)
              return (
                <div key={n.id} data-node-id={n.id}>
                  <NodeCard
                    node={n}
                    selected={selected === n.id}
                    multi={multiSelected.has(n.id)}
                    upstream={upstreamPaths}
                    preview={previews[n.id]}
                    onSelect={() => {
                      // 拖动结束后浏览器补发的 click 落在这里：吃掉这一下，卡片保持收起
                      if (suppressClickRef.current) {
                        suppressClickRef.current = false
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

          {/* 控制面板：缩放层之外，1:1 像素渲染 */}
          {selectedNode && panelBase && (
            <NodePanel
              node={selectedNode}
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

        {/* 底部工具条 */}
        <div className="absolute bottom-2 left-2 z-20 flex h-10 items-center gap-2">
          <button
            className="flex h-8 w-8 items-center justify-center rounded-lg text-white/50 hover:bg-white/8"
            onClick={() => {
              if (!nodes.length) return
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
              setView(next)
              stateRef.current = { ...stateRef.current, view: next }
            }}
          >
            <Icon name="maximize" size={14} />
          </button>
          <button
            className="flex h-8 w-8 items-center justify-center rounded-lg text-white/50 hover:bg-white/8"
            onClick={() => {
              const next = { x: 0, y: 0, k: 1 }
              setView(next)
              stateRef.current = { ...stateRef.current, view: next }
              persist(nodes, edges, next)
            }}
          >
            <Icon name="refresh" size={14} />
          </button>
          <span className="mono text-[12px] text-white/50">{Math.round(view.k * 100)}%</span>

          {/* 画布地图：左下角按钮 + 上滑缩略导航 */}
          <button
            data-panel="map-toggle"
            onClick={() => {
              setMapOpen((v) => !v)
              setLogsOpen(false)
            }}
            title="画布地图"
            className={`ml-2 flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${
              mapOpen ? 'bg-[#13d5ff]/15 text-[#13d5ff]' : 'text-white/50 hover:bg-white/8'
            }`}
          >
            <Icon name="compass" size={14} />
          </button>

          {/* 日志：左下角按钮 + 上滑展开面板（270ms ease-out） */}
          <button
            data-panel="logs-toggle"
            onClick={() => {
              setLogsOpen((v) => !v)
              setMapOpen(false)
            }}
            title="生成日志"
            className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${
              logsOpen ? 'bg-[#13d5ff]/15 text-[#13d5ff]' : 'text-white/50 hover:bg-white/8'
            }`}
          >
            <Icon name="clock" size={14} />
          </button>
        </div>

        {/* 画布地图面板：锚在左下角工具条上方 */}
        {mapOpen && (
          <div className="absolute bottom-14 left-2 z-30">
            <CanvasMiniMap
              open={mapOpen}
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
                setView(next)
                stateRef.current = { ...stateRef.current, view: next }
                persist(nodes, edges, next)
              }}
            />
          </div>
        )}

        {/* 日志抽屉：锚在左下角工具条上方，展开动画 */}
        <div
          data-panel="logs"
          className={`absolute bottom-14 left-2 z-30 w-[460px] overflow-hidden rounded-xl border border-white/10 bg-[#161616] shadow-2xl transition-all duration-[270ms] ease-out ${
            logsOpen ? 'h-[320px] translate-y-0 opacity-100' : 'pointer-events-none h-0 translate-y-3 opacity-0'
          }`}
        >
          {logsOpen && <CanvasLogsPanel onClose={() => setLogsOpen(false)} />}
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
        />

        {/* 节点全屏：按原始画幅放大观看生成结果 */}
        {lightbox && <MediaLightbox path={lightbox.path} name={lightbox.name} onClose={() => setLightbox(null)} />}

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

        {rail !== 'none' && (
          <div className="absolute bottom-0 left-0 top-12 z-[58] w-[300px] border-r border-white/8 bg-[#161616] shadow-[0_0_18px_rgba(0,0,0,0.5)]">
            {rail !== 'assets' && (
              <div className="flex items-center justify-between px-3 py-2.5">
                <span className="text-[13px] font-medium text-white/85">
                  {rail === 'nodes' ? '节点列表' : rail === 'library' ? '资产库' : '全部功能'}
                </span>
                <button className="text-white/35 hover:text-white" onClick={() => setRail('none')}>
                  <Icon name="x" size={13} />
                </button>
              </div>
            )}
            {/* 素材广场自带头部和滚动区，不能再套一层 padding + 滚动，否则标签条被裁、滚动打架 */}
            <div className={rail === 'assets' ? 'h-full' : 'scroll-area h-[calc(100%-44px)] p-2'}>
              {rail === 'nodes' && (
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
              {rail === 'assets' && (
                <EffectsPanel
                  assets={assets}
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
              {rail === 'library' && (
                <div className="space-y-1">
                  {assets.map((a) => (
                    <button
                      key={a.id}
                      onClick={() => void window.api.system.showItem(a.filePath)}
                      className="flex w-full items-center gap-2 rounded-lg px-1 py-1.5 text-left text-[12px] text-white/60 hover:bg-white/5"
                    >
                      <span className="h-8 w-8 shrink-0 overflow-hidden rounded bg-white/5">
                        <Thumb path={a.filePath} size={160} className="h-full w-full object-cover" />
                      </span>
                      <span className="truncate">{a.fileName}</span>
                    </button>
                  ))}
                  {!assets.length && <div className="px-2 py-6 text-center text-[12px] text-white/30">资产库为空</div>}
                </div>
              )}
              {rail === 'all' && (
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
