/**
 * 画布 Agent 指令协议
 *
 * Agent（LLM）只输出 { reply, ops }；ops 是白名单指令，前端逐条校验后执行。
 * 结构类操作（删节点 / 跑生成）不直接执行，先回到面板等用户点确认。
 */

import { CONFIG_NODE_ENABLED } from './features'

export type AgentOp =
  | { op: 'set_prompt'; nodeId: string; text: string }
  | { op: 'set_tela'; nodeId: string; patch: Record<string, string | number> }
  | { op: 'set_vision'; nodeId: string; key: string; value: string }
  | { op: 'create_node'; kind: 'image' | 'video' | 'text' | 'script' | 'config' | 'upscale' | 'swap'; prompt?: string; near?: string; x?: number; y?: number }
  | { op: 'connect'; from: string; to: string }
  | { op: 'delete_node'; nodeId: string }
  | { op: 'run_node'; nodeId: string }
  /** 整段建图：一次把「剧本拆出来的镜头」铺成节点 + 自动连线 + 自动布局（key 是本次规格内的临时名） */
  | { op: 'create_graph'; nodes: GraphNodeSpec[]; edges: GraphEdgeSpec[]; at?: { x?: number; y?: number }; layout?: GraphLayout; group?: string }
  /** 重排：按连线算层级，列内竖排 */
  | { op: 'layout'; mode: GraphLayout; ids?: string[] }
  /** 编组 + 命名 */
  | { op: 'group'; ids: string[]; name: string }
  /** 视图飞到某个节点（居中，缩放不变） */
  | { op: 'focus'; nodeId: string }
  /** 给节点起别名（标题行显示别名，人机都用它沟通） */
  | { op: 'rename_node'; nodeId: string; name: string }
  | { op: 'move_node'; nodeId: string; x: number; y: number }

export type GraphLayout = 'flow' | 'column' | 'row'

/** create_graph 里可建的节点类型（历史类型 director/editor/audio/asset 不再让 Agent 建） */
export type GraphKind = 'image' | 'video' | 'text' | 'script' | 'upscale' | 'compare' | 'config' | 'swap'

export interface GraphNodeSpec {
  /** 本次规格内的临时 key，edges 用它连线；同时会写进节点别名 */
  key: string
  kind: GraphKind
  prompt?: string
  text?: string
  /** 节点别名（标题行），不填就用 key */
  title?: string
  /** 节点级参数（只允许 ALLOWED_TELA_KEYS 里的键） */
  tela?: Record<string, string | number>
  /** 同一名字自动编到同一个组 */
  group?: string
}

export interface GraphEdgeSpec {
  from: string
  to: string
}

/** 可被 Agent 改的 Tela 参数（其它一律丢弃，防止乱写 recipeParams） */
export const ALLOWED_TELA_KEYS: Record<string, 'string' | 'number'> = {
  submode: 'string',
  aspect: 'string',
  mp: 'string',
  sampler: 'string',
  recipeId: 'string',
  lora: 'string',
  negative: 'string',
  batchSeedMode: 'string',
  seconds: 'number',
  steps: 'number',
  cfg: 'number',
  denoise: 'number',
  loraStrength: 'number',
  seed: 'number',
  batchCount: 'number'
}

export const ALLOWED_VISION_KEYS = ['style', 'color', 'composition', 'rhythm', 'camera', 'fx']

export const DANGEROUS_OPS = new Set(['delete_node', 'run_node'])

/** Agent 能新建的节点类型（枢纽节点停用时不出现，避免 AI 产出必被拒绝的 op） */
const CREATABLE_KINDS = ['image', 'video', 'text', 'script', ...(CONFIG_NODE_ENABLED ? ['config'] : []), 'upscale', 'swap']

/** create_graph 允许的节点类型 */
const GRAPH_KINDS: GraphKind[] = ['image', 'video', 'text', 'script', 'upscale', 'compare', ...(CONFIG_NODE_ENABLED ? (['config'] as GraphKind[]) : [])]

/** 一次建图的硬上限：节点太多会拖死画布，也说明剧本该再切一层 */
export const GRAPH_MAX_NODES = 160
export const GRAPH_MAX_EDGES = 600

const GRAPH_LAYOUTS: GraphLayout[] = ['flow', 'column', 'row']

