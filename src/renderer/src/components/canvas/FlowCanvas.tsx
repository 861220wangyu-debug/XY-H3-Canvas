import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState
} from 'react'
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  BackgroundVariant,
  ConnectionLineType,
  ConnectionMode,
  SelectionMode,
  Handle,
  MarkerType,
  Position,
  applyNodeChanges,
  useReactFlow,
  type Connection,
  type Edge as RFEdge,
  type Node,
  type NodeChange,
  type NodeProps,
  type OnConnectEnd,
  type OnConnectStart,
  type Viewport
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { Icon } from '../Icon'
import { NodeCard, KIND_META, type CanvasNodeData } from './CanvasNode'
import { fitNodeSize } from '../../lib/media'
import type { CanvasEdge } from '../../lib/canvas-core'

const TITLE_H = 24
const NODE_HEAD = TITLE_H + 6
const GROUP_PAD = 14
const GROUP_HEAD = 34
const GROUP_PREFIX = 'gbox_'

export interface FlowCanvasHandle {
  fitView: () => void
  resetView: () => void
  zoomIn: () => void
  zoomOut: () => void
  setViewport: (v: { x: number; y: number; k: number }, opts?: { duration?: number }) => void
  getViewport: () => { x: number; y: number; k: number }
}

interface FlowApi {
  onDelete: (id: string) => void
  onEditText: (id: string) => void
  onFullscreen: (n: CanvasNodeData) => void
  onExtend: (n: CanvasNodeData) => void
  onComparePick: (id: string, slot: 'a' | 'b') => void
  onCompareZoom: (id: string) => void
  onGroupRename: (gid: string, name: string) => void
  onGroupSelect: (ids: string[]) => void
}

export interface FlowCanvasProps {
  nodes: CanvasNodeData[]
  edges: CanvasEdge[]
  view: { x: number; y: number; k: number }
  selected: string | null
  multiSelected: Set<string>
  previews: Record<string, string>
  upByNode: Map<string, string[]>
  missingSet: Set<string>
  toolMode: 'select' | 'pan'
  onSelectionChange: (ids: string[], primary: string | null) => void
  onSelectGroup: (ids: string[]) => void
  onDelete: (id: string) => void
  onEditText: (id: string) => void
  onFullscreen: (n: CanvasNodeData) => void
  onExtend: (n: CanvasNodeData) => void
  onComparePick: (id: string, slot: 'a' | 'b') => void
  onCompareZoom: (id: string) => void
  onDragStart: () => void
  onMoveNodes: (updates: Array<{ id: string; x: number; y: number }>) => void
  onConnect: (from: string, to: string) => void
  onRemoveEdge: (id: string) => void
  onLinkDrop: (from: string, side: 'left' | 'right', clientX: number, clientY: number, world: { x: number; y: number }) => void
  onViewportMove: (v: { x: number; y: number; k: number }) => void
  onViewportEnd: (v: { x: number; y: number; k: number }) => void
  onPaneDoubleClick: (clientX: number, clientY: number, world: { x: number; y: number }) => void
  onGroupRename: (gid: string, name: string) => void
}

function visualWidth(n: CanvasNodeData): number {
  let w = n.w || KIND_META[n.kind].width
  const mediaLike = n.kind === 'image' || n.kind === 'fork' || n.kind === 'video' || n.kind === 'swap' || n.kind === 'upscale'
  const m = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(String(n.tela?.aspect ?? ''))
  if (mediaLike && m) {
    const aw = Number(m[1])
    const ah = Number(m[2])
    if (aw > 0 && ah > 0 && (n.status === 'running' || !(n.assetWidth && n.assetHeight))) w = fitNodeSize(aw, ah).w
  }
  return w
}

function visualHeight(n: CanvasNodeData): number {
  let h = n.assetWidth && n.assetHeight ? n.w * (n.assetHeight / n.assetWidth) : n.h || n.w * KIND_META[n.kind].ratio
  const mediaLike = n.kind === 'image' || n.kind === 'fork' || n.kind === 'video' || n.kind === 'swap' || n.kind === 'upscale'
  const m = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(String(n.tela?.aspect ?? ''))
  if (mediaLike && m) {
    const aw = Number(m[1])
    const ah = Number(m[2])
    if (aw > 0 && ah > 0 && (n.status === 'running' || !(n.assetWidth && n.assetHeight))) h = fitNodeSize(aw, ah).h
  }
  return h
}

