import fs from 'node:fs'
import path from 'node:path'
import type { TelaModelEntry, TelaScan } from '../../shared/tela'
import { listForkModelFiles, probeCheckpoint } from './forkImage'

type CatalogDef = TelaModelEntry & Record<string, unknown>

let catalogCache: CatalogDef[] | null = null

function findCatalogFile(): string {
  const candidates: string[] = []
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { app } = require('electron') as typeof import('electron')
    candidates.push(path.join(app.getAppPath(), 'resources', 'tela-models.json'))
    candidates.push(path.join(process.resourcesPath, 'tela-models.json'))
  } catch {
    /* 非 Electron 环境下只走相对路径 */
  }
  candidates.push(path.resolve(process.cwd(), 'resources', 'tela-models.json'))
  return candidates.find((p) => fs.existsSync(p)) ?? candidates[0]
}

export function loadModelCatalog(): CatalogDef[] {
  if (catalogCache) return catalogCache
  try {
    const raw = fs.readFileSync(findCatalogFile(), 'utf8')
    const parsed = JSON.parse(raw) as unknown
    catalogCache = Array.isArray(parsed) ? (parsed as CatalogDef[]) : []
  } catch {
    catalogCache = []
  }
  return catalogCache
}

const SKIP_DIRS = new Set(['node_modules', '.git', '__pycache__', 'outputs', 'uploads'])
const MAX_SCAN_DEPTH = 4

function walkSafetensors(root: string): string[] {
  const out: string[] = []
  const visit = (dir: string, depth: number): void => {
    if (depth > MAX_SCAN_DEPTH) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const ent of entries) {
      if (ent.name.startsWith('.') || SKIP_DIRS.has(ent.name.toLowerCase())) continue
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) visit(full, depth + 1)
      else if (ent.isFile() && /\.(safetensors|gguf|pt|pth)$/i.test(ent.name)) out.push(full)
    }
  }
  visit(root, 0)
  return out
}

interface IndexedFile {
  abs: string
  file: string
  rel: string
}

/** 用户把某个类别子目录本身（如 ...\models\loras）指定为模型目录 / 附加目录时，用它做分类提示 */
const CATEGORY_DIR_NAMES = new Set([
  'diffusion_models',
  'checkpoints',
  'unet',
  'loras',
  'lora',
  'vae',
  'text_encoders',
  'text_encoder',
  'clip',
  't5',
  'qwen',
  'refmods',
  'refmod',
  'upscalers',
  'upscaler',
  'latent_upscalers',
  'latent_upscale_models',
  'controlnets',
  'controlnet',
  'dials',
  'dial',
  'steering_vectors',
  'dwd_adapters',
  'dwd-adapter',
  'dwd',
  'embeddings',
  'plato_keys',
  'plato-keys',
  'plato'
])

function hintFromName(name: string): string {
  const base = name.toLowerCase()
  if (CATEGORY_DIR_NAMES.has(base)) return base
  if (/lora/.test(base)) return 'loras'
  if (/vae/.test(base)) return 'vae'
  if (/text[_-]?encoder|clip|\bt5\b/.test(base)) return 'text_encoders'
  if (/diffusion|checkpoint|unet|\bdit\b/.test(base)) return 'diffusion_models'
  if (/latent.*upscal/.test(base)) return 'latent_upscalers'
  if (/upscal/.test(base)) return 'upscalers'
  if (/controlnet/.test(base)) return 'controlnets'
  if (/plato/.test(base)) return 'plato_keys'
  return ''
}

function categoryHint(root: string): string {
  const base = path.basename(root)
  const self = hintFromName(base)
  if (self) return self
  // 例：...\loras\krea2 → 父目录是分类目录时，也把分类/家族段带回相对路径
  if (!/^models$/i.test(base)) {
    const parent = hintFromName(path.basename(path.dirname(root)))
    if (parent) return `${parent}/${base.toLowerCase()}`
  }
  return ''
}