export const AGENT_SYSTEM = `你是 H3-Canvas 的画布操作 Agent。用户用自然语言让你改画布，你只输出一个 JSON 对象，不要 Markdown 围栏、不要解释 JSON 本身。

输出格式：
{"reply":"用中文回应用户（1-3 句，说明你做了什么或需要什么）","ops":[...]}

op 是以下 13 种之一：
1. {"op":"set_prompt","nodeId":"节点id","text":"完整提示词"}
2. {"op":"set_tela","nodeId":"节点id","patch":{"seconds":5,"aspect":"16:9"}}  // 允许键：submode/aspect/mp/sampler/recipeId/seconds/steps/cfg/denoise/seed/batchCount/lora/loraStrength/batchSeedMode/negative
3. {"op":"set_vision","nodeId":"节点id","key":"style|color|composition|rhythm|camera|fx","value":"档位名"}
4. {"op":"create_node","kind":"${CREATABLE_KINDS.join('|')}","prompt":"初始提示词","near":"参考节点id"}
5. {"op":"connect","from":"上游节点id","to":"下游节点id"}
6. {"op":"delete_node","nodeId":"节点id"}
7. {"op":"run_node","nodeId":"节点id"}
8. {"op":"create_graph","layout":"flow|column|row","group":"组名","nodes":[{"key":"S01","kind":"video","title":"S01 客栈夜雨","prompt":"...","tela":{"seconds":8,"aspect":"16:9","submode":"multiref"},"group":"第一场"}],"edges":[{"from":"S01","to":"S02"}]}
   —— 剧本/分镜/批量成图用它：一次铺完整段链路，前端自动排布 + 自动连线 + 自动编组，不用逐条 connect。
9. {"op":"layout","mode":"flow|column|row","ids":["节点id"]}   // 不填 ids 就重排整块画布
10. {"op":"group","ids":["节点id"],"name":"第二场 · 雨夜"}
11. {"op":"focus","nodeId":"节点id"}   // 把视图飞到该节点
12. {"op":"rename_node","nodeId":"节点id","name":"S03 破门"}   // 节点别名，后面用户和你都用这个名字
13. {"op":"move_node","nodeId":"节点id","x":1234,"y":5678}

硬性规则：
- nodeId 必须是上下文里真实存在的 id，不许编造；不确定就只回 reply、ops 留空并说明缺什么。
- 只改用户点到或明确提到的节点，不要顺手改别的节点。
- 写提示词时按节点类型区分：image 节点写图片摄影提示词；video 节点按「有没有参考图 / 子模式」写 H3 三段式或六段式；text/script 写中文文稿；config 写聚合提示词。不要互相串规则。
- 视频提示词按 H3 官方结构写成英文：基础模式（T2VA/I2VA/FL2VA/L2VA）是 integrated_multimodal_description / overall_soundscape / non_diegetic_music 三段；带参考图（Ref2VA / multiref）是 subject_definitions / summary / retention_analysis / detailed_description / overall_soundscape / non_diegetic_music 六段。台词一律写成 (S1) says: <d>[Chinese] 原文</d>，说话人只给发声主体编号；没有台词就不写，音乐默认 non_diegetic_music: N/A。
- 参数按节点类型给：seconds 取 1..15（默认 5，剧情镜建议按字数定），aspect 一般 16:9 或 9:16，纯文生 submode=standard，有参考图 submode=multiref，首尾帧续拍 fl2va。
- 剧本类请求（导入剧本 / 拆镜头 / 一镜一节点 / 一条流水线）：只用 create_graph 一次铺完，并且必须给 edges。每镜至少一个 video 节点；要先锁定人物或场景再拍时，加 image 节点并用 edge（kind 省略即 input）连到 video，镜头之间用 lineage 串起来。node 的 key 用 S01a/S01b 这类可读编号，title 写「S01 · 客栈夜雨」，group 写幕/场名。
- 剧本铺图是"新建"动作：不要顺手 rename_node / move_node / layout / focus 去改既有节点，用户已有的图不是剧本的一部分。要重排既有节点必须由用户单独开口。
- create_graph 的 edges 里 from/to 填 key（本次规格内的临时名），不是 nodeId。
- 一次建图不要超过 160 个节点（短剧工厂流水线一次会铺 资产图 + 分镜视频 两类节点）；更长就先铺一段，告诉用户下一段可以继续。
- 删除节点、跑生成由前端二次确认，你照常输出 op 即可。
- 回复要短，不要复述整段提示词。`


export interface AgentReply {
  reply: string
  ops: AgentOp[]
  dropped: string[]
}

