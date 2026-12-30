import React, { useEffect, useRef, useState } from 'react'
import { Icon } from '../Icon'
import { useApp } from '../../lib/store'
import { canvasSummary, callLlm, extractJson, llmMissingHint, llmReady } from '../../lib/ai'
import { DANGEROUS_OPS, AGENT_SYSTEM, describeOp, parseAgentReply, type AgentOp } from '../../lib/agent-ops'
import { checkCanvas, formatIssues } from '../../lib/canvas-check'
import { fileTitle, parseScript, scriptDigest, type ScriptParse } from '../../lib/script-parse'
import type { CanvasNodeData } from './CanvasNode'
import type { CanvasEdge } from '../../lib/canvas-core'
import { DramaStudio } from './DramaStudio'
import { createPortal } from 'react-dom'
import { AgentOrb } from './AgentOrb'

interface Turn {
  role: 'user' | 'assistant'
  text: string
  /** 已执行 / 待确认指令的摘要 */
  ops?: string[]
  errors?: string[]
  pending?: AgentOp[]
}

const SUGGESTIONS = [
  '把选中的视频节点提示词按 H3 规则重写，8 秒 16:9',
  '给这个图片节点新建一个视频节点并连上，5 秒',
  '检查提示词，指出哪些节点缺参考图或参数冲突',
  '把画布重排成从左到右的流水线，按场次编组'
]

type SkillEntry = { id: string; title: string; desc: string; files: string[] }

/** 技能索引（resources/skills 扫出来的每个技能），只读一次 */
let skillIndexCache: SkillEntry[] | null = null
const skillTextCache = new Map<string, string>()

async function loadSkillIndex(): Promise<SkillEntry[]> {
  if (skillIndexCache) return skillIndexCache
  try {
    const r = await window.api.agent.skills()
    skillIndexCache = r.ok ? r.skills : []
  } catch {
    skillIndexCache = []
  }
  return skillIndexCache
}

/** 读某技能的一个文件（截断交给主进程），带内存缓存 */
async function readSkillFile(id: string, file: string, maxChars: number): Promise<string> {
  const key = `${id}::${file}::${maxChars}`
  const hit = skillTextCache.get(key)
  if (hit != null) return hit
  try {
    const r = await window.api.agent.skill({ id, file, maxChars })
    const text = r.ok && r.text ? r.text : ''
    skillTextCache.set(key, text)
    return text
  } catch {
    return ''
  }
}

/** 画布工作手册（流程类，永远注入）：节点语义、连线规则、H3 参数、剧本→画布六道工序 */
const PIPELINE_SKILL = 'h3-canvas-pipeline'
let pipelineCache: string | null = null

async function loadSkill(): Promise<string> {
  if (pipelineCache != null) return pipelineCache
  const md = await readSkillFile(PIPELINE_SKILL, 'SKILL.md', 7000)
  const refs = await Promise.all(
    ['references/script-to-canvas.md', 'references/h3-rules.md'].map(async (f) => {
      const t = await readSkillFile(PIPELINE_SKILL, f, 2200)
      return t ? `### ${f}\n${t}` : ''
    })
  )
  pipelineCache = [md, ...refs].filter(Boolean).join('\n\n')
  return pipelineCache
}

/**
 * 创作类技能按用户这句话里的词粗匹配：一次只注一个，两套提示词流派同时注入会互相打架。
 * 索引里没有的 id 自动跳过，加技能只要丢目录 + 补一行词表。
 */
