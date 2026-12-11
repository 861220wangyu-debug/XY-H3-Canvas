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

const CRC_TABLE = (() => {
  const table = new Int32Array(256)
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