function indexRoots(roots: string[]): IndexedFile[] {
  const seen = new Set<string>()
  const out: IndexedFile[] = []
  for (const root of roots) {
    const hint = categoryHint(root)
    for (const abs of walkSafetensors(root)) {
      const key = abs.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      const rel = abs.slice(root.length).replace(/^[\\/]+/, '')
      out.push({ abs, file: path.basename(abs), rel: hint ? `${hint}/${rel}` : rel })
    }
  }
  return out
}

function hasSegment(rel: string, names: string[]): boolean {
  const parts = rel.toLowerCase().split(/[\\/]+/)
  return parts.some((p) => names.includes(p))
}

interface WeightProbe {
  stamp: string
  keys: string[]
  h3Dit: boolean
  h3LatentUpscaler: boolean
}

const weightProbeCache = new Map<string, WeightProbe>()

/**
 * 读 safetensors 头判断模型身份，不再靠文件名猜：
 * - H3 底模/二改混合模型都带 adaln_t_table（可能带 model.diffusion_model. 前缀）
 * - H3 潜空间放大模型带 embed.0.weight + conv_in.weight（LTX 等其它家族没有）
 */
function probeWeight(abs: string): WeightProbe | null {
  let stamp = ''
  try {
    const st = fs.statSync(abs)
    stamp = `${st.mtimeMs}:${st.size}`
    const hit = weightProbeCache.get(abs)
    if (hit && hit.stamp === stamp) return hit
  } catch {
    return null
  }
  let fd: number | null = null
  let keys: string[] = []
  try {
    fd = fs.openSync(abs, 'r')
    const head = Buffer.alloc(8)
    if (fs.readSync(fd, head, 0, 8, 0) !== 8) return null
    const n = Number(head.readBigUInt64LE(0))
    if (!Number.isFinite(n) || n <= 0 || n > 32 * 1024 * 1024) return null
    const buf = Buffer.alloc(n)
    if (fs.readSync(fd, buf, 0, n, 8) !== n) return null
    const hdr = JSON.parse(buf.toString('utf8')) as Record<string, unknown>
    keys = Object.keys(hdr).filter((k) => k !== '__metadata__')
  } catch {
    return null
  } finally {
    if (fd !== null) try { fs.closeSync(fd) } catch { /* ignore */ }
  }
  const h3Dit = keys.some((k) => k === 'adaln_t_table' || k.endsWith('.adaln_t_table'))
  const h3LatentUpscaler =
    !h3Dit &&
    keys.some((k) => k === 'embed.0.weight' || k.endsWith('.embed.0.weight')) &&
    keys.some((k) => k === 'conv_in.weight' || k.endsWith('.conv_in.weight'))
  const probe: WeightProbe = { stamp, keys, h3Dit, h3LatentUpscaler }
  if (weightProbeCache.size > 2000) weightProbeCache.clear()
  weightProbeCache.set(abs, probe)
  return probe
}

function fallbackH3DitName(file: string): boolean {
  const low = file.toLowerCase()
  if (/lora|upscal|seedvr|relayvsr|vae|control|dwd|refmod|text|clip|qwen|moss|krea|kandinsky|music|detr/.test(low)) return false
  return /(?:minimax[-_]?h3|h3[-_]?(?:ref2|fl2|image)|viggle.*remake|fasth3|handtie|dasiwa)/i.test(low)
}

function fallbackH3LatentUpscalerName(file: string): boolean {
  const low = file.toLowerCase()
  if (/lora|vae|control|dwd|refmod/.test(low)) return false
  return /(?:h3.*(?:latent.*)?upscal|upscal.*h3|minimax.*latent.*upscal|taomate.*refvsr|refvsr.*upsampl|lms[_\-.v]*0?\.?1|latent_upscaler|selflift)/i.test(low)
}

function isH3DitModel(abs: string, file: string): boolean {
  if (/\.safetensors$/i.test(abs)) {
    const probe = probeWeight(abs)
    if (probe) return probe.h3Dit
  }
  return fallbackH3DitName(file)
}

