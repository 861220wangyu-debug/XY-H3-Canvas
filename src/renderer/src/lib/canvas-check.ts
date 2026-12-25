/**
 * 画布体检：纯本地规则，不调模型、不产生 token。
 *
 * 目的是把「Agent 才能看出来的问题」变成随时可点的一键检查：
 * 空提示词、孤立节点、multiref 没参考图、画幅混用、超分没接上游、失败未处理。
 */

import type { CanvasNodeData } from '../components/canvas/CanvasNode'
import { resourceKindOf, type CanvasEdge } from './canvas-core'

export interface CanvasIssue {
  level: 'error' | 'warn' | 'info'
  nodeId?: string
  /** 节点别名或编号，给用户看 */
  label?: string
  text: string
  /** 对应可执行的建议（Agent 能照做的话术） */
  hint?: string
}

const GEN_KINDS = ['image', 'video', 'config', 'upscale', 'swap']

function labelOf(n: CanvasNodeData): string {
  return n.alias || `${n.kind} ${n.seq}`
}

export function checkCanvas(nodes: CanvasNodeData[], edges: CanvasEdge[]): CanvasIssue[] {
  const issues: CanvasIssue[] = []
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const inDegree = new Map<string, number>()
  const outDegree = new Map<string, number>()
  for (const e of edges) {
    outDegree.set(e.from, (outDegree.get(e.from) ?? 0) + 1)
    inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1)
  }
  const aspects = new Set<string>()

  for (const n of nodes) {
    const label = labelOf(n)
    const prompt = (n.kind === 'video' || n.kind === 'swap' ? n.video?.prompt : n.image?.prompt) ?? n.text ?? ''
    const inList = edges.filter((e) => e.to === n.id).map((e) => byId.get(e.from)).filter((x): x is CanvasNodeData => !!x)

    if (n.status === 'error') {
      issues.push({ level: 'error', nodeId: n.id, label, text: `生成失败：${(n.error ?? '后端没给原因').slice(0, 80)}`, hint: '看错误详情，必要时调整提示词或参数后重跑' })
    }

    if (GEN_KINDS.includes(n.kind) && !prompt.trim()) {
      issues.push({ level: 'warn', nodeId: n.id, label, text: '提示词为空，跑出来是随机结果', hint: '按 H3 规则补一段完整提示词' })
    }

    if (GEN_KINDS.includes(n.kind) && (inDegree.get(n.id) ?? 0) === 0 && n.kind !== 'image') {
      issues.push({ level: 'info', nodeId: n.id, label, text: '没有上游输入（这条是纯文生单元）', hint: '需要锁人物/场景就把参考图节点连过来' })
    }

    if ((inDegree.get(n.id) ?? 0) === 0 && (outDegree.get(n.id) ?? 0) === 0) {
      issues.push({ level: 'info', nodeId: n.id, label, text: '孤立节点：没进也没出', hint: '补上游或接到下一镜，不用就删掉' })
    }

    if (n.kind === 'video' && n.tela?.submode === 'multiref') {
      const withMedia = inList.filter((u) => (u.kind === 'image' || u.kind === 'fork' || u.kind === 'video') && u.assetPath)
      if (!withMedia.length) {
        issues.push({ level: 'warn', nodeId: n.id, label, text: '子模式是 multiref，但上游没有已出图的素材', hint: '先跑出参考图并连到本节点，否则会退化成纯文生' })
      }
    }

    if (n.kind === 'upscale') {
      const hasUpscaleSource = inList.some(
        (u) => u.assetPath && (resourceKindOf(u) === 'image' || resourceKindOf(u) === 'video')
      )
      if (!hasUpscaleSource) {
        issues.push({ level: 'warn', nodeId: n.id, label, text: '超分节点没有可用的上游图片或视频', hint: '把已生成图片（含 MOSS/Qwen/Krea 节点）或视频节点连过来' })
      }
    }

    if (n.kind === 'compare' && (!n.compare?.a || !n.compare?.b)) {
      issues.push({ level: 'info', nodeId: n.id, label, text: '对比节点还缺一侧素材', hint: 'A/B 各放一条候选结果再对比' })
    }

    if (n.kind === 'swap') {
      const videoIn = inList.find((u) => u.kind === 'video' && u.assetPath)
      const imageIn = inList.find((u) => (u.kind === 'image' || u.kind === 'fork') && u.assetPath)
      if (!videoIn) {
        issues.push({ level: 'error', nodeId: n.id, label, text: '人物替换缺原视频：换人的动作和镜头全部取自它', hint: '把提供动作的视频节点连到本节点' })
      }
      if (!imageIn) {
        issues.push({ level: 'error', nodeId: n.id, label, text: '人物替换缺角色图：没有参考主体就只能瞎猜', hint: '连一张角色定妆图进来，多张时在面板里选主角' })
      }
      const secs = n.tela?.swapDurMode === 'full' ? 0 : 5
      if (n.tela?.swapDurMode === 'full') {
        issues.push({ level: 'info', nodeId: n.id, label, text: '全长换人：一个 60 秒的原片在 12G 卡上是小时级任务', hint: '先用 5 秒试片确认主体像不像、背景有没有鬼影，再跑全长' })
      } else if (secs === 5) {
        issues.push({ level: 'info', nodeId: n.id, label, text: '当前是 5 秒试片档', hint: '确认效果后再切「全长输出」跑整条原视频' })
      }
    }

    if (n.assetPath && !n.assetWidth) {
      issues.push({ level: 'info', nodeId: n.id, label, text: '素材尺寸没探到，节点比例可能不对', hint: '重新拖入素材或让 Agent 修一下尺寸' })
    }

    if (n.kind === 'image' || n.kind === 'fork' || n.kind === 'video') {
      if (n.tela?.aspect) aspects.add(n.tela.aspect)
    }
  }

  if (aspects.size > 1) {
    issues.push({ level: 'info', text: `画幅混用：${[...aspects].join(' / ')}，同一支片子里建议统一`, hint: '让 Agent 把所有节点画幅统一成主画幅' })
  }

  // 别名重复：人和 Agent 都靠它沟通，重名会让后续指令打偏
  const aliasSeen = new Map<string, number>()
  for (const n of nodes) {
    if (!n.alias) continue
    aliasSeen.set(n.alias, (aliasSeen.get(n.alias) ?? 0) + 1)
  }
  for (const [alias, count] of aliasSeen) {
    if (count > 1) issues.push({ level: 'warn', text: `节点别名「${alias}」重复 ${count} 次`, hint: '改名区分，否则按名字下指令会打偏' })
  }

  const order = { error: 0, warn: 1, info: 2 }
  return issues.sort((a, b) => order[a.level] - order[b.level])
}

/** 体检结论压成一段可读文本，直接当对话气泡用 */
export function formatIssues(issues: CanvasIssue[]): string {
  if (!issues.length) return '体检通过：没有发现空提示词、断链或参数冲突。'
  const icon = { error: '✕', warn: '!', info: '·' }
  const rows = issues.slice(0, 18).map((i) => `${icon[i.level]} ${i.text}${i.hint ? `\n   → ${i.hint}` : ''}`)
  return `体检发现 ${issues.length} 处问题：\n${rows.join('\n')}`
}
