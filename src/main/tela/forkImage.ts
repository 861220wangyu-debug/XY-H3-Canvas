import { spawn, type ChildProcess } from 'node:child_process'
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readSync, statSync, writeSync } from 'node:fs'
import { app } from 'electron'
import os from 'node:os'
import path from 'node:path'

/**
 * fork 引擎（TelaCanvas 的 tela.exe fork）图片通道。
 *
 * 官方 tela 引擎只有 h3 / seedvr2 / relayvsr / ideogram4 这些家族，Studio 也没有
 * MOSS-Image / Qwen-Image 2.1 / Krea 2 的入口；fork 引擎自带这三族，但没有 Studio 侧编译逻辑，
 * 所以这里不经 Studio，直接按引擎 CLI 契约拼参数跑 render。
 *
 * CLI 契约（实测）：
 *   tela.exe render --models <dir> --checkpoint <file> --tokenizer <dir>
 *     --text-encoder <file> --quant dit=int8 --quant text=auto
 *     --sampler er_sde --steps N --cfg C [--shift S]
 *     --width W --height H --seed S --vae <file> --prompt=... -o out.png
 * 注意：这三族只认 `--vae`，不接受 Studio 图片管线固定注入的 `--image-vae`（会被白名单拒绝）。
 */

export interface ForkFamily {
  id: 'moss' | 'qwen' | 'krea2'
  label: string
  /** 用 checkpoint 文件名判定家族 */
  test: RegExp
  /** 用 LoRA 文件名判定家族（LoRA 取名比底模散：KOOK-MOSS / Qwen21 / Krea_2 / cinematic_movie_still_krea2） */
  loraTest: RegExp
  /** 文本编码器候选（按顺序取第一个存在的） */
  textEncoders: string[]
  /** tokenizer 目录名，相对 <telaRoot>/fork/assets */
  tokenizerDir: string
  /** VAE 候选（按顺序取第一个存在的） */
  vaes: string[]
  /** 本家族允许的文本编码器文件名特征：用户在下拉里选得对不对，用它兜底 */
  teAccept: RegExp
  sampler: string
  steps: number
  cfg: number
  shift?: number
  /** 引擎自带的加速串（作者 presets.json 里的口径）；只在 family 支持时下发 */
  spectrum?: string
  /** 负向分支跳过第 N 层（MOSS presets 里配 22） */
  skipLayer?: number
  /** 固定步数采样曲线（Qwen 工作流 8 步 sigma）；只在步数等于本家族默认步数时生效 */
  knots?: number[]
  /** 9 步细节强化档采样曲线；steps=9 且本家族有 knots9 时生效 */
  knots9?: number[]
  /** 是否支持参考图改图（--ref） */
  supportsRef: boolean
  /** 参考图上限：按 TelaCanvas 官方预设口径（MOSS 编辑 1 张 / Krea 3 张 / Qwen 8 张） */
  maxRefs: number
  /** 官方编辑 LoRA 的文件名与识别规则：MOSS 参考改图自动挂载，不要求用户手动选 */
  editLoraFile?: string
  editLoraTest?: RegExp
  /** 官方编辑预设的步数 / CFG / Spectrum / 采样器（未填时沿用家族文生图默认） */
  editSteps?: number
  editCfg?: number
  editSpectrum?: string
  editSampler?: string
}

export const FORK_FAMILIES: ForkFamily[] = [
  {
    id: 'moss',
    label: 'MOSS-Image',
    test: /moss_image/i,
    loraTest: /moss/i,
    // 只认 Comfy-Org 发行版（带 weight_scale / comfy_quant 的 int8 打包，9.07GiB）。
    // 市面上还有 12.2GiB 的 convrot VL 打包（model.visual.* + mtp.*），引擎读不了，会报 missing embedding or final norm
    textEncoders: ['qwen3.5_9b_int8_convrot_comfy.safetensors'],
    tokenizerDir: 'qwen35-tokenizer',
    vaes: ['flux2-vae_small.safetensors', 'flux2-vae.safetensors'],
    teAccept: /qwen3[._]?5|qwen35/i,
    sampler: 'er_sde',
    steps: 25,
    cfg: 2.5,
    shift: 5,
    // 作者 MOSS「文生图（Spectrum 加速）」preset 原样搬过来：自适应预测 + 负向跳第 22 层
    spectrum: 'on:mode=adaptive:warmup=7:tail=1:guard=1:cap=2:tol=1.0:window=2:flex=0.5:history=8:degree=4:lambda=0.1:blend=0.5',
    skipLayer: 22,
    // MOSS 参考改图：官方 Edit LoRA + SFT 预设（30 步 / CFG 4 / 1MP 跟随参考图）。LoRA 由 runForkImage 自动挂载
    supportsRef: true,
    maxRefs: 1,
    editLoraFile: 'moss_image_edit_lora_rank_64_bf16.safetensors',
    editLoraTest: /moss_image_edit_lora/i,
    editSteps: 30,
    editCfg: 4,
    editSampler: 'euler',
    editSpectrum: 'on:warmup=8:tail=1:window=2:flex=0.75:max-consecutive=2:history=8:degree=4:lambda=0.1:blend=0.5'
  },
  {
    id: 'qwen',
    label: 'Qwen-Image 2.1',
    test: /qwen_image_2\.1/i,
    loraTest: /qwen[_\s-]?image|qwen21|qwen_?2\.1/i,
    textEncoders: ['qwen3vl_8b_int8_convrot.safetensors', 'qwen3vl_8b_bf16.safetensors'],
    teAccept: /qwen3vl[_-]?8b|qwen_image_2\.1_pe/i,
    tokenizerDir: 'qwen3vl-tokenizer',
    vaes: ['qwen_image_2.1_vae_bf16.safetensors', 'qwen_image_vae.safetensors'],
    sampler: 'euler',
    steps: 8,
    cfg: 1,
    // 工作流固定 8 步 sigma（作者 preset 里的 knots），不传会走引擎默认曲线、细节偏软
    knots: [1, 0.978453, 0.95418, 0.926626, 0.89508, 0.845148, 0.704534, 0.414568, 0],
    // 9 步细节强化档：在 8 步曲线 0.414568 之后插 0.15
    knots9: [1, 0.978453, 0.95418, 0.926626, 0.89508, 0.845148, 0.704534, 0.414568, 0.15, 0],
    supportsRef: true,
    maxRefs: 8
  },
  {
    id: 'krea2',
    label: 'Krea 2',
    test: /krea[_\s-]?2/i,
    loraTest: /krea[_\s-]?2/i,
    textEncoders: ['qwen3vl_4b_int8_convrot.safetensors', 'qwen3vl_4b_bf16.safetensors'],
    teAccept: /qwen3vl[_-]?4b/i,
    tokenizerDir: 'qwen3vl-tokenizer',
    vaes: ['qwen_image_vae.safetensors'],
    sampler: 'euler',
    steps: 8,
    cfg: 1,
    supportsRef: true,
    maxRefs: 3
  }
]

