import React, { useEffect, useRef, useState } from 'react'

const PARTIAL = /^[+-]?(\d*\.?\d*)?$/
const COMPLETE = /^[+-]?(\d+\.?\d*|\.\d+)$/

/**
 * LoRA 强度输入：不设上下限，支持负数与大于 2 的自定义数值。
 * 用 text + inputMode=decimal，避免 number 输入框在输入 “-” 时把草稿吞掉。
 */
export function LoraStrengthInput({
  value,
  onChange,
  className,
  disabled,
  title = 'LoRA 强度（可自定义，支持负数与超过 2，默认 1）'
}: {
  value: number
  onChange: (value: number) => void
  className?: string
  disabled?: boolean
  title?: string
}): JSX.Element {
  const [draft, setDraft] = useState(() => String(value))
  const focused = useRef(false)

  useEffect(() => {
    if (!focused.current) setDraft(String(value))
  }, [value])

  const commit = (): void => {
    focused.current = false
    const text = draft.trim()
    if (!COMPLETE.test(text)) {
      setDraft(String(value))
      return
    }
    const n = Number(text)
    if (!Number.isFinite(n)) {
      setDraft(String(value))
      return
    }
    if (n !== value) onChange(n)
    setDraft(String(n))
  }

  return (
    <input
      type="text"
      inputMode="decimal"
      value={draft}
      disabled={disabled}
      title={title}
      spellCheck={false}
      onFocus={() => {
        focused.current = true
      }}
      onChange={(e) => {
        const text = e.target.value
        if (!PARTIAL.test(text)) return
        setDraft(text)
        if (!COMPLETE.test(text.trim())) return
        const n = Number(text)
        if (Number.isFinite(n) && n !== value) onChange(n)
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
      }}
      className={className}
    />
  )
}