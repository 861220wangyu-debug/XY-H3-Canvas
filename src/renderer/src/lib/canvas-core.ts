/**
 * 画布内核 —— 连线语义与生成编排（infinite-canvas 同构实现）
 *
 * 两类连线（CanvasConnectionKind）：
 *  - input：上游资源流入本节点作为生成参考（素材→节点 / 素材→Config）
 *  - lineage：生成谱系（Config/源节点 → 产物节点），retry/repeat 沿此回溯
 *
 * 资源解析优先级（getGenerationResourceNodes）：
 *  1. 本节点连出到 Config 的 input 连线 → 用 Config 的所有 input 资源
 *  2. 直连本节点的 input 资源
 *  3. 都没有 → 空数组（纯文生）
 */

export type ConnectionKind = 'input' | 'lineage'

export interface CanvasEdge {
  id: string
  from: string
  to: string
  kind?: ConnectionKind
}

export type ResourceKind = 'image' | 'video' | 'audio' | 'text'

export interface ResourceNode {
  id: string
  kind: ResourceKind
  /** 本地绝对路径（文件已落盘的素材） */
  path?: string
  /** 显示名 */
  title: string
}

/** 节点是否携带可引用资源（有内容就算资源节点） */
export function resourceKindOf(node: { kind: string; assetPath?: string; text?: string }): ResourceKind | null {
  if (node.kind === 'image' && node.assetPath) return 'image'
  // fork 引擎图片节点（MOSS-Image / Krea 2）：产物同样是图片，下游视频/换人节点要能当参考图吃进去
  if (node.kind === 'fork' && node.assetPath) return 'image'
  if (node.kind === 'video' && node.assetPath) return 'video'
  if (node.kind === 'audio' && node.assetPath) return 'audio'
  if (node.kind === 'text' && (node.text ?? '').trim()) return 'text'
  return null
}

/** 直连本节点的 input 资源节点 */
export function contextInputNodes<T extends { id: string; kind: string; assetPath?: string; text?: string }>(
  nodeId: string,
  nodes: T[],
  edges: CanvasEdge[]
): T[] {
  // 连线画出来时上游可能还没有产物（例如短剧工厂一次建的「空资产图 → 分镜节点」），当时只能记为 lineage；
  // 一旦上游后来生成了图片/视频/文本，它已经是 resourceKindOf !== null 的内容节点，对下游就应算 input 参考。
  // 否则视觉上有连线，runNode 却拿不到任何 ref → 多参模式报“请至少添加 1 个参考素材”。
  return edges
    .filter((e) => e.to === nodeId)
    .map((e) => nodes.find((n) => n.id === e.from))
    .filter((n): n is T => !!n && resourceKindOf(n) !== null)
}

/**
 * 生成资源解析（infinite-canvas getGenerationResourceNodes 同构）：
 * 本节点连出到 Config 节点时，复用 Config 的全部输入资源；
 * 否则用直连本节点的输入资源。
 */
export function getGenerationResourceNodes<T extends { id: string; kind: string; assetPath?: string; text?: string }>(
  nodeId: string,
  nodes: T[],
  edges: CanvasEdge[]
): T[] {
  const configInputs = connectedConfigInputNodes(nodeId, nodes, edges)
  if (configInputs.length) return configInputs
  return contextInputNodes(nodeId, nodes, edges)
}

/** 本节点作为资源流入某 Config 节点时，取该 Config 的其它输入资源（排除自己） */
function connectedConfigInputNodes<T extends { id: string; kind: string; assetPath?: string; text?: string }>(
  nodeId: string,
  nodes: T[],
  edges: CanvasEdge[]
): T[] {
  const configEdge = edges.find((e) => (e.kind ?? 'input') === 'input' && e.from === nodeId && nodes.find((n) => n.id === e.to && n.kind === 'config'))
  if (!configEdge) return []
  return contextInputNodes(configEdge.to, nodes, edges).filter((n) => n.id !== nodeId)
}

/** 沿 lineage 连线回溯找最近的源节点（Config / 有内容的节点），retry 用 */
export function findRetrySourceNode<T extends { id: string; kind: string; assetPath?: string }>(
  nodeId: string,
  nodes: T[],
  edges: CanvasEdge[]
): T | null {
  const queue = edges.filter((e) => e.kind === 'lineage' && e.to === nodeId).map((e) => e.from)
  const visited = new Set<string>()
  while (queue.length) {
    const id = queue.shift() as string
    if (visited.has(id)) continue
    visited.add(id)
    const node = nodes.find((n) => n.id === id)
    if (node && (node.kind === 'config' || node.assetPath)) return node
    edges.filter((e) => e.kind === 'lineage' && e.to === id).forEach((e) => queue.push(e.from))
  }
  return null
}

/** 新产物节点的 lineage 连线：new → 源节点连新节点；repeat → 复制源节点的上游连线（兄弟 reroll） */
export function buildGeneratedNodeLineage(
  sourceNodeId: string,
  targetNodeId: string,
  intent: 'new' | 'repeat' | 'retry' | 'resume',
  edges: CanvasEdge[],
  nodeExists: (id: string) => boolean
): CanvasEdge[] {
  if (intent === 'repeat') {
    const parentEdges = edges.filter((e) => e.to === sourceNodeId && nodeExists(e.from))
    const seen = new Set<string>()
    const out: CanvasEdge[] = []
    for (const e of parentEdges) {
      if (!seen.has(e.from)) {
        seen.add(e.from)
        out.push({ id: uidEdge(), from: e.from, to: targetNodeId, kind: e.kind ?? 'input' })
      }
    }
    return out
  }
  return [{ id: uidEdge(), from: sourceNodeId, to: targetNodeId, kind: 'lineage' }]
}

export function uidEdge(): string {
  return `e_${Math.random().toString(36).slice(2, 9)}`
}

/**
 * 参考图合并：上游资源 → 显式 refs → 上限截断。
 * 注意：不再并入节点自身的 assetPath。否则「节点里已有上一张图 + 没连任何线」会被隐式当成图生图，
 * 连带把画幅锁到上一张比例，并让 Tela 改写提示词（Portrait of the character from <Picture 1>）。
 * 要角色一致请显式连线或 @ 引用。
 */
export function mergeReferencePaths(
  resources: Array<{ path?: string; id: string }>,
  extra: string[],
  limit = 8
): string[] {
  const out: string[] = []
  const push = (p?: string): void => {
    if (p && !out.includes(p)) out.push(p)
  }
  for (const r of resources) push(r.path)
  for (const p of extra) push(p)
  return out.slice(0, limit)
}

/**
 * 按连线资源自动判定 H3 任务类型（对齐 infinite-canvas 视频工作流判定树）：
 * 有视频参考 → Ref2VA；有图片参考 → Ref2VA；否则 T2VA。
 * 音频参考不改变 taskType（H3 的 T2VA/Ref2VA 都吃音频）。
 */
export function resolveH3TaskType(resources: ResourceNode[]): 'T2VA' | 'Ref2VA' {
  const hasVideo = resources.some((r) => r.kind === 'video' && r.path)
  const hasImage = resources.some((r) => r.kind === 'image' && r.path)
  return hasVideo || hasImage ? 'Ref2VA' : 'T2VA'
}