export function detectForkFamily(checkpoint?: string): ForkFamily | null {
  const name = String(checkpoint ?? '').trim()
  if (!name || name === 'auto') return null
  const file = name.split(/[\\/]/).pop() ?? name
  return FORK_FAMILIES.find((f) => f.test.test(file)) ?? null
}

/** fork 引擎位置：<telaRoot>/fork/bin/tela.exe，兼容直接放在 <telaRoot>/fork/ */
export function forkEnginePath(root: string | null): string | null {
  if (!root) return null
  for (const p of [path.join(root, 'fork', 'bin', 'tela.exe'), path.join(root, 'fork', 'tela.exe')]) {
    if (existsSync(p)) return p
  }
  return null
}

export interface ModelFileIndex {
  /** 文件名 → 绝对路径（扫 models 根下两层：diffusion_models / text_encoders / vae 等） */
  files: Map<string, string>
  it: (name: string) => string | null
}

/** 按 models 根下的第一层目录给文件归类：Studio 靠自己的清单分类，fork 家族只能靠目录 + 文件名 */
export interface ModelFileGroups {
  checkpoints: string[]
  loras: string[]
  vaes: string[]
  textEncoders: string[]
  /** 底模的实际精度与可用性（读 safetensors 头判定，不靠文件名猜） */
  checkpointInfo?: ForkCheckpointInfo[]
}

/** 一个 fork 底模的体检结果 */
export interface ForkCheckpointInfo {
  file: string
  family: string
  /** 权重实际量化形态 */
  format: 'int8' | 'bf16' | 'fp16' | 'fp8' | 'unknown'
  /** 引擎能不能吃 */
  ok: boolean
  /** 不能吃的原因（直接给用户看） */
  reason?: string
}

const dirKind = (top: string): 'ckpt' | 'lora' | 'vae' | 'te' | '' => {
  const t = top.toLowerCase()
  if (t === 'diffusion_models' || t === 'unet' || t === 'checkpoints') return 'ckpt'
  if (t === 'loras' || t === 'lora') return 'lora'
  if (t === 'vae' || t === 'vae_approx') return 'vae'
  if (t === 'text_encoders' || t === 'clip' || t === 'text_encoder') return 'te'
  return ''
}

/** 只读 safetensors 头（8 字节长度 + JSON），12GB 的权重也只读前面几百 KB */
function readSafetensorsHeader(abs: string): Record<string, { dtype?: string }> | null {
  let fd: number | null = null
  try {
    fd = openSync(abs, 'r')
    const head = Buffer.alloc(8)
    if (readSync(fd, head, 0, 8, 0) !== 8) return null
    const n = Number(head.readBigUInt64LE(0))
    if (!Number.isFinite(n) || n <= 0 || n > 32 * 1024 * 1024) return null
    const buf = Buffer.alloc(n)
    if (readSync(fd, buf, 0, n, 8) !== n) return null
    return JSON.parse(buf.toString('utf8')) as Record<string, { dtype?: string }>
  } catch {
    return null
  } finally {
    if (fd !== null) closeSync(fd)
  }
}

/**
 * 判断一个底模引擎能不能吃——判据全部来自文件本身与引擎的注册口径，不靠文件名后缀：
 *  - 张量带 model.diffusion_model 前缀 → ComfyUI 格式，引擎按原生命名注册，读不了
 *  - 权重是 fp8 → 这三族引擎只注册 int8（capabilities.json: formats:["int8"]）
 *  - 权重是纯 bf16/fp16、没有 weight_scale → 同上，引擎会要 weight_scale 报 no tensor
 *  - int8 但 attention 拆成 q/k/v（moss 变体）→ 图签名不符，报 unrecognized model checkpoint
 */
export function probeCheckpoint(abs: string, file: string): ForkCheckpointInfo {
  const fam = detectForkFamily(file)
  const family = fam?.id ?? 'unknown'
  const hdr = readSafetensorsHeader(abs)
  if (!hdr) return { file, family, format: 'unknown', ok: false, reason: '读不到 safetensors 头：文件损坏或不完整' }
  const keys = Object.keys(hdr).filter((k) => k !== '__metadata__')
  const dtypes = new Set<string>()
  for (const k of keys) {
    const d = hdr[k]?.dtype
    if (typeof d === 'string') dtypes.add(d.toUpperCase())
  }
  const hasI8 = dtypes.has('I8')
  const hasF8 = [...dtypes].some((d) => d.startsWith('F8'))
  const hasBF16 = dtypes.has('BF16')
  const hasF16 = dtypes.has('F16')
  const scaled = keys.some((k) => k.endsWith('weight_scale') || k === 'comfy_quant')
  const prefixed = keys.some((k) => k.startsWith('model.diffusion_model.'))
  const format: ForkCheckpointInfo['format'] = hasI8 && scaled ? 'int8' : hasF8 ? 'fp8' : hasBF16 ? 'bf16' : hasF16 ? 'fp16' : 'unknown'
  if (prefixed) {
    return { file, family, format, ok: false, reason: 'ComfyUI 格式：权重名带 model.diffusion_model 前缀，引擎按原生命名注册' }
  }
  if (format === 'fp8') {
    return { file, family, format, ok: false, reason: 'fp8 权重：这三族引擎只注册 int8，fp8 张量签名对不上' }
  }
  if (format !== 'int8') {
    return {
      file,
      family,
      format,
      ok: false,
      reason: `纯 ${format} 权重、没有 weight_scale：引擎这三族只注册 int8 打包（缺 weight_scale 会报 no tensor）`
    }
  }
  if (fam?.id === 'moss' && !keys.some((k) => k.startsWith('layers.0.proj.qkv.'))) {
    return { file, family, format, ok: false, reason: 'int8 但 attention 拆成 q/k/v 的变体：mossimage 图签名要 layers.0.proj.qkv' }
  }
  return { file, family, format, ok: true }
}

/* ---------------- LoRA：引擎只认 lora_A/lora_B，ComfyUI 的 lora_down/lora_up 要转换 ---------------- */

interface StTensor {
  dtype: string
  shape: number[]
  data_offsets: [number, number]
}
interface StHeader {
  len: number
  map: Record<string, StTensor>
}