function missingRefCount(n: CanvasNodeData, missing: Set<string>): number {
  if (!missing.size) return 0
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
    if (missing.has(key)) seen.add(key)
  }
  return seen.size
}

/** 节点标题栏下的预览区中心：与旧画布端口同心，React Flow 连线就贴在这里 */
function FlowNode({ data, selected }: NodeProps): JSX.Element {
  const node = data.node as CanvasNodeData
  const api = data.api as FlowApi
  const hostRef = useRef<HTMLDivElement>(null)
  const bodyH = visualHeight(node)
  const portTop = NODE_HEAD + bodyH / 2
  const frameW = visualWidth(node)
  useEffect(() => {
    // React Flow 认 nodrag 类：旧节点里的按钮/输入是 data-nodrag，补上类避免点按钮时把整块节点拖走
    hostRef.current?.querySelectorAll('[data-nodrag], button, input, textarea, select, a').forEach((el) => {
      el.classList.add('nodrag')
    })
  })
  return (
    <div ref={hostRef} data-node-id={node.id} className="h3-flow-node" style={{ width: frameW }}>
      <NodeCard
        flowMode
        node={node}
        selected={!!selected || !!data.forceSelected}
        multi={!!data.multi}
        upstream={data.upstream as string[]}
        preview={data.preview as string | undefined}
        missing={!!data.missing}
        missingRefs={data.missingRefs as number}
        onDelete={() => api.onDelete(node.id)}
        onEditText={node.kind === 'text' || node.kind === 'script' ? () => api.onEditText(node.id) : undefined}
        onFullscreen={node.assetPath ? () => api.onFullscreen(node) : undefined}
        onExtend={node.assetPath ? () => api.onExtend(node) : undefined}
        onComparePick={node.kind === 'compare' ? (slot) => api.onComparePick(node.id, slot) : undefined}
        onCompareZoom={node.kind === 'compare' ? () => api.onCompareZoom(node.id) : undefined}
      />
      <Handle
        type="target"
        id="in"
        position={Position.Left}
        className="h3-flow-handle"
        style={{ top: portTop }}
      >
        <Icon name="plus" size={12} />
      </Handle>
      <Handle
        type="source"
        id="out"
        position={Position.Right}
        className="h3-flow-handle"
        style={{ top: portTop }}
      >
        <Icon name="plus" size={12} />
      </Handle>
    </div>
  )
}

function FlowGroupNode({ data }: NodeProps): JSX.Element {
  const api = data.api as FlowApi
  const gid = data.groupId as string
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(String(data.name ?? ''))
  useEffect(() => {
    if (!editing) setText(String(data.name ?? ''))
  }, [data.name, editing])
  const commit = (): void => {
    setEditing(false)
    const name = text.trim()
    if (name !== String(data.name ?? '')) api.onGroupRename(gid, name)
  }
  return (
    <div
      className="flow-group-box pointer-events-none absolute rounded-lg border border-dashed border-[#13d5ff]/45 bg-[#13d5ff]/[0.03]"
      style={{
        left: 0,
        top: 0,
        width: '100%',
        height: '100%'
      }}
    >
      <div
        className="flow-group-head pointer-events-auto absolute left-0 top-0 flex w-full cursor-move items-center gap-2 rounded-t-lg bg-[#13d5ff]/10 px-2 text-[11px] text-[#13d5ff] hover:bg-[#13d5ff]/20"
        style={{ height: GROUP_HEAD - 8 }}
        title="拖动整组移动 · 双击改名"
        onDoubleClick={(e) => {
          e.stopPropagation()
          if (editing) return
          setEditing(true)
        }}
        onClick={(e) => {
          e.stopPropagation()
          api.onGroupSelect((data.members as string[]) ?? [])
        }}
      >
        {editing ? (
          <input
            autoFocus
            value={text}
            placeholder="组名"
            onChange={(e) => setText(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'Enter') commit()
              else if (e.key === 'Escape') setEditing(false)
            }}
            className="nodrag h-[20px] w-[160px] rounded border border-[#13d5ff]/50 bg-black/70 px-1.5 text-[11px] text-white outline-none"
          />
        ) : (
          <>
            <span className="truncate font-medium">{String(data.name || `组 · ${data.count}`)}</span>
            <span className="shrink-0 text-[10px] text-[#13d5ff]/60">{String(data.count)} 个</span>
          </>
        )}
      </div>
    </div>
  )
}

