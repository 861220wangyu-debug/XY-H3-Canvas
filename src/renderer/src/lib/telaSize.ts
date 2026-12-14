/**
 * 与 Tela 后端一致的尺寸换算（studio app.py 的 VIDEO_SIZE_MAP / IMAGE_SIZE_MAP 原样搬过来）。
 * 用途只有两个：① 潜空间二采「目标倍率 / 分辨率」实时显示最终像素；② 选「自定义 W×H」时给一个 32 对齐的初值。
 * 后端仍是唯一裁判，这里算错也不会影响出片，只是面板上的数字会跟实际不一致，所以表要跟着后端走。
 */

const VIDEO_SIZE_MAP: Record<string, Record<string, string>> = {
  '0.38': { '16:9': '832x480', '21:9': '928x416', '9:16': '480x832', '4:3': '704x544', '3:4': '544x704', '1:1': '608x608' },
  '0.4': { '16:9': '832x480', '21:9': '960x416', '9:16': '480x832', '4:3': '736x544', '3:4': '544x736', '1:1': '640x640' },
  '0.5': { '16:9': '928x544', '21:9': '1088x448', '9:16': '544x928', '4:3': '832x608', '3:4': '608x832', '1:1': '704x704' },
  '0.57': { '16:9': '1024x576', '21:9': '1120x480', '9:16': '576x1024', '4:3': '864x640', '3:4': '640x864', '1:1': '768x768' },
  '0.7': { '16:9': '1120x640', '21:9': '1280x544', '9:16': '640x1120', '4:3': '960x736', '3:4': '736x960', '1:1': '832x832' },
  '0.98': { '16:9': '1312x736', '21:9': '1504x640', '9:16': '736x1312', '4:3': '1152x864', '3:4': '864x1152', '1:1': '992x992' },
  '1.5': { '16:9': '1632x928', '21:9': '1856x800', '9:16': '928x1632', '4:3': '1408x1056', '3:4': '1056x1408', '1:1': '1216x1216' },
  '2.0': { '16:9': '1888x1056', '21:9': '2144x928', '9:16': '1056x1888', '4:3': '1632x1216', '3:4': '1216x1632', '1:1': '1408x1408' }
}

const IMAGE_SIZE_MAP: Record<string, string> = {
  '9:16|4mp': '1536x2720',
  '9:16|8mp': '2144x3808',
  '9:16|16mp': '3072x5440',
  '3:4|4mp': '1728x2304',
  '3:4|8mp': '2432x3264',
  '3:4|16mp': '3456x4608',
  '4:3|4mp': '2304x1728',
  '4:3|8mp': '3264x2432',
  '4:3|16mp': '4608x3456',
  '16:9|4mp': '2560x1440',
  '16:9|8mp': '3840x2176',
  '16:9|16mp': '5120x2880',
  '21:9|4mp': '3040x1312',
  '21:9|8mp': '4320x1856',
  '21:9|16mp': '6112x2624',
  '1:1|4mp': '2048x2048',
  '1:1|8mp': '2816x2816',
  '1:1|16mp': '4096x4096'
}

const to32 = (n: number): number => Math.max(32, Math.round(n / 32) * 32)

/** 视频：aspect × mp 的官方档 → 精确 32 对齐尺寸；custom 时用手填 W×H */
export function resolveVideoSize(aspect: string, mp: string, custom?: string): string {
  const a = (aspect || '16:9').trim()
  const m = (mp || '0.98').trim().toLowerCase().replace('mp', '')
  if (a.toLowerCase() === 'custom' || m === 'custom') {
    if (isSize(custom)) return normalizeSize(custom as string)
    return VIDEO_SIZE_MAP['0.98']['16:9']
  }
  const hit = VIDEO_SIZE_MAP[m]?.[a]
  if (hit) return hit
  if (isSize(custom)) return normalizeSize(custom as string)
  return VIDEO_SIZE_MAP['0.98']['16:9']
}

/** 图片：aspect × megapixels 的官方档 */
export function resolveImageSize(aspect: string, mp: string, custom?: string): string {
  const a = (aspect || '9:16').trim()
  const m = (mp || '4mp').trim().toLowerCase()
  if (a.toLowerCase() === 'custom' || m === 'custom') {
    return isSize(custom) ? normalizeSize(custom as string) : '1536x2720'
  }
  return IMAGE_SIZE_MAP[`${a}|${m}`] ?? '1536x2720'
}

function isSize(s?: string): boolean {
  return /^\s*\d{2,5}\s*[x×*]\s*\d{2,5}\s*$/i.test(s ?? '')
}

function normalizeSize(s: string): string {
  return s.trim().replace(/[×*]/g, 'x').replace(/\s+/g, '').toLowerCase()
}

/** 按倍率放大并 32 对齐；只用于面板显示「二采后大概是多少」 */
export function scaleSize(size: string, scale: number): string {
  const m = /^(\d+)x(\d+)$/i.exec(size.trim())
  if (!m) return ''
  const k = Number(scale) > 0 ? Number(scale) : 2
  return `${to32(Number(m[1]) * k)}x${to32(Number(m[2]) * k)}`
}

/** 自定义目标尺寸是否合法：两段正整数、都在 32 的倍数上（后端不合法会直接报硬冲突） */
export function sizeIssue(size: string): string {
  const s = (size ?? '').trim()
  if (!s) return ''
  const m = /^(\d{2,5})x(\d{2,5})$/i.exec(s)
  if (!m) return '格式要写成 宽x高，例如 1920x1088'
  const w = Number(m[1])
  const h = Number(m[2])
  if (w % 32 !== 0 || h % 32 !== 0) return `宽高必须是 32 的倍数（现在 ${w}×${h}）`
  return ''
}
