import React, { useEffect, useState } from 'react'
import { assetUrl } from '../lib/store'

/** 渲染层缓存：同一张图同一尺寸只问主进程一次 */
const cache = new Map<string, string>()

/**
 * 取缩略图 URL。
 * 生成出来的图动辄几千万像素，直接塞给 <img> 会把渲染线程压死，
 * 所以网格/卡片这里的预览一律走主进程生成的缩略图，原图只在全屏查看时才加载。
 */
export function useThumbUrl(filePath: string | undefined, size: number): string {
  const key = filePath ? `${filePath}|${size}` : ''
  const [url, setUrl] = useState<string>(() => (key ? cache.get(key) ?? '' : ''))

  useEffect(() => {
    if (!filePath || !key) {
      setUrl('')
      return
    }
    const hit = cache.get(key)
    if (hit) {
      setUrl(hit)
      return
    }
    setUrl('')
    let alive = true
    window.api.system
      .thumb(filePath, size)
      .then((r) => {
        if (!alive) return
        // 源文件已丢失/解码失败（ok=false 或空路径）：留空占位，不再回退原图去打 404
        const u = r?.ok === false || !r?.path ? '' : assetUrl(r.path)
        cache.set(key, u)
        setUrl(u)
      })
      .catch(() => {
        if (alive) setUrl(assetUrl(filePath))
      })
    return () => {
      alive = false
    }
  }, [key, filePath, size])

  return url
}

const isVideoPath = (p?: string): boolean => !!p && /\.(mp4|mov|webm|mkv|avi)$/i.test(p)

/** 缩略图 img：加载完成前留空占位，避免布局跳动 */
export function Thumb({
  path,
  size = 256,
  className,
  style,
  alt
}: {
  path?: string
  size?: number
  className?: string
  style?: React.CSSProperties
  alt?: string
}): JSX.Element {
  const url = useThumbUrl(path, size)
  // 视频抽帧失败时不要拿 mp4 去喂 <img>，留占位
  if (!url || (isVideoPath(path) && url === assetUrl(path ?? ''))) {
    return <div className={className} style={style} />
  }
  return (
    <img
      src={url}
      className={className}
      style={style}
      alt={alt ?? ''}
      draggable={false}
      decoding="async"
      loading="lazy"
    />
  )
}