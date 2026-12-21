import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '../Icon'
import { assetUrl } from '../../lib/store'
import type { TelaScan } from '@shared/tela'

/** 配方别名 → 面板可读文案（与后端实际挂载的 LoRA 家族一致） */
const LORA_LABELS: Record<string, string> = {
  auto: '自动（引擎按采样器匹配）',
  none: '不使用 LoRA',
  auto_pika: '自动 · Pika Flex 6步',
  auto_lightx2v: '自动 · LightX2V 8步',
  auto_anyflow2: '自动 · AnyFlow2 4步',
  auto_pih3: '自动 · pi-H3 4步 DWD'
}

type LoraDetail = NonNullable<TelaScan['available_loras_detail']>[number]

const THUMB_EXTS = ['.png', '.jpg', '.jpeg', '.webp', '.avif', '.gif']

/** LoRA 文件同目录、同名（换图片扩展名）的缩略图候选路径；不含 lora 文件本身 */
function thumbCandidates(absPath?: string): string[] {
  if (!absPath) return []
  const base = absPath.replace(/\.[^./\\]+$/, '')
  return THUMB_EXTS.map((ext) => `${base}${ext}`)
}

function LoraThumb({ absPath, name }: { absPath?: string; name: string }): JSX.Element {
  const candidates = useMemo(() => thumbCandidates(absPath), [absPath])
  const [idx, setIdx] = useState(0)
  useEffect(() => {
    setIdx(0)
  }, [candidates])
  if (!name) {
    return (
      <div className="flex h-32 items-center justify-center px-2 text-center text-[10.5px] leading-relaxed text-white/25">
        选择具体 LoRA 文件名后，悬停可预览同名缩略图
      </div>
    )
  }
  if (!candidates.length) {
    return (
      <div className="flex h-32 items-center justify-center px-2 text-center text-[10.5px] leading-relaxed text-white/30">
        该选项不是扫描到的 LoRA 文件
        <br />
        （配方别名 / 未安装），没有缩略图
      </div>
    )
  }
  if (idx >= candidates.length) {
    return (
      <div className="flex h-32 flex-col items-center justify-center gap-1 px-2 text-center text-[10.5px] leading-relaxed text-white/30">
        <span>未找到同名缩略图</span>
        <span className="text-[9.5px] text-white/20">同目录下放置 {name.replace(/\.[^./\\]+$/, '')}.png / .jpg / .webp 即可显示</span>
      </div>
    )
  }
  return (
    <img
      src={assetUrl(candidates[idx])}
      alt={`${name} 缩略图`}
      className="max-h-40 w-full rounded-md object-contain"
      onError={() => setIdx((i) => i + 1)}
      draggable={false}
    />
  )
}

/**
 * 常驻 LoRA 选择器：按钮式下拉（原生 <select> 无法在选项上显示图片）。
 * 下拉打开后左侧是带搜索的 LoRA 列表，右侧显示当前悬停项的同名缩略图（同一目录下 .png/.jpg/.jpeg/.webp/.avif/.gif）。
 * 面板用 portal + fixed 定位，避免被参数面板的滚动容器裁掉。
 */
