import zlib from 'node:zlib'

/**
 * Tela `--preview on` 的 HUD 帧 → PNG。
 * Tela 用 ANSI 真彩色 + 上半块字符画终端预览：
 *   每格 = \x1b[38;2;R;G;Bm（上像素）\x1b[48;2;R;G;Bm（下像素）▀
 * 画布把这帧解成 40×24 级别的小图，按像素放大显示，就是 Tela 工作台里看到的同一幅预览。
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
}

export function hudToPng(lines: string[]): HudImage | null {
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

  const width = Math.max(...rows.map((r) => r.length))
  const height = rows.length * 2
  const rgba = Buffer.alloc(width * height * 4)
  rows.forEach((cells, ry) => {
    cells.forEach((cell, cx) => {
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
  return { width, height, png: encodePng(width, height, rgba) }
}

/**
 * kitty 图形协议帧 → PNG。
 * Studio 默认把 TELA_PREVIEW_PROTO 硬编码成 ansi（终端半块字符画，实测只有 41×24），
 * 画布只能在这点格子上还原预览。改成 kitty 后 tela 输出 \x1b_G<k=v,...>;<base64>\x1b\\，
 * 里面就是 taeh3 解码出来的真帧（整幅 f=100 PNG，或 f=24/32 原始位图），
 * 解析出来直接就是成片级的清晰度。
 * 大图会按 m=1 续传，调用方把多段文本拼起来再解析即可。
 */
const KITTY_RE = /\x1b_G([^;]*);([A-Za-z0-9+/=]*)\x1b\\/g

export function kittyToPng(text: string): HudImage | null {
  if (!text.includes('\x1b_G')) return null
  KITTY_RE.lastIndex = 0
  let best: HudImage | null = null
  let pending = ''
  let m: RegExpExecArray | null
  while ((m = KITTY_RE.exec(text))) {
    const params = m[1]
    const payload = pending + m[2]
    const more = /m=(\d+)/.exec(params)?.[1]
    if (more === '1') {
      // 分块续传：攒着，等最后一块
      pending = payload
      continue
    }
    pending = ''
    const buf = Buffer.from(payload, 'base64')
    if (buf.length < 4) continue
    // f=100 就是 PNG：直接读 IHDR 里的宽高
    if (buf[0] === 0x89 && buf.toString('latin1', 1, 4) === 'PNG') {
      if (buf.length < 24) continue
      const w = buf.readUInt32BE(16)
      const h = buf.readUInt32BE(20)
      if (w > 0 && h > 0 && (!best || w * h > best.width * best.height)) best = { width: w, height: h, png: buf }
      continue
    }
    // f=24/32：原始 RGB(A) 位图，尺寸写在 s=/v=
    const s = Number(/s=(\d+)/.exec(params)?.[1] ?? 0)
    const v = Number(/v=(\d+)/.exec(params)?.[1] ?? 0)
    const ch = /f=(\d+)/.exec(params)?.[1] === '32' ? 4 : 3
    if (!s || !v || buf.length < s * v * ch) continue
    const rgba = Buffer.alloc(s * v * 4)
    for (let i = 0, j = 0; i < s * v; i++, j += ch) {
      rgba[i * 4] = buf[j]
      rgba[i * 4 + 1] = buf[j + 1]
      rgba[i * 4 + 2] = buf[j + 2]
      rgba[i * 4 + 3] = 255
    }
    if (!best || s * v > best.width * best.height) best = { width: s, height: v, png: encodePng(s, v, rgba) }
  }
  return best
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
    chunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0))
  ])
}
