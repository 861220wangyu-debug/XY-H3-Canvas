import React, { useEffect, useRef, useState } from 'react'
import { Icon } from '../Icon'
import { EffectThumb } from './EffectThumb'
import { SpotlightPicker } from './SpotlightPicker'
import type { EffectItem } from './effects'

/* ---------- 通用下拉容器 ---------- */
export function Popover({
  open,
  onClose,
  children,
  align = 'left',
  width = 190
}: {
  open: boolean
  onClose: () => void
  children: React.ReactNode
  align?: 'left' | 'right'
  width?: number
}): JSX.Element | null {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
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
  }, [open, onClose])

  if (!open) return null
  return (
    <div
      ref={ref}
      onPointerDown={(e) => e.stopPropagation()}
      style={{ width, [align]: 0 } as React.CSSProperties}
      className="fade-up absolute top-[calc(100%+6px)] z-[70] max-h-[260px] overflow-auto rounded-xl border border-white/10 bg-[#202020] p-1 shadow-2xl"
    >
      {children}
    </div>
  )
}

export function MenuItem({
  label,
  active,
  icon,
  hint,
  onClick,
  onMouseEnter
}: {
  label: string
  active?: boolean
  icon?: string
  hint?: string
  onClick: () => void
  onMouseEnter?: () => void
}): JSX.Element {
  return (
    <button
      onClick={onClick}
      onMouseEnter={onMouseEnter}
      className={`flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-[12.5px] transition-colors ${
        active ? 'bg-white/12 text-white' : 'text-white/70 hover:bg-white/[0.08] hover:text-white'
      }`}
    >
      {icon && <Icon name={icon} size={12} className="shrink-0 opacity-70" />}
      <span className="flex-1 truncate">{label}</span>
      {hint && <span className="text-[10px] text-white/30">{hint}</span>}
      {active && <Icon name="check" size={12} className="text-[#13d5ff]" />}
    </button>
  )
}

/* ---------- 胶囊（风格 / 配色 / 构图 / 节奏 / 相机） ---------- */
export function PillSelect({
  icon,
  label,
  options,
  value,
  onPick
}: {
  icon: string
  label: string
  options: EffectItem[]
  value?: string
  onPick: (v: string | undefined) => void
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const current = options.find((o) => o.name === value)
  return (
    <div className="relative min-w-0 flex-1">
      <button
        onClick={() => setOpen(true)}
        className={`flex h-12 w-full items-center gap-2 rounded-[24px] px-2 text-[14px] transition-colors ${
          value ? 'bg-white/[0.12] text-white' : 'bg-white/[0.05] text-white/85 hover:bg-white/[0.09]'
        }`}
      >
        {current ? (
          <EffectThumb item={current} size="sm" className="h-8 w-8 shrink-0" />
        ) : (
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/[0.08] text-white/60">
            <Icon name={icon} size={14} />
          </span>
        )}
        <span className="truncate">{value || label}</span>
        <Icon name="chevron" size={11} className="ml-auto shrink-0 rotate-90 text-white/35" />
      </button>
      {/*
        点击胶囊不再弹小下拉，改为 LibTV 风格页那种聚光灯轮播：
        三卡横排、中间放大套白描边，等价于原来「不使用 / 选择一个预设」的选择动作。
      */}
      <SpotlightPicker
        open={open}
        title={label}
        options={options}
        value={value}
        onClose={() => setOpen(false)}
        onPick={onPick}
      />
    </div>
  )
}

/* ---------- 工具行按钮 ---------- */
export function ToolButton({
  icon,
  label,
  onClick,
  active,
  disabled
}: {
  icon?: string
  label: string
  onClick?: () => void
  active?: boolean
  disabled?: boolean
}): JSX.Element {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-[12px] transition-colors disabled:opacity-40 ${
        active ? 'bg-white/[0.14] text-white' : 'bg-white/[0.05] text-white/60 hover:bg-white/[0.1] hover:text-white/85'
      }`}
    >
      {icon && <Icon name={icon} size={11} />}
      {label}
    </button>
  )
}

/* ---------- 底行下拉 ---------- */
export function MiniSelect({
  value,
  options,
  onChange,
  icon,
  width = 120,
  strong
}: {
  value: string
  options: string[]
  onChange: (v: string) => void
  icon?: string
  width?: number
  strong?: boolean
}): JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <div className="relative shrink-0">
      <button
        onClick={() => setOpen((v) => !v)}
        className={`flex h-7 items-center gap-1 whitespace-nowrap rounded-lg px-1.5 text-[12.5px] hover:bg-white/6 ${
          strong ? 'text-white/85' : 'text-white/70'
        }`}
      >
        {icon && <Icon name={icon} size={11} className="text-white/45" />}
        <span className="max-w-[190px] truncate">{value}</span>
        <Icon name="chevron" size={10} className="shrink-0 rotate-90 text-white/35" />
      </button>
      <Popover open={open} onClose={() => setOpen(false)} width={width}>
        {options.map((o) => (
          <MenuItem
            key={o}
            label={o}
            active={value === o}
            onClick={() => {
              onChange(o)
              setOpen(false)
            }}
          />
        ))}
      </Popover>
    </div>
  )
}

/* ---------- 生成按钮 ---------- */
export function GenerateButton({
  running,
  progress,
  onClick
}: {
  running: boolean
  progress: number
  onClick: () => void
}): JSX.Element {
  return (
    <button
      onClick={onClick}
      disabled={running}
      className="flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-white px-2.5 text-[12.5px] font-medium text-black transition-colors hover:bg-white/90 disabled:bg-white/20 disabled:text-white/60"
    >
      {running ? (
        <>
          <span className="inline-block h-2.5 w-2.5 animate-spin rounded-full border-[1.5px] border-black/25 border-t-black" />
          {Math.round(progress * 100)}%
        </>
      ) : (
        <>
          <Icon name="bolt" size={11} />
          生成
        </>
      )}
    </button>
  )
}
