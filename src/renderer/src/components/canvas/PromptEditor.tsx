import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../Icon'
import { assetUrl } from '../../lib/store'
import { Thumb } from '../Thumb'

/**
 * LibTV 式 @ 引用素材提示词编辑器（逆向自 libtv_audit.md §1）：
 * - contentEditable，输入 @/＠（全角自动归一）弹出 200px 候选下拉
 * - 候选 = 画布上游资产（image/video/audio/text 四类），按「已引用(已连线)/未引用」分组 + label 子串搜索
 * - 选中插入行内 chip（mention-badge：缩略图 + 可拖拽），Backspace 整 chip 删除
 * - 序列化时 chip → {{Image N}} 式占位符（N = chips 在提示词中的出现顺序 0 基）
 * - 数据通路（用户已确认）：chip 对应的素材路径并入 refImages / ref_images 传给模型
 */

export type MentionType = 'image' | 'video' | 'audio' | 'text'

export interface MentionCandidate {
  /** 画布节点 id */
  nodeId: string
  type: MentionType
  label: string
  /** 素材本地路径（image/video 用），audio/text 为空 */
  path?: string
  /** 是否已连线到本节点（决定下拉分组） */
  connected: boolean
}

export interface MentionChip {
  nodeId: string
  type: MentionType
  label: string
  path?: string
}

const TYPE_META: Record<MentionType, { label: string; icon: string; ph: string }> = {
  image: { label: '图片', icon: 'image', ph: 'Image' },
  video: { label: '视频', icon: 'video', ph: 'Video' },
  audio: { label: '音频', icon: 'audio', ph: 'Audio' },
  text: { label: '文本', icon: 'chat', ph: 'Mixed' }
}

const PLACEHOLDER_RE = /\{\{(Image|Video|Audio|Mixed)\s+(\d+)\}\}/g

/** chip 序列化 → 占位符提示词（LibTV mentionUtils 语义：占位符序号 = chip 在文本中的出现顺序） */
export function serializePrompt(root: HTMLElement | null): { text: string; chips: MentionChip[] } {
  const chips: MentionChip[] = []
  if (!root) return { text: '', chips }
  const walk = (node: Node): void => {
    node.childNodes.forEach((c) => {
      if (c.nodeType === Node.TEXT_NODE) return
      const el = c as HTMLElement
      if (el.dataset?.mentionType) {
        const chip: MentionChip = {
          nodeId: el.dataset.mentionNodeId ?? '',
          type: el.dataset.mentionType as MentionType,
          label: el.dataset.mentionLabel ?? ''
        }
        if (el.dataset.mentionPath) chip.path = el.dataset.mentionPath
        chips.push(chip)
        return
      }
      walk(el)
    })
  }
  walk(root)
  // 逐字对账：占位符按 chip 的出现顺序编号
  let idx = 0
  const text = serializeText(root, () => `${TYPE_META[chips[idx]?.type ?? 'image'].ph} ${idx++}`)
  return { text, chips }
}

function serializeText(node: Node, ph: () => string): string {
  let out = ''
  node.childNodes.forEach((c) => {
    if (c.nodeType === Node.TEXT_NODE) {
      out += c.textContent ?? ''
      return
    }
    const el = c as HTMLElement
    if (el.dataset?.mentionType) {
      out += `{{${ph()}}}`
      return
    }
    if (el.tagName === 'BR') {
      out += '\n'
      return
    }
    out += serializeText(el, ph)
  })
  return out
}

/** 从已存提示词+chips 还原编辑器 DOM（载入历史节点用） */
export function buildEditorContent(prompt: string, chips: MentionChip[]): Array<HTMLSpanElement | string> {
  const parts: Array<HTMLSpanElement | string> = []
  let last = 0
  let chipIdx = 0
  for (const m of prompt.matchAll(PLACEHOLDER_RE)) {
    const start = m.index ?? 0
    if (start > last) parts.push(prompt.slice(last, start))
    const chip = chips[chipIdx]
    const type = (Object.entries(TYPE_META).find(([, v]) => v.ph === m[1])?.[0] ?? 'image') as MentionType
    parts.push(
      makeChip({
        nodeId: chip?.nodeId ?? `restored_${chipIdx}`,
        type: chip?.type ?? type,
        label: chip?.label ?? (chip ? TYPE_META[chip.type].label : '素材'),
        path: chip?.path,
        index: chipIdx
      })
    )
    chipIdx++
    last = start + m[0].length
  }
  if (last < prompt.length) parts.push(prompt.slice(last))
  return parts
}

