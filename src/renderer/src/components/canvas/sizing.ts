export const ASPECT_RATIOS = ['1:1', '9:16', '16:9', '3:4', '4:3', '3:2', '2:3', '21:9'] as const

export type AspectRatio = (typeof ASPECT_RATIOS)[number]

/** 百万像素 + 比例 → 宽高（H3 要求宽高都是 32 的倍数） */
export function aspectToSize(aspect: string, megapixels: number): [number, number] {
  const [w, h] = (aspect || '16:9').split(':').map(Number)
  const ratio = w && h ? w / h : 16 / 9
  const px = Math.max(0.05, megapixels) * 1_000_000
  const width = Math.sqrt(px * ratio)
  const height = width / ratio
  const align32 = (n: number): number => Math.max(64, Math.round(n / 32) * 32)
  return [align32(width), align32(height)]
}

export function aspectFromSize(width: number, height: number): string {
  if (!width || !height) return '16:9'
  const r = width / height
  let best = ASPECT_RATIOS[0] as string
  let bestDiff = Infinity
  for (const a of ASPECT_RATIOS) {
    const [aw, ah] = a.split(':').map(Number)
    const diff = Math.abs(aw / ah - r)
    if (diff < bestDiff) {
      bestDiff = diff
      best = a
    }
  }
  return bestDiff < 0.02 ? best : '16:9'
}

export function megapixelsOf(width: number, height: number): number {
  return Math.round(((width * height) / 1_000_000) * 100) / 100
}
