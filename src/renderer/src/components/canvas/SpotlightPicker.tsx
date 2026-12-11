import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '../Icon'
import { EffectThumb } from './EffectThumb'
import type { EffectItem } from './effects'

/** 中间主卡尺寸（16:10，和预设图 1200×750 一致） */
const CARD_W = 420
const CARD_H = 262
/** 主卡与侧卡的中心距：两侧卡边缘刚好与主卡相切 */
const GAP = 340

/**
 * 聚光灯式预设选择器（复刻 LibTV 风格页）：三卡横排，中间放大并套白描边，
 * 两侧缩小压暗；下方显示选中名称，底部取消 / 确定。
 */
export function SpotlightPicker({
  open,
  title,
  options,
  value,
  onClose,
  onPick
}: {
  open: boolean
  title: string
  options: EffectItem[]
  value?: string
  onClose: () => void
  onPick: (name: string | undefined) => void
}): JSX.Element | null {
  const [idx, setIdx] = useState(0)
  const wheelAt = useRef(0)

  // 打开时定位到当前已选项
  useEffect(() => {
    if (!open) return
    const i = options.findIndex((o) => o.name === value)
    setIdx(i >= 0 ? i : 0)
  }, [open, value, options])

  // 首尾循环：LibTV 的轮播两侧始终有卡，不因停在第一张而空出一边
  const step = (d: number): void => {
    const n = options.length
    if (!n) return
    setIdx((i) => (i + d + n) % n)
  }

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        step(-1)
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        step(1)
      } else if (e.key === 'Escape') {
        onClose()
      } else if (e.key === 'Enter') {
        const cur = options[idx]
        if (cur) onPick(cur.name)
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, idx, options, onPick, onClose])

  if (!open) return null

  const current = options[idx]

  return createPortal(
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/65 backdrop-blur-[3px]"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="fade-up relative flex w-[1040px] flex-col overflow-hidden rounded-2xl bg-[#1b1b1b] ring-1 ring-white/10"
      >
        {/* 顶栏 */}
        <div className="flex h-12 shrink-0 items-center gap-3 px-5">
          <span className="text-[13px] text-white/90">{title}</span>
          <span className="text-[11px] text-white/25">
            {idx + 1} / {options.length}
          </span>
          <span className="ml-2 text-[11px] text-white/25">← → 切换 · Enter 应用 · Esc 取消</span>
          <div className="flex-1" />
          <button
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-lg text-white/40 transition-colors hover:bg-white/10 hover:text-white"
          >
            <Icon name="x" size={13} />
          </button>
        </div>

        {/* 轮播区 */}
        <div
          className="relative shrink-0 overflow-hidden"
          style={{ height: CARD_H + 96 }}
          onWheel={(e) => {
            const now = Date.now()
            if (now - wheelAt.current < 180) return
            wheelAt.current = now
            step(e.deltaY > 0 ? 1 : -1)
          }}
        >
          {options.map((o, i) => {
            const n = options.length
            let off = i - idx
            if (n > 2) {
              if (off > n / 2) off -= n
              else if (off < -n / 2) off += n
            }
            if (Math.abs(off) > 1) return null
            const mid = off === 0
            return (
              <button
                key={o.id}
                title={o.prompt}
                onClick={() => {
                  if (mid) {
                    onPick(o.name)
                    onClose()
                  } else {
                    setIdx(i)
                  }
                }}
                className="absolute left-1/2 top-1/2 overflow-hidden transition-all duration-300 ease-out"
                style={{
                  width: CARD_W,
                  height: CARD_H,
                  transform: `translate(-50%, -50%) translateX(${off * GAP}px) scale(${mid ? 1 : 0.62})`,
                  borderRadius: mid ? 30 : 20,
                  opacity: mid ? 1 : 0.42,
                  filter: mid ? 'none' : 'brightness(0.78)',
                  zIndex: mid ? 20 : 10,
                  outline: mid ? '2px solid rgba(255,255,255,0.92)' : '1px solid rgba(255,255,255,0.07)',
                  outlineOffset: mid ? 4 : 0
                }}
              >
                <EffectThumb item={o} className="h-full w-full" />
              </button>
            )
          })}
          {/* 两侧渐隐，让视野聚焦中间 */}
          <div className="pointer-events-none absolute inset-y-0 left-0 w-[150px] bg-gradient-to-r from-[#1b1b1b] to-transparent" />
          <div className="pointer-events-none absolute inset-y-0 right-0 w-[150px] bg-gradient-to-l from-[#1b1b1b] to-transparent" />
        </div>

        {/* 选中名称 */}
        <div className="flex h-12 shrink-0 items-center justify-center gap-1.5">
          <span className="text-[14px] text-white">{current?.name ?? ''}</span>
          <Icon name="sparkle" size={12} className="text-white/40" />
        </div>

        {/* 底部操作 */}
        <div className="flex h-16 shrink-0 items-center justify-between border-t border-white/[0.06] px-5">
          <button
            onClick={() => {
              onPick(undefined)
              onClose()
            }}
            className="text-[12.5px] text-white/45 transition-colors hover:text-white/80"
          >
            不使用
          </button>
          <div className="flex items-center gap-2">
            <button
              onClick={() => step(-1)}
              disabled={idx === 0}
              className="flex h-9 w-9 items-center justify-center rounded-lg bg-white/[0.06] text-white/60 transition-colors hover:bg-white/12 hover:text-white disabled:opacity-25"
            >
              <Icon name="chevron" size={12} className="-rotate-90" />
            </button>
            <button
              onClick={() => step(1)}
              disabled={idx >= options.length - 1}
              className="flex h-9 w-9 items-center justify-center rounded-lg bg-white/[0.06] text-white/60 transition-colors hover:bg-white/12 hover:text-white disabled:opacity-25"
            >
              <Icon name="chevron" size={12} className="rotate-90" />
            </button>
            <button
              onClick={onClose}
              className="ml-2 h-9 rounded-xl px-5 text-[12.5px] text-white/70 transition-colors hover:bg-white/[0.08] hover:text-white"
            >
              取消
            </button>
            <button
              onClick={() => {
                if (current) onPick(current.name)
                onClose()
              }}
              className="h-9 rounded-xl bg-white px-5 text-[12.5px] font-medium text-black transition-opacity hover:opacity-90"
            >
              确定
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}