import React, { useEffect, useRef, useState } from 'react'
import { Icon } from './Icon'
import { useApp } from '../lib/store'

export function Button({
  children,
  variant = 'default',
  icon,
  className = '',
  loading,
  size = 'md',
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'default' | 'primary' | 'ghost' | 'danger'
  icon?: string
  loading?: boolean
  size?: 'md' | 'sm'
}): JSX.Element {
  const cls =
    variant === 'primary'
      ? 'btn btn-primary'
      : variant === 'ghost'
        ? 'btn btn-ghost'
        : variant === 'danger'
          ? 'btn !bg-rose-500/15 !text-rose-300 hover:!bg-rose-500/25'
          : 'btn'
  return (
    <button
      {...rest}
      disabled={rest.disabled || loading}
      className={`${cls} ${size === 'sm' ? 'btn-sm' : ''} ${className}`}
    >
      {loading ? <Spinner size={12} /> : icon ? <Icon name={icon} size={13} /> : null}
      {children}
    </button>
  )
}

export function Field({
  label,
  hint,
  right,
  children,
  className = ''
}: {
  label?: string
  hint?: string
  right?: React.ReactNode
  children: React.ReactNode
  className?: string
}): JSX.Element {
  return (
    <div className={className}>
      {label ? (
        <div className="label">
          <span>{label}</span>
          {right}
        </div>
      ) : null}
      {children}
      {hint ? <div className="mt-1 text-[11px] leading-relaxed text-dim">{hint}</div> : null}
    </div>
  )
}

export function Input(props: React.InputHTMLAttributes<HTMLInputElement>): JSX.Element {
  return <input {...props} className={`input ${props.className ?? ''}`} />
}

export function Textarea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>): JSX.Element {
  return <textarea {...props} className={`input ${props.className ?? ''}`} />
}

export function Select({
  options,
  value,
  onChange,
  placeholder,
  allowEmpty
}: {
  options: Array<string | { value: string; label: string }>
  value: string
  onChange: (v: string) => void
  placeholder?: string
  allowEmpty?: boolean
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const normalized = options
    .map((o) => (typeof o === 'string' ? { value: o, label: o } : o))
    .filter((o) => o.value !== '' && o.label !== '')
  const missing = value && !normalized.some((o) => o.value === value)
  const current = normalized.find((o) => o.value === value)?.label ?? (value || '')

  useEffect(() => {
    if (!open) return
    const h = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const k = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    setTimeout(() => {
      document.addEventListener('mousedown', h)
      document.addEventListener('keydown', k)
    }, 0)
    return () => {
      document.removeEventListener('mousedown', h)
      document.removeEventListener('keydown', k)
    }
  }, [open])

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`input flex items-center justify-between gap-2 text-left ${open ? '!bg-white/[0.09]' : ''}`}
      >
        <span className={`truncate ${current ? '' : 'text-white/30'}`}>{current || placeholder || '请选择'}</span>
        <Icon name="chevron" size={12} className={`shrink-0 rotate-90 text-white/35 transition-transform ${open ? '-rotate-90' : ''}`} />
      </button>

      {open && (
        <div className="fade-up absolute inset-x-0 top-[calc(100%+4px)] z-[80] max-h-[280px] overflow-auto rounded-lg border border-white/10 bg-[#232323] p-1 shadow-2xl">
          {allowEmpty && (
            <button
              className={`flex h-8 w-full items-center justify-between rounded-md px-2 text-left text-[12.5px] ${
                !value ? 'bg-white/12 text-white' : 'text-white/60 hover:bg-white/[0.08] hover:text-white'
              }`}
              onClick={() => {
                onChange('')
                setOpen(false)
              }}
            >
              <span className="truncate">{placeholder ?? '不使用'}</span>
              {!value && <Icon name="check" size={12} className="text-[#13d5ff]" />}
            </button>
          )}
          {missing && (
            <button
              className="flex h-8 w-full items-center justify-between rounded-md bg-white/12 px-2 text-left text-[12.5px] text-white"
              onClick={() => setOpen(false)}
            >
              <span className="truncate">{value}</span>
              <Icon name="check" size={12} className="text-[#13d5ff]" />
            </button>
          )}
          {normalized.map((o) => (
            <button
              key={o.value}
              className={`flex h-8 w-full items-center justify-between gap-2 rounded-md px-2 text-left text-[12.5px] ${
                value === o.value ? 'bg-white/12 text-white' : 'text-white/60 hover:bg-white/[0.08] hover:text-white'
              }`}
              onClick={() => {
                onChange(o.value)
                setOpen(false)
              }}
              title={o.label}
            >
              <span className="truncate">{o.label}</span>
              {value === o.value && <Icon name="check" size={12} className="shrink-0 text-[#13d5ff]" />}
            </button>
          ))}
          {normalized.length === 0 && !allowEmpty && (
            <div className="px-2 py-2 text-[11.5px] text-white/35">没有可选项</div>
          )}
        </div>
      )}
    </div>
  )
}

