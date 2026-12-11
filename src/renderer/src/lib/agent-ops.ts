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
  | { op: 'create_node'; kind: 'image' | 'video' | 'text' | 'script' | 'config' | 'upscale'; prompt?: string; near?: string; x?: number; y?: number }
  | { op: 'connect'; from: string; to: string }
  | { op: 'delete_node'; nodeId: string }
  | { op: 'run_node'; nodeId: string }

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
const CREATABLE_KINDS = ['image', 'video', 'text', 'script', ...(CONFIG_NODE_ENABLED ? ['config'] : []), 'upscale']

export const AGENT_SYSTEM = `你是 H3-Canvas 的画布操作 Agent。用户用自然语言让你改画布，你只输出一个 JSON 对象，不要 Markdown 围栏、不要解释 JSON 本身。

输出格式：
{"reply":"用中文回应用户（1-3 句，说明你做了什么或需要什么）","ops":[...]}

op 只能是以下 7 种：
1. {"op":"set_prompt","nodeId":"节点id","text":"完整提示词"}
2. {"op":"set_tela","nodeId":"节点id","patch":{"seconds":5,"aspect":"16:9"}}  // 允许键：submode/aspect/mp/sampler/recipeId/seconds/steps/cfg/denoise/seed/batchCount/lora/loraStrength/batchSeedMode/negative
3. {"op":"set_vision","nodeId":"节点id","key":"style|color|composition|rhythm|camera|fx","value":"档位名"}
4. {"op":"create_node","kind":"${CREATABLE_KINDS.join('|')}","prompt":"初始提示词","near":"参考节点id"}
5. {"op":"connect","from":"上游节点id","to":"下游节点id"}
6. {"op":"delete_node","nodeId":"节点id"}
7. {"op":"run_node","nodeId":"节点id"}

硬性规则：
- nodeId 必须是上下文里真实存在的 id，不许编造；不确定就只回 reply、ops 留空并说明缺什么。
- 只改用户点到或明确提到的节点，不要顺手改别的节点。
- 写提示词时按节点类型区分：image 节点写图片摄影提示词；video 节点按「有没有参考图 / 子模式」写 H3 三段式或六段式；text/script 写中文文稿；config 写聚合提示词。不要互相串规则。
- 视频提示词要包含时长节奏（用户没要求就按节点 seconds），需要台词时用 (S1) says: <d>[Chinese] 原文</d>，音乐默认 non_diegetic_music: N/A。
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
        kind: o.kind as 'image' | 'video' | 'text' | 'script' | 'config' | 'upscale',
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
  }
}