function isH3LatentUpscaler(abs: string, file: string): boolean {
  if (/\.safetensors$/i.test(abs)) {
    const probe = probeWeight(abs)
    if (probe) return probe.h3LatentUpscaler
  }
  return fallbackH3LatentUpscalerName(file)
}

export interface ScanOptions {
  modelsDir: string
  extraDirs?: string[]
  forkRoot?: string | null
}

export function scanModelsDirect(opts: ScanOptions): TelaScan {
  const modelsDir = (opts.modelsDir || '').trim()
  const roots = [modelsDir, ...(opts.extraDirs ?? []).map((x) => x.trim()).filter(Boolean)].filter(Boolean)
  const existingRoots = roots.filter((r) => {
    try {
      return fs.statSync(r).isDirectory()
    } catch {
      return false
    }
  })
  const indexed = existingRoots.length ? indexRoots(existingRoots) : []

  const availableDit: string[] = []
  const availableLoras: string[] = []
  const availableLorasDetail: Array<{ filename: string; abs_path?: string; role?: string; from_fallback?: boolean }> = []
  const availableDwd: string[] = []
  const availableTe: string[] = []
  const availableImageVaes: string[] = []
  const availableUpscalers: string[] = []
  const availableLatentUpscalers: string[] = []
  const availableControlnets: string[] = []
  const availableDials: string[] = []
  const availableRefmods: string[] = []
  const availablePlatoKeys: string[] = []
  const upscalerVaes: string[] = []

  for (const it of indexed) {
    const low = it.file.toLowerCase()
    // 平铺放在自定义目录下的 LoRA：文件名带 lora/slider 或加速器特征，但不能把底模（minimax_h3_*pruned/int8 等）误判进来
    const looksLikeLora =
      /lora|slider/i.test(low) ||
      (/turbo|8step|4step|lightx2v|anyflow|dmad/i.test(low) && !/(minimax|pruned|int8|convrot|viggle)/i.test(low))
    if (hasSegment(it.rel, ['dwd_adapters', 'dwd-adapter', 'dwd'])) availableDwd.push(it.file)
    else if (hasSegment(it.rel, ['plato_keys', 'plato-keys', 'plato'])) availablePlatoKeys.push(it.file)
    else if (hasSegment(it.rel, ['text_encoders', 'text_encoder', 'clip', 't5', 'qwen'])) {
      if (/qwen|text|clip|t5|llava|vlm/i.test(low)) availableTe.push(it.file)
    } else if (hasSegment(it.rel, ['vae'])) {
      if (/relayvsr|seedvr/i.test(low)) upscalerVaes.push(it.file)
      else availableImageVaes.push(it.file)
    } else if (hasSegment(it.rel, ['loras', 'lora']) || looksLikeLora) {
      if (/^dwd|dwd_/.test(low)) availableDwd.push(it.file)
      else {
        availableLoras.push(it.file)
        const role = inferLoraRole(it.file)
        availableLorasDetail.push({ filename: it.file, abs_path: it.abs, role, from_fallback: !it.abs.startsWith(modelsDir) })
      }
    } else if (hasSegment(it.rel, ['refmods', 'refmod'])) {
      if (/\.(safetensors|pt|pth|gguf)$/i.test(low)) availableRefmods.push(it.file)
    } else if (hasSegment(it.rel, ['controlnets', 'controlnet'])) {
      availableControlnets.push(it.file)
    } else if (hasSegment(it.rel, ['dials', 'dial', 'steering_vectors'])) {
      availableDials.push(it.file)
    } else if (/relayvsr|seedvr/i.test(low)) {
      if (/vae/.test(low)) upscalerVaes.push(it.file)
      else availableUpscalers.push(it.file)
    } else if (hasSegment(it.rel, ['latent_upscale_models', 'latent_upscalers']) || isH3LatentUpscaler(it.abs, it.file)) {
      if (isH3LatentUpscaler(it.abs, it.file)) availableLatentUpscalers.push(it.file)
    } else if (/controlnet/i.test(low)) {
      availableControlnets.push(it.file)
    } else if (hasSegment(it.rel, ['upscalers', 'upscaler'])) {
      availableUpscalers.push(it.file)
    } else if (hasSegment(it.rel, ['diffusion_models', 'checkpoints', 'unet']) || /minimax|h3|viggle|remake|fasth3|handtie|dasiwa/i.test(low)) {
      // 主模型只收真正的 H3 底模与二改/混合底模：按权重头的 adaln_t_table 判定，
      // 排除同目录里的检测器、音乐模型、放大模型、LoRA 等非底模文件。
      if (isH3DitModel(it.abs, it.file)) availableDit.push(it.file)
    }
  }

  // 模型管家目录：用官方静态清单 + 本地是否命中文件
  const fileSet = new Set(indexed.flatMap((x) => [x.file.toLowerCase(), path.basename(x.abs).toLowerCase()]))
  const catalog: TelaModelEntry[] = loadModelCatalog().map((def) => {
    const names = [def.filename, ...(def.alt_filenames ?? [])].filter(Boolean).map((x) => x.toLowerCase())
    const hit = names.find((n) => fileSet.has(n))
    return { ...def, installed: !!hit, matched_file: hit }
  })

  // 如果目录里还有官方清单没收录的同分类文件，也让下拉框可见
  const knownFiles = new Set(catalog.flatMap((x) => [x.filename, ...(x.alt_filenames ?? [])].filter(Boolean).map((s) => s.toLowerCase())))
  const extraCatalog: TelaModelEntry[] = []
  const addExtra = (category: string, names: string[]): void => {
    for (const fn of names) {
      if (knownFiles.has(fn.toLowerCase())) continue
      knownFiles.add(fn.toLowerCase())
      extraCatalog.push({ id: `local:${category}:${fn}`, name: fn, category, filename: fn, installed: true, matched_file: fn })
    }
  }
  addExtra('diffusion_models', availableDit)
  addExtra('loras', availableLoras)
  addExtra('text_encoders', availableTe)
  addExtra('vae', availableImageVaes)
  addExtra('refmods', availableRefmods)

  const fork = (() => {
    if (!modelsDir || !fs.existsSync(modelsDir)) return undefined
    try {
      const groups = listForkModelFiles(modelsDir)
      const checkpointInfo = groups.checkpoints.map((abs) => {
        const p = probeCheckpoint(abs, path.basename(abs))
        return { file: path.basename(abs), family: p.family, format: p.format, ok: p.ok, reason: p.reason }
      })
      return {
        checkpoints: groups.checkpoints.map((f) => path.basename(f)),
        loras: groups.loras.map((f) => path.basename(f)),
        vaes: groups.vaes.map((f) => path.basename(f)),
        textEncoders: groups.textEncoders.map((f) => path.basename(f)),
        checkpointInfo
      }
    } catch {
      return undefined
    }
  })()

  return {
    models_dir: modelsDir,
    exists: !!modelsDir && fs.existsSync(modelsDir),
    catalog: [...catalog, ...extraCatalog],
    available_dit: [...new Set(availableDit)],
    available_loras: [...new Set(availableLoras)],
    available_loras_detail: availableLorasDetail,
    available_dwd_adapters: [...new Set(availableDwd)],
    available_text_encoders: [...new Set(availableTe)],
    available_image_vaes: [...new Set(availableImageVaes)],
    available_refmods: [...new Set(availableRefmods)],
    available_upscalers: [...new Set(availableUpscalers)],
    available_latent_upscalers: [...new Set(availableLatentUpscalers)],
    available_controlnets: [...new Set(availableControlnets)],
    available_dials: [...new Set(availableDials)],
    available_plato_keys: [...new Set(availablePlatoKeys)],
    ready_for_upscale: availableUpscalers.length > 0 && upscalerVaes.length > 0,
    ready_for_latent_upscaler: availableLatentUpscalers.length > 0,
    ready_for_controlnet: availableControlnets.length > 0,
    search_roots: roots.map((p) => ({ path: p, exists: fs.existsSync(p) })),
    fork,
    core_ready: availableDit.length > 0,
    ready_for_video: availableDit.length > 0,
    ready_for_image: availableDit.length > 0,
    ready_for_swap: availableDit.length > 0
  }
}