/** 轻量形状校验：不合法条目直接丢掉并记录原因，交由调用方提示 */
export function parseAgentReply(raw: unknown): AgentReply {
  const obj = raw as { reply?: unknown; ops?: unknown }
  const reply = typeof obj?.reply === 'string' ? obj.reply.trim() : ''
  const dropped: string[] = []
  const list = Array.isArray(obj?.ops) ? obj.ops : []
  const ops: AgentOp[] = []
  for (const item of list) {
    const o = item as Record<string, unknown>
    const name = typeof o?.op === 'string' ? o.op : ''
    const nodeId = typeof o?.nodeId === 'string' ? o.nodeId : ''
    if (name === 'set_prompt' && nodeId && typeof o.text === 'string' && o.text.trim()) {
      ops.push({ op: 'set_prompt', nodeId, text: String(o.text).slice(0, 8000) })
      continue
    }
    if (name === 'set_tela' && nodeId && o.patch && typeof o.patch === 'object') {
      const patch: Record<string, string | number> = {}
      for (const [k, v] of Object.entries(o.patch as Record<string, unknown>)) {
        const type = ALLOWED_TELA_KEYS[k]
        if (!type) continue
        if (type === 'number' && typeof v === 'number' && Number.isFinite(v)) patch[k] = v
        if (type === 'string' && typeof v === 'string') patch[k] = v.slice(0, 120)
      }
      if (Object.keys(patch).length) ops.push({ op: 'set_tela', nodeId, patch })
      else dropped.push('set_tela 没有合法参数')
      continue
    }
    if (name === 'set_vision' && nodeId && typeof o.key === 'string' && ALLOWED_VISION_KEYS.includes(o.key) && typeof o.value === 'string') {
      ops.push({ op: 'set_vision', nodeId, key: o.key, value: String(o.value).slice(0, 40) })
      continue
    }
    if (name === 'create_node' && CREATABLE_KINDS.includes(String(o.kind))) {
      ops.push({
        op: 'create_node',
        kind: o.kind as 'image' | 'video' | 'text' | 'script' | 'config' | 'upscale' | 'swap',
        prompt: typeof o.prompt === 'string' ? o.prompt.slice(0, 8000) : undefined,
        near: typeof o.near === 'string' ? o.near : undefined,
        x: typeof o.x === 'number' && Number.isFinite(o.x) ? o.x : undefined,
        y: typeof o.y === 'number' && Number.isFinite(o.y) ? o.y : undefined
      })
      continue
    }
    if (name === 'connect' && typeof o.from === 'string' && typeof o.to === 'string' && o.from !== o.to) {
      ops.push({ op: 'connect', from: o.from, to: o.to })
      continue
    }
    if (name === 'delete_node' && nodeId) {
      ops.push({ op: 'delete_node', nodeId })
      continue
    }
    if (name === 'run_node' && nodeId) {
      ops.push({ op: 'run_node', nodeId })
      continue
    }
    if (name === 'create_graph') {
      const rawNodes = Array.isArray(o.nodes) ? o.nodes : []
      const specs: GraphNodeSpec[] = []
      const keys = new Set<string>()
      for (const item of rawNodes.slice(0, GRAPH_MAX_NODES)) {
        const g = item as Record<string, unknown>
        const key = typeof g?.key === 'string' ? g.key.trim().slice(0, 24) : ''
        if (!key || keys.has(key)) continue
        if (!GRAPH_KINDS.includes(g.kind as GraphKind)) continue
        keys.add(key)
        const spec: GraphNodeSpec = { key, kind: g.kind as GraphKind }
        if (typeof g.prompt === 'string' && g.prompt.trim()) spec.prompt = g.prompt.slice(0, 8000)
        if (typeof g.text === 'string' && g.text.trim()) spec.text = g.text.slice(0, 8000)
        if (typeof g.title === 'string' && g.title.trim()) spec.title = g.title.trim().slice(0, 32)
        if (typeof g.group === 'string' && g.group.trim()) spec.group = g.group.trim().slice(0, 24)
        if (g.tela && typeof g.tela === 'object') {
          const patch: Record<string, string | number> = {}
          for (const [k, v] of Object.entries(g.tela as Record<string, unknown>)) {
            const type = ALLOWED_TELA_KEYS[k]
            if (type === 'number' && typeof v === 'number' && Number.isFinite(v)) patch[k] = v
            if (type === 'string' && typeof v === 'string') patch[k] = v.slice(0, 120)
          }
          if (Object.keys(patch).length) spec.tela = patch
        }
        specs.push(spec)
      }
      if (!specs.length) {
        dropped.push('create_graph 没有可用节点')
        continue
      }
      const rawEdges = Array.isArray(o.edges) ? o.edges : []
      const edges: GraphEdgeSpec[] = []
      for (const item of rawEdges.slice(0, GRAPH_MAX_EDGES)) {
        const g = item as Record<string, unknown>
        const from = typeof g?.from === 'string' ? g.from.trim() : ''
        const to = typeof g?.to === 'string' ? g.to.trim() : ''
        if (!keys.has(from) || !keys.has(to) || from === to) continue
        if (edges.some((e) => e.from === from && e.to === to)) continue
        edges.push({ from, to })
      }
      const layout = GRAPH_LAYOUTS.includes(o.layout as GraphLayout) ? (o.layout as GraphLayout) : 'flow'
      ops.push({
        op: 'create_graph',
        nodes: specs,
        edges,
        layout,
        at:
          typeof o.at === 'object' && o.at
            ? {
                x: typeof (o.at as Record<string, unknown>).x === 'number' ? ((o.at as Record<string, unknown>).x as number) : undefined,
                y: typeof (o.at as Record<string, unknown>).y === 'number' ? ((o.at as Record<string, unknown>).y as number) : undefined
              }
            : undefined,
        group: typeof o.group === 'string' && o.group.trim() ? o.group.trim().slice(0, 24) : undefined
      })
      continue
    }
    if (name === 'layout') {
      if (!GRAPH_LAYOUTS.includes(o.mode as GraphLayout)) {
        dropped.push('layout 的 mode 不合法')
        continue
      }
      const ids = Array.isArray(o.ids) ? o.ids.filter((x): x is string => typeof x === 'string').slice(0, 60) : undefined
      ops.push({ op: 'layout', mode: o.mode as GraphLayout, ids: ids?.length ? ids : undefined })
      continue
    }
    if (name === 'group') {
      const ids = Array.isArray(o.ids) ? o.ids.filter((x): x is string => typeof x === 'string').slice(0, 40) : []
      const gname = typeof o.name === 'string' ? o.name.trim().slice(0, 24) : ''
      if (ids.length < 2 || !gname) {
        dropped.push('group 至少要 2 个节点和一个组名')
        continue
      }
      ops.push({ op: 'group', ids, name: gname })
      continue
    }
    if (name === 'focus' && nodeId) {
      ops.push({ op: 'focus', nodeId })
      continue
    }
    if (name === 'rename_node' && nodeId && typeof o.name === 'string' && o.name.trim()) {
      ops.push({ op: 'rename_node', nodeId, name: o.name.trim().slice(0, 32) })
      continue
    }
    if (name === 'move_node' && nodeId && typeof o.x === 'number' && typeof o.y === 'number' && Number.isFinite(o.x) && Number.isFinite(o.y)) {
      ops.push({ op: 'move_node', nodeId, x: o.x, y: o.y })
      continue
    }
    dropped.push(`无法识别的指令：${name || '(空)'}`)
  }
  return { reply, ops, dropped }
}

