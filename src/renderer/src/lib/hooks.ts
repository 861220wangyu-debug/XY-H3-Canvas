import { useCallback, useEffect, useState } from 'react'
import type { ComboOptions } from '@shared/types'
import { useApp } from './store'

export function useComfyOptions(auto = true): {
  options: ComboOptions | null
  loading: boolean
  reload: () => Promise<void>
} {
  const [options, setOptions] = useState<ComboOptions | null>(null)
  const [loading, setLoading] = useState(false)
  const comfy = useApp((s) => s.comfy)

  const reload = useCallback(async () => {
    setLoading(true)
    try {
      const o = await window.api.comfy.options(true)
      setOptions(o)
    } catch {
      setOptions(null)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (auto && comfy?.online) void window.api.comfy.options().then(setOptions).catch(() => undefined)
  }, [auto, comfy?.online])

  return { options, loading, reload }
}

export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(t)
  }, [intervalMs])
  return now
}

export function prettyBytes(n?: number): string {
  if (!n) return '—'
  if (n < 1024) return `${n} B`
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`
  return `${(n / 1024 ** 3).toFixed(2)} GB`
}

export function timeAgo(ts: number): string {
  const d = Date.now() - ts
  if (d < 60_000) return '刚刚'
  if (d < 3600_000) return `${Math.floor(d / 60_000)} 分钟前`
  if (d < 86_400_000) return `${Math.floor(d / 3600_000)} 小时前`
  return new Date(ts).toLocaleDateString('zh-CN')
}

export function randomSeed(): number {
  return Math.floor(Math.random() * 1_000_000_000)
}