function makeChip(chip: MentionChip & { index: number }): HTMLSpanElement {
  const el = document.createElement('span')
  el.className =
    'mention-badge mx-0.5 inline-flex h-6 cursor-default select-none items-center gap-1 whitespace-nowrap rounded-lg border border-white/15 bg-white/[0.08] align-middle text-[11.5px] text-white/85'
  el.contentEditable = 'false'
  el.dataset.mentionType = chip.type
  el.dataset.mentionNodeId = chip.nodeId
  el.dataset.mentionLabel = chip.label
  el.dataset.mentionIndex = String(chip.index)
  if (chip.path) el.dataset.mentionPath = chip.path
  el.dataset.draggableMention = 'true'
  if (chip.type === 'audio') {
    const note = document.createElement('span')
    note.className = 'flex h-4 w-4 items-center justify-center rounded bg-violet-500/80 text-[9px] text-white'
    note.textContent = '♪'
    el.appendChild(note)
  } else if (chip.path) {
    const img = document.createElement('img')
    img.src = assetUrl(chip.path)
    img.className = 'h-5 w-5 rounded object-cover'
    img.draggable = false
    el.appendChild(img)
  } else {
    const ic = document.createElement('span')
    ic.className = 'ml-1 text-white/50'
    ic.textContent = '▣'
    el.appendChild(ic)
  }
  const name = document.createElement('span')
  name.className = 'max-w-[110px] truncate pr-1'
  name.textContent = chip.label
  el.appendChild(name)
  return el
}

