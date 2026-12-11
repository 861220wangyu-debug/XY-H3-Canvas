import React, { useEffect, useRef, useState } from 'react'
import { Icon } from '../Icon'
import { useApp } from '../../lib/store'
import { canvasSummary, callLlm, extractJson, llmMissingHint, llmReady } from '../../lib/ai'
import { DANGEROUS_OPS, AGENT_SYSTEM, describeOp, parseAgentReply, type AgentOp } from '../../lib/agent-ops'
import type { CanvasNodeData } from './CanvasNode'
import type { CanvasEdge } from '../../lib/canvas-core'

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
  '把画布上所有视频节点的时长改成 10 秒',
  '检查提示词，指出哪些节点缺参考图或参数冲突'
]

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
  telaOnline
}: {
  nodes: CanvasNodeData[]
  edges: CanvasEdge[]
  selectedId: string | null
  onApply: (ops: AgentOp[]) => Promise<{ applied: number; errors: string[] }>
  onOpenSettings: () => void
  telaOnline: boolean
}): JSX.Element {
  const config = useApp((s) => s.config)
  const toast = useApp((s) => s.toast)
  const [open, setOpen] = useState(false)
  const [turns, setTurns] = useState<Turn[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const bottomRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [turns.length, busy, open])

  const applySafe = async (ops: AgentOp[]): Promise<{ applied: number; errors: string[] }> => {
    if (!ops.length) return { applied: 0, errors: [] }
    return onApply(ops)
  }

  const send = async (raw?: string): Promise<void> => {
    const text = (raw ?? input).trim()
    if (!text || busy) return
    if (!llmReady(config)) {
      toast(llmMissingHint(), 'warn')
      return
    }
    setInput('')
    setTurns((prev) => [...prev, { role: 'user', text }])
    setBusy(true)
    try {
      const system =
        AGENT_SYSTEM +
        `\n\n${canvasSummary(nodes, selectedId ?? undefined)}` +
        `\n\n画布连线共 ${edges.length} 条；Tela 后端${telaOnline ? '在线' : '离线（不要建议马上跑生成）'}。`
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

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        title="画布 Agent"
        className="s-orb group fixed bottom-6 right-6 z-[70] flex h-14 w-14 items-center justify-center rounded-full"
      >
        <span className="s-orb-halo" />
        <span className="s-orb-core">
          <Icon name="sparkle" size={20} />
        </span>
      </button>
    )
  }

  return (
    <div className="fixed bottom-6 right-6 z-[70] flex h-[560px] w-[392px] flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#141418]/95 shadow-2xl backdrop-blur-md">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-white/[0.06] px-3">
        <span className="flex h-6 w-6 items-center justify-center rounded-full bg-gradient-to-br from-[#7C5CFF] to-[#4DF2C8] text-black">
          <Icon name="sparkle" size={12} />
        </span>
        <span className="text-[13px] font-medium text-white/90">画布 Agent</span>
        <span className="text-[10.5px] text-white/30">{nodes.length} 节点</span>
        <div className="ml-auto flex items-center gap-0.5">
          <button
            className="flex h-7 w-7 items-center justify-center rounded-md text-white/35 hover:bg-white/8 hover:text-white"
            title="新对话"
            onClick={() => setTurns([])}
          >
            <Icon name="plus" size={13} />
          </button>
          <button
            className="flex h-7 w-7 items-center justify-center rounded-md text-white/35 hover:bg-white/8 hover:text-white"
            title="收起"
            onClick={() => setOpen(false)}
          >
            <Icon name="minimize" size={13} />
          </button>
        </div>
      </div>

      <div className="scroll-area min-h-0 flex-1 space-y-3 px-3 py-3">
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
            <div key={i} className={`flex ${t.role === 'user' ? 'justify-end' : ''}`}>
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
        <div className="rounded-xl border border-white/8 bg-white/[0.04] p-2">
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
            <span className="text-[10px] text-white/25">Enter 发送 · Shift+Enter 换行</span>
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
    </div>
  )
}