/** 只读 safetensors 头（前 8 字节长度 + JSON），不碰权重 */
function readStHeader(file: string): StHeader | null {
  let fd = -1
  try {
    fd = openSync(file, 'r')
    const b = Buffer.alloc(8)
    if (readSync(fd, b, 0, 8, 0) !== 8) return null
    const len = Number(b.readBigUInt64LE(0))
    if (!len || len > 64 * 1024 * 1024) return null
    const h = Buffer.alloc(len)
    if (readSync(fd, h, 0, len, 8) !== len) return null
    const map = JSON.parse(h.toString('utf8')) as Record<string, StTensor>
    delete (map as Record<string, unknown>)['__metadata__']
    return { len, map }
  } catch {
    return null
  } finally {
    if (fd >= 0) {
      try {
        closeSync(fd)
      } catch {
        /* ignore */
      }
    }
  }
}

function f16ToF32(h: number): number {
  const s = h & 0x8000 ? -1 : 1
  const e = (h >> 10) & 0x1f
  const f = h & 0x3ff
  if (e === 0) return s * Math.pow(2, -14) * (f / 1024)
  if (e === 0x1f) return f ? NaN : s * Infinity
  return s * Math.pow(2, e - 15) * (1 + f / 1024)
}

function f32ToF16(v: number): number {
  if (!Number.isFinite(v)) return v > 0 ? 0x7c00 : v < 0 ? 0xfc00 : 0x7e00
  const s = v < 0 ? 0x8000 : 0
  const a = Math.abs(v)
  if (a === 0) return s
  if (a >= 65504) return s | 0x7bff
  const e = Math.floor(Math.log2(a))
  if (e < -14) return s | Math.round(a / Math.pow(2, -24))
  const exp = e + 15
  if (exp >= 31) return s | 0x7bff
  const man = Math.round((a / Math.pow(2, e) - 1) * 1024)
  return s | (exp << 10) | Math.min(1023, man)
}

function readAlpha(file: string, h: StHeader, t: StTensor): number {
  let fd = -1
  try {
    fd = openSync(file, 'r')
    const b = Buffer.alloc(4)
    readSync(fd, b, 0, 4, 8 + h.len + t.data_offsets[0])
    if (t.dtype === 'F32') return b.readFloatLE(0)
    if (t.dtype === 'BF16') {
      const f = Buffer.alloc(4)
      f.writeUInt32LE((b.readUInt16LE(0) << 16) >>> 0, 0)
      return f.readFloatLE(0)
    }
    if (t.dtype === 'F16') return f16ToF32(b.readUInt16LE(0))
    return NaN
  } catch {
    return NaN
  } finally {
    if (fd >= 0) {
      try {
        closeSync(fd)
      } catch {
        /* ignore */
      }
    }
  }
}

/** 就地乘一个标量（只处理 LoRA 权重常见的 F32/F16/BF16；fp8 直接报错别硬改） */
function scaleInPlace(buf: Buffer, dtype: string, s: number): void {
  if (dtype === 'F32') {
    for (let i = 0; i + 4 <= buf.length; i += 4) buf.writeFloatLE(buf.readFloatLE(i) * s, i)
    return
  }
  if (dtype === 'F16') {
    for (let i = 0; i + 2 <= buf.length; i += 2) buf.writeUInt16LE(f32ToF16(f16ToF32(buf.readUInt16LE(i)) * s), i)
    return
  }
  if (dtype === 'BF16') {
    for (let i = 0; i + 2 <= buf.length; i += 2) {
      const f = Buffer.alloc(4)
      f.writeUInt32LE((buf.readUInt16LE(i) << 16) >>> 0, 0)
      const v = f.readFloatLE(0) * s
      f.writeFloatLE(v, 0)
      buf.writeUInt16LE(f.readUInt16LE(2), i)
    }
    return
  }
  throw new Error(`LoRA 权重是 ${dtype}，无法自动按 alpha/rank 缩放`)
}

/** 引擎能直接读 lora_A/lora_B（含 MOSS Edit LoRA 的 `layers.N.proj.q.lora_A` 原生格式）；
 *  lora_down/lora_up 转一份缓存，alpha/rank 折进 lora_B，参数不用手调 */
export function probeLoraFormat(file: string): 'ab' | 'native' | 'downup' | 'unknown' {
  const h = readStHeader(file)
  if (!h) return 'unknown'
  const ks = Object.keys(h.map)
  if (ks.some((k) => k.endsWith('.lora_A.weight'))) return 'ab'
  if (ks.some((k) => k.endsWith('.lora_A') || k.endsWith('.lora_B'))) return 'native'
  if (ks.some((k) => k.endsWith('.lora_down.weight'))) return 'downup'
  return 'unknown'
}