export function LoraPicker({
  value,
  loras,
  details,
  noneLabel = '不使用 LoRA（不挂载）',
  leadingOption,
  extraOption,
  disabled = false,
  onChange
}: {
  value: string
  loras: string[]
  details?: TelaScan['available_loras_detail']
  /** 空值选项文案（主 LoRA 默认“不使用 LoRA（不挂载）”；副 LoRA 可传“不使用副 LoRA”） */
  noneLabel?: string
  /** 替换第一项（例如换人节点的“自动匹配推荐 LoRA”/“Remake 不用 LoRA”）；不传时第一项为空值 noneLabel */
  leadingOption?: { value: string; label: string }
  /** 在首项之后追加一个额外选项（如主 LoRA 同时需要“自动匹配”和“不使用”） */
  extraOption?: { value: string; label: string }
  disabled?: boolean
  onChange: (v: string) => void
}): JSX.Element {
  const [open, setOpen] = useState(false)
  /** shown 保持到关闭动画结束再卸载，实现“向下渐隐” */
  const [shown, setShown] = useState(false)
  const closeTimer = useRef<number | undefined>(undefined)
  const [filter, setFilter] = useState('')
  const [hovered, setHovered] = useState('')
  const [pos, setPos] = useState<{ left: number; top: number; width: number }>({ left: 0, top: 0, width: 420 })
  const btnRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  const detailMap = useMemo(() => {
    const m = new Map<string, LoraDetail>()
    for (const d of details ?? []) {
      if (d?.filename) m.set(d.filename, d)
    }
    return m
  }, [details])

  const leadValue = leadingOption?.value ?? ''
  const leadLabel = leadingOption?.label ?? ''

  const labelOf = (v: string): string => {
    if (leadingOption && v === leadingOption.value) return leadingOption.label
    if (extraOption && v === extraOption.value) return extraOption.label
    return v && !loras.includes(v) ? (LORA_LABELS[v] ?? `${v}（配方）`) : v
  }

  /** 丢进下拉的条目：首项（none 或 leadingOption）+ 扫描到的 LoRA 文件 + 若当前值是配方别名等不在列表里的值，则保留当前项 */
  const entries = useMemo(() => {
    const out: Array<{ value: string; label: string }> = [
      leadingOption ? { value: leadValue, label: leadLabel } : { value: '', label: noneLabel }
    ]
    if (extraOption && !out.some((e) => e.value === extraOption.value)) out.push({ value: extraOption.value, label: extraOption.label })
    if (value && value !== leadValue && value !== extraOption?.value && !loras.includes(value)) {
      out.push({ value, label: LORA_LABELS[value] ?? `${value}（配方）` })
    }
    for (const v of loras) out.push({ value: v, label: v })
    return out
  }, [loras, value, noneLabel, leadValue, leadLabel, leadingOption, extraOption])

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase()
    if (!q) return entries
    return entries.filter((e) => e.value.toLowerCase().includes(q) || e.label.toLowerCase().includes(q))
  }, [entries, filter])

  const hoveredEntry = entries.find((e) => e.value === hovered)
  const hoveredAbs = hovered ? detailMap.get(hovered)?.abs_path : undefined

  const closeAnimated = (): void => {
    if (!shown || !open) return
    setOpen(false)
    if (closeTimer.current !== undefined) window.clearTimeout(closeTimer.current)
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = undefined
      setShown(false)
    }, 185)
  }

  useEffect(
    () => () => {
      if (closeTimer.current !== undefined) window.clearTimeout(closeTimer.current)
    },
    []
  )

  const openPanel = (): void => {
    if (disabled) return
    const r = btnRef.current?.getBoundingClientRect()
    if (!r) return
    if (closeTimer.current !== undefined) {
      window.clearTimeout(closeTimer.current)
      closeTimer.current = undefined
    }
    const width = Math.min(430, Math.max(280, window.innerWidth - 16))
    const panelH = 340
    let left = Math.min(Math.max(8, r.left), Math.max(8, window.innerWidth - width - 8))
    let top = r.bottom + 6
    if (top + panelH > window.innerHeight - 8) top = Math.max(8, r.top - panelH - 6)
    setPos({ left, top, width })
    setFilter('')
    setHovered(value || '')
    setShown(true)
    setOpen(true)
  }

  useEffect(() => {
    if (!open) return
    const onDocDown = (e: MouseEvent): void => {
      const t = e.target as Node | null
      if (t && (btnRef.current?.contains(t) || panelRef.current?.contains(t))) return
      closeAnimated()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') closeAnimated()
    }
    const onResize = (): void => closeAnimated()
    // 只关闭“面板外部”的滚动（参数面板/页面滚动）；下拉列表自身的滚动不能关闭菜单（否则无法滚动列表）
    const onScroll = (e: Event): void => {
      const t = e.target as Node | null
      if (t && panelRef.current?.contains(t)) return
      closeAnimated()
    }
    document.addEventListener('mousedown', onDocDown)
    window.addEventListener('keydown', onKey)
    window.addEventListener('resize', onResize)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('mousedown', onDocDown)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [open])

  const shownLabel = value ? labelOf(value) : noneLabel

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        data-nodrag
        onPointerDown={(e) => e.stopPropagation()}
        disabled={disabled}
        onClick={() => {
          if (disabled) return
          open ? closeAnimated() : openPanel()
        }}
        title={shownLabel}
        className={`flex h-6 w-full items-center gap-1 rounded-md border border-white/8 bg-white/[0.04] px-1.5 text-left text-[11px] text-white/80 outline-none transition-colors ${
          disabled ? 'cursor-not-allowed opacity-50' : 'hover:border-white/15'
        }`}
      >
        <span className={`min-w-0 flex-1 truncate ${value ? 'text-white/80' : 'text-white/35'}`}>{shownLabel}</span>
        {value && !disabled && !(leadingOption && value === leadingOption.value) ? (
          <span
            role="button"
            tabIndex={-1}
            title="清空 LoRA（不挂载）"
            className="shrink-0 rounded px-0.5 text-[11px] leading-none text-white/30 hover:bg-white/10 hover:text-white/80"
            onClick={(e) => {
              e.stopPropagation()
              onChange(leadingOption ? leadingOption.value : '')
              closeAnimated()
            }}
          >
            ×
          </span>
        ) : null}
        <Icon name="chevron" size={10} className={`shrink-0 text-white/35 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {shown
        ? createPortal(
            <div
              ref={panelRef}
              data-nodrag
              onPointerDown={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              onWheel={(e) => e.stopPropagation()}
              style={{ left: pos.left, top: pos.top, width: pos.width }}
              className={`fixed z-[130] rounded-xl border border-white/12 bg-[#18181d] p-1.5 shadow-2xl ${open ? 'ui-lora-in' : 'ui-lora-out'}`}
            >
              <input
                autoFocus
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="搜索 LoRA 名称…"
                className="mb-1.5 h-7 w-full rounded-md border border-white/10 bg-black/30 px-2 text-[11px] text-white/85 outline-none placeholder:text-white/25 focus:border-[#7c5cff]/50"
              />
              <div className="flex gap-1.5">
                <div className="max-h-[248px] w-[47%] min-w-0 space-y-0.5 overflow-y-auto pr-0.5">
                  {filtered.length === 0 ? (
                    <div className="px-2 py-3 text-[10.5px] text-white/30">没有匹配的 LoRA</div>
                  ) : (
                    filtered.map((e) => {
                      const selected = e.value === value
                      return (
                        <button
                          key={e.value || '__none__'}
                          type="button"
                          onMouseEnter={() => setHovered(e.value)}
                          onFocus={() => setHovered(e.value)}
                          onClick={() => {
                            onChange(e.value)
                            closeAnimated()
                          }}
                          className={`flex w-full items-center gap-1 rounded-md px-1.5 py-1 text-left text-[10.5px] leading-snug ${
                            selected ? 'bg-[#7c5cff]/25 text-white' : 'text-white/65 hover:bg-white/8 hover:text-white'
                          }`}
                          title={e.label}
                        >
                          <span className="min-w-0 flex-1 break-all">{e.label}</span>
                          {selected ? <span className="shrink-0 text-[9px] text-[#b9a8ff]">✓</span> : null}
                        </button>
                      )
                    })
                  )}
                </div>
                <div className="flex w-[53%] min-w-0 flex-col rounded-lg border border-white/8 bg-black/25 p-1.5">
                  <div className="mb-1 truncate text-[10px] leading-tight text-white/45" title={hoveredEntry?.label || ''}>
                    {hoveredEntry ? hoveredEntry.label : '悬停左侧名称预览'}
                  </div>
                  <div className="flex min-h-[120px] flex-1 items-center justify-center overflow-hidden rounded-md bg-black/20">
                    <LoraThumb key={hovered || '__none__'} absPath={hoveredAbs} name={hovered} />
                  </div>
                </div>
              </div>
              <div className="mt-1.5 px-0.5 text-[9px] leading-tight text-white/25">
                悬停左侧 LoRA 名称，右侧显示同一目录下的同名缩略图（.png / .jpg / .jpeg / .webp / .avif / .gif）
              </div>
            </div>,
            document.body
          )
        : null}
    </>
  )
}
