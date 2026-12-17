import type { AppConfig, LlmCompleteArgs, LlmResult } from '@shared/types'
import {
  H3_MODE_LABEL,
  buildH3System,
  detectBeats,
  normalizeMentions,
  resolveH3Mode,
  restoreMentions,
  type H3Mode
} from '@shared/h3'
import type { CanvasNodeData } from '../components/canvas/CanvasNode'

/** 画布侧 AI 调用封装：统一错误文案、JSON 抽取、提示词优化 */

export function stripThink(text: string): string {
  return (text ?? '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/^```[a-zA-Z]*\s*/, '')
    .replace(/\s*```\s*$/, '')
    .trim()
}

/** 从模型输出里抽第一个 JSON 对象（容忍解释文字与代码围栏） */
export function extractJson(text: string): unknown {
  const cleaned = stripThink(text)
  const fenced = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/)
  const body = fenced ? fenced[1] : cleaned
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('模型没有返回 JSON')
  return JSON.parse(body.slice(start, end + 1))
}

export function llmReady(config: AppConfig | null | undefined): boolean {
  return !!config?.llm?.baseUrl?.trim() && !!config?.llm?.model?.trim()
}

export function llmMissingHint(): string {
  return '先到 设置 → 模型 API 配置接口地址与模型'
}

export async function callLlm(args: LlmCompleteArgs): Promise<LlmResult> {
  try {
    return await window.api.llm.complete(args)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    throw new Error(msg.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
  }
}

/** 参考图收集：顺序与 runNode 的 mergeRefs 一致（自身内容 → 上游 → 参考图 → @ 引用），只保留图片 */
export function collectRefs(node: CanvasNodeData, upstreamNodes: UpstreamLike[] = [], limit = 9): string[] {
  const out: string[] = []
  const isImage = (p?: string): boolean => !!p && /\.(png|jpe?g|webp|bmp|gif|avif)$/i.test(p)
  const push = (p?: string): void => {
    if (isImage(p) && !out.includes(p as string)) out.push(p as string)
  }
  push(node.assetPath)
  for (const u of upstreamNodes) push(u.assetPath)
  if (node.kind === 'video') for (const p of node.video?.refImages ?? []) push(p)
  for (const p of node.refs ?? []) push(p)
  for (const m of node.mentions ?? []) push(m.path)
  return out.slice(0, limit)
}

type UpstreamLike = { assetPath?: string }

export interface OptimizeResult {
  text: string
  mode: H3Mode
  modeLabel: string
  model: string
  elapsedMs: number
}

/**
 * 节点级提示词优化：按节点类型 + 子模式 + 参考图数量自动选 H3 规则
 * （文生 / 图生 / 参考生 / 首尾帧 / 图片），调用画布自带 LLM。
 */
export async function optimizeNodePrompt(opts: {
  node: CanvasNodeData
  upstreamNodes?: UpstreamLike[]
  draft: string
  seconds?: number
  beats?: number
}): Promise<OptimizeResult> {
  const { node, draft } = opts
  const images = collectRefs(node, opts.upstreamNodes ?? [])
  const mode = resolveH3Mode({
    nodeKind: node.kind as 'image' | 'video' | 'config',
    genMode: node.genMode,
    submode: node.tela?.submode,
    imageCount: images.length
  })
  const seconds = opts.seconds ?? node.tela?.seconds ?? 5
  const beats = opts.beats ?? detectBeats(draft, seconds)
  const system = buildH3System({ mode, seconds, bites: beats, imageCount: images.length, notes: draft })
  const picList = images.map((_, i) => `<Picture ${i + 1}>`).join(', ')
  const user =
    (draft.trim() ? `Notes: ${normalizeMentions(draft.trim())}` : 'No notes — invent a fitting scene from the references.') +
    (images.length ? `\n\n${picList} are attached in this exact order.` : '\n\nNo reference images are attached.') +
    '\n\nWrite the prompt now.'

  const r = await callLlm({ system, user, images, temperature: 0.35, maxTokens: 4500 })
  const text = restoreMentions(stripThink(r.text), (node.mentions ?? []).filter((m) => m.path).length)
  if (!text) throw new Error('模型返回空内容')
  return { text, mode, modeLabel: H3_MODE_LABEL[mode], model: r.model, elapsedMs: r.elapsedMs }
}

/** 画布上下文摘要：给 Agent 读的节点表（不含完整提示词，避免一屏几千 token） */
export function canvasSummary(nodes: CanvasNodeData[], selectedId?: string): string {
  const lines = nodes.slice(0, 80).map((n) => {
    const prompt = (n.kind === 'video' ? n.video?.prompt : n.image?.prompt) ?? n.text ?? ''
    const tela = n.tela ?? {}
    const bits = [
      `id=${n.id}`,
      n.alias ? `名=${n.alias}` : '',
      `类型=${n.kind}`,
      `序号=${n.seq}`,
      n.assetPath ? `有内容` : '空',
      n.groupName ? `组=${n.groupName}` : '',
      n.kind === 'image' || n.kind === 'video'
        ? `子模式=${tela.submode ?? 'standard'} 画幅=${tela.aspect ?? '16:9'} 时长=${tela.seconds ?? 5}s`
        : '',
      prompt ? `提示词="${prompt.replace(/\s+/g, ' ').slice(0, 80)}"` : '提示词=空'
    ].filter(Boolean)
    return `- ${bits.join(' · ')}`
  })
  const sel = nodes.find((n) => n.id === selectedId)
  return (
    `当前画布共 ${nodes.length} 个节点：\n${lines.join('\n')}` +
    (sel ? `\n\n当前选中：${sel.id}${sel.alias ? `「${sel.alias}」` : ''}（${sel.kind} 节点 ${sel.seq}）` : '\n\n当前没有选中节点')
  )
}