export function ensureEngineLora(file: string, cacheDir: string, onLog?: (line: string) => void): string {
  const fmt = probeLoraFormat(file)
  if (fmt === 'ab' || fmt === 'native') return file
  if (fmt !== 'downup') {
    throw new Error(
      `LoRA 格式引擎不认识：${path.basename(file)}（既没有 lora_A/lora_B，也没有 lora_down/lora_up，可能是 LyCORIS/DoRA 之类）`
    )
  }
  let st: import('node:fs').Stats
  try {
    st = statSync(file)
  } catch {
    throw new Error(`LoRA 文件读不到：${file}`)
  }
  const dest = path.join(cacheDir, `${path.basename(file, '.safetensors')}.${Math.round(st.mtimeMs)}.safetensors`)
  if (existsSync(dest)) {
    onLog?.(`[fork] LoRA 用缓存转换件：${path.basename(dest)}`)
    return dest
  }
  const h = readStHeader(file)
  if (!h) throw new Error(`LoRA 头部解析失败：${path.basename(file)}`)

  type Entry = { name: string; src: StTensor; kind: 'A' | 'B' | 'O' }
  const entries: Entry[] = []
  for (const [name, t] of Object.entries(h.map)) {
    if (name.endsWith('.alpha')) continue
    let n = name
    let kind: Entry['kind'] = 'O'
    if (name.endsWith('.lora_down.weight')) {
      n = name.slice(0, -'.lora_down.weight'.length) + '.lora_A.weight'
      kind = 'A'
    } else if (name.endsWith('.lora_up.weight')) {
      n = name.slice(0, -'.lora_up.weight'.length) + '.lora_B.weight'
      kind = 'B'
    }
    entries.push({ name: n, src: t, kind })
  }
  // 每个模块的缩放 = alpha / rank，只作用到 lora_B（数学上等价于原 LoRA 的强度）
  const rankOf = new Map<string, number>()
  for (const e of entries) if (e.kind === 'A') rankOf.set(e.name.slice(0, -'.lora_A.weight'.length), e.src.shape[0])
  const scaleOf = (base: string): number => {
    const a = h.map[`${base}.alpha`]
    const r = rankOf.get(base)
    if (!a || !r) return 1
    const v = readAlpha(file, h, a)
    return Number.isFinite(v) && v > 0 ? v / r : 1
  }

  mkdirSync(cacheDir, { recursive: true })
  const out: Record<string, StTensor> = {}
  let off = 0
  for (const e of entries) {
    const size = e.src.data_offsets[1] - e.src.data_offsets[0]
    out[e.name] = { dtype: e.src.dtype, shape: e.src.shape, data_offsets: [off, off + size] as [number, number] }
    off += size
  }
  let json = JSON.stringify(out)
  while (json.length % 8 !== 0) json += ' '
  const jb = Buffer.from(json, 'utf8')
  const lenBuf = Buffer.alloc(8)
  lenBuf.writeBigUInt64LE(BigInt(jb.length), 0)

  let src = -1
  let dst = -1
  try {
    src = openSync(file, 'r')
    dst = openSync(dest, 'w')
    writeSync(dst, lenBuf, 0, 8)
    writeSync(dst, jb, 0, jb.length)
    const dataStart = 8 + h.len
    for (const e of entries) {
      const size = e.src.data_offsets[1] - e.src.data_offsets[0]
      const buf = Buffer.alloc(size)
      readSync(src, buf, 0, size, dataStart + e.src.data_offsets[0])
      if (e.kind === 'B') {
        const s = scaleOf(e.name.slice(0, -'.lora_B.weight'.length))
        if (Number.isFinite(s) && Math.abs(s - 1) > 1e-4) scaleInPlace(buf, e.src.dtype, s)
      }
      writeSync(dst, buf, 0, size)
    }
  } finally {
    if (dst >= 0) {
      try {
        closeSync(dst)
      } catch {
        /* ignore */
      }
    }
    if (src >= 0) {
      try {
        closeSync(src)
      } catch {
        /* ignore */
      }
    }
  }
  onLog?.(`[fork] LoRA 已转成引擎格式（lora_down/up → lora_A/B，alpha 折进权重）：${path.basename(dest)}`)
  return dest
}

/**
 * 三族底模的家族关键字（不限定精度：精度靠读文件头判，见 probeCheckpoint）。
 * 引擎这三族只注册了 int8 打包这件事，是 capabilities.json 里写明的（formats: ["int8"]），
 * 不是我们按后缀筛的：所以纯 bf16/fp16 档、fp8 档在引擎侧确实跑不起来，界面上标出来而不是悄悄藏掉。
 */
const FORK_CKPT_RE = /(moss_image|qwen_image_2\.1|krea2)/i
/** 三族 LoRA 的取名比底模散得多：KOOK-MOSS / Moss-Image-SFT / Qwen21 / Krea_2 / cinematic_movie_still_krea2 */
const FORK_LORA_RE = /moss|krea[_\s-]?2|qwen[_\s-]?image|qwen21|qwen_?2\.1/i
/** 三族配套的文本编码器（Qwen3.5-9B / Qwen3-VL-8B / Qwen3-VL-4B），文件名里没有家族名，只能另判 */
const FORK_TE_RE = /qwen3[._]?5|qwen35|qwen3vl/i
/** H3 自己的编码器也叫 qwen3vl_32b_minimax_h3，不能混进 fork 三族的清单 */
const H3_TE_RE = /minimax|h3/i
/**
 * 已知坏件：这个是 11.39GB 的 VL convrot 打包（model.visual.* + mtp.*），fork 引擎读到就报
 * qwen35: missing embedding or final norm。只有 Comfy-Org 的 _comfy 版本（带 weight_scale/comfy_quant）能用，
 * 所以按精确文件名把它挡在清单外，别再让用户选中。
 */
const FORK_TE_BAD_RE = /^qwen3\.5_9b_int8_convrot\.safetensors$/i

const MODEL_SCAN_MAX_DEPTH = 5
const relModelPath = (prefix: string, name: string): string => (prefix ? `${prefix}/${name}` : name)

/**
 * 扫出 fork 家族的三类文件。
 * 关键点：
 * - 一律以「所在目录」定类型，不靠文件名猜——否则
 *   moss_image_edit_lora_rank_64_bf16 / krea2_style_reference（LoRA）和 qwen_image_2.1_vae_bf16（VAE）
 *   会被塞进主模型下拉，而它们各自的 LoRA / VAE 列表又找不到；
 * - LoRA 按「相对路径」判断家族并返回相对路径：新版模型目录会把 LoRA 放进
 *   loras/krea2/、loras/Moss_image/ 等家族子目录，文件名本身不一定再带家族名
 *  （例如 krea2/GBB_Kira.safetensors），只看 basename 会把它整个漏掉。
 */