/** 编辑器 + @ 下拉 */
export function PromptEditor({
  value,
  chips,
  candidates,
  placeholder,
  onChange,
  onChipsChange,
  minRows = 2,
  maxRows = 5,
  onEdit,
  fill = false
}: {
  /** 已序列化提示词（含 {{...}} 占位符） */
  value: string
  /** 已保存的 chip 列表 */
  chips: MentionChip[]
  candidates: MentionCandidate[]
  placeholder?: string
  onChange: (text: string, chips: MentionChip[]) => void
  onChipsChange?: (chips: MentionChip[]) => void
  minRows?: number
  /** 高度封顶行数：内容再长编辑器高度不变，内部滚动 */
  maxRows?: number
  /** 提供时显示右上角「编辑」按钮 → 叠层大编辑器 */
  onEdit?: () => void
  /** 撑满父容器高度（叠层大编辑器里用），忽略 minRows/maxRows */
  fill?: boolean
}): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [sel, setSel] = useState(0)
  /** 下拉锚点：按光标位置定位，上下自适应（大编辑器里空间不够时自动改向上弹） */
  const [anchor, setAnchor] = useState<{ left: number; up: boolean; offset: number }>({ left: 0, up: true, offset: 30 })
  const restoring = useRef(false)

  const measureAnchor = (): void => {
    const host = wrapRef.current
    if (!host) return
    const hr = host.getBoundingClientRect()
    const s = window.getSelection()
    let rect: DOMRect | null = null
    if (s && s.rangeCount) {
      const r = s.getRangeAt(0).cloneRange()
      r.collapse(true)
      const rects = r.getClientRects()
      rect = rects.length ? rects[0] : r.getBoundingClientRect()
      if (!rect || (!rect.width && !rect.height && !rect.top)) rect = null
    }
    const top = rect ? rect.top : hr.top + 20
    const bottom = rect ? rect.bottom : hr.top + 20
    const left = rect ? rect.left : hr.left
    const spaceBelow = window.innerHeight - bottom
    const up = spaceBelow < 268 && top > 268
    setAnchor({
      left: Math.max(0, Math.min(left - hr.left, Math.max(0, hr.width - 248))),
      up,
      offset: up ? Math.max(8, hr.bottom - top + 6) : Math.max(8, bottom - hr.top + 6)
    })
  }

  // 载入/切换节点时还原 DOM
  // 用 layout effect：内容必须在父级测量高度之前填好，否则面板首帧会被算矮
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    if (restoring.current) return
    const { text } = serializePrompt(el)
    if (text === value) return
    restoring.current = true
    el.innerHTML = ''
    buildEditorContent(value, chips).forEach((p) => {
      el.appendChild(typeof p === 'string' ? document.createTextNode(p) : p)
    })
    if (!value) el.appendChild(document.createElement('br'))
    restoring.current = false
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value])

  // 已连线候选 = connected；@ 触发
  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase()
    const hit = (c: MentionCandidate): boolean => !q || c.label.toLowerCase().includes(q)
    return {
      connected: candidates.filter((c) => c.connected && hit(c)),
      free: candidates.filter((c) => !c.connected && hit(c))
    }
  }, [candidates, query])
  const flat = useMemo(() => [...grouped.connected, ...grouped.free], [grouped])

  const syncOut = (): void => {
    const { text, chips: cs } = serializePrompt(ref.current)
    onChange(text, cs)
  }

  const insertChip = (c: MentionCandidate): void => {
    const el = ref.current
    if (!el) return
    el.focus()
    const s = window.getSelection()
    if (!s || !s.rangeCount) return
    const range = s.getRangeAt(0)
    let node: Node | null = range.startContainer
    let offset = range.startOffset
    // 光标落在文本里，前面正好是 @：删掉 @
    if (node.nodeType === Node.TEXT_NODE) {
      const t = node.textContent ?? ''
      if (offset > 0 && (t[offset - 1] === '@' || t[offset - 1] === '＠')) {
        node.textContent = t.slice(0, offset - 1) + t.slice(offset)
        offset -= 1
        range.setStart(node, offset)
        range.collapse(true)
      }
    }
    const idx = serializePrompt(el).chips.length
    const chipEl = makeChip({ ...c, index: idx })
    range.insertNode(chipEl)
    // chip 后补一个空格并把光标放其后
    const after = document.createTextNode(' ')
    chipEl.after(after)
    const r2 = document.createRange()
    r2.setStart(after, 1)
    r2.collapse(true)
    s.removeAllRanges()
    s.addRange(r2)
    setOpen(false)
    setQuery('')
    syncOut()
  }

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (open && flat.length) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setSel((s) => (s + 1) % flat.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setSel((s) => (s - 1 + flat.length) % flat.length)
        return
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        insertChip(flat[sel])
        return
      }
      if (e.key === 'Tab') {
        e.preventDefault()
        if (e.shiftKey) flat.forEach((c) => insertChip(c))
        else insertChip(flat[sel])
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setOpen(false)
        return
      }
    }
    if (e.key === 'Enter') {
      // 换行交给 contentEditable 默认（insertLineBreak）
      e.preventDefault()
      document.execCommand('insertLineBreak')
      syncOut()
      return
    }
  }

  const onInput = (): void => {
    if (restoring.current) return
    const s = window.getSelection()
    const node = s?.anchorNode
    const offset = s?.anchorOffset ?? 0
    // 光标前字符是 @/＠ → 开下拉
    let trigger = false
    if (node?.nodeType === Node.TEXT_NODE && offset > 0) {
      const t = node.textContent ?? ''
      const prev = t[offset - 1]
      if (prev === '@' || prev === '＠') {
        // 全角归一：把 ＠ 替换成 @
        if (prev === '＠') node.textContent = t.slice(0, offset - 1) + '@' + t.slice(offset)
        trigger = true
      }
    }
    if (trigger) {
      measureAnchor()
      setQuery('')
      setSel(0)
      setOpen(true)
    } else if (open && node?.nodeType === Node.TEXT_NODE) {
      // 下拉开着时继续输入 = 过滤词（从 @ 后取到光标）
      const t = node.textContent ?? ''
      const at = t.lastIndexOf('@', offset - 1)
      if (at >= 0 && !t.slice(at + 1, offset).includes(' ')) setQuery(t.slice(at + 1, offset))
      else setOpen(false)
    }
    syncOut()
  }

  const onPaste = (e: React.ClipboardEvent): void => {
    e.preventDefault()
    const t = e.clipboardData.getData('text/plain')
    document.execCommand('insertText', false, t)
    syncOut()
  }

  const minHeight = minRows * 22 + 8
  const maxHeight = maxRows * 22 + 8

  return (
    <div ref={wrapRef} className={fill ? 'relative flex h-full flex-col' : 'relative'}>
      <div
        ref={ref}
        contentEditable
        suppressContentEditableWarning
        data-prompt-editor
        onInput={onInput}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        onBlur={() => setTimeout(() => setOpen(false), 180)}
        onWheel={(e) => e.stopPropagation()}
        style={fill ? undefined : { minHeight, maxHeight }}
        className={`scroll-area w-full overflow-y-auto rounded-lg bg-black/20 px-2 py-1.5 text-[14px] leading-[1.6] text-white/85 outline-none empty:before:text-white/25 empty:before:content-[attr(data-placeholder)] ${
          fill ? 'min-h-0 flex-1' : ''
        }`}
        data-placeholder={placeholder}
      />
      {onEdit && (
        <button
          data-nodrag
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            onEdit()
          }}
          title="打开大编辑器"
          className="absolute right-1.5 top-1.5 z-10 flex h-6 items-center gap-1 rounded-md bg-black/55 px-2 text-[10.5px] text-white/70 backdrop-blur-sm hover:bg-black/75 hover:text-white"
        >
          <Icon name="maximize" size={10} />
          编辑
        </button>
      )}
      {open && (
        <div
          style={anchor.up ? { left: anchor.left, bottom: anchor.offset } : { left: anchor.left, top: anchor.offset }}
          className="fade-up absolute z-[75] max-h-[240px] w-[240px] overflow-auto rounded-xl border border-white/10 bg-[#202020] p-1 shadow-2xl"
        >
          {grouped.connected.length > 0 && <div className="px-2 pb-1 pt-1 text-[10.5px] text-white/30">已引用</div>}
          {grouped.connected.map((c, i) => (
            <AtItem key={c.nodeId + i} c={c} active={sel === i} onPick={() => insertChip(c)} onHover={() => setSel(i)} />
          ))}
          {grouped.free.length > 0 && <div className="px-2 pb-1 pt-1.5 text-[10.5px] text-white/30">未引用</div>}
          {grouped.free.map((c, i) => (
            <AtItem
              key={c.nodeId + i}
              c={c}
              active={sel === grouped.connected.length + i}
              onPick={() => insertChip(c)}
              onHover={() => setSel(grouped.connected.length + i)}
            />
          ))}
          {!flat.length && <div className="px-2 py-4 text-center text-[11.5px] text-white/35">暂无可引用资产，请连入后操作</div>}
          <div className="border-t border-white/[0.06] px-2 py-1.5 text-[10px] text-white/25">↑↓ 选择 · Enter/Tab 插入 · Shift+Tab 全部</div>
        </div>
      )}
    </div>
  )
}