const SKILL_HINTS: Array<{ id: string; words: string[] }> = [
  {
    id: 'library/h3-prompt-writing',
    words: ['h3', '提示词', 'i2va', 't2va', 'fl2va', 'ref2va', '台词', '声音', '音效']
  },
  {
    id: 'library/acting-system-v7',
    words: ['表演', '动作', '情绪', '演技', '走位', '表情', '神态']
  },
  {
    id: 'library/电影级视频提示词-higgsfield风格',
    words: ['质感', '光影', '电影感', '镜头感', 'higgsfield', '氛围']
  },
  {
    id: 'library/lira-image-prompt-optimizer',
    words: ['图片', '图像', '首帧', '参考图', '人物', '三视图', '立绘', '设定图', '生图']
  },
  {
    id: 'library/film-lira-assets',
    words: ['资产', '素材清单', '道具', '场景图', '设定集', '拆解']
  },
  {
    id: 'library/novel-storyboard',
    words: ['分镜', '剧本', '镜头表', 'storyboard', '节拍', '一场', '一幕']
  },
  {
    id: 'library/short-drama-factory',
    words: ['短剧', '短剧工厂', '立项', '大纲', '钩子', '卡点', '剧本医生', '改本子', '黄金三秒', '红果', '情绪过山车', '分集']
  },
  {
    id: 'library/novel-characters',
    words: ['人物设定', '角色设定', '角色表', '人物小传', '定妆', '三视图', '角色参考']
  },
  {
    id: 'library/novel-art',
    words: ['美术设定', '场景设定', '道具设定', '美术资产', '资产设定', '场景图']
  },
  {
    id: 'library/novel-script',
    words: ['写剧本', '分场', '台词本', '剧本正文']
  },
  {
    id: 'library/novel-staging',
    words: ['走位', '站位', '场面调度', '调度']
  }
]

function pickSkill(text: string, index: SkillEntry[]): string {
  if (!text) return ''
  const lower = text.toLowerCase()
  let best = ''
  let bestScore = 0
  for (const h of SKILL_HINTS) {
    if (!index.some((s) => s.id === h.id)) continue
    let score = 0
    for (const w of h.words) if (lower.includes(w.toLowerCase())) score += 1
    if (score > bestScore) {
      bestScore = score
      best = h.id
    }
  }
  return best
}

/** 拼出这次请求要挂的 skill 尾巴：流程手册固定 + 命中的创作规范 */
async function buildSkillTail(text: string): Promise<string> {
  const index = await loadSkillIndex()
  const pipeline = await loadSkill()
  const pick = pickSkill(text, index)
  const extra = pick ? await readSkillFile(pick, 'SKILL.md', 9000) : ''
  const head = pick ? `\n\n--- 本次适用的创作规范（${pick.split('/').pop()}）---\n${extra}` : ''
  const idxText = index
    .map((s) => `- ${s.id}: ${s.title}${s.desc ? ` — ${s.desc.slice(0, 110)}` : ''}`)
    .join('\n')
  const indexBlock = idxText ? `\n\n--- 内置技能库索引（需要细则时可在回复里直接引用这些技能的规范；完整流水线请点右上角「短剧工厂」）---\n${idxText}` : ''
  return `${pipeline ? `\n\n--- 内置 skill（画布流程手册）---\n${pipeline}` : ''}${head}${indexBlock}`
}

/**
 * 右下角呼吸智能球 + 画布 Agent。
 * Agent 只产白名单指令，执行与二次确认都在这里和 Workspace 里完成。
 */