export function listForkModelFiles(modelsRoot: string | string[]): ModelFileGroups {
  const out: ModelFileGroups = { checkpoints: [], loras: [], vaes: [], textEncoders: [] }
  const roots = (Array.isArray(modelsRoot) ? modelsRoot : [modelsRoot]).filter((r) => r && existsSync(r))
  if (!roots.length) return out
  const checkpointPaths = new Map<string, string>()
  // 每类文件各用各的判定：底模按家族收全（精度后面读文件头判）、LoRA 认家族关键字（含子目录名）、
  // VAE 必须是家族默认表里的、编码器按 qwen3.5/qwen3vl 判并把 H3 的 minimax 编码器和已知坏件剔掉
  const accept = (kind: 'ckpt' | 'lora' | 'vae' | 'te', name: string, rel: string): boolean => {
    if (kind === 'ckpt') return FORK_CKPT_RE.test(name)
    if (kind === 'lora') return FORK_LORA_RE.test(rel)
    if (kind === 'vae') return FORK_FAMILIES.some((f) => f.vaes.includes(name))
    return FORK_TE_RE.test(name) && !H3_TE_RE.test(name) && !FORK_TE_BAD_RE.test(name)
  }
  const scanKind = (root: string, kind: 'ckpt' | 'lora' | 'vae' | 'te', prefix: string): void => {
    const bucket =
      kind === 'ckpt' ? out.checkpoints : kind === 'lora' ? out.loras : kind === 'vae' ? out.vaes : out.textEncoders
    const walk = (d: string, depth: number, relPrefix: string): void => {
      if (depth > MODEL_SCAN_MAX_DEPTH) return
      let entries: import('node:fs').Dirent[] = []
      try {
        entries = readdirSync(d, { withFileTypes: true })
      } catch {
        return
      }
      for (const e of entries) {
        const full = path.join(d, e.name)
        const rel = relModelPath(relPrefix, e.name)
        if (e.isDirectory()) walk(full, depth + 1, rel)
        else if (/\.safetensors$/i.test(e.name) && accept(kind, e.name, rel)) {
          const label = kind === 'lora' ? rel : e.name
          if (!bucket.includes(label)) {
            bucket.push(label)
            if (kind === 'ckpt') checkpointPaths.set(label, full)
          }
        }
      }
    }
    walk(root, 0, prefix)
  }
  for (const root of roots) {
    // 用户把类别目录本身（...\models\loras）或其子目录（...\models\loras\krea2）指定成模型目录时，
    // 该目录下直接就是权重文件，不能再按「顶层子目录」找 category。
    const selfKind = dirKind(path.basename(root)) || dirKind(path.basename(path.dirname(root)))
    if (selfKind) {
      const prefix = dirKind(path.basename(root)) ? '' : path.basename(root)
      scanKind(root, selfKind, prefix)
      continue
    }
    for (const top of readdirSync(root, { withFileTypes: true })) {
      if (!top.isDirectory()) continue
      const kind = dirKind(top.name)
      if (!kind) continue
      scanKind(path.join(root, top.name), kind, '')
    }
    // 没有分类子目录、直接把权重平铺在自定义目录里的兜底
    for (const f of readdirSync(root, { withFileTypes: true })) {
      if (!f.isFile() || !/\.safetensors$/i.test(f.name)) continue
      if (FORK_CKPT_RE.test(f.name) && !/lora/i.test(f.name)) {
        if (!out.checkpoints.includes(f.name)) {
          out.checkpoints.push(f.name)
          checkpointPaths.set(f.name, path.join(root, f.name))
        }
      } else if (/lora/i.test(f.name) && FORK_LORA_RE.test(f.name)) {
        if (!out.loras.includes(f.name)) out.loras.push(f.name)
      } else if (FORK_FAMILIES.some((fam) => fam.vaes.includes(f.name))) {
        if (!out.vaes.includes(f.name)) out.vaes.push(f.name)
      } else if (FORK_TE_RE.test(f.name) && !H3_TE_RE.test(f.name) && !FORK_TE_BAD_RE.test(f.name)) {
        if (!out.textEncoders.includes(f.name)) out.textEncoders.push(f.name)
      }
    }
  }
  // 底模逐个读头体检：能跑的排前面，跑不了的带着原因一起给界面，别让用户点一次失败一次
  out.checkpointInfo = out.checkpoints.map((n) => probeCheckpoint(checkpointPaths.get(n) ?? path.join(roots[0], n), n))
  const okSet = new Set(out.checkpointInfo.filter((i) => i.ok).map((i) => i.file))
  out.checkpoints.sort((a, b) => (okSet.has(a) === okSet.has(b) ? a.localeCompare(b) : okSet.has(a) ? -1 : 1))
  out.loras.sort()
  out.vaes.sort()
  out.textEncoders.sort()
  return out
}

/** 扫 models 根目录下多层的文件名索引：相对路径用于精确定位，basename 兼容旧工程里保存的文件名 */
export function indexModelFiles(modelsRoot: string | string[]): ModelFileIndex {
  const files = new Map<string, string>()
  const roots = (Array.isArray(modelsRoot) ? modelsRoot : [modelsRoot]).filter(Boolean)
  const walk = (dir: string, depth: number, prefix: string): void => {
    if (depth > MODEL_SCAN_MAX_DEPTH) return
    let entries: import('node:fs').Dirent[] = []
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const full = path.join(dir, e.name)
      const rel = relModelPath(prefix, e.name)
      if (e.isDirectory()) {
        walk(full, depth + 1, rel)
        continue
      }
      if (!/\.safetensors$/i.test(e.name)) continue
      if (!files.has(rel)) files.set(rel, full)
      // 与 Studio 的 LoRA 命名对齐：去掉 models/loras 这一类顶层分类目录后的相对路径
      const slash = rel.indexOf('/')
      if (slash > 0) {
        const withoutTop = rel.slice(slash + 1)
        if (!files.has(withoutTop)) files.set(withoutTop, full)
      }
      if (!files.has(e.name)) files.set(e.name, full)
    }
  }
  for (const root of roots) walk(root, 0, '')
  return { files, it: (name: string) => files.get(name) ?? files.get(name.replace(/\\/g, '/')) ?? null }
}

/** 画布里能选到的 fork 家族 checkpoint（注入 Tela 的 available_dit 清单） */
export function listForkCheckpoints(modelsRoot: string | string[]): string[] {
  return listForkModelFiles(modelsRoot).checkpoints
}

export interface ForkImageOptions {
  exe: string
  modelsDir: string
  /** 附加只读模型目录（自定义模型路径）；fork 引擎同样要能直接读到里面的权重 */
  extraModelsDirs?: string[]
  family: ForkFamily
  checkpoint: string
  prompt: string
  width: number
  height: number
  seed: number
  steps?: number
  cfg?: number
  /** 负向提示词：CFG>1 时引擎强制要求非空（MOSS 家族默认 CFG 2.5），空着会直接报 cfg requires --prompt-neg */
  negativePrompt?: string
  /** 是否开家族自带的加速（MOSS 的 spectrum + 负向跳层）；不传＝开，false 关闭 */
  accelerate?: boolean
  /** 生成模式：t2i 文生图 / edit 参考改图 / inpaint 局部重绘；不传时按 refs/canvas 自动判断 */
  mode?: 't2i' | 'edit' | 'inpaint'
  /** 局部重绘原图（--canvas）与遮罩（--mask）绝对路径；二者都给才算 inpaint */
  canvasPath?: string
  maskPath?: string
  maskInvert?: boolean
  maskGrow?: number
  maskFeather?: number
  /** 局部重绘重绘强度（--denoise，0–1） */
  denoise?: number
  /** tokenizer 资源根（<telaRoot>/fork/assets） */
  assetsDir: string
  /** 该家族自己的 LoRA（文件名或绝对路径）；非 fork 家族的文件会被忽略 */
  lora?: string
  /**
   * 多 LoRA（最多 4 个）：引擎 --lora 可重复，按数组顺序叠加，强度写进 file:s。
   * 旧调用只给 lora 单值时，按「一行、强度 1」处理。
   */
  loras?: Array<{ file: string; strength: number }>
  /** 转换后的 LoRA 缓存目录（lora_down/up → lora_A/B）；不传用系统临时目录 */
  cacheDir?: string
  /** 参考图绝对路径（改图/换装）：顺序即 <image1..N>，最多 8 张；不传＝纯文生图 */
  refs?: string[]
  /** 用户显式选的 VAE（文件名）；留空用家族默认 */
  vae?: string
  /** 用户显式选的文本编码器（文件名）；与本家族不匹配时忽略，回落到家族配套 */
  textEncoder?: string
  workDir: string
  onLog?: (line: string) => void
  onProgress?: (value: number, message: string) => void
  /**
   * 父进程定时心跳：fork 引擎采样期间不输出步进（实测管道下只在阶段结束打印一行），
   * 用它给节点/日志续时报进度；不计入引擎存活看门狗，真卡死仍按 15 分钟超时处理。
   */
  onHeartbeat?: (value: number, message: string, line: string) => void
  signal?: AbortSignal
}