export function inferCkptRole(name: string): 'fl2va' | 'ref2va' | 'image' | 'remake_swap' | 'remake_edit' | 'other' {
  const low = name.toLowerCase()
  if (/remake.*edit|viggle.*edit/.test(low)) return 'remake_edit'
  if (/remake.*swap|viggle.*swap/.test(low)) return 'remake_swap'
  if (/(?:^|[-_])h3[-_]?image|minimax[-_]h3[-_]image|pdd/.test(low)) return 'image'
  if (/fl2v/.test(low)) return 'fl2va'
  if (/ref2v/.test(low)) return 'ref2va'
  return 'other'
}

export function inferLoraRole(name: string): string {
  const low = name.toLowerCase()
  if (/fl2v/.test(low)) return 'fl2va'
  if (/ref2v/.test(low)) return 'ref2va'
  if (/image|moss|qwen|krea/.test(low)) return 'image'
  return 'any'
}

export function findModelFile(scan: TelaScan | null, modelsDir: string, file: string, extraDirs: string[] = []): string {
  const raw = (file || '').trim()
  if (!raw || raw === 'auto' || raw === 'none') return ''
  if (path.isAbsolute(raw) && fs.existsSync(raw)) return raw
  const roots = [modelsDir, ...extraDirs].filter(Boolean)
  for (const root of roots) {
    const flat = path.join(root, raw)
    if (fs.existsSync(flat) && fs.statSync(flat).isFile()) return flat
  }
  const wanted = path.basename(raw).toLowerCase()
  for (const root of roots) {
    for (const abs of walkSafetensors(root)) {
      if (path.basename(abs).toLowerCase() === wanted) return abs
    }
  }
  return raw
}