function AtItem({ c, active, onPick, onHover }: { c: MentionCandidate; active: boolean; onPick: () => void; onHover: () => void }): JSX.Element {
  const meta = TYPE_META[c.type]
  return (
    <button
      onMouseDown={(e) => {
        e.preventDefault()
        onPick()
      }}
      onMouseEnter={onHover}
      className={`flex h-10 w-full items-center gap-2 rounded-lg px-2 text-left text-[12.5px] transition-colors ${
        active ? 'bg-white/12 text-white' : 'text-white/70 hover:bg-white/[0.08]'
      }`}
    >
      <span className="h-7 w-7 shrink-0 overflow-hidden rounded bg-white/6">
        {c.path ? (
          /\.(mp4|mov|webm|mkv)$/i.test(c.path) ? (
            <video src={assetUrl(c.path)} muted className="h-full w-full object-cover" />
          ) : (
            <Thumb path={c.path} size={256} className="h-full w-full object-cover" />
          )
        ) : (
          <span className="flex h-full w-full items-center justify-center text-white/45">
            <Icon name={meta.icon} size={12} />
          </span>
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-white/85">{c.label}</span>
        <span className="block text-[10px] text-white/30">{meta.label}</span>
      </span>
      {active && <span className="shrink-0 text-[10px] text-white/30">Enter</span>}
    </button>
  )
}