const nodeTypes = { flowNode: FlowNode, flowGroup: FlowGroupNode }

const FlowCanvasInner = forwardRef<FlowCanvasHandle, FlowCanvasProps>(function FlowCanvasInner(props, ref) {
  const rf = useReactFlow()
  const cbRef = useRef(props)
  cbRef.current = props

  const apiRef = useRef<FlowApi>({
    onDelete: (id) => cbRef.current.onDelete(id),
    onEditText: (id) => cbRef.current.onEditText(id),
    onFullscreen: (n) => cbRef.current.onFullscreen(n),
    onExtend: (n) => cbRef.current.onExtend(n),
    onComparePick: (id, slot) => cbRef.current.onComparePick(id, slot),
    onCompareZoom: (id) => cbRef.current.onCompareZoom(id),
    onGroupRename: (gid, name) => cbRef.current.onGroupRename(gid, name),
    onGroupSelect: (ids) => cbRef.current.onSelectGroup(ids)
  })

  useImperativeHandle(ref, () => ({
    fitView: () => void rf.fitView({ padding: 0.12, duration: 260, maxZoom: 1.4 }),
    resetView: () => void rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 260 }),
    zoomIn: () => void rf.zoomIn({ duration: 180 }),
    zoomOut: () => void rf.zoomOut({ duration: 180 }),
    setViewport: (v, opts) => void rf.setViewport({ x: v.x, y: v.y, zoom: v.k }, { duration: opts?.duration ?? 0 }),
    getViewport: () => {
      const v = rf.getViewport()
      return { x: v.x, y: v.y, k: v.zoom }
    }
  }), [rf])

  const buildNodes = useCallback((): Node[] => {
    const { nodes, selected, multiSelected, previews, upByNode, missingSet } = props
    const groupMap = new Map<string, { id: string; x: number; y: number; w: number; h: number; count: number; name?: string; members: string[] }>()
    for (const n of nodes) {
      if (!n.groupId) continue
      const top = n.y
      const nw = visualWidth(n)
      const bot = n.y + NODE_HEAD + visualHeight(n)
      const g = groupMap.get(n.groupId)
      if (!g) {
        groupMap.set(n.groupId, { id: n.groupId, x: n.x, y: top, w: nw, h: bot - top, count: 1, name: n.groupName, members: [n.id] })
      } else {
        const right = Math.max(g.x + g.w, n.x + nw)
        const bottom = Math.max(g.y + g.h, bot)
        g.x = Math.min(g.x, n.x)
        g.y = Math.min(g.y, top)
        g.w = right - g.x
        g.h = bottom - g.y
        g.count += 1
        g.members.push(n.id)
        if (!g.name && n.groupName) g.name = n.groupName
      }
    }
    const groupNodes: Node[] = [...groupMap.values()].map((g) => {
      const w = g.w + GROUP_PAD * 2
      const h = g.h + GROUP_HEAD + GROUP_PAD
      return {
        id: `${GROUP_PREFIX}${g.id}`,
        type: 'flowGroup',
        position: { x: g.x - GROUP_PAD, y: g.y - GROUP_HEAD },
        width: w,
        height: h,
        data: { api: apiRef.current, groupId: g.id, name: g.name, count: g.count, members: g.members },
        draggable: true,
        selectable: false,
        connectable: false,
        focusable: false,
        zIndex: -5,
        // 组框空白区域不拦截画布框选/平移；仅标题栏（pointer-events-auto）负责拖动与选中整组
        style: { width: w, height: h, pointerEvents: 'none' }
      } as Node
    })
    const flowNodes: Node[] = nodes.map((n) => ({
      id: n.id,
      type: 'flowNode',
      position: { x: n.x, y: n.y },
      width: visualWidth(n),
      height: NODE_HEAD + visualHeight(n),
      data: {
        node: n,
        api: apiRef.current,
        upstream: upByNode.get(n.id) ?? [],
        preview: previews[n.id],
        missing: !!n.assetPath && missingSet.has(n.assetPath.toLowerCase()),
        missingRefs: missingRefCount(n, missingSet),
        multi: multiSelected.has(n.id),
        forceSelected: selected === n.id
      },
      selected: selected === n.id || multiSelected.has(n.id),
      draggable: true,
      selectable: true,
      connectable: true,
      zIndex: selected === n.id ? 40 : 10 + (n.seq || 0)
    } as Node))
    return [...groupNodes, ...flowNodes]
  }, [props.nodes, props.selected, props.multiSelected, props.previews, props.upByNode, props.missingSet])

  const [rfNodes, setRfNodesState] = useState<Node[]>(() => buildNodes())
  const rfNodesRef = useRef<Node[]>(rfNodes)
  const dragPushedRef = useRef(false)
  const dragIdsRef = useRef<Set<string>>(new Set())
  const boxSelectingRef = useRef(false)
  const boxSelectGuardRef = useRef(0)
  const setRfNodes = useCallback((next: Node[] | ((prev: Node[]) => Node[])) => {
    const value = typeof next === 'function' ? (next as (prev: Node[]) => Node[])(rfNodesRef.current) : next
    rfNodesRef.current = value
    setRfNodesState(value)
  }, [])

  /**
   * props.nodes 更新（生成进度、预览帧等）时只更新节点数据/选中态，
   * 保留 React Flow 测好的 measured 与拖动中的 position。
   * 否则每 300ms 的进度刷新都会把节点重建、丢掉 measured，连线会消失、拖动会被拽回起点。
   */
  useEffect(() => {
    const desired = buildNodes()
    const prev = rfNodesRef.current
    const prevMap = new Map(prev.map((n) => [n.id, n]))
    const sameArray = (a: unknown, b: unknown): boolean => {
      if (a === b) return true
      if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
      for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false
      return true
    }
    let changed = desired.length !== prev.length
    const next = desired.map((dn, i) => {
      const old = prevMap.get(dn.id)
      if (!old) {
        changed = true
        return dn
      }
      const keepPos = dragIdsRef.current.has(dn.id)
      const nextPos = keepPos ? old.position : dn.position
      const samePos = old.position.x === nextPos.x && old.position.y === nextPos.y
      const od = old.data as Record<string, unknown>
      const nd = dn.data as Record<string, unknown>
      let sameData = true
      for (const k of new Set([...Object.keys(od), ...Object.keys(nd)])) {
        if (od[k] !== nd[k] && !sameArray(od[k], nd[k])) {
          sameData = false
          break
        }
      }
      const sameNode =
        sameData &&
        samePos &&
        old.width === dn.width &&
        old.height === dn.height &&
        old.selected === dn.selected &&
        old.zIndex === dn.zIndex
      if (sameNode) return old
      changed = true
      return {
        ...old,
        ...dn,
        data: sameData ? old.data : { ...od, ...nd },
        measured: old.measured,
        dragging: old.dragging,
        position: nextPos,
        selected: dn.selected
      } as Node
    })
    if (!changed) {
      for (let i = 0; i < next.length; i += 1) if (next[i] !== prev[i]) { changed = true; break }
    }
    if (changed) setRfNodes(next)
  }, [buildNodes, setRfNodes])

  const rfEdges = useMemo<RFEdge[]>(() => {
    const { edges, selected } = props
    return edges.map((e) => {
      const active = selected === e.from || selected === e.to
      const stroke = active ? 'rgba(77,242,200,.86)' : 'rgba(160,174,188,.46)'
      return {
        id: e.id,
        source: e.from,
        target: e.to,
        sourceHandle: 'out',
        targetHandle: 'in',
        type: 'default',
        animated: active,
        selectable: false,
        focusable: false,
        interactionWidth: 18,
        style: {
          stroke,
          strokeWidth: active ? 1.8 : 1.4
        },
        markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14, color: stroke }
      } as RFEdge
    })
  }, [props.edges, props.selected])

  const notifySelection = useCallback((next: Node[], changes: NodeChange[]) => {
    const selChanges = changes.filter((c) => c.type === 'select') as Array<{ type: 'select'; id: string; selected: boolean }>
    const ids = next.filter((n) => n.type === 'flowNode' && n.selected).map((n) => n.id)
    const turnedOn = selChanges.filter((c) => c.selected).map((c) => c.id)
    const boxSelect = boxSelectingRef.current || Date.now() < boxSelectGuardRef.current
    let primary: string | null = cbRef.current.selected
    if (boxSelect) primary = null
    else if (turnedOn.length === 1) primary = turnedOn[0]
    else if (turnedOn.length > 1) primary = null
    else if (primary && !ids.includes(primary)) primary = null
    if (!boxSelect && !primary && ids.length === 1) primary = ids[0]
    cbRef.current.onSelectionChange(ids, primary)
  }, [])

  const onNodesChange = useCallback((changes: NodeChange[]) => {
    const safe = changes.filter((c) => c.type !== 'remove')
    if (!safe.length) return
    const prev = rfNodesRef.current
    const next = applyNodeChanges(safe, prev)
    setRfNodes(next)
    if (safe.some((c) => c.type === 'select')) notifySelection(next, safe)
  }, [notifySelection, setRfNodes])

  const groupDragRef = useRef<{ id: string; lastX: number; lastY: number; memberIds: string[] } | null>(null)
  const connectStartRef = useRef<{ nodeId: string; handleType: string; x: number; y: number } | null>(null)

  const onNodeDragStart = useCallback((_e: React.MouseEvent, node: Node) => {
    dragPushedRef.current = false
    if (node.type === 'flowGroup') {
      const members = ((node.data as { members?: string[] }).members ?? [])
      groupDragRef.current = { id: node.id, lastX: node.position.x, lastY: node.position.y, memberIds: members }
      dragIdsRef.current = new Set([node.id, ...members])
    } else {
      groupDragRef.current = null
      dragIdsRef.current = new Set([node.id])
    }
  }, [])

  const onNodeDrag = useCallback((_e: React.MouseEvent, node: Node) => {
    if (!dragPushedRef.current) {
      dragPushedRef.current = true
      cbRef.current.onDragStart()
    }
    const gd = groupDragRef.current
    if (!gd || node.type !== 'flowGroup') return
    const dx = node.position.x - gd.lastX
    const dy = node.position.y - gd.lastY
    if (!dx && !dy) return
    gd.lastX = node.position.x
    gd.lastY = node.position.y
    const memberSet = new Set(gd.memberIds)
    setRfNodes((nds) => nds.map((n) => {
      if (n.id === gd.id) return { ...n, position: { x: node.position.x, y: node.position.y } }
      if (memberSet.has(n.id)) return { ...n, position: { x: n.position.x + dx, y: n.position.y + dy } }
      return n
    }))
  }, [setRfNodes])

  const onNodeDragStop = useCallback(() => {
    if (dragPushedRef.current) {
      const updates = rfNodesRef.current
        .filter((n) => n.type === 'flowNode')
        .map((n) => ({ id: n.id, x: n.position.x, y: n.position.y }))
      cbRef.current.onMoveNodes(updates)
    }
    dragPushedRef.current = false
    groupDragRef.current = null
    dragIdsRef.current = new Set()
  }, [])

  const onNodeClick = useCallback((e: React.MouseEvent, node: Node) => {
    if (node.type === 'flowGroup') {
      e.stopPropagation()
      apiRef.current.onGroupSelect(((node.data as { members?: string[] }).members ?? []))
      return
    }
    if (node.type !== 'flowNode') return
    // 框选后节点在 React Flow 里已是 selected（但没弹卡片），再次单击它不会触发 select 变更；
    // 这里补一次明确的单选，保证单击能打开设置卡片。Shift/Ctrl 多选交给 React Flow 的 select 变更。
    if (!e.shiftKey && !e.metaKey && !e.ctrlKey && cbRef.current.selected !== node.id) {
      cbRef.current.onSelectionChange([node.id], node.id)
    }
  }, [])

  const onConnect = useCallback((conn: Connection) => {
    if (!conn.source || !conn.target || conn.source === conn.target) return
    if (conn.sourceHandle === 'out') cbRef.current.onConnect(conn.source, conn.target)
    else cbRef.current.onConnect(conn.target, conn.source)
  }, [])

  const onConnectStart: OnConnectStart = useCallback((event, params) => {
    const pt = 'changedTouches' in event ? event.changedTouches[0] : event
    connectStartRef.current = { nodeId: params.nodeId ?? '', handleType: params.handleType ?? 'source', x: pt.clientX, y: pt.clientY }
  }, [])

  const onConnectEnd: OnConnectEnd = useCallback((event, state) => {
    const start = connectStartRef.current
    connectStartRef.current = null
    if (!start) return
    const pt = 'changedTouches' in event ? event.changedTouches[0] : event
    const target = event.target as HTMLElement | null
    if (target?.closest('.react-flow__node, .react-flow__handle, .react-flow__panel, [data-panel]')) return
    if (state.toNode || Math.hypot(pt.clientX - start.x, pt.clientY - start.y) < 4) return
    const side: 'left' | 'right' = start.handleType === 'source' ? 'right' : 'left'
    const world = rf.screenToFlowPosition({ x: pt.clientX, y: pt.clientY })
    cbRef.current.onLinkDrop(start.nodeId, side, pt.clientX, pt.clientY, world)
  }, [rf])

  const isValidConnection = useCallback((conn: Connection | RFEdge) => {
    return conn.source !== conn.target
  }, [])

  const initialViewport = useMemo<Viewport>(() => ({
    x: props.view.x,
    y: props.view.y,
    zoom: props.view.k
  // 只在挂载时取初始视口；之后视口由 React Flow 自己维护，避免旧 view state 把用户平移拽回去
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [])

  return (
    <div
      className={`flow-shell absolute inset-0 ${props.toolMode === 'pan' ? 'flow-pan' : ''}`}
      onDoubleClick={(e) => {
        const el = e.target as HTMLElement | null
        if (el?.closest('.react-flow__node, .react-flow__edge, .react-flow__panel, [data-panel]')) return
        const world = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY })
        cbRef.current.onPaneDoubleClick(e.clientX, e.clientY, world)
      }}
    >
      <ReactFlow
        nodes={rfNodes}
        edges={rfEdges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onNodeClick={onNodeClick}
        onNodeDragStart={onNodeDragStart}
        onNodeDrag={onNodeDrag}
        onNodeDragStop={onNodeDragStop}
        onConnect={onConnect}
        onConnectStart={onConnectStart}
        onConnectEnd={onConnectEnd}
        isValidConnection={isValidConnection}
        // React Flow 会把「不可选中且没有 onClick」的连线标成 inactive（pointer-events:none），
        // 导致双击断线收不到事件；这里挂一个空 onClick 保持连线命中，双击时再移除。
        onEdgeClick={() => {}}
        onEdgeDoubleClick={(e, edge) => {
          e.stopPropagation()
          cbRef.current.onRemoveEdge(edge.id)
        }}
        onPaneClick={() => cbRef.current.onSelectionChange([], null)}
        onSelectionStart={() => {
          boxSelectingRef.current = true
          cbRef.current.onSelectionChange([], null)
        }}
        onSelectionEnd={() => {
          boxSelectingRef.current = false
          boxSelectGuardRef.current = Date.now() + 180
        }}
        onMove={(_, vp) => cbRef.current.onViewportMove({ x: vp.x, y: vp.y, k: vp.zoom })}
        onMoveEnd={(_, vp) => cbRef.current.onViewportEnd({ x: vp.x, y: vp.y, k: vp.zoom })}
        defaultViewport={initialViewport}
        minZoom={0.2}
        maxZoom={2.2}
        connectionMode={ConnectionMode.Loose}
        connectionLineType={ConnectionLineType.Bezier}
        connectionLineStyle={{ stroke: '#35e6c2', strokeWidth: 2, strokeDasharray: '6 6' }}
        panOnDrag={props.toolMode === 'pan' ? true : [1]}
        selectionOnDrag={props.toolMode === 'select'}
        selectionMode={SelectionMode.Partial}
        multiSelectionKeyCode="Shift"
        deleteKeyCode={null}
        zoomOnDoubleClick={false}
        zoomOnScroll
        panOnScroll={false}
        nodeDragThreshold={3}
        selectNodesOnDrag={false}
        nodesConnectable
        edgesReconnectable={false}
        proOptions={{ hideAttribution: true }}
        colorMode="dark"
      >
        <Background variant={BackgroundVariant.Dots} gap={24} size={1.1} color="rgba(255,255,255,0.105)" />
      </ReactFlow>
    </div>
  )
})

const FlowCanvas = forwardRef<FlowCanvasHandle, FlowCanvasProps>(function FlowCanvas(props, ref) {
  return (
    <ReactFlowProvider>
      <FlowCanvasInner {...props} ref={ref} />
    </ReactFlowProvider>
  )
})

export default FlowCanvas