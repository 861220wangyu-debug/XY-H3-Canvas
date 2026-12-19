import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

interface SelectOption {
  value: string
  label: string
  disabled: boolean
}

interface SelectPopup {
  sel: HTMLSelectElement
  opts: SelectOption[]
  idx: number
  active: number
  left: number
  top: number
  width: number
  maxH: number
  openUp: boolean
}

/**
 * 节点设置卡（[data-panel="node"]）里的所有原生 <select> 统一接管为自绘下拉：
 * 打开时选项逐条错峰展开；关闭时反向逐条收缩；支持搜索式长列表滚动、键盘上下/Enter/Esc、外部点击关闭。
 * 选中后通过原生 setter + change 事件回写，React 受控 select 正常触发 onChange。
 */
export function AnimatedSelects(): JSX.Element | null {
  const [popup, setPopup] = useState<SelectPopup | null>(null)
  const [closing, setClosing] = useState(false)
  const popupRef = useRef<SelectPopup | null>(null)
  const closingRef = useRef(false)
  const timerRef = useRef<number | undefined>(undefined)
  const panelRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const clearTimer = (): void => {
      if (timerRef.current !== undefined) {
        window.clearTimeout(timerRef.current)
        timerRef.current = undefined
      }
    }
    const show = (p: SelectPopup): void => {
      clearTimer()
      closingRef.current = false
      popupRef.current = p
      setClosing(false)
      setPopup(p)
    }
    const close = (): void => {
      if (!popupRef.current || closingRef.current) return
      clearTimer()
      closingRef.current = true
      setClosing(true)
      timerRef.current = window.setTimeout(() => {
        closingRef.current = false
        popupRef.current = null
        timerRef.current = undefined
        setClosing(false)
        setPopup(null)
      }, 175)
    }
    const openFor = (sel: HTMLSelectElement): void => {
      const rect = sel.getBoundingClientRect()
      const opts: SelectOption[] = Array.from(sel.options).map((o) => ({
        value: o.value,
        label: o.textContent ?? o.value,
        disabled: o.disabled
      }))
      if (!opts.length) return
      const width = Math.min(430, Math.max(rect.width, 180))
      const maxH = Math.min(340, opts.length * 31 + 10)
      const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8))
      const below = window.innerHeight - rect.bottom - 8
      const openUp = below < Math.min(maxH, 170) && rect.top > below
      const top = openUp ? Math.max(8, rect.top - Math.min(maxH, 340) - 4) : rect.bottom + 4
      let active = sel.selectedIndex
      if (active < 0 || opts[active]?.disabled) active = opts.findIndex((o) => !o.disabled)
      show({ sel, opts, idx: sel.selectedIndex, active: Math.max(0, active), left, top, width, maxH, openUp })
    }
    const choose = (i: number): void => {
      const p = popupRef.current
      if (!p || closingRef.current) return
      const opt = p.opts[i]
      if (!opt || opt.disabled) return
      try {
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
        setter?.call(p.sel, opt.value)
        p.sel.dispatchEvent(new Event('input', { bubbles: true }))
        p.sel.dispatchEvent(new Event('change', { bubbles: true }))
      } catch {
        /* ignore */
      }
      close()
    }
    const moveActive = (dir: 1 | -1): void => {
      const p = popupRef.current
      if (!p) return
      const n = p.opts.length
      let i = p.active
      for (let k = 0; k < n; k += 1) {
        i = (i + dir + n) % n
        if (!p.opts[i].disabled) break
      }
      const next = { ...p, active: i }
      popupRef.current = next
      setPopup(next)
    }

    const onDown = (e: MouseEvent): void => {
      const t = e.target as Element | null
      if (!t || typeof t.closest !== 'function') return
      if (panelRef.current && panelRef.current.contains(t)) return
      const sel = t.closest('select') as HTMLSelectElement | null
      if (sel && !sel.disabled && sel.closest('[data-panel="node"]')) {
        e.preventDefault()
        e.stopPropagation()
        if (popupRef.current && popupRef.current.sel === sel && !closingRef.current) {
          close()
        } else {
          openFor(sel)
        }
        return
      }
      if (popupRef.current && !closingRef.current) close()
    }
    const onKey = (e: KeyboardEvent): void => {
      const p = popupRef.current
      if (!p || closingRef.current) return
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        close()
      } else if (e.key === 'ArrowDown') {
        e.preventDefault()
        e.stopPropagation()
        moveActive(1)
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        e.stopPropagation()
        moveActive(-1)
      } else if (e.key === 'Enter') {
        e.preventDefault()
        e.stopPropagation()
        choose(p.active)
      }
    }
    const onClickCapture = (e: MouseEvent): void => {
      const t = e.target as Element | null
      if (!t || typeof t.closest !== 'function') return
      const sel = t.closest('select') as HTMLSelectElement | null
      if (sel && !sel.disabled && sel.closest('[data-panel="node"]')) {
        // 阻止原生 select 再弹出第二层系统菜单（我们已在 mousedown 阶段接管）
        e.preventDefault()
        e.stopPropagation()
      }
    }
    const onScroll = (e: Event): void => {
      if (!popupRef.current || closingRef.current) return
      const t = e.target as Node | null
      if (t && panelRef.current?.contains(t)) return
      close()
    }
    const onResize = (): void => close()

    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('click', onClickCapture, true)
    document.addEventListener('keydown', onKey, true)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onResize)
    return () => {
      clearTimer()
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('click', onClickCapture, true)
      document.removeEventListener('keydown', onKey, true)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onResize)
    }
  }, [])

  if (!popup) return null
  return createPortal(
    <div
      ref={panelRef}
      className={`ui-native-select-panel ${closing ? 'ui-select-out' : 'ui-select-in'}`}
      data-up={popup.openUp ? '1' : undefined}
      style={{ left: popup.left, top: popup.top, width: popup.width, maxHeight: popup.maxH }}
      onMouseDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      {popup.opts.map((o, i) => (
        <button
          key={`${i}:${o.value}`}
          type="button"
          disabled={o.disabled}
          data-active={i === popup.active ? '1' : undefined}
          data-selected={i === popup.idx ? '1' : undefined}
          className="ui-select-opt"
          style={{ '--i': `${Math.min(i, 18) * 15}ms`, '--ri': `${Math.min(popup.opts.length - 1 - i, 18) * 9}ms` } as React.CSSProperties}
          onMouseEnter={() => {
            const p = popupRef.current
            if (!p || closingRef.current) return
            const next = { ...p, active: i }
            popupRef.current = next
            setPopup(next)
          }}
          onClick={() => {
            const p = popupRef.current
            if (!p || closingRef.current) return
            const opt = p.opts[i]
            if (!opt || opt.disabled) return
            try {
              const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
              setter?.call(p.sel, opt.value)
              p.sel.dispatchEvent(new Event('input', { bubbles: true }))
              p.sel.dispatchEvent(new Event('change', { bubbles: true }))
            } catch {
              /* ignore */
            }
            closingRef.current = true
            setClosing(true)
            if (timerRef.current !== undefined) window.clearTimeout(timerRef.current)
            timerRef.current = window.setTimeout(() => {
              closingRef.current = false
              popupRef.current = null
              timerRef.current = undefined
              setClosing(false)
              setPopup(null)
            }, 175)
          }}
          title={o.label}
        >
          {o.label || '\u00a0'}
        </button>
      ))}
    </div>,
    document.body
  )
}
