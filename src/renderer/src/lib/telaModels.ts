import { useEffect, useState } from 'react'
import type { TelaScan } from '@shared/tela'

/**
 * 模型清单（/api/status 的 models 字段）全应用只扫一次。
 *
 * 之前画布的两个折叠面板各自在「展开时」才拉清单：每次展开都要等一次磁盘扫描，
 * 期间下拉还是空的，主模型/LoRA 显示成未选，用起来像是没选上。
 * 这里收成一份模块级缓存：
 *   - 启动时 App 调 primeScan() 探测一次（与「模型管家只在启动探测」的口径一致）；
 *   - 面板一挂载就同步拿到缓存，展开瞬间就有选项；
 *   - 未命中时并发请求只发一次，多个节点/面板共享。
 */
let cache: TelaScan | null = null
let inflight: Promise<TelaScan | null> | null = null

export const getCachedScan = (): TelaScan | null => cache

/** 拉清单：默认用缓存；force = 用户主动点「刷新清单」 */
export function loadScan(force = false): Promise<TelaScan | null> {
  if (!force && cache) return Promise.resolve(cache)
  if (inflight) return inflight
  inflight = window.api.tela
    .models(force)
    .then((s) => {
      cache = s
      return s
    })
    .catch(() => null)
    .finally(() => {
      inflight = null
    })
  return inflight
}

/** 启动时探测一次；失败不缓存，后面面板展开时会再试 */
export function primeScan(): void {
  if (!cache && !inflight) void loadScan()
}

/** 面板用：挂载即取（有缓存就是同步的，不需要等展开） */
export function useTelaScan(): TelaScan | null {
  const [scan, setScan] = useState<TelaScan | null>(cache)
  useEffect(() => {
    if (cache) {
      setScan(cache)
      return
    }
    let alive = true
    void loadScan().then((s) => {
      if (alive && s) setScan(s)
    })
    return () => {
      alive = false
    }
  }, [])
  return scan
}