export function resolveAutoCheckpoint(
  scan: TelaScan | null,
  requested: string,
  preferRole: 'fl2va' | 'ref2va' | 'image' | 'remake_swap' | 'remake_edit',
  modelsDir: string,
  extraDirs: string[] = []
): string {
  const req = (requested || '').trim()
  if (req && req !== 'auto') return findModelFile(scan, modelsDir, req, extraDirs)
  const dits = scan?.available_dit ?? []
  const pick = (pred: (n: string) => boolean): string => dits.find(pred) ?? ''
  const officialPick = (role: string): string => {
    const pats: Record<string, RegExp> = {
      fl2va: /^minimax[_-]h3[_-]fl2va/i,
      ref2va: /^minimax[_-]h3[_-]ref2va/i,
      image: /^minimax[_-]h3[_-]?image/i,
      remake_swap: /^viggle[_-]remake[_-]swap/i,
      remake_edit: /^viggle[_-]remake[_-]edit/i
    }
    return pick((n) => (pats[role] || /$^/).test(n))
  }
  let hit = ''
  if (preferRole === 'fl2va') hit = officialPick('fl2va') || pick((n) => inferCkptRole(n) === 'fl2va') || officialPick('ref2va') || pick((n) => inferCkptRole(n) === 'ref2va')
  else if (preferRole === 'ref2va') hit = officialPick('ref2va') || pick((n) => inferCkptRole(n) === 'ref2va') || officialPick('fl2va') || pick((n) => inferCkptRole(n) === 'fl2va')
  else if (preferRole === 'image') hit = officialPick('image') || pick((n) => inferCkptRole(n) === 'image') || officialPick('ref2va') || pick((n) => inferCkptRole(n) === 'ref2va')
  else hit = officialPick(preferRole) || pick((n) => inferCkptRole(n) === preferRole)
  if (!hit) hit = dits[0] ?? ''
  if (!hit) {
    const names: Record<string, string> = {
      fl2va: 'minimax_h3_fl2va_pruned_int8_convrot.safetensors',
      ref2va: 'minimax_h3_ref2va_pruned_int8_convrot.safetensors',
      image: 'minimax-h3-image-int4.safetensors',
      remake_swap: 'viggle_remake_swap_pruned_int8_convrot.safetensors',
      remake_edit: 'viggle_remake_edit_pruned_int8_convrot.safetensors'
    }
    hit = names[preferRole] || names.ref2va
  }
  return findModelFile(scan, modelsDir, hit, extraDirs)
}

