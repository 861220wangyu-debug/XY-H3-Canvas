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
/**
 * 画布统一节点尺寸：**最长边固定 340**，另一边按素材自身宽高比算。
 *
 * 16:9 横图 → 340×191，9:16 竖图 → 191×340，1:1 方图 → 340×340。
 * 同一比例的素材不管原始分辨率是 720p 还是 4K，落在画布上都是同样大小的节点；
 * 竖图也不会被按「宽固定」拉成 340×604 的长条。
 */
export const UNIFORM_NODE_W = 340

/** 最长边（横图是宽，竖图是高）统一到这个像素 */
const LONG_SIDE = UNIFORM_NODE_W
const MIN_SIDE = 60

export function fitNodeSize(w?: number, h?: number): { w: number; h: number } {
  // 没有真实像素时按 16:9 横版占位（画布上的默认卡片形状）
  const aw = w && w > 0 ? w : 16
  const ah = h && h > 0 ? h : 9
  const ratio = ah / aw
  if (aw >= ah) return { w: LONG_SIDE, h: Math.max(MIN_SIDE, Math.round(LONG_SIDE * ratio)) }
  return { w: Math.max(MIN_SIDE, Math.round(LONG_SIDE / ratio)), h: LONG_SIDE }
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