export function describeOp(op: AgentOp): string {
  switch (op.op) {
    case 'set_prompt':
      return `改写 ${op.nodeId} 的提示词（${op.text.length} 字）`
    case 'set_tela':
      return `调整 ${op.nodeId} 参数：${Object.entries(op.patch).map(([k, v]) => `${k}=${v}`).join(' ')}`
    case 'set_vision':
      return `设置 ${op.nodeId} 的 ${op.key}=${op.value}`
    case 'create_node':
      return `新建 ${op.kind} 节点${op.prompt ? '（带提示词）' : ''}`
    case 'connect':
      return `连线 ${op.from} → ${op.to}`
    case 'delete_node':
      return `删除节点 ${op.nodeId}`
    case 'run_node':
      return `运行生成 ${op.nodeId}（会占用 GPU）`
    case 'create_graph':
      return `铺链路：${op.nodes.length} 个节点 / ${op.edges.length} 条连线${op.group ? `（组 ${op.group}）` : ''}`
    case 'layout':
      return `重排布局（${op.mode}${op.ids ? ` · ${op.ids.length} 个节点` : ' · 全画布'}）`
    case 'group':
      return `编组「${op.name}」：${op.ids.length} 个节点`
    case 'focus':
      return `视图飞到 ${op.nodeId}`
    case 'rename_node':
      return `节点 ${op.nodeId} 改名「${op.name}」`
    case 'move_node':
      return `移动 ${op.nodeId} 到 (${Math.round(op.x)}, ${Math.round(op.y)})`
  }
}