/**
 * 引擎原始报错翻成人话。引擎这三族的 LoRA 支持程度不一样，报错又都是 Rust 单行式，
 * 不解释一下用户只会看到 "no tensor layers.0.proj.q.lora_A" 这种没法处置的信息。
 */
function explainForkFailure(o: ForkImageOptions, head: string, code: number | null): string {
  const raw = head || '引擎没有输出原因'
  const tail = `（exit ${code ?? '?'}）\n${raw}`
  const usedLora = !!(o.lora ?? '').trim() || (o.loras ?? []).some((r) => String(r?.file ?? '').trim())
  if (usedLora && /no tensor .*\.lora_[AB]|bad bf16 tensor .*\.lora_[AB]|has no matching up weight/i.test(raw)) {
    if (o.family.id === 'moss') {
      return (
        `${o.family.label} 的社区 LoRA 已自动忽略（MOSS 分支不实现社区 LoRA）；仍失败请看下方原始报错。\n${raw}`
      )
    }
    return `${o.family.label} 的 LoRA 权重对不上：${raw}（换本家族配套的 LoRA，或去掉 LoRA）`
  }
  if (/lora_A is \[[^\]]+\], expected \[rank, (\d+)\]/i.test(raw)) {
    return `这个 LoRA 不是给当前底模训练的（隐藏维对不上，多半是隔壁代模型或 SD 系 LoRA）。换配套 LoRA 或去掉 LoRA。\n${raw}`
  }
  return `${o.family.label} 生成失败${tail}`
}

/**
 * 跑一次 fork 图片生成，成功返回 PNG 绝对路径。
 * 失败时抛出的错误里带引擎原始 stderr 头部（不是尾部，尾部通常是 usage），便于定位。
 */
