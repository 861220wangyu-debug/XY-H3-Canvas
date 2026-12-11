import { assetUrl } from './store'

/** 画布媒体尺寸识别：图片读 naturalWidth，视频读 videoWidth；用于节点按真实画幅变化 */

export const IMAGE_EXT = /\.(png|jpe?g|webp|gif|bmp|avif)$/i
export const VIDEO_EXT = /\.(mp4|mov|webm|mkv|m4v)$/i

export interface MediaSize {
  w: number
  h: number
}

const cache = new Map<string, MediaSize | null>()

export function probeImageSize(path: string): Promise<MediaSize | null> {
  return new Promise((resolve) => {
    const img = new Image()
    const done = (v: MediaSize | null): void => resolve(v)
    img.onload = () => (img.naturalWidth && img.naturalHeight ? done({ w: img.naturalWidth, h: img.naturalHeight }) : done(null))
    img.onerror = () => done(null)
    img.src = assetUrl(path)
    setTimeout(() => done(null), 10_000)
  })
}

export function probeVideoSize(path: string): Promise<MediaSize | null> {
  return new Promise((resolve) => {
    const v = document.createElement('video')
    let settled = false
    const done = (val: MediaSize | null): void => {
      if (settled) return
      settled = true
      v.removeAttribute('src')
      v.load()
      resolve(val)
    }
    v.preload = 'metadata'
    v.muted = true
    v.onloadedmetadata = () => (v.videoWidth && v.videoHeight ? done({ w: v.videoWidth, h: v.videoHeight }) : done(null))
    v.onerror = () => done(null)
    v.src = assetUrl(path)
    setTimeout(() => done(null), 10_000)
  })
}

/** 按扩展名探测；结果缓存，避免同一路径反复读元数据 */
export async function probeMediaSize(path: string): Promise<MediaSize | null> {
  if (cache.has(path)) return cache.get(path) ?? null
  let size: MediaSize | null = null
  if (IMAGE_EXT.test(path)) size = await probeImageSize(path)
  else if (VIDEO_EXT.test(path)) size = await probeVideoSize(path)
  cache.set(path, size)
  return size
}

/** 节点显示尺寸：短边接近 460，竖图不会被压扁，横图不会超宽 */
export function fitNodeSize(w: number, h: number, cap = 460): { w: number; h: number } {
  const ratio = h / Math.max(1, w)
  let nw = cap
  let nh = nw * ratio
  if (nh > cap) {
    nh = cap
    nw = nh / ratio
  }
  nw = Math.max(150, Math.round(nw))
  nh = Math.max(80, Math.round(nw * ratio))
  return { w: nw, h: nh }
}

const ASPECTS: Array<{ label: string; value: number }> = [
  { label: '21:9', value: 21 / 9 },
  { label: '16:9', value: 16 / 9 },
  { label: '4:3', value: 4 / 3 },
  { label: '1:1', value: 1 },
  { label: '3:4', value: 3 / 4 },
  { label: '9:16', value: 9 / 16 }
]

/**
 * 像素尺寸 → Tela 画幅标签。取对数距离最近的一档；
 * 偏离所有标准档超过 6% 时返回 'auto'（交给后端按参考图走）。
 */
export function aspectOf(w: number, h: number): string {
  if (!w || !h) return 'auto'
  const r = w / h
  let best = ASPECTS[0]
  let bestD = Infinity
  for (const a of ASPECTS) {
    const d = Math.abs(Math.log(r / a.value))
    if (d < bestD) {
      bestD = d
      best = a
    }
  }
  return bestD <= 0.06 ? best.label : 'auto'
}