import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { app, nativeImage } from 'electron'

/**
 * H3 视频多参考（Ref2VA）遇到「三视图 + 面部特写」这类多人物拼版设定图时，
 * 会把同一角色的多个视图当成多个主体/多份肢体一起学进去，生成画面出现重影/多手多脚。
 *
 * 这里做一次确定性的参考图预处理：识别灰底多视图人物设定图，裁出左侧第一个单人全身视图，
 * 写进缓存目录（按源文件 mtime/size 做键，同一文件只裁一次），只用于视频生成，不改原资产。
 */

const ANALYZE_W = 240
const BG_LUMA_MIN = 85
const BG_LUMA_MAX = 210
const BG_SAT_MAX = 24
/** 单人面板宽度占比范围（三/四视图设定图里单个人物通常占画面宽 15%~20%） */
const PANEL_W_MIN = 0.06
const PANEL_W_MAX = 0.24
const PANEL_MIN_COUNT = 3
/** 面板两侧各留一点灰底边距，但不碰到相邻人物 */
const PANEL_PAD_RATIO = 0.012

function statKey(src: string): string {
  try {
    const st = fs.statSync(src)
    return `${path.resolve(src).toLowerCase()}|${st.size}|${Math.round(st.mtimeMs)}`
  } catch {
    return path.resolve(src).toLowerCase()
  }
}

function cacheFile(src: string): string {
  const dir = path.join(app.getPath('userData'), 'cache', 'single-view-ref')
  fs.mkdirSync(dir, { recursive: true })
  const hash = crypto.createHash('sha1').update(statKey(src)).digest('hex').slice(0, 16)
  return path.join(dir, `single_${hash}.png`)
}

interface Run {
  x0: number
  x1: number
}

function isGrayBackground(buf: Buffer, W: number, ox: number): boolean {
  let r = 0
  let g = 0
  let b = 0
  let n = 0
  for (let y = 3; y < 12; y += 1) {
    for (let x = ox; x < ox + 9; x += 1) {
      const i = (y * W + x) * 3
      r += buf[i]
      g += buf[i + 1]
      b += buf[i + 2]
      n += 1
    }
  }
  if (!n) return false
  r /= n
  g /= n
  b /= n
  const sat = Math.max(r, g, b) - Math.min(r, g, b)
  const lum = 0.3 * r + 0.59 * g + 0.11 * b
  return sat <= BG_SAT_MAX && lum >= BG_LUMA_MIN && lum <= BG_LUMA_MAX
}

/** 在缩略图列投影上找出互相隔开的人物面板；只返回可信的多视图设定图裁剪框 */
function findSingleFigureBox(src: string, ffmpegExe: string): { x: number; width: number; w: number; h: number } | null {
  let img: Electron.NativeImage
  try {
    img = nativeImage.createFromPath(src)
  } catch {
    return null
  }
  if (img.isEmpty()) return null
  const size = img.getSize()
  const origW = size.width
  const origH = size.height
  if (origW < 600 || origH < 400) return null
  if (origW / origH < 1.35) return null

  let raw: Buffer
  try {
    const r = spawnSync(
      ffmpegExe,
      ['-v', 'error', '-i', src, '-vf', `scale=${ANALYZE_W}:-1`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
      { windowsHide: true, timeout: 8000, maxBuffer: 16 * 1024 * 1024 }
    )
    raw = r.stdout
  } catch {
    return null
  }
  if (!raw || raw.length < ANALYZE_W * 40 * 3) return null
  const W = ANALYZE_W
  const H = Math.floor(raw.length / (3 * W))
  if (H < 40) return null

  // 设定图是影棚灰底：左上/右上背景都必须接近中性灰
  if (!isGrayBackground(raw, W, 2) || !isGrayBackground(raw, W, W - 12)) return null

  const cols = new Array<number>(W).fill(0)
  for (let x = 0; x < W; x += 1) {
    let busy = 0
    for (let y = 0; y < H; y += 1) {
      const i = (y * W + x) * 3
      const r = raw[i]
      const g = raw[i + 1]
      const b = raw[i + 2]
      const mx = Math.max(r, g, b)
      const mn = Math.min(r, g, b)
      const lum = 0.3 * r + 0.59 * g + 0.11 * b
      if (mx - mn > 28 || lum < 92 || lum > 212) busy += 1
    }
    cols[x] = busy / H
  }

  const runs: Run[] = []
  let start = -1
  for (let x = 0; x < W; x += 1) {
    const on = cols[x] > 0.2
    if (on && start < 0) start = x
    if (!on && start >= 0) {
      runs.push({ x0: start, x1: x - 1 })
      start = -1
    }
  }
  if (start >= 0) runs.push({ x0: start, x1: W - 1 })
  // 合并人物内部被一条细缝切开的小裂口
  const merged: Run[] = []
  for (const r of runs) {
    const last = merged[merged.length - 1]
    if (last && r.x0 - last.x1 <= 3) last.x1 = r.x1
    else merged.push({ ...r })
  }
  const panels = merged.filter((r) => {
    const ratio = (r.x1 - r.x0 + 1) / W
    return ratio >= PANEL_W_MIN && ratio <= PANEL_W_MAX
  })
  if (panels.length < PANEL_MIN_COUNT) return null

  // 取最左边第一个单人面板（标准三视图 / 四视图的首个全身视图），加一点灰底边距
  const first = panels[0]
  if (first.x0 > W * 0.2 || first.x1 > W * 0.5) return null
  const pad = Math.max(2, Math.round(W * PANEL_PAD_RATIO))
  const x0 = Math.max(0, first.x0 - pad)
  const x1 = Math.min(W - 1, first.x1 + pad)
  const scale = origW / W
  const cropX = Math.max(0, Math.floor(x0 * scale))
  const cropRight = Math.min(origW, Math.ceil((x1 + 1) * scale))
  const cropW = cropRight - cropX
  if (cropW < origW * 0.08 || cropW > origW * 0.5) return null
  return { x: cropX, width: cropW, w: origW, h: origH }
}

/**
 * 如果 src 是多视图人物设定图，返回裁好的单人参考图路径；否则返回 null（调用方继续用原图）。
 * 无法判断/处理失败时一律静默回退原图，不阻塞生成。
 */
export function toSingleFigureRef(src: string, ffmpegExe: string): string | null {
  if (!src || !ffmpegExe) return null
  if (!/\.(png|jpe?g|webp|bmp)$/i.test(src)) return null
  try {
    if (!fs.existsSync(src)) return null
    const out = cacheFile(src)
    if (fs.existsSync(out) && fs.statSync(out).size > 0) return out
    const box = findSingleFigureBox(src, ffmpegExe)
    if (!box) return null
    const img = nativeImage.createFromPath(src)
    if (img.isEmpty()) return null
    const crop = img.crop({ x: box.x, y: 0, width: box.width, height: box.h })
    if (crop.isEmpty()) return null
    fs.writeFileSync(out, crop.toPNG())
    return out
  } catch {
    return null
  }
}