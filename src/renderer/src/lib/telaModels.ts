import { useEffect, useState } from 'react'
import type { TelaScan } from '@shared/tela'

/**
 * 模型清单（/api/status 的 models 字段）全应用共用一份缓存。
 *
 *   - 启动时 App 调 primeScan() 探测一次；
 *   - 面板一挂载就同步拿到缓存，展开瞬间就有选项；
 *   - 未命中时并发请求只发一次，多个节点/面板共享；
 *   - 设置页改了模型目录 / 附加目录后，invalidateScan() + loadScan(true) 会重扫并广播给所有已挂载面板，
 *     不再让下拉框一直停留在旧目录的清单上。
 */
let cache: TelaScan | null = null
let inflight: Promise<TelaScan | null> | null = null
const listeners = new Set<(s: TelaScan | null) => void>()

function emit(): void {
  for (const fn of listeners) {
    try {
      fn(cache)
    } catch {
      /* 单个面板异常不影响其它订阅者 */
    }
  }
}

export const getCachedScan = (): TelaScan | null => cache

/** 订阅清单变化：设置页重扫 / 清空缓存后，已挂载的参数面板会自动更新 */
export function subscribeScan(fn: (s: TelaScan | null) => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

/** 清空本地缓存并通知所有面板（设置页切换模型目录时先调它，避免继续展示旧清单） */
export function invalidateScan(): void {
  cache = null
  emit()
}

function requestScan(force: boolean): Promise<TelaScan | null> {
  const p = window.api.tela
    .models(force)
    .then((s) => {
      cache = s
      emit()
      return s
    })
    .catch(() => null)
    .finally(() => {
      if (inflight === p) inflight = null
    })
  inflight = p
  return p
}

/** 拉清单：默认用缓存；force = 用户主动点「刷新清单」或保存了新模型目录 */
export function loadScan(force = false): Promise<TelaScan | null> {
  if (!force && cache) return Promise.resolve(cache)
  if (inflight && !force) return inflight
  return requestScan(force)
}

/** 启动时探测一次；失败不缓存，后面面板展开时会再试 */
export function primeScan(): void {
  if (!cache && !inflight) void loadScan()
}

/** 面板用：挂载即取（有缓存就是同步的），并跟随清单刷新自动更新 */
export function useTelaScan(): TelaScan | null {
  const [scan, setScan] = useState<TelaScan | null>(cache)
  useEffect(() => {
    const off = subscribeScan((s) => setScan(s))
    if (cache) {
      setScan(cache)
    } else {
      void loadScan().then((s) => {
        if (s) setScan(s)
      })
    }
    return off
  }, [])
  return scan
}