export function Slider({
  value,
  onChange,
  min = 0,
  max = 1,
  step = 0.01,
  suffix
}: {
  value: number
  onChange: (v: number) => void
  min?: number
  max?: number
  step?: number
  suffix?: string
}): JSX.Element {
  return (
    <div className="flex items-center gap-3">
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-[3px] w-full cursor-pointer appearance-none rounded-full bg-white/15 outline-none [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white"
      />
      <span className="mono w-12 shrink-0 text-right text-[12px] text-white/70">
        {Number.isInteger(step) ? value : value.toFixed(2)}
        {suffix}
      </span>
    </div>
  )
}

export function Switch({
  checked,
  onChange,
  label
}: {
  checked: boolean
  onChange: (v: boolean) => void
  label?: string
}): JSX.Element {
  return (
    <button
      type="button"
      onClick={() => onChange(!checked)}
      className="flex items-center gap-2 text-[13px] text-white/80"
    >
      <span className={`relative h-[18px] w-[30px] rounded-full transition-colors ${checked ? 'bg-white' : 'bg-white/15'}`}>
        <span
          className={`absolute top-[2px] h-[14px] w-[14px] rounded-full transition-all ${
            checked ? 'left-[14px] bg-black' : 'left-[2px] bg-white/70'
          }`}
        />
      </span>
      {label}
    </button>
  )
}

export function Segmented<T extends string>({
  value,
  options,
  onChange
}: {
  value: T
  options: Array<{ value: T; label: string }>
  onChange: (v: T) => void
}): JSX.Element {
  return (
    <div className="inline-flex rounded-lg bg-white/5 p-[2px]">
      {options.map((o) => (
        <button
          key={o.value}
          onClick={() => onChange(o.value)}
          className={`h-6 rounded-md px-2.5 text-[12px] transition-colors ${
            value === o.value ? 'bg-white/12 text-white' : 'text-white/50 hover:text-white/80'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Modal({
  open,
  onClose,
  title,
  children,
  footer,
  width = 480
}: {
  open: boolean
  onClose: () => void
  title: string
  children: React.ReactNode
  footer?: React.ReactNode
  width?: number
}): JSX.Element | null {
  useEffect(() => {
    const h = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    if (open) window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [open, onClose])

  if (!open) return null
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center">
      <div className="absolute inset-0 bg-black/60" onClick={onClose} />
      <div className="fade-up relative max-h-[84vh] overflow-hidden rounded-2xl border border-white/10 bg-[#1c1c1c] shadow-2xl" style={{ width }}>
        <div className="flex items-center justify-between border-b border-white/8 px-4 py-3">
          <div className="text-[14px] font-medium">{title}</div>
          <button className="btn btn-ghost btn-sm !px-1.5" onClick={onClose}>
            <Icon name="x" size={14} />
          </button>
        </div>
        <div className="scroll-area max-h-[62vh] px-4 py-4">{children}</div>
        {footer ? <div className="flex justify-end gap-2 border-t border-white/8 px-4 py-3">{footer}</div> : null}
      </div>
    </div>
  )
}

/** 全屏观看/编辑层的关闭按钮：全屏底色是黑的，透明按钮看不见，这里走实心白底高对比 */
export function OverlayCloseButton({
  onClick,
  label = '关闭',
  hint,
  className = ''
}: {
  onClick: () => void
  label?: string
  hint?: string
  className?: string
}): JSX.Element {
  return (
    <button
      onClick={onClick}
      className={`flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-white px-3.5 text-[12.5px] font-medium text-black shadow-[0_2px_12px_rgba(0,0,0,0.45)] ring-1 ring-white/40 transition-colors hover:bg-white/85 ${className}`}
    >
      <Icon name="x" size={13} />
      {label}
      {hint && <span className="ml-1 text-[10.5px] font-normal text-black/45">{hint}</span>}
    </button>
  )
}

export function Spinner({ size = 14 }: { size?: number }): JSX.Element {
  return (
    <span
      className="inline-block animate-spin rounded-full border-[1.5px] border-white/20 border-t-white"
      style={{ width: size, height: size }}
    />
  )
}

export function Progress({ value, label }: { value: number; label?: string }): JSX.Element {
  return (
    <div>
      <div className="h-[3px] w-full overflow-hidden rounded-full bg-white/12">
        <div
          className="h-full rounded-full bg-white transition-all duration-300"
          style={{ width: `${Math.round(Math.min(1, Math.max(0, value)) * 100)}%` }}
        />
      </div>
      {label ? <div className="mt-1.5 text-[11px] text-dim">{label}</div> : null}
    </div>
  )
}

export function Empty({
  icon = 'layers',
  title,
  desc,
  action
}: {
  icon?: string
  title: string
  desc?: string
  action?: React.ReactNode
}): JSX.Element {
  return (
    <div className="flex flex-col items-center justify-center gap-2 py-16 text-center">
      <div className="mb-1 flex h-11 w-11 items-center justify-center rounded-xl bg-white/5 text-white/30">
        <Icon name={icon} size={20} />
      </div>
      <div className="text-[14px] text-white/80">{title}</div>
      {desc ? <div className="max-w-[340px] text-[12px] leading-relaxed text-dim">{desc}</div> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  )
}

export function Tag({
  children,
  tone = 'default'
}: {
  children: React.ReactNode
  tone?: 'default' | 'ok' | 'warn' | 'err' | 'info'
}): JSX.Element {
  const map = {
    default: 'bg-white/6 text-white/55',
    ok: 'bg-[#13d5ff]/12 text-[#13d5ff]',
    warn: 'bg-amber-400/15 text-amber-300',
    err: 'bg-rose-500/15 text-rose-300',
    info: 'bg-white/8 text-white/70'
  }
  return <span className={`tag ${map[tone]}`}>{children}</span>
}

export function Toaster(): JSX.Element {
  const toasts = useApp((s) => s.toasts)
  const dismiss = useApp((s) => s.dismissToast)
  return (
    <div className="pointer-events-none fixed bottom-5 right-5 z-[80] flex flex-col gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          onClick={() => dismiss(t.id)}
          className={`fade-up pointer-events-auto flex max-w-[380px] items-start gap-2 rounded-xl border px-3 py-2 text-[12.5px] shadow-xl ${
            t.kind === 'ok'
              ? 'border-[#13d5ff]/25 bg-[#12232a]/95 text-[#13d5ff]'
              : t.kind === 'error'
                ? 'border-rose-500/30 bg-[#241417]/95 text-rose-300'
                : t.kind === 'warn'
                  ? 'border-amber-400/25 bg-[#241f12]/95 text-amber-300'
                  : 'border-white/10 bg-[#1e1e1e]/95 text-white/80'
          }`}
        >
          <Icon
            name={t.kind === 'ok' ? 'check' : t.kind === 'error' ? 'alert' : t.kind === 'warn' ? 'alert' : 'info'}
            size={13}
            className="mt-0.5 shrink-0"
          />
          <span className="leading-relaxed">{t.text}</span>
        </div>
      ))}
    </div>
  )
}

export function Confirm({
  open,
  title,
  desc,
  onCancel,
  onOk
}: {
  open: boolean
  title: string
  desc?: string
  onCancel: () => void
  onOk: () => void
}): JSX.Element {
  return (
    <Modal
      open={open}
      onClose={onCancel}
      title={title}
      width={400}
      footer={
        <>
          <Button onClick={onCancel}>取消</Button>
          <Button variant="danger" onClick={onOk}>
            确认
          </Button>
        </>
      }
    >
      <div className="text-[13px] leading-relaxed text-white/70">{desc}</div>
    </Modal>
  )
}

export function CopyButton({ text }: { text: string }): JSX.Element {
  const [done, setDone] = useState(false)
  return (
    <button
      className="btn btn-sm"
      onClick={async () => {
        await navigator.clipboard.writeText(text)
        setDone(true)
        setTimeout(() => setDone(false), 1200)
      }}
    >
      <Icon name={done ? 'check' : 'copy'} size={11} />
      {done ? '已复制' : '复制'}
    </button>
  )
}

export function useDebounced<T extends (...args: never[]) => void>(fn: T, delay = 400): T {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  return ((...args: never[]) => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => fn(...args), delay)
  }) as T
}