export function runForkImage(o: ForkImageOptions): Promise<string> {
  const idx = indexModelFiles([o.modelsDir, ...(o.extraModelsDirs ?? [])].filter(Boolean))
  // 编码器与底模强绑定：用户选的就用（前提是本家族那一款），没选或选错就回落到家族配套
  const pickedTE = (o.textEncoder || '').trim() ? path.basename(o.textEncoder as string) : ''
  const pickedPath = pickedTE && o.family.teAccept.test(pickedTE) ? idx.it(pickedTE) : null
  const encoder = pickedPath ?? o.family.textEncoders.map((n) => idx.it(n)).find(Boolean) ?? null
  if (!encoder) {
    throw new Error(
      `fork 引擎缺少 ${o.family.label} 的文本编码器（需要 ${o.family.textEncoders.join(' 或 ')}，请放在模型目录的 text_encoders 下）`
    )
  }
  const vaePick = o.vae ? idx.it(path.basename(o.vae)) : null
  const vae = vaePick ?? o.family.vaes.map((n) => idx.it(n)).find(Boolean) ?? null
  if (!vae) throw new Error(`fork 引擎缺少 ${o.family.label} 的 VAE（需要 ${o.family.vaes.join(' 或 ')}）`)
  // LoRA 只认本家族自己的文件；别的家族的 LoRA 塞进来会被引擎报错或静默无效，这里直接不带。
  // 另外引擎只读 lora_A/lora_B 命名的权重，ComfyUI 常见的 lora_down/lora_up 先转一份（alpha 折进 lora_B）。
  // 多 LoRA：引擎 --lora 可重复（实测一条命令加载两个都生效），强度按 file:s 下发；老的单值 lora 视为一行。
  const isInpaint = !!(o.canvasPath && o.maskPath) && o.mode !== 'edit' && o.mode !== 't2i'
  const mode: 't2i' | 'edit' | 'inpaint' = isInpaint ? 'inpaint' : (o.mode ?? ((o.refs ?? []).filter(Boolean).length ? 'edit' : 't2i'))
  let loraRows = (
    o.loras?.length
      ? o.loras
      : String(o.lora ?? '').trim()
        ? [{ file: String(o.lora), strength: 1 }]
        : []
  )
    .map((r) => ({ file: String(r?.file ?? '').trim(), strength: Number(r?.strength ?? 1) }))
    .filter((r) => r.file)
    .slice(0, 4)
  // MOSS 参考改图自动挂官方 Edit LoRA（TelaCanvas 预设口径 strength=1）：用户只要把 LoRA 放进 loras 目录即可
  if (mode === 'edit' && o.family.editLoraTest) {
    const editBase = [...idx.files.keys()].find((n) => o.family.editLoraTest!.test(n)) ?? o.family.editLoraFile ?? ''
    const editPath = editBase ? idx.it(editBase) : null
    if (!editPath) {
      throw new Error(
        `${o.family.label} 参考改图需要官方 Edit LoRA（${o.family.editLoraFile ?? 'moss_image_edit_lora_rank_64_bf16.safetensors'}），请先放进模型目录的 loras 文件夹`
      )
    }
    if (!loraRows.some((r) => o.family.editLoraTest!.test(path.basename(r.file)))) {
      loraRows = [{ file: editBase, strength: 1 }, ...loraRows].slice(0, 4)
    }
  }
  const loraArgs: string[] = []
  const loraCache = o.cacheDir ?? path.join(os.tmpdir(), 'h3-fork-lora')
  for (const row of loraRows) {
    const wanted = row.file.replace(/\\/g, '/')
    const base = path.basename(wanted)
    // 家族可能由目录名决定（loras/krea2/GBB_Kira.safetensors）；不能只看 basename。
    if (!o.family.loraTest.test(wanted)) {
      o.onLog?.(`[fork] ${base} 不是 ${o.family.label} 的 LoRA，已跳过`)
      continue
    }
    const pick = idx.it(wanted) ?? idx.it(base) ?? (existsSync(row.file) ? row.file : null)
    if (!pick) throw new Error(`LoRA 文件不存在：${wanted}（先放进模型目录的 loras，再刷新清单）`)
    const abs = ensureEngineLora(pick, loraCache, o.onLog)
    const s = Number.isFinite(row.strength) ? row.strength : 1
    // 强度 1 不带后缀；引擎写法是 file[:s[:fold|branch|ref]]
    loraArgs.push('--lora', s === 1 ? abs : `${abs}:${s}`)
  }
  const tokenizer = path.join(o.assetsDir, o.family.tokenizerDir)
  if (!existsSync(path.join(tokenizer, 'tokenizer.json')) && !existsSync(path.join(tokenizer, 'vocab.json'))) {
    throw new Error(`fork 引擎缺少 tokenizer：${tokenizer}（需要 tokenizer.json / vocab.json）`)
  }

  mkdirSync(o.workDir, { recursive: true })
  const out = path.join(o.workDir, `${o.family.id}_${Date.now()}.png`)
  const defaultSteps = mode === 'edit' && o.family.editSteps ? o.family.editSteps : o.family.steps
  const defaultCfg = mode === 'edit' && typeof o.family.editCfg === 'number' ? o.family.editCfg : o.family.cfg
  const steps = Math.max(1, Math.round(o.steps || defaultSteps))
  const cfg = o.cfg ?? defaultCfg
  // 精度按文件实际形态下发（不是按名字猜）：int8 → dit=int8，bf16 → dit=bf16；
  // 引擎这三族只注册了 int8，真有 bf16 档时不至于因为我们硬写 int8 而读错。
  const ckptAbs = idx.it(path.basename(o.checkpoint)) ?? o.checkpoint
  const probe = probeCheckpoint(ckptAbs, path.basename(o.checkpoint))
  if (!probe.ok) throw new Error(`${path.basename(o.checkpoint)} 引擎跑不了：${probe.reason}`)
  const quantFlag = probe.format === 'int8' ? 'int8' : probe.format === 'bf16' ? 'bf16' : probe.format === 'fp16' ? 'bf16' : ''
  // CFG>1 必须带负向提示词，否则引擎直接 usage 报错；留空时给一条无害的默认，避免小白一生成就失败
  const neg = (o.negativePrompt ?? '').replace(/[\r\n]+/g, ' ').trim() || (cfg > 1 ? '低质量, 模糊, 畸形' : '')
  // 加速：MOSS 文生图用 t2i spectrum + 跳层 22，参考改图用官方编辑预设 spectrum，局部重绘关闭（避免与遮罩重绘冲突）
  const spectrum = mode === 'edit' ? (o.family.editSpectrum ?? o.family.spectrum) : mode === 't2i' ? o.family.spectrum : undefined
  const accel = mode !== 'inpaint' && o.accelerate !== false && !!spectrum
  const skipLayer = mode === 't2i' ? o.family.skipLayer : undefined
  // knots 跟步数绑定：默认步数走 knots，9 步细节强化档走 knots9；其余步数不传，避免曲线长度对不上
  const knots = o.family.knots && steps === o.family.steps
    ? o.family.knots
    : o.family.knots9 && steps === 9
      ? o.family.knots9
      : null
  // 参考图按家族预设上限（MOSS 1 / Krea 3 / Qwen 8）；局部重绘不使用参考图，超出截断并在日志说明
  const maxRefs = o.family.maxRefs || 8
  const allRefs = mode === 'inpaint' ? [] : (o.refs ?? []).filter(Boolean)
  const refPaths = allRefs.slice(0, maxRefs)
  if (allRefs.length > maxRefs) o.onLog?.(`[fork] ${o.family.label} 参考图最多 ${maxRefs} 张，超出部分已截断`)
  const denoise = Math.max(0.05, Math.min(1, Number.isFinite(Number(o.denoise)) ? Number(o.denoise) : 0.75))
  const outW = Math.max(64, Math.round(o.width / 16) * 16)
  const outH = Math.max(64, Math.round(o.height / 16) * 16)
  let maskSpec = isInpaint ? (o.maskPath as string) : ''
  if (isInpaint) {
    if (o.maskInvert) maskSpec += ':invert'
    if (Number(o.maskGrow) > 0) maskSpec += `:grow=${Math.round(Number(o.maskGrow))}`
    if (Number(o.maskFeather) > 0) maskSpec += `:feather=${Math.round(Number(o.maskFeather))}`
  }
  const args = [
    'render',
    '--models',
    o.modelsDir,
    '--checkpoint',
    ckptAbs,
    '--tokenizer',
    tokenizer,
    '--text-encoder',
    encoder,
    ...(quantFlag ? ['--quant', `dit=${quantFlag}`] : []),
    '--quant',
    'text=auto',
    '--sampler',
    (mode === 'edit' && o.family.editSampler) || o.family.sampler,
    '--steps',
    String(steps),
    ...(knots ? ['--knots', knots.join(',')] : []),
    '--cfg',
    String(cfg),
    ...(typeof o.family.shift === 'number' ? ['--shift', String(o.family.shift)] : []),
    ...(accel && spectrum ? ['--spectrum', spectrum] : []),
    ...(accel && typeof skipLayer === 'number' ? ['--skip-layer', String(skipLayer)] : []),
    '--width',
    String(outW),
    '--height',
    String(outH),
    '--seed',
    String(Number.isFinite(o.seed) && o.seed >= 0 ? Math.round(o.seed) : Math.floor(Math.random() * 2 ** 31)),
    '--vae',
    vae,
    ...(loraArgs),
    // 参考改图：--ref <绝对路径>，可重复传；局部重绘改用 --canvas + --mask + --denoise
    ...(isInpaint
      ? ['--canvas', o.canvasPath as string, '--mask', maskSpec, '--denoise', String(denoise)]
      : refPaths.flatMap((p) => ['--ref', p])),
    `--prompt=${o.prompt.replace(/[\r\n]+/g, ' ').trim()}`,
    ...(neg ? [`--prompt-neg=${neg}`] : []),
    '-o',
    out
  ]

  return new Promise<string>((resolve, reject) => {
    if (o.signal?.aborted) {
      reject(new Error('任务已取消'))
      return
    }
    const childEnv = { ...process.env }
    // fork 发行包自带一份静态 ffmpeg/ffprobe（约 260MB），与主包 tools/ffmpeg 重复。
    // 打包时会删掉 fork 目录内的副本；这里显式把引擎的媒体工具覆盖到主包版本，并加入 PATH。
    const bundledFfmpegDir = path.resolve(o.assetsDir, '..', '..', 'tools', 'ffmpeg', 'bin')
    const bundledFfmpeg = path.join(bundledFfmpegDir, 'ffmpeg.exe')
    const bundledFfprobe = path.join(bundledFfmpegDir, 'ffprobe.exe')
    if (existsSync(bundledFfmpeg)) {
      childEnv.TELA_FFMPEG = bundledFfmpeg
      childEnv.PATH = `${bundledFfmpegDir}${path.delimiter}${childEnv.PATH ?? ''}`
      if (existsSync(bundledFfprobe)) childEnv.TELA_FFPROBE = bundledFfprobe
    }

    // 排障开关：设 H3_FORK_DEBUG=1 时把真正下发的命令行打进任务日志，并落一份到 %APPDATA%\H3-Canvas\fork-argv.log
    if (process.env.H3_FORK_DEBUG) {
      o.onLog?.(`[args] ${args.join(' ')}`)
      try {
        appendFileSync(path.join(app.getPath('userData'), 'fork-argv.log'), `${new Date().toISOString()} ${args.join(' ')}\n`)
      } catch {
        // 日志落盘失败不影响生成
      }
    }
    let proc: ChildProcess
    try {
      proc = spawn(o.exe, args, { cwd: path.dirname(o.exe), windowsHide: true, env: childEnv })
    } catch (e) {
      reject(e instanceof Error ? e : new Error(String(e)))
      return
    }
    const stderr: string[] = []
    let settled = false
    // 进度条可能每秒刷新多次：节点事件可以高频更新，但文本日志按 3 秒或每 10% 收一条。
    let lastProgressLogAt = 0
    let lastProgressLogPct = -1
    // 实测 fork 引擎在管道下采样期间不输出任何步进（只在阶段结束打印一行），
    // 这里由父进程按耗时做心跳，避免节点一直停在启动的 6%、日志也一片空白。
    const startedAt = Date.now()
    const areaMP = (outW * outH) / 1_000_000
    const activeSteps = accel && spectrum ? steps * 0.6 : steps
    const estSec = Math.max(
      20,
      o.family.id === 'moss'
        ? 25 + activeSteps * 3.0 * Math.max(0.5, areaMP)
        : 18 + activeSteps * 1.5 * Math.max(0.5, areaMP)
    )
    let beatTimer: ReturnType<typeof setInterval> | null = null
    let lastBeatLogAt = 0
    const finish = (err: Error | null, png?: string): void => {
      if (settled) return
      settled = true
      if (beatTimer) {
        clearInterval(beatTimer)
        beatTimer = null
      }
      if (err) reject(err)
      else resolve(png as string)
    }
    const fmtClock = (sec: number): string => {
      const s = Math.max(0, Math.floor(sec))
      return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
    }
    const onLine = (chunk: string): void => {
      // tqdm 等进度条用 \r 在同一行刷新；只按 \n 切会把一整段刷新当成一条旧日志，百分比不更新。
      for (const raw of chunk.split(/\r\n|\n|\r/)) {
        const line = raw.trim()
        if (!line) continue

        // 只在像采样/进度条的行里认分数或百分号，避免把模型路径、日期等 a/b 文本误判成进度。
        const looksLikeProgress = /(?:step|sampl|denois|it\/s|s\/it|%\s*[|▏▎▍▌▋▊▉█▓▒░]|[█▓▒░]{2,})/i.test(line)
        if (!looksLikeProgress) {
          o.onLog?.(line)
          continue
        }

        const fraction = [...line.matchAll(/(\d+)\s*\/\s*(\d+)/g)].pop()
        const percent = line.match(/(\d+(?:\.\d+)?)\s*%/)
        let ratio: number | null = null
        let message = '采样中'

        if (fraction && Number(fraction[2]) > 1) {
          ratio = Number(fraction[1]) / Number(fraction[2])
          message = `采样 ${fraction[1]}/${fraction[2]}`
        } else if (percent) {
          ratio = Number(percent[1]) / 100
        }

        if (ratio === null || !Number.isFinite(ratio)) {
          // 像进度条但没有可解析数字（例如纯块状刷新）时不把整段控制字符灌进日志。
          continue
        }

        // 与 Studio 轮询口径一致：模型加载/编码占前 8%，采样最多映射到 96%，完成事件再补满 100%。
        const value = Math.min(0.96, 0.08 + Math.max(0, Math.min(1, ratio)) * 0.88)
        const pct = Math.round(value * 100)
        o.onProgress?.(value, message)

        const now = Date.now()
        const milestone = lastProgressLogPct < 0 || pct - lastProgressLogPct >= 10
        const timed = now - lastProgressLogAt >= 3000
        if (milestone || timed) {
          lastProgressLogAt = now
          lastProgressLogPct = pct
          o.onLog?.(`进度 ${pct}% · ${message}`)
        }
      }
    }
    proc.stderr?.setEncoding('utf8')
    proc.stderr?.on('data', (d: string) => {
      stderr.push(String(d))
      if (stderr.length > 400) stderr.shift()
      onLine(String(d))
    })
    proc.stdout?.setEncoding('utf8')
    proc.stdout?.on('data', (d: string) => onLine(String(d)))
    const onAbort = (): void => {
      try {
        proc.kill()
      } catch {
        /* 进程已退出 */
      }
    }
    o.signal?.addEventListener('abort', onAbort, { once: true })
    proc.on('error', (e) => finish(e instanceof Error ? e : new Error(String(e))))
    proc.on('close', (code) => {
      o.signal?.removeEventListener('abort', onAbort)
      if (o.signal?.aborted) return finish(new Error('任务已取消'))
      if (existsSync(out)) return finish(null, out)
      const head = stderr.join('').split(/\r?\n/).filter(Boolean).slice(0, 12).join('\n')
      finish(new Error(explainForkFailure(o, head, code)))
    })

    const modeLabel = mode === 'inpaint' ? '局部重绘' : mode === 'edit' ? '参考改图' : '文生图'
    o.onLog?.(
      `${o.family.label} ${modeLabel} · ${steps} 步 · ${outW}×${outH}（约 ${areaMP.toFixed(2)}MP）；采样期间引擎不输出步进，改由画布定时续时报进度`
    )
    if (o.onHeartbeat) {
      beatTimer = setInterval(() => {
        if (settled || o.signal?.aborted) return
        const elapsed = (Date.now() - startedAt) / 1000
        const frac = 1 - Math.exp(-elapsed / Math.max(25, estSec * 1.1))
        const value = Math.min(0.95, 0.07 + 0.88 * frac)
        const pct = Math.round(value * 100)
        const stage = elapsed < 20 ? '加载模型 / 编码提示词' : '采样中'
        const message = `${stage}（引擎无实时步进，已用 ${fmtClock(elapsed)}）`
        o.onHeartbeat?.(
          value,
          message,
          `运行中 ${fmtClock(elapsed)} · ${steps} 步 · ${outW}×${outH}（约 ${areaMP.toFixed(2)}MP）· ${stage}（约 ${pct}%）`
        )
      }, 3000)
    }
  })
}