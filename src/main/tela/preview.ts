import zlib from 'node:zlib'

/**
 * Tela `--preview on` 的 HUD 帧 → PNG。
 * Tela 用 ANSI 真彩色 + 上半块字符画终端预览：
 *   每格 = \x1b[38;2;R;G;Bm（上像素）\x1b[48;2;R;G;Bm（下像素）▀
 * 画布把这帧解成格点图再放大显示。格点数由 tela 的 `--preview-scale` 决定：
 * studio 侧统一下发 `--preview-scale 4`（上限），40×12 字符 → 160×48 格 → 320×96 像素；
 * 不给这个参数时只有 80×24 像素，基本看不出画面。
 */

interface Cell {
  top: [number, number, number]
  bottom: [number, number, number]
}

const CELL_RE =
  /\x1b\[38;2;(\d{1,3});(\d{1,3});(\d{1,3})m(?:\x1b\[48;2;(\d{1,3});(\d{1,3});(\d{1,3})m)?(▀|▄|█)/g

export interface HudImage {
  width: number
  height: number
  png: Buffer
  /**
   * 占位帧。tela 在采样前半程往 HUD 里塞的只是一块动态范围极窄的棋盘（实测 luma 19~28），
   * 解码出来就是「预览标签有、画面全黑」。这类帧没有画面信息，不该当成预览发出去。
   */
  blank: boolean
  /** blank 帧做过自动色阶拉伸（潜空间线性投影 / 大图没有逐步 TAE 时的“暗色块”）：可以当早期预览发出去 */
  boosted?: boolean
}

/** 全图亮度跨度小于这个值就认为没有画面（真实成片跨度在 200 以上） */
const BLANK_SPAN = 20

function lumaSpan(rgba: Buffer): number {
  let lo = 255
  let hi = 0
  for (let i = 0; i < rgba.length; i += 4) {
    const l = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]
    if (l < lo) lo = l
    if (l > hi) hi = l
  }
  return hi - lo
}

/** 对低动态范围帧做逐通道自动色阶：把暗部 latents 的细微色差拉伸到 0..255，用于“潜空间实时预览” */
function boostLevels(rgba: Buffer): Buffer | null {
  const lo = [255, 255, 255]
  const hi = [0, 0, 0]
  for (let i = 0; i < rgba.length; i += 4) {
    for (let c = 0; c < 3; c += 1) {
      const v = rgba[i + c]
      if (v < lo[c]) lo[c] = v
      if (v > hi[c]) hi[c] = v
    }
  }
  let any = false
  for (let c = 0; c < 3; c += 1) if (hi[c] - lo[c] >= 1) any = true
  if (!any) return null
  const out = Buffer.alloc(rgba.length)
  for (let i = 0; i < rgba.length; i += 4) {
    for (let c = 0; c < 3; c += 1) {
      const range = hi[c] - lo[c]
      out[i + c] = range < 1 ? rgba[i + c] : Math.max(0, Math.min(255, Math.round(((rgba[i + c] - lo[c]) * 255) / range)))
    }
    out[i + 3] = 255
  }
  return out
}

export function hudToPng(lines: string[], ratio?: number): HudImage | null {
  const rows: Cell[][] = []
  for (const line of lines) {
    CELL_RE.lastIndex = 0
    const cells: Cell[] = []
    let m: RegExpExecArray | null
    while ((m = CELL_RE.exec(line))) {
      const top: [number, number, number] = [Number(m[1]), Number(m[2]), Number(m[3])]
      const bottom: [number, number, number] = m[4]
        ? [Number(m[4]), Number(m[5]), Number(m[6])]
        : top
      cells.push({ top, bottom })
    }
    if (cells.length) rows.push(cells)
  }
  if (rows.length === 0) return null

  // linear 预览 HUD 会在画面下方多一行状态文字（只有 2 个色块）；以前按最短行取宽会把整帧压成 2 列，
  // 结果 60×8 被 service 的 height<24 过滤掉。先丢掉明显稀疏的状态行（少于最宽行的一半），画面本体行保留。
  const maxCols = Math.max(...rows.map((r) => r.length))
  const body0 = rows.filter((r) => r.length >= Math.max(4, Math.floor(maxCols * 0.5)))
  if (!body0.length) return null

  // tela 的 HUD 画面左右各有 1 列固定色边框（终端留白），拉伸到节点框后会变成一条亮竖线。
  // 整列同色、且与相邻列不同色时判为边框，裁掉。
  const cellKey = (c: Cell | undefined): string => (c ? `${c.top.join(',')}|${c.bottom.join(',')}` : '')
  let body = body0
  // 最多裁 3 列，防呆：真实画面边缘若恰好是纯色也不会一路裁空
  for (let i = 0; i < 3 && body[0].length > 2; i += 1) {
    const first = cellKey(body[0][0])
    if (!first || first === cellKey(body[0][1]) || !body.every((r) => cellKey(r[0]) === first)) break
    body = body.map((r) => r.slice(1))
  }
  for (let i = 0; i < 3 && body[0].length > 2; i += 1) {
    const last = cellKey(body[0][body[0].length - 1])
    if (!last || last === cellKey(body[0][body[0].length - 2]) || !body.every((r) => cellKey(r[r.length - 1]) === last))
      break
    body = body.map((r) => r.slice(0, -1))
  }

  // tela 每帧的字符画行列数会随终端探测和状态文字变化（同一任务里 45 行、30 行都会出现），
  // 帧比例一变，铺满节点时画面就一会拉长一会压扁。按目标画幅比例居中裁切，锁定取景比例。
  const colsOf = (b: Cell[][]): number => Math.min(...b.map((r) => r.length))
  let body2 = body
  if (ratio && ratio > 0 && body2.length > 2) {
    const cols = colsOf(body2)
    const rowsN = body2.length
    const cur = cols / (rowsN * 2)
    if (cur > ratio * 1.02) {
      // 比目标更宽：左右居中裁
      const target = Math.max(2, Math.round(rowsN * 2 * ratio))
      const cut = Math.max(0, Math.floor((cols - target) / 2))
      body2 = body2.map((r) => r.slice(cut, cut + target))
    } else if (cur < ratio * 0.98) {
      // 比目标更窄（太高）：上下居中裁
      const targetRows = Math.max(2, Math.round(cols / ratio / 2))
      const cut = Math.max(0, Math.floor((rowsN - targetRows) / 2))
      body2 = body2.slice(cut, cut + targetRows)
    }
  }

  // 各行 cell 数偶尔不齐（tela 末端行会少几格）：按最短行取宽，
  // 比补齐更干净——补齐会把右边缘涂成一条纯色带，看起来像切割
  const width = colsOf(body2)
  const height = body2.length * 2
  const rgba = Buffer.alloc(width * height * 4)
  body2.forEach((cells, ry) => {
    cells.forEach((cell, cx) => {
      if (cx >= width) return
      const topIdx = (ry * 2 * width + cx) * 4
      rgba[topIdx] = cell.top[0]
      rgba[topIdx + 1] = cell.top[1]
      rgba[topIdx + 2] = cell.top[2]
      rgba[topIdx + 3] = 255
      const botIdx = ((ry * 2 + 1) * width + cx) * 4
      rgba[botIdx] = cell.bottom[0]
      rgba[botIdx + 1] = cell.bottom[1]
      rgba[botIdx + 2] = cell.bottom[2]
      rgba[botIdx + 3] = 255
    })
  })
  // 大画幅（4MP+）引擎不做逐步 TAEH3 解码，采样期间 HUD 只是 latent 的线性投影（一片暗色块，luma 跨度 < 20）。
  // 以前这种帧被判为 blank 丢弃 → 图片生成时预览一直空白。现在把暗部自动色阶拉开，作为“潜空间实时预览”提前发出去；
  // 之后有 TAEH3 真帧（kitty / 末尾 ANSI）到达时照旧覆盖它。
  const rawSpan = lumaSpan(rgba)
  let send: Buffer = rgba
  let boosted = false
  if (rawSpan < BLANK_SPAN) {
    const lit = boostLevels(rgba)
    if (lit) {
      send = lit
      boosted = true
    }
  }
  // 原始字符画每格只有上下 2 像素，直接拉伸会有硬块/切割感；先做一次 2× 双线性，
  // 让浏览器放大时过渡更连续（分辨率不变差，只是把插值放在这里做）
  const up = upscale2x(width, height, send)
  return {
    width: width * 2,
    height: height * 2,
    png: encodePng(width * 2, height * 2, up),
    blank: rawSpan < BLANK_SPAN,
    boosted
  }
}

/** 2× 双线性放大（RGBA8） */
function upscale2x(width: number, height: number, rgba: Buffer): Buffer {
  const w2 = width * 2
  const h2 = height * 2
  const out = Buffer.alloc(w2 * h2 * 4)
  for (let y = 0; y < h2; y += 1) {
    const sy = Math.max(0, (y + 0.5) / 2 - 0.5)
    const y0 = Math.floor(sy)
    const y1 = Math.min(height - 1, y0 + 1)
    const fy = sy - y0
    for (let x = 0; x < w2; x += 1) {
      const sx = Math.max(0, (x + 0.5) / 2 - 0.5)
      const x0 = Math.floor(sx)
      const x1 = Math.min(width - 1, x0 + 1)
      const fx = sx - x0
      const i00 = (y0 * width + x0) * 4
      const i10 = (y0 * width + x1) * 4
      const i01 = (y1 * width + x0) * 4
      const i11 = (y1 * width + x1) * 4
      const o = (y * w2 + x) * 4
      for (let c = 0; c < 3; c += 1) {
        const a = rgba[i00 + c] * (1 - fx) + rgba[i10 + c] * fx
        const b = rgba[i01 + c] * (1 - fx) + rgba[i11 + c] * fx
        out[o + c] = Math.round(a * (1 - fy) + b * fy)
      }
      out[o + 3] = 255
    }
  }
  return out
}

/**
 * kitty 图形协议帧 → PNG。
 * Studio 把 TELA_PREVIEW_PROTO 硬编码成 ansi（终端半块字符画，实测 40 列 × 12 行，即 80×48 像素）；
 * 画布的 venv 层预览桥（previewBridge.ts，不改 Studio 源码）在 Studio 调引擎前把该值换成 kitty 后，
 * tela 输出 \x1b_G<k=v,...>;<base64>\x1b\\，
 * 里面就是 taeh3 解码出来的真帧（整幅 f=100 PNG，或 f=24/32 原始位图）。
 * 同一张图会按 m=1 分块续传：只有首块带 s=/v=/f=，后续块只有 m=1，所以参数要记到首块。
 * 一行里可能有多张图（重绘时整屏重发），取最后一张＝最新帧。
 */
const KITTY_RE = /\x1b_G([^;]*);([A-Za-z0-9+/=]*)\x1b\\/g

export function kittyToPng(text: string): HudImage | null {
  if (!text.includes('\x1b_G')) return null
  KITTY_RE.lastIndex = 0
  let last: HudImage | null = null
  let head = ''
  let pending = ''
  let m: RegExpExecArray | null
  while ((m = KITTY_RE.exec(text))) {
    const params = m[1]
    // 首块带尺寸：视为一张新图的开始
    if (/s=\d+/.test(params) && /v=\d+/.test(params)) {
      head = params
      pending = ''
    }
    pending += m[2]
    if (/m=(\d+)/.exec(params)?.[1] === '1') continue
    const frame = decodeKittyFrame(head || params, pending)
    pending = ''
    if (frame) last = frame
  }
  return last
}

function decodeKittyFrame(params: string, payload: string): HudImage | null {
  if (!payload) return null
  const buf = Buffer.from(payload, 'base64')
  if (buf.length < 4) return null
  // f=100 就是 PNG：直接读 IHDR 里的宽高
  if (buf[0] === 0x89 && buf.toString('latin1', 1, 4) === 'PNG') {
    if (buf.length < 24) return null
    const w = buf.readUInt32BE(16)
    const h = buf.readUInt32BE(20)
    // kitty 真帧是引擎已经编码好的 PNG，解不出亮度跨度，一律当有效帧
    return w > 0 && h > 0 ? { width: w, height: h, png: buf, blank: false } : null
  }
  // f=24/32：原始 RGB(A) 位图，尺寸写在 s=/v=
  const s = Number(/s=(\d+)/.exec(params)?.[1] ?? 0)
  const v = Number(/v=(\d+)/.exec(params)?.[1] ?? 0)
  const is32 = /f=(\d+)/.exec(params)?.[1] === '32'
  const ch = is32 ? 4 : 3
  if (!s || !v || buf.length < s * v * ch) return null
  const rgba = Buffer.alloc(s * v * 4)
  for (let i = 0, j = 0; i < s * v; i++, j += ch) {
    rgba[i * 4] = buf[j]
    rgba[i * 4 + 1] = buf[j + 1]
    rgba[i * 4 + 2] = buf[j + 2]
    rgba[i * 4 + 3] = 255
  }
  return { width: s, height: v, png: encodePng(s, v, rgba), blank: lumaSpan(rgba) < BLANK_SPAN }
}

const CRC_TABLE = (() => {  const table = new Int32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c
  }
  return table
})()

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body), 0)
  return Buffer.concat([len, body, crc])
}

/** 最小 PNG 编码器（RGBA8，不依赖三方库） */
export function encodePng(width: number, height: number, rgba: Buffer): Buffer {
  const stride = width * 4
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 5 })),
    chunk('IEND', Buffer.alloc(0))
  ])
}