export function CanvasAgent({
  nodes,
  edges,
  selectedId,
  onApply,
  onOpenSettings,
  telaOnline,
  projectId,
  shiftOrb
}: {
  nodes: CanvasNodeData[]
  edges: CanvasEdge[]
  selectedId: string | null
  onApply: (ops: AgentOp[]) => Promise<{ applied: number; errors: string[] }>
  onOpenSettings: () => void
  telaOnline: boolean
  /** 附件（剧本）按项目记录，切项目 / 重启都还在 */
  projectId?: string | null
  /** 右侧节点 Inspector 打开时，粒子球与对话面板整体左移，避免盖住 Inspector */
  shiftOrb?: boolean
}): JSX.Element {
  const config = useApp((s) => s.config)
  const toast = useApp((s) => s.toast)
  const [open, setOpen] = useState(false)
  /** shown 保持到收起动画结束；动画以粒子球中心为轴心缩放 */
  const [shown, setShown] = useState(false)
  const panelTimer = useRef<number | undefined>(undefined)
  useEffect(
    () => () => {
      if (panelTimer.current !== undefined) window.clearTimeout(panelTimer.current)
    },
    []
  )
  const openPanel = (): void => {
    if (panelTimer.current !== undefined) {
      window.clearTimeout(panelTimer.current)
      panelTimer.current = undefined
    }
    setShown(true)
    setOpen(true)
  }
  const closePanel = (): void => {
    if (!shown || !open) return
    setOpen(false)
    if (panelTimer.current !== undefined) window.clearTimeout(panelTimer.current)
    panelTimer.current = window.setTimeout(() => {
      panelTimer.current = undefined
      setShown(false)
    }, 230)
  }
  const [turns, setTurns] = useState<Turn[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  /** 已导入的剧本：先本地切镜给用户看，确认后再交给模型铺画布 */
  const [script, setScript] = useState<(ScriptParse & { path: string }) | null>(null)
  const [showShots, setShowShots] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  /** 短剧工厂 0→1 流水线工作台；生成中关闭只隐藏，不卸载，避免请求和阶段状态丢失 */
  const [dramaOpen, setDramaOpen] = useState(false)
  const [dramaMounted, setDramaMounted] = useState(false)
  const [dramaBusy, setDramaBusy] = useState(false)
  const [dramaNotice, setDramaNotice] = useState<{ ok: boolean; title: string; detail: string } | null>(null)
  const dramaOpenRef = useRef(false)
  const bottomRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    dramaOpenRef.current = dramaOpen
    if (dramaOpen) setDramaNotice(null)
  }, [dramaOpen])

  const openDrama = (): void => {
    setDramaMounted(true)
    setDramaOpen(true)
  }

  const closeDrama = (): void => {
    setDramaOpen(false)
    if (dramaBusy) toast('短剧任务已转入后台继续，完成后会通过 AI 球提醒', 'info')
  }

  const handleDramaBusyChange = (busy: boolean): void => {
    setDramaBusy(busy)
  }

  const handleDramaSettled = (result: { ok: boolean; stage: string; error?: string }): void => {
    if (dramaOpenRef.current) return
    setDramaNotice({
      ok: result.ok,
      title: result.ok ? '短剧工厂阶段已完成' : '短剧工厂任务中断',
      detail: result.ok ? '点击重新打开查看结果并继续下一阶段。' : result.error || '点击重新打开查看错误信息。'
    })
  }

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [turns.length, busy, open])

  /** 切项目 / 重启时把上次记的剧本附件读回来：只恢复附件条，不自动弹分镜 */
  useEffect(() => {
    let alive = true
    if (!projectId) {
      setScript(null)
      setShowShots(false)
      return
    }
    void window.api.project
      .loadAgentAttach(projectId)
      .then((d) => {
        if (!alive) return
        const saved = d as (ScriptParse & { path: string }) | null
        if (saved && Array.isArray(saved.shots) && saved.shots.length) {
          setScript(saved)
          setShowShots(false)
        } else {
          setScript(null)
          setShowShots(false)
        }
      })
      .catch(() => {
        /* 读不到就当没附件 */
      })
    return () => {
      alive = false
    }
  }, [projectId])

  /** 丢掉附件：内存和项目记录一起清 */
  const dropScript = (): void => {
    setScript(null)
    setShowShots(false)
    if (projectId) void window.api.project.saveAgentAttach(projectId, null)
  }

  const applySafe = async (ops: AgentOp[]): Promise<{ applied: number; errors: string[] }> => {
    if (!ops.length) return { applied: 0, errors: [] }
    return onApply(ops)
  }

  /** 读盘 → 本地切镜 → 出剧本卡片（对话框和拖拽两个入口共用） */
  const loadScript = async (p: string): Promise<void> => {
    try {
      const raw = await window.api.system.readText(p)
      if (!raw.trim()) {
        toast('这个文件是空的', 'warn')
        return
      }
      const parsed = parseScript(raw, fileTitle(p))
      const next = { ...parsed, path: p }
      setScript(next)
      setShowShots(true)
      // 记到项目里：换项目 / 重启都还在，不用重新导入
      if (projectId) void window.api.project.saveAgentAttach(projectId, next)
      toast(`已切出 ${parsed.shots.length} 个镜头（规则 ${parsed.rule}）`, 'ok')
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    }
  }

  const importScript = async (): Promise<void> => {
    const picked = await window.api.system.openFile({
      multi: false,
      filters: [{ name: '剧本（md / txt）', extensions: ['md', 'markdown', 'txt'] }]
    })
    const p = picked[0]
    if (!p) return
    await loadScript(p)
  }

  /** 把剧本文件拖到 Agent 面板上直接导入，省掉开对话框 */
  const onDropScript = async (e: React.DragEvent): Promise<void> => {
    e.preventDefault()
    e.stopPropagation()
    setDragOver(false)
    const f = e.dataTransfer.files?.[0]
    if (!f) return
    const p = window.api.system.pathForFile(f) || f.name
    if (!/\.(md|markdown|txt)$/i.test(p)) {
      toast('只认 .md / .markdown / .txt 剧本文件', 'warn')
      return
    }
    await loadScript(p)
  }

  /** 一键体检：纯本地规则，不花 token */
  const runCheck = (): void => {
    const issues = checkCanvas(nodes, edges)
    setTurns((prev) => [...prev, { role: 'assistant', text: formatIssues(issues) }])
  }

  /** 把剧本交给模型铺画布：digest 而不是整本原文，避免一次塞进上万字 */
  const sendScript = async (): Promise<void> => {
    if (!script || busy) return
    if (!llmReady(config)) {
      toast(llmMissingHint(), 'warn')
      return
    }
    const ask = `把剧本《${script.title}》铺成画布：一镜一节点，用 create_graph 一次建完。
硬性要求：
1) 只输出 create_graph 这一条指令，不要 rename_node / move_node / layout / focus，绝不能改动画布上已有的节点。
2) nodes 的 key 用 S01/S02/S03…，title 写「S01 · 场景名」，group 写幕名。
3) edges 必须按镜头顺序连 lineage：S01→S02→S03…（同一镜里如果先出定妆图，则 image→video 用 input）。
4) 每镜写完整 H3 提示词（有参考图走六段，没有走三段），seconds 按镜长填。`
    setTurns((prev) => [...prev, { role: 'user', text: `【剧本导入】${script.title} · ${script.shots.length} 镜\n${ask}` }])
    setBusy(true)
    try {
      const skill = await buildSkillTail(`剧本 ${script.title} 分镜 一场 镜头`)
      const system =
        AGENT_SYSTEM +
        skill +
        `\n\n${canvasSummary(nodes, selectedId ?? undefined)}` +
        `\n\n画布连线共 ${edges.length} 条；Tela 后端${telaOnline ? '在线' : '离线（不要建议马上跑生成）'}。` +
        `\n\n【剧本通道】这次只允许 create_graph，别的 op 一律会被丢掉；不要动既有节点。` +
        `\n\n以下是本地切好的剧本稿，直接按它规划节点：\n${scriptDigest(script)}`
      const r = await callLlm({ system, user: ask, json: true, temperature: 0.2, maxTokens: 4000 })
      const parsed = parseAgentReply(extractJson(r.text))
      // 剧本通道是窄通道：模型偶尔会顺手改既有节点（改名/重排），这里直接掐掉，防止误伤
      const onlyGraph = parsed.ops.filter((o) => o.op === 'create_graph')
      const ignored = parsed.ops.length - onlyGraph.length
      const res = await applySafe(onlyGraph)
      setTurns((prev) => [
        ...prev,
        {
          role: 'assistant',
          text: parsed.reply || (onlyGraph.length ? '已处理。' : '模型没给出可执行的建图指令。'),
          ops: onlyGraph.map(describeOp),
          errors: [...parsed.dropped, ...res.errors, ...(ignored ? [`已忽略 ${ignored} 条会影响既有节点的指令`] : [])]
        }
      ])
      if (res.applied) setShowShots(false)
    } catch (e) {
      setTurns((prev) => [...prev, { role: 'assistant', text: `⚠️ ${e instanceof Error ? e.message : String(e)}` }])
    } finally {
      setBusy(false)
    }
  }

  const send = async (raw?: string): Promise<void> => {
    const text = (raw ?? input).trim()
    if (!text || busy) return
    if (!llmReady(config)) {
      toast(llmMissingHint(), 'warn')
      return
    }
    // 多轮对话记忆：把最近几轮带给模型（只带正文，裁剪到 600 字/轮，避免上下文膨胀）
    const history = turns
      .filter((t) => t.text && !t.text.startsWith('⚠️'))
      .slice(-12)
      .map((t) => `${t.role === 'user' ? '用户' : '助手'}：${t.text.slice(0, 600)}`)
      .join('\n')
    setInput('')
    setTurns((prev) => [...prev, { role: 'user', text }])
    setBusy(true)
    try {
      const skill = await buildSkillTail(text)
      const attachedTail = script
        ? `\n\n【已附加剧本】${script.title} · ${script.shots.length} 镜（切镜规则 ${script.rule}）\n${scriptDigest(
            script
          ).slice(0, 6000)}\n附件只是素材：改画布仍按用户这句话来，要整本铺成画布才用 create_graph。`
        : ''
      const system =
        AGENT_SYSTEM +
        skill +
        `\n\n${canvasSummary(nodes, selectedId ?? undefined)}` +
        `\n\n画布连线共 ${edges.length} 条；Tela 后端${telaOnline ? '在线' : '离线（不要建议马上跑生成）'}。` +
        (history ? `\n\n【此前对话（按时间顺序，最新在后）】\n${history}` : '') +
        attachedTail
      const r = await callLlm({ system, user: text, json: true, temperature: 0.15, maxTokens: 3000 })
      const parsed = parseAgentReply(extractJson(r.text))
      const safe = parsed.ops.filter((o) => !DANGEROUS_OPS.has(o.op))
      const dangerous = parsed.ops.filter((o) => DANGEROUS_OPS.has(o.op))
      const res = await applySafe(safe)
      setTurns((prev) => [
        ...prev,
        {
          role: 'assistant',
          text: parsed.reply || (parsed.ops.length ? '已处理。' : '我没拿到可执行的指令，能再说具体一点吗？'),
          ops: safe.map(describeOp),
          errors: [...parsed.dropped, ...res.errors],
          ...(dangerous.length ? { pending: dangerous } : {})
        }
      ])
    } catch (e) {
      setTurns((prev) => [...prev, { role: 'assistant', text: `⚠️ ${e instanceof Error ? e.message : String(e)}` }])
    } finally {
      setBusy(false)
    }
  }

  const confirmPending = async (idx: number): Promise<void> => {
    const turn = turns[idx]
    if (!turn?.pending?.length) return
    const res = await onApply(turn.pending)
    setTurns((prev) =>
      prev.map((t, i) =>
        i === idx
          ? {
              ...t,
              pending: undefined,
              ops: [...(t.ops ?? []), ...turn.pending!.map(describeOp)],
              errors: [...(t.errors ?? []), ...res.errors]
            }
          : t
      )
    )
  }

  const cancelPending = (idx: number): void => {
    setTurns((prev) => prev.map((t, i) => (i === idx ? { ...t, pending: undefined, errors: [...(t.errors ?? []), '已取消危险指令'] } : t)))
  }

  const dramaLayer = dramaMounted
    ? createPortal(
        <div style={{ display: dramaOpen ? 'block' : 'none' }}>
          <DramaStudio
            onClose={closeDrama}
            onApply={onApply}
            projectId={projectId}
            config={config}
            attachment={script}
            onBusyChange={handleDramaBusyChange}
            onSettled={handleDramaSettled}
          />
        </div>,
        document.body
      )
    : null

  const dramaNoticeLayer =
    dramaNotice && !dramaOpen
      ? createPortal(
          <div className="fixed bottom-24 right-6 z-[96] w-[300px] overflow-hidden rounded-2xl border border-[#4df2c8]/25 bg-[#101716]/95 shadow-[0_18px_60px_rgba(0,0,0,.58)] backdrop-blur-xl">
            <button className="block w-full px-3.5 py-3 text-left" onClick={openDrama}>
              <div className="flex items-center gap-2">
                <span className={`h-2 w-2 shrink-0 rounded-full ${dramaNotice.ok ? 'bg-[#4df2c8]' : 'bg-rose-400'}`} />
                <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-white/90">{dramaNotice.title}</span>
                <span
                  role="button"
                  tabIndex={0}
                  className="rounded px-1 text-[14px] leading-none text-white/35 hover:text-white/80"
                  onClick={(e) => {
                    e.stopPropagation()
                    setDramaNotice(null)
                  }}
                >
                  ×
                </span>
              </div>
              <div className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-white/55">{dramaNotice.detail}</div>
              <div className="mt-2 text-[11px] font-medium text-[#8ff5dd]">点击回到短剧工厂 →</div>
            </button>
          </div>,
          document.body
        )
      : null

  if (!shown) {
    return (
      <>
        <AgentOrb onClick={openPanel} shifted={shiftOrb} />
        {dramaLayer}
        {dramaNoticeLayer}
      </>
    )
  }

  return (
    <>
      {/* 收起动画进行中：粒子球先在原中心位置露出来，面板向它收缩 */}
      {!open ? <AgentOrb onClick={openPanel} shifted={shiftOrb} /> : null}
      {dramaNoticeLayer}
      <div
      className={`agent-panel ${open ? 'agent-panel-in' : 'agent-panel-out'} fixed bottom-6 right-6 z-[71] flex h-[600px] w-[424px] max-w-[94vw] flex-col overflow-hidden rounded-[22px] border bg-[#10121a]/95 shadow-[0_24px_80px_rgba(0,0,0,.6)] backdrop-blur-xl ${
        dragOver ? 'border-[#4DF2C8]/70 ring-2 ring-[#4DF2C8]/20' : 'border-white/10'
      }`}
      style={shiftOrb ? { right: 452 } : undefined}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        e.stopPropagation()
        if (!dragOver) setDragOver(true)
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
        setDragOver(false)
      }}
      onDrop={(e) => void onDropScript(e)}
    >
      {dragOver ? (
        <div className="pointer-events-none absolute inset-x-0 top-12 z-20 mx-3 rounded-lg border border-dashed border-[#4DF2C8]/50 bg-[#4DF2C8]/10 py-2 text-center text-[11px] text-[#4DF2C8]">
          松手导入剧本（md / txt）
        </div>
      ) : null}
      <div className="flex h-[52px] shrink-0 items-center gap-2 border-b border-white/[0.06] bg-gradient-to-r from-[#8b6cff]/15 via-transparent to-[#35e6c2]/10 px-3.5">
        <span className="flex h-6 w-6 items-center justify-center rounded-full bg-gradient-to-br from-[#7C5CFF] to-[#4DF2C8] text-black">
          <Icon name="sparkle" size={12} />
        </span>
        <span className="text-[13px] font-medium text-white/90">画布 Agent</span>
        <span className="text-[10.5px] text-white/30">{nodes.length} 节点</span>
        <div className="ml-auto flex items-center gap-0.5">
          <button
            className="flex h-7 items-center gap-1 rounded-md px-1.5 text-[11px] text-[#8ff5dd] hover:bg-[#4df2c8]/10"
            title="短剧工厂 0→1：故事/剧本 → 大纲 → 资产提示词 → 分镜提示词 → 铺成画布（阶段式确认）"
            onClick={openDrama}
          >
            <Icon name="film" size={12} />
            短剧工厂
          </button>
          <button
            className="flex h-7 items-center gap-1 rounded-md px-1.5 text-[11px] text-white/45 hover:bg-white/8 hover:text-white"
            title="本地规则体检：空提示词、断链、参数冲突（不调模型）"
            onClick={runCheck}
          >
            <Icon name="check" size={12} />
            体检
          </button>
          <button
            className="flex h-7 w-7 items-center justify-center rounded-md text-white/35 hover:bg-white/8 hover:text-white"
            title="收起"
            onClick={closePanel}
          >
            <Icon name="minimize" size={13} />
          </button>
        </div>
      </div>

      <div className="scroll-area min-h-0 flex-1 space-y-3 px-3 py-3">
        {script && showShots && (
          <div className="rounded-xl border border-[#13d5ff]/25 bg-[#13d5ff]/[0.05] px-2.5 py-2">
            <div className="flex items-center gap-1.5">
              <Icon name="film" size={12} className="shrink-0 text-[#13d5ff]/80" />
              <span className="truncate text-[12px] text-white/85">{script.title}</span>
              <span className="ml-auto shrink-0 text-[10.5px] text-white/35">
                {script.shots.length} 镜 · {script.rule}
              </span>
            </div>
            {!!script.notes.length && (
              <div className="mt-1 text-[10.5px] leading-[1.6] text-amber-200/70">{script.notes.join('；')}</div>
            )}
            <div className="mt-1.5 flex gap-1.5">
              <button
                onClick={() => void sendScript()}
                disabled={busy}
                className="rounded-md bg-[#13d5ff]/80 px-2.5 py-1 text-[11px] font-medium text-black hover:bg-[#13d5ff] disabled:bg-white/15 disabled:text-white/40"
              >
                铺成画布
              </button>
              <button
                onClick={() => setShowShots((v) => !v)}
                className="rounded-md bg-white/8 px-2.5 py-1 text-[11px] text-white/70 hover:bg-white/12"
              >
                {showShots ? '收起分镜' : '看分镜'}
              </button>
              <button
                onClick={() => {
                  dropScript()
                }}
                className="rounded-md bg-white/5 px-2 py-1 text-[11px] text-white/40 hover:bg-white/10 hover:text-white/70"
              >
                丢弃
              </button>
            </div>
            {showShots && (
              <div className="mt-1.5 max-h-44 space-y-0.5 overflow-y-auto rounded-lg bg-black/25 px-2 py-1.5">
                {script.shots.map((s) => (
                  <div key={s.index} className="flex items-baseline gap-1.5 text-[10.5px] leading-[1.7] text-white/55">
                    <span className="w-4 shrink-0 tabular-nums text-white/30">{s.index}</span>
                    <span className="truncate">{s.title}</span>
                    <span className="ml-auto shrink-0 tabular-nums text-white/25">{s.seconds}s</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
        {!llmReady(config) && (
          <div className="rounded-lg bg-amber-400/10 px-3 py-2 text-[11.5px] leading-[1.6] text-amber-200/90">
            还没有配置模型 API，Agent 无法工作。
            <button className="ml-1 underline hover:text-amber-100" onClick={onOpenSettings}>
              去设置
            </button>
          </div>
        )}
        {turns.length === 0 ? (
          <div className="space-y-1">
            <div className="mb-2 text-[12px] leading-[1.7] text-white/45">
              直接说你要改什么：改提示词、调参数、建节点、连线、跑生成。删除和跑生成会先让你确认。
            </div>
            {SUGGESTIONS.map((s) => (
              <button
                key={s}
                onClick={() => void send(s)}
                className="flex w-full items-start gap-2 rounded-lg px-2 py-2 text-left text-[12px] leading-[1.5] text-white/60 hover:bg-white/5 hover:text-white/85"
              >
                <Icon name="chevron" size={11} className="mt-1 shrink-0 text-white/25" />
                {s}
              </button>
            ))}
          </div>
        ) : (
          turns.map((t, i) => (
            <div key={i} className={`ui-msg-in flex ${t.role === 'user' ? 'justify-end' : ''}`}>
              <div className={`max-w-[92%] space-y-1.5 ${t.role === 'user' ? '' : 'w-full'}`}>
                <div
                  className={`whitespace-pre-wrap rounded-2xl px-3 py-2 text-[12.5px] leading-[1.7] ${
                    t.role === 'user' ? 'bg-white/10 text-white' : 'bg-white/[0.05] text-white/85'
                  }`}
                >
                  {t.text}
                </div>
                {!!t.ops?.length && (
                  <div className="space-y-0.5 rounded-xl bg-emerald-400/[0.06] px-2.5 py-1.5">
                    {t.ops.map((o, k) => (
                      <div key={k} className="flex items-start gap-1.5 text-[11px] leading-[1.6] text-emerald-200/80">
                        <Icon name="check" size={10} className="mt-1 shrink-0" />
                        {o}
                      </div>
                    ))}
                  </div>
                )}
                {!!t.errors?.length && (
                  <div className="space-y-0.5 rounded-xl bg-amber-400/[0.07] px-2.5 py-1.5">
                    {t.errors.map((o, k) => (
                      <div key={k} className="text-[11px] leading-[1.6] text-amber-200/80">
                        {o}
                      </div>
                    ))}
                  </div>
                )}
                {!!t.pending?.length && (
                  <div className="rounded-xl border border-rose-400/25 bg-rose-400/[0.06] px-2.5 py-2">
                    <div className="mb-1 text-[11px] text-rose-200/85">需要确认的指令</div>
                    {t.pending.map((o, k) => (
                      <div key={k} className="text-[11px] leading-[1.6] text-white/60">
                        · {describeOp(o)}
                      </div>
                    ))}
                    <div className="mt-2 flex gap-1.5">
                      <button
                        onClick={() => void confirmPending(i)}
                        className="rounded-md bg-rose-400/85 px-2.5 py-1 text-[11px] font-medium text-black hover:bg-rose-300"
                      >
                        确认执行
                      </button>
                      <button
                        onClick={() => cancelPending(i)}
                        className="rounded-md bg-white/8 px-2.5 py-1 text-[11px] text-white/70 hover:bg-white/12"
                      >
                        取消
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          ))
        )}
        {busy && (
          <div className="flex items-center gap-2 px-1 text-[11.5px] text-white/40">
            <span className="s-dot" />
            正在读取画布并生成指令…
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      <div className="shrink-0 border-t border-white/[0.06] p-2.5">
        {script ? (
          <div className="mb-1.5 flex items-center gap-1.5 rounded-lg border border-[#4DF2C8]/25 bg-[#4DF2C8]/[0.07] px-2 py-1.5">
            <Icon name="film" size={11} className="shrink-0 text-[#4DF2C8]" />
            <button
              onClick={() => setShowShots((v) => !v)}
              title={`${script.path}\n点一下${showShots ? '收起' : '看'}分镜`}
              className="min-w-0 truncate text-left text-[11.5px] text-white/80 hover:text-white"
            >
              {script.path.split(/[\\/]/).pop()}
            </button>
            <span className="shrink-0 text-[10.5px] text-white/35">
              {script.shots.length} 镜 · {script.rule}
            </span>
            <button
              onClick={() => void sendScript()}
              disabled={busy}
              className="ml-auto shrink-0 rounded bg-[#4DF2C8]/20 px-1.5 py-0.5 text-[10px] text-[#4DF2C8] hover:bg-[#4DF2C8]/30 disabled:text-white/25"
            >
              铺成画布
            </button>
            <button
              onClick={dropScript}
              title="移除附件（项目记录里的剧本也一起清掉）"
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-white/35 hover:bg-white/10 hover:text-white"
            >
              <Icon name="x" size={10} />
            </button>
          </div>
        ) : null}
        <div className="rounded-2xl border border-white/10 bg-black/30 p-2 transition-[border-color,box-shadow] duration-200 focus-within:border-[#35e6c2]/45 focus-within:shadow-[0_0_0_3px_rgba(53,230,194,0.08)]">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                void send()
              }
            }}
            rows={2}
            placeholder="例如：把选中的视频节点改成 10 秒、参考生、16:9"
            className="w-full resize-none bg-transparent px-1.5 py-1 text-[12.5px] text-white/85 outline-none placeholder:text-white/30"
          />
          <div className="flex items-center justify-between px-1">
            <div className="flex items-center gap-1">
              <button
                onClick={() => void importScript()}
                title="上传剧本附件（md / markdown / txt），也可以直接把文件拖进这个面板"
                className="flex h-6 items-center gap-1 rounded-md px-1.5 text-[10px] text-white/35 hover:bg-white/8 hover:text-white/85"
              >
                <Icon name="upload" size={11} />
                附件
              </button>
              <span className="text-[10px] text-white/25">Enter 发送 · Shift+Enter 换行</span>
            </div>
            <button
              onClick={() => void send()}
              disabled={busy || !input.trim()}
              className="flex h-7 w-7 items-center justify-center rounded-full bg-white text-black disabled:bg-white/15 disabled:text-white/40"
            >
              <Icon name="chevron" size={13} className="-rotate-90" />
            </button>
          </div>
        </div>
      </div>
      {/* 根面板有 backdrop-filter；短剧工厂通过统一 portal 层挂到 body，关闭时仅隐藏不卸载。 */}
      {dramaLayer}
      </div>
    </>
  )
}