export function resolveAutoLora(
  scan: TelaScan | null,
  requested: string,
  checkpoint: string,
  preferRole: 'fl2va' | 'ref2va' | 'image' | 'remake_swap' | 'remake_edit',
  modelsDir: string,
  extraDirs: string[] = []
): string {
  const req = (requested || '').trim()
  if (preferRole === 'remake_swap' || preferRole === 'remake_edit' || /remake.*(swap|edit)/i.test(checkpoint)) return ''
  const loras = scan?.available_loras ?? []
  const find = (pred: (n: string) => boolean): string => loras.find(pred) ?? ''
  if (req && req !== 'auto' && !req.startsWith('auto')) {
    const f = findModelFile(scan, modelsDir, req, extraDirs)
    return f && f.toLowerCase() !== 'none' ? f : ''
  }
  const ckptRole = inferCkptRole(checkpoint)
  const role = ckptRole === 'image' ? 'image' : ckptRole === 'fl2va' ? 'fl2va' : (preferRole === 'fl2va' && !/hybrid/i.test(checkpoint) ? 'none' : 'ref2va')
  if (role === 'none' || role === 'image') return ''
  if (req === 'auto_pika' || req === 'auto_pika_8step') {
    const p = find((n) => /pika/i.test(n) && (req === 'auto_pika' ? !/8step/.test(n) || role === 'fl2va' : true) && inferLoraRole(n) === role)
      || find((n) => /pika/i.test(n) && inferLoraRole(n) === role)
      || find((n) => /pika/i.test(n))
    return p ? findModelFile(scan, modelsDir, p, extraDirs) : ''
  }
  if (req === 'auto_lightx2v' || req === 'auto_lightx2v_4step') {
    const tag = role === 'ref2va' ? 'ref2v_turbo_8step' : 'fl2v_turbo_8step'
    const p = find((n) => n.toLowerCase().includes(tag)) || find((n) => /lightx2v/i.test(n) && inferLoraRole(n) === role)
    return p ? findModelFile(scan, modelsDir, p, extraDirs) : ''
  }
  if (req === 'auto_anyflow2') {
    const p = find((n) => /anyflow/i.test(n) && inferLoraRole(n) === role) || find((n) => /anyflow/i.test(n))
    return p ? findModelFile(scan, modelsDir, p, extraDirs) : ''
  }
  if (req === 'auto_dmad_8step' || req === 'auto_dmad_4step') {
    const p = find((n) => /dmad/i.test(n) && inferLoraRole(n) === role) || find((n) => /dmad/i.test(n))
    return p ? findModelFile(scan, modelsDir, p, extraDirs) : ''
  }
  // 默认 auto：对应角色下优先 turbo / 8step / 4step 加速 LoRA
  const roleLora = (n: string): boolean => inferLoraRole(n) === role || inferLoraRole(n) === 'any'
  const p =
    (role === 'ref2va'
      ? find((n) => /^pika.*ref2va/i.test(n)) || find((n) => /pika.*ref2va/i.test(n)) || find((n) => /ref2v.*(turbo|8step|4step)/i.test(n))
      : find((n) => /^pika.*fl2va/i.test(n)) || find((n) => /fl2v.*(turbo|8step|4step)/i.test(n))) ||
    find((n) => roleLora(n) && /turbo|lightx2v|pika|anyflow|dmad/i.test(n) && /lora/i.test(n)) ||
    ''
  return p ? findModelFile(scan, modelsDir, p, extraDirs) : ''
}