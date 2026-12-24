import React, { useEffect, useRef, useState } from 'react'
import { Icon } from '../Icon'
import { CONFIG_NODE_ENABLED, EDITOR_ENABLED } from '../../lib/features'

export type AddableKind =
  | 'text'
  | 'script'
  | 'image'
  | 'video'
  | 'fork'
  | 'compare'
  | 'swap'
  | 'editor'
  | 'audio'
  | 'config'
  | 'upscale'

const ITEMS: Array<{ kind: AddableKind; icon: string; label: string; badge?: string; badgeTone?: 'new' | 'h3'; sub?: boolean }> = [
  { kind: 'text', icon: 'chat', label: '文本' },
  { kind: 'script', icon: 'film', label: '脚本', sub: true },
  { kind: 'image', icon: 'image', label: '图片（H3）' },
  // MOSS-Image / Krea 2 走 fork 引擎直连，参数体系与 H3 完全不同，单独一种节点，避免两套配置挤在一个面板里
  { kind: 'fork', icon: 'sparkle', label: '图片（MOSS/Qwen/Krea）', badge: 'NEW', badgeTone: 'new' },
  { kind: 'video', icon: 'video', label: '视频', badge: 'New 本地 H3', badgeTone: 'h3' },
  { kind: 'compare', icon: 'layers', label: '对比（A/B）', badge: 'NEW', badgeTone: 'new' },
  { kind: 'swap', icon: 'wand', label: '人物替换', badge: 'NEW', badgeTone: 'new' },
  { kind: 'upscale', icon: 'maximize', label: '超分', badge: 'NEW', badgeTone: 'new' },
  // 剪辑器未完善，入口随 EDITOR_ENABLED 隐藏
  ...(EDITOR_ENABLED ? [{ kind: 'editor' as AddableKind, icon: 'scissors', label: '剪辑器' }] : []),
  { kind: 'audio', icon: 'audio', label: '音频' },
  // 生成配置（枢纽）受 CONFIG_NODE_ENABLED 控制，停用时不进列表
  ...(CONFIG_NODE_ENABLED
    ? [{ kind: 'config' as AddableKind, icon: 'grid', label: '生成配置（枢纽）', badge: '内核', badgeTone: 'new' as const }]
    : [])
]

/** 跟随鼠标位置弹出的「添加节点」面板（clamp 到视口内） */
export function AddNodeMenu({
  x,
  y,
  onPick,
  onUpload,
  onFromHistory,
  onClose
}: {
  x: number
  y: number
  onPick: (kind: AddableKind) => void
  onUpload: () => void
  onFromHistory: () => void
  onClose: () => void
}): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const [q, setQ] = useState('')
  const [pos, setPos] = useState({ x, y })
  const shown = ITEMS.filter((i) => !q || i.label.includes(q))

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const r = el.getBoundingClientRect()
    const nx = Math.min(x, window.innerWidth - r.width - 12)
    const ny = Math.min(y, window.innerHeight - r.height - 12)
    setPos({ x: Math.max(8, nx), y: Math.max(8, ny) })
  }, [x, y, shown.length])

  useEffect(() => {
    const h = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    const k = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    setTimeout(() => {
      document.addEventListener('mousedown', h)
      document.addEventListener('keydown', k)
    }, 0)
    return () => {
      document.removeEventListener('mousedown', h)
      document.removeEventListener('keydown', k)
    }
  }, [onClose])

  return (
    <div
      ref={ref}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      style={{ left: pos.x, top: pos.y, width: 268, maxHeight: 520 }}
      className="fade-up fixed z-[60] flex flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#1c1c1c] shadow-2xl"
    >
      <div className="flex h-10 shrink-0 items-center justify-between px-3.5">
        <span className="text-[13.5px] text-white/85">添加节点</span>
        <button className="text-white/30 hover:text-white" onClick={onClose}>
          <Icon name="x" size={13} />
        </button>
      </div>

      <div className="px-2.5 pb-2">
        <div className="flex h-8 items-center gap-2 rounded-lg bg-white/[0.05] px-2.5">
          <Icon name="list" size={12} className="text-white/30" />
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜索节点"
            className="w-full bg-transparent text-[12.5px] outline-none placeholder:text-white/25"
          />
        </div>
      </div>

      <div className="scroll-area min-h-0 flex-1 px-1.5 pb-2">
        {shown.map((it) => (
          <button
            key={it.kind}
            onClick={() => onPick(it.kind)}
            className="group flex h-[42px] w-full items-center gap-2.5 rounded-lg px-1.5 text-left transition-colors hover:bg-white/[0.07]"
          >
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white/[0.06] text-white/70 group-hover:bg-white/10">
              <Icon name={it.icon} size={14} />
            </span>
            <span className="flex flex-1 items-center gap-1.5 text-[13px] text-white/85">
              {it.label}
              {it.badge && (
                <span className="flex items-center gap-1 rounded bg-[#0d2a33] px-1 py-[1px] text-[9.5px] text-[#13d5ff]">
                  {it.badgeTone === 'h3' && <span className="h-1 w-1 rounded-full bg-[#13d5ff]" />}
                  {it.badge}
                </span>
              )}
            </span>
            {it.sub && <Icon name="chevron" size={12} className="text-white/25" />}
          </button>
        ))}

        <div className="my-1.5 h-px bg-white/6" />
        <div className="px-1.5 pb-1 text-[11px] text-white/30">添加资源</div>

        <button
          onClick={onUpload}
          className="group flex h-[42px] w-full items-center gap-2.5 rounded-lg px-1.5 text-left hover:bg-white/[0.07]"
        >
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white/[0.06] text-white/70 group-hover:bg-white/10">
            <Icon name="upload" size={14} />
          </span>
          <span className="text-[13px] text-white/85">上传</span>
        </button>
        <button
          onClick={onFromHistory}
          className="group flex h-[42px] w-full items-center gap-2.5 rounded-lg px-1.5 text-left hover:bg-white/[0.07]"
        >
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white/[0.06] text-white/70 group-hover:bg-white/10">
            <Icon name="clock" size={14} />
          </span>
          <span className="text-[13px] text-white/85">从生成历史选择</span>
        </button>
      </div>
    </div>
  )
}
