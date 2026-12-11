import React, { useEffect, useRef, useState } from 'react'
import { Icon } from './Icon'
import { useApp } from '../lib/store'
import type { ChatMessage } from '@shared/types'

interface Turn {
  role: 'user' | 'assistant'
  content: string
}

const SUGGESTIONS = [
  { icon: 'eye', label: '用浏览器找灵感参考图' },
  { icon: 'image', label: '写一段 H3 参考生视频提示词' },
  { icon: 'film', label: '按 15 秒拆一个分镜脚本' },
  { icon: 'wand', label: '读取本地剧本 / 素材' }
]

export function AgentPanel({
  open,
  onToggle,
  contextHint
}: {
  open: boolean
  onToggle: () => void
  contextHint?: string
}): JSX.Element {
  const config = useApp((s) => s.config)
  const assets = useApp((s) => s.assets)
  const toast = useApp((s) => s.toast)
  const [turns, setTurns] = useState<Turn[]>([])
  const [input, setInput] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [providerId, setProviderId] = useState(config?.providers[0]?.id ?? '')
  const [model, setModel] = useState(config?.providers[0]?.chatModel ?? '')
  const streamRef = useRef('')
  const bottomRef = useRef<HTMLDivElement>(null)

  const providers = config?.providers ?? []
  const models = providers.find((p) => p.id === providerId)?.models ?? []

  useEffect(() => {
    if (!providerId && providers[0]) setProviderId(providers[0].id)
  }, [providers, providerId])

  useEffect(() => {
    const p = providers.find((x) => x.id === providerId)
    if (p && (!model || !(p.models ?? []).includes(model))) setModel(p.chatModel || p.models?.[0] || '')
  }, [providerId]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [turns.length, streaming])

  useEffect(() => {
    const off = window.api.chat.on((e) => {
      setTurns((prev) => {
        const next = [...prev]
        const last = next[next.length - 1]
        if (last?.role !== 'assistant') return prev
        if (e.type === 'delta') next[next.length - 1] = { ...last, content: last.content + (e.text ?? '') }
        if (e.type === 'error') next[next.length - 1] = { ...last, content: `⚠️ ${e.error ?? '请求失败'}` }
        return next
      })
      if (e.type === 'done' || e.type === 'error') setStreaming(false)
    })
    return off
  }, [])

  const send = async (text: string): Promise<void> => {
    const content = text.trim()
    if (!content || streaming) return
    if (!providerId || !model) return toast('先在设置里配置 API 与模型', 'warn')
    setInput('')
    setTurns((p) => [...p, { role: 'user', content }, { role: 'assistant', content: '' }])
    setStreaming(true)

    const sys: ChatMessage = {
      role: 'system',
      content:
        '你是 H3-Canvas 画布里的创作 Agent，服务于 AI 视频/图像创作。直接给可用的东西：提示词给完整可粘贴版本，分镜给编号列表。' +
        (contextHint ? `\n\n画布上下文：\n${contextHint}` : '') +
        (assets.length ? `\n项目素材：${assets.length} 个` : '')
    }
    const history: ChatMessage[] = turns.map((t) => ({ role: t.role, content: t.content }))
    const streamId = Math.random().toString(36).slice(2)
    streamRef.current = streamId
    try {
      await window.api.chat.start({ providerId, model, messages: [sys, ...history, { role: 'user', content }], streamId })
    } catch (e) {
      setStreaming(false)
      toast(e instanceof Error ? e.message : String(e), 'error')
    }
  }

  if (!open) {
    return (
      <button
        onClick={onToggle}
        className="absolute bottom-5 right-5 z-30 flex h-11 w-11 items-center justify-center rounded-full border border-white/12 bg-[#1f1f1f] text-white/80 shadow-lg hover:bg-[#2a2a2a]"
        title="打开创作 Agent"
      >
        <Icon name="sparkle" size={19} />
      </button>
    )
  }

  return (
    <div className="agent-panel fade-up absolute bottom-5 right-5 z-30 flex flex-col overflow-hidden">
      {/* 头部 */}
      <div className="flex h-12 shrink-0 items-center justify-between px-4">
        <div className="flex items-center gap-1.5">
          <span className="text-[14px] text-white">新对话</span>
          <button
            className="flex items-center gap-1 rounded-md px-1 text-[12px] text-white/50 hover:text-white/80"
            onClick={() => toast('当前为本地模式：生成全部走你本机的 ComfyUI', 'info')}
          >
            本地
            <Icon name="chevron" size={11} className="rotate-90" />
          </button>
        </div>
        <div className="flex items-center gap-0.5">
          <button className="flex h-7 w-7 items-center justify-center rounded-md text-white/35 hover:bg-white/8 hover:text-white" onClick={() => setTurns([])} title="新对话">
            <Icon name="plus" size={13} />
          </button>
          <button className="flex h-7 w-7 items-center justify-center rounded-md text-white/35 hover:bg-white/8 hover:text-white" onClick={onToggle} title="收起">
            <Icon name="minimize" size={13} />
          </button>
        </div>
      </div>

      {/* 正文 */}
      <div className="scroll-area min-h-0 flex-1 px-4">
        {turns.length === 0 ? (
          <div className="flex h-full flex-col">
            <div className="flex flex-1 flex-col items-center justify-center">
              <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-[#13d5ff] to-[#4d7bff]">
                <Icon name="bolt" size={18} className="text-[#04202f]" />
              </div>
              <div className="text-center text-[13px] text-white/70">让创作 Agent 直接操控你本地的 ComfyUI</div>
            </div>
            <div className="space-y-0.5 pb-2">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s.label}
                  onClick={() => void send(s.label)}
                  className="flex h-10 w-full items-center justify-between rounded-lg px-2 text-left text-[13px] text-white/60 hover:bg-white/5 hover:text-white"
                >
                  <span className="flex items-center gap-2">
                    <Icon name={s.icon} size={13} />
                    {s.label}
                  </span>
                  <Icon name="chevron" size={12} className="text-white/25" />
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="space-y-3 py-1">
            {turns.map((t, i) => (
              <div key={i} className={`flex ${t.role === 'user' ? 'justify-end' : ''}`}>
                <div
                  className={`max-w-[86%] whitespace-pre-wrap rounded-2xl px-3 py-2 text-[13px] leading-[1.65] ${
                    t.role === 'user' ? 'bg-white/10 text-white' : 'bg-white/5 text-white/85'
                  }`}
                >
                  {t.content || <span className="text-white/40">思考中…</span>}
                </div>
              </div>
            ))}
            <div ref={bottomRef} />
          </div>
        )}
      </div>

      {/* 输入区 */}
      <div className="shrink-0 p-3">
        {!providers.length && (
          <div className="mb-2 rounded-lg bg-amber-400/10 px-3 py-1.5 text-[11.5px] text-amber-300/90">
            尚未配置 API 提供商 · 设置 → API 提供商
          </div>
        )}
        <div className="rounded-2xl border border-white/8 bg-white/[0.04] p-2">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                void send(input)
              }
            }}
            rows={2}
            placeholder="输入 @ 引用节点，或指定模型完成任务"
            className="w-full resize-none bg-transparent px-2 py-1 text-[13px] outline-none placeholder:text-white/30"
          />
          <div className="flex items-center justify-between px-1">
            <div className="flex items-center gap-1">
              <button className="flex h-7 w-7 items-center justify-center rounded-full text-white/45 hover:bg-white/8" onClick={() => setInput(input)}>
                <Icon name="plus" size={14} />
              </button>
              <select
                value={model}
                onChange={(e) => setModel(e.target.value)}
                className="max-w-[150px] bg-transparent text-[12px] text-white/60 outline-none"
              >
                {!models.length && <option value="">选择模型</option>}
                {models.map((m) => (
                  <option key={m} value={m} className="bg-[#1f1f1f]">
                    {m}
                  </option>
                ))}
              </select>
            </div>
            {streaming ? (
              <button
                className="flex h-7 items-center rounded-full bg-white/10 px-3 text-[12px] text-white/80 hover:bg-white/15"
                onClick={() => {
                  if (streamRef.current) void window.api.chat.abort(streamRef.current)
                  setStreaming(false)
                }}
              >
                停止
              </button>
            ) : (
              <button
                onClick={() => void send(input)}
                disabled={!input.trim()}
                className="flex h-7 w-7 items-center justify-center rounded-full bg-white text-black disabled:bg-white/15 disabled:text-white/40"
              >
                <Icon name="chevron" size={13} className="-rotate-90" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
