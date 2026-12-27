import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { TelaImageRequest, TelaScan, TelaSwapRequest, TelaUpscaleRequest, TelaVideoRequest } from '../../shared/tela'
import { findModelFile, inferCkptRole, resolveAutoCheckpoint, resolveAutoLora, scanModelsDirect } from './directModels'

export interface DirectConfig {
  models_dir?: string
  extra_models_dirs?: string[]
  spill_dir?: string
  preview_mode?: string
  preview_fps?: number
  video_codec?: string
  video_preset?: string
  dit_quant?: string
  vae_video_dec_quant?: string
  vram_policy?: string
  vram_budget_mode?: string
  vram_budget_custom_gb?: number
  ram_budget_mode?: string
  gpu_limit?: number | string
  qkv_chunk?: string
  preload_codecs?: string
  spark?: string
  spectral?: string
  [k: string]: unknown
}

export interface CompileCtx {
  telaExe: string
  config: DirectConfig
  modelsDir: string
  extraDirs: string[]
  spillDir: string
  outDir: string
  outPath: string
  promptPath: string
  tempDir: string
  globalCli?: { qkvChunk?: string; preloadCodecs?: string }
}

const VIDEO_SIZE_MAP: Record<string, Record<string, string>> = {
  '0.1': { '16:9': '448x256', '21:9': '512x224', '9:16': '256x448', '4:3': '384x288', '3:4': '288x384', '1:1': '320x320' },
  '0.38': { '16:9': '832x480', '21:9': '928x416', '9:16': '480x832', '4:3': '704x544', '3:4': '544x704', '1:1': '608x608' },
  '0.4': { '16:9': '832x480', '21:9': '960x416', '9:16': '480x832', '4:3': '736x544', '3:4': '544x736', '1:1': '640x640' },
  '0.5': { '16:9': '928x544', '21:9': '1088x448', '9:16': '544x928', '4:3': '832x608', '3:4': '608x832', '1:1': '704x704' },
  '0.57': { '16:9': '1024x576', '21:9': '1120x480', '9:16': '576x1024', '4:3': '864x640', '3:4': '640x864', '1:1': '768x768' },
  '0.7': { '16:9': '1120x640', '21:9': '1280x544', '9:16': '640x1120', '4:3': '960x736', '3:4': '736x960', '1:1': '832x832' },
  '0.98': { '16:9': '1312x736', '21:9': '1504x640', '9:16': '736x1312', '4:3': '1152x864', '3:4': '864x1152', '1:1': '992x992' },
  '1.5': { '16:9': '1632x928', '21:9': '1856x800', '9:16': '928x1632', '4:3': '1408x1056', '3:4': '1056x1408', '1:1': '1216x1216' },
  '2.0': { '16:9': '1888x1056', '21:9': '2144x928', '9:16': '1056x1888', '4:3': '1632x1216', '3:4': '1216x1632', '1:1': '1408x1408' }
}

const IMAGE_SIZE_MAP: Record<string, Record<string, string>> = {
  '9:16': { '1mp': '736x1312', '2mp': '1088x1920', '4mp': '1536x2720', '6mp': '1856x3296', '8mp': '2144x3808', '12mp': '2592x4608', '16mp': '3072x5440' },
  '3:4': { '1mp': '864x1152', '2mp': '1248x1664', '4mp': '1728x2304', '6mp': '2112x2816', '8mp': '2432x3264', '12mp': '3008x4000', '16mp': '3456x4608' },
  '4:3': { '1mp': '1152x864', '2mp': '1664x1248', '4mp': '2304x1728', '6mp': '2816x2112', '8mp': '3264x2432', '12mp': '4000x3008', '16mp': '4608x3456' },
  '16:9': { '1mp': '1312x736', '2mp': '1920x1088', '4mp': '2560x1440', '6mp': '3296x1856', '8mp': '3840x2176', '12mp': '4608x2592', '16mp': '5120x2880' },
  '21:9': { '1mp': '1536x672', '2mp': '2176x928', '4mp': '3040x1312', '6mp': '3744x1600', '8mp': '4320x1856', '12mp': '5280x2272', '16mp': '6112x2624' },
  '1:1': { '1mp': '1024x1024', '2mp': '1408x1408', '4mp': '2048x2048', '6mp': '2464x2464', '8mp': '2816x2816', '12mp': '3456x3456', '16mp': '4096x4096' }
}

function snap32(n: number): number {
  return Math.max(256, Math.round(n / 32) * 32)
}

export function resolveVideoSize(aspect: string, mp: string, explicit = ''): string {
  if (explicit && /^\d+x\d+$/i.test(explicit)) return explicit
  let asp = (aspect || '16:9').trim()
  let mpKey = String(mp || '0.98').replace(/mp$/i, '').trim()
  if (asp === 'custom' || asp === 'auto' || mpKey === 'custom') {
    const m = /^(\d+)x(\d+)$/i.exec(explicit || (mpKey.includes('x') ? mpKey : ''))
    if (m) return `${snap32(Number(m[1]))}x${snap32(Number(m[2]))}`
    asp = '16:9'
    mpKey = '0.98'
  }
  const row = VIDEO_SIZE_MAP[mpKey] ?? VIDEO_SIZE_MAP['0.98']
  return row[asp] ?? row['16:9']
}

export function resolveImageSize(megapixels: string, aspect: string, explicit = ''): string {
  if (explicit && /^\d+x\d+$/i.test(explicit)) return explicit
  const mp = ['4mp', '8mp', '16mp'].includes((megapixels || '').toLowerCase()) ? megapixels.toLowerCase() : '4mp'
  const row = IMAGE_SIZE_MAP[aspect] ?? IMAGE_SIZE_MAP['16:9']
  return row[mp] ?? row['4mp']
}

export function secondsToH3Frames(seconds: number): number {
  const s = Math.max(1, Number(seconds) || 5)
  const k = Math.max(1, Math.round((s * 24 - 5) / 17))
  return k * 17 + 5
}

function num(v: unknown): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

function fmt(v: number): string {
  return String(Number(v.toFixed(6)))
}

function splitExtraArgs(raw: string): string[] {
  const out: string[] = []
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(raw))) out.push(m[1] ?? m[2] ?? m[3] ?? '')
  return out
}

function resolveRef(scan: TelaScan | null, ctx: CompileCtx, file: string): string {
  const raw = (file || '').trim()
  if (!raw || path.isAbsolute(raw)) return raw
  return findModelFile(scan, ctx.modelsDir, raw, ctx.extraDirs) || raw
}

/** 给安全模型文件的绝对路径加引号交给引擎（Windows 路径可能含空格） */
function pushFlag(args: string[], flag: string, value: string): void {
  if (value === undefined || value === null || value === '') return
  args.push(flag, value)
}

export function buildUpscalerSpec(
  scan: TelaScan | null,
  ctx: CompileCtx,
  opts: {
    upscaler?: string
    scale?: number
    quant?: string
    detail?: number
    interval?: number
    color_fix?: string
    tile?: number
    batch_size?: number
    overlap?: number
  }
): string {
  const raw = (opts.upscaler || 'off').trim()
  const low = raw.toLowerCase()
  if (!raw || low === 'off' || low === 'none') return ''
  const isRelay = /relayvsr/.test(low)
  const isSeed = /seedvr/.test(low)
  const wantX4 = /x4/.test(low) || Number(opts.scale) >= 4
  let base = raw
  if (low === 'relayvsr' || low === 'relayvsr-x2' || low === 'relayvsr_dynamic_x2') base = wantX4 ? 'relayvsr-x4' : 'relayvsr-x2'
  else if (low === 'relayvsr-x4' || low === 'relayvsr_dynamic_x4') base = 'relayvsr-x4'
  else if (low === 'seedvr2' || low === 'seedvr2-3b') base = 'seedvr2-3b'
  else if (low === 'seedvr2-7b') base = 'seedvr2-7b'
  else if (!path.isAbsolute(raw)) {
    const f = findModelFile(scan, ctx.modelsDir, raw, ctx.extraDirs)
    if (f && fs.existsSync(f)) base = f.replace(/\\/g, '/')
  }
  const parts = [base]
  if (isRelay) {
    // RelayVSR 权重自带倍率：x2 / x4 由 base 决定
  } else if (isSeed && Number(opts.scale) > 0 && Math.abs(Number(opts.scale) - 2) > 1e-3) {
    parts.push(`x${fmt(Number(opts.scale))}`)
  }
  if ((opts.quant || '').toLowerCase() === 'bf16' && !/int8/i.test(base)) parts.push('quant=bf16')
  if (isRelay) {
    const det = opts.detail ?? 1
    if (Math.abs(det - 1) > 1e-3) parts.push(`detail=${fmt(det)}`)
    const iv = opts.interval ?? 15
    if (iv >= 1 && iv !== 15) parts.push(`interval=${iv}`)
  } else {
    const cf = (opts.color_fix || 'lab').toLowerCase()
    if (['wavelet', 'adain', 'off'].includes(cf)) parts.push(`color-fix=${cf}`)
    const bs = Number(opts.batch_size || 0)
    if (bs > 1) {
      let b = Math.max(1, Math.round(bs))
      if ((b - 1) % 4 !== 0) b = Math.floor((b - 1) / 4 + 1) * 4 + 1
      parts.push(`batch=${b}`)
    }
    const ov = Number(opts.overlap ?? 2)
    if (ov !== 2) parts.push(`overlap=${Math.max(0, Math.round(ov))}`)
    const tile = Number(opts.tile || 0)
    if (tile >= 64) parts.push(`tile=${Math.round(tile / 16) * 16}`)
  }
  return parts.join(':')
}

export function buildLatentUpscalerSpec(
  scan: TelaScan | null,
  ctx: CompileCtx,
  opts: {
    latent_upscaler?: string
    mode?: string
    s1?: number
    s2?: number
    split_sigma?: number
    denoise?: number
    scale?: number
    size?: string
    steps?: number
    sampler?: string
  }
): string {
  const raw = (opts.latent_upscaler || 'off').trim()
  const low = raw.toLowerCase()
  if (!raw || low === 'off' || low === 'none') return ''
  let base = raw
  if (!/\.(safetensors|pt|pth)$/i.test(raw) && !/x$/i.test(raw)) {
    const f = findModelFile(scan, ctx.modelsDir, raw, ctx.extraDirs)
    if (f && fs.existsSync(f)) base = f.replace(/\\/g, '/')
  }
  const parts = [base]
  const mode = (opts.mode || 'split').toLowerCase()
  if (mode === 'split' && (Number(opts.s1) > 0 || Number(opts.s2) > 0)) {
    parts.push(`${Math.round(Number(opts.s1) || 0)}+${Math.round(Number(opts.s2) || 0)}`)
  } else if (mode !== 'split' && Number(opts.denoise) > 0 && Math.abs(Number(opts.denoise) - 0.45) > 1e-4) {
    parts.push(`denoise=${fmt(Number(opts.denoise))}`)
  }
  if (Number(opts.split_sigma) > 0 && mode === 'split') parts.push(`split=${fmt(Number(opts.split_sigma))}`)
  if (Number(opts.steps) > 0) parts.push(`steps=${Math.min(2, Math.round(Number(opts.steps)))}`)
  if (opts.sampler && opts.sampler !== 'auto') parts.push(`sampler=${opts.sampler}`)
  if (opts.size && /^\d+x\d+$/i.test(opts.size)) parts.push(`size=${opts.size}`)
  else if (Number(opts.scale) > 0 && Math.abs(Number(opts.scale) - 2) > 1e-3) parts.push(`x${fmt(Number(opts.scale))}`)
  return parts.join(':')
}

function pushGlobalTuning(args: string[], body: Record<string, unknown>, ctx: CompileCtx): void {
  const cfg = ctx.config
  const spill = String(cfg.spill_dir || ctx.spillDir || '').trim()
  if (spill) pushFlag(args, '--spill-dir', spill)
  const vbm = String(cfg.vram_budget_mode || '').toLowerCase()
  if (body.vram_budget) pushFlag(args, '--vram-budget', String(body.vram_budget))
  else if (vbm && vbm !== 'unlimited' && vbm !== 'auto') {
    const gb = Number(cfg.vram_budget_custom_gb)
    if (gb > 0) pushFlag(args, '--vram-budget', `${fmt(gb)}gb`)
  }
  const rbm = String(cfg.ram_budget_mode || '').toLowerCase()
  if (body.ram_budget) {
    pushFlag(args, '--ram-budget', String(body.ram_budget))
  } else if (rbm === 'custom') {
    const gb = Number(cfg.ram_budget_custom_gb)
    if (gb >= 4) pushFlag(args, '--ram-budget', Math.abs(gb - Math.round(gb)) < 0.05 ? `${Math.round(gb)}gb` : `${Math.max(4096, Math.floor((gb * 1024) / 100) * 100)}mb`)
  } else if (!rbm || rbm === 'auto') {
    // 16GB 机型上 Tela 默认预留约 12.5% 内存（约 2GB），12 秒 2MP 视频在最后一帧解码时需要约 1.64GB，会被余量校验拦下。
    // 小内存机型 auto 模式收紧预留到约 1GB，避免 Diff 采样 30 分钟后才在解码阶段失败。
    const totalGb = os.totalmem() / 1024 ** 3
    if (totalGb >= 8 && totalGb < 20) pushFlag(args, '--ram-budget', `${Math.max(4, Math.floor(totalGb - 0.5))}gb`)
  }
  const gl = body.gpu_limit ?? cfg.gpu_limit
  const glText = String(gl ?? '').trim().toLowerCase()
  if (glText && glText !== 'off' && glText !== 'auto' && glText !== '0' && Number(glText.replace('%', '')) > 0) {
    pushFlag(args, '--gpu-limit', glText.endsWith('%') ? glText : glText)
  }
  const qkv = String(ctx.globalCli?.qkvChunk || body.qkv_chunk || cfg.qkv_chunk || 'auto').trim() || 'auto'
  pushFlag(args, '--qkv-chunk', qkv)
  const preload = String(ctx.globalCli?.preloadCodecs || body.preload_codecs || cfg.preload_codecs || 'off').trim() || 'off'
  pushFlag(args, '--preload-codecs', preload)
  const cudaGraph = String(body.cuda_graph || cfg.cuda_graph || 'auto').trim() || 'auto'
  pushFlag(args, '--cuda-graph', cudaGraph)
  if (body.refiner_residency) pushFlag(args, '--refiner-residency', String(body.refiner_residency))
  // 窗口 / 缓存 / 预测器
  const wm = String(body.window_mode ?? '').toLowerCase()
  if (wm && wm !== 'off' && wm !== 'auto') {
    if (body.window_frames !== undefined) pushFlag(args, '--window-frames', String(body.window_frames))
    if (body.window_overlap !== undefined) pushFlag(args, '--window-overlap', String(body.window_overlap))
    if (body.window_rope) pushFlag(args, '--window-rope', String(body.window_rope))
    if (body.window_blend) pushFlag(args, '--window-blend', String(body.window_blend))
  } else if (wm === 'off') {
    args.push('--window-frames', '0')
  }
  for (const key of ['step_cache', 'ref_cache', 'ref_tokens', 'ref_vlm_drop', 'ref_mask', 'guidance', 'slg', 'shift'] as const) {
    if (key === 'ref_tokens' && body.use_codecopsd) continue
    const v = (body as Record<string, unknown>)[key]
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      pushFlag(args, `--${key.replace(/_/g, '-')}`, String(v))
    }
  }
  if (body.spark_reblock_reuse) pushFlag(args, '--spark-reblock-reuse', String(body.spark_reblock_reuse))
}

function pushQuant(args: string[], body: Record<string, unknown>, ctx: CompileCtx, ckpt: string, kind: 'video' | 'image' | 'swap'): void {
  const cfg = ctx.config
  const lowCkpt = ckpt.toLowerCase()
  const autoDit = /int4|w4a|nvfp4/.test(lowCkpt) ? (/nvfp4/.test(lowCkpt) ? 'nvfp4' : (/w4a8/.test(lowCkpt) ? 'w4a8' : 'w4a8')) : /bf16/.test(lowCkpt) ? 'bf16' : 'int8'
  const ditValid = ['bf16', 'int8', 'w4a4', 'w4a8', 'nvfp4', 'nvfp4a8']
  const rawDit = String(body.dit_quant ?? cfg.dit_quant ?? '').trim().toLowerCase()
  const dit = ditValid.includes(rawDit) ? rawDit : autoDit
  if (dit) args.push('--quant', `dit=${dit}`)
  const attn = String(body.attn_quant ?? '').trim().toLowerCase()
  if (['fp4', 'fp8', 'int8'].includes(attn)) args.push('--quant', `attn=${attn}`)
  const decValid = ['int8', 'int8:bf16', 'int4', 'fp16']
  const rawDec = String(body.vae_dec_quant ?? cfg.vae_video_dec_quant ?? '').trim().toLowerCase()
  const dec = decValid.includes(rawDec) ? rawDec : 'int8'
  if (kind !== 'image' || true) {
    if (dec) args.push('--quant', `vae-video-dec=${dec}`)
  }
  const enc = String(body.vae_enc_quant ?? '').trim().toLowerCase()
  if (enc === 'int8' || enc === 'fp16') args.push('--quant', `vae-video-enc=${enc}`)
  const textQuant = String(body.text_quant ?? '').trim().toLowerCase()
  if (['auto', 'int8', 'int4', 'w4a8', 'w4a16', 'nvfp4', 'nvfp4a8', 'bf16'].includes(textQuant)) args.push('--quant', `text=${textQuant}`)
}

function pushLoras(args: string[], scan: TelaScan | null, ctx: CompileCtx, body: Record<string, unknown>, finalLora: string, loraStrength: unknown): void {
  const pushOne = (file: string, strength: unknown, mode?: unknown): void => {
    if (!file || file === 'none') return
    const resolved = findModelFile(scan, ctx.modelsDir, file, ctx.extraDirs) || file
    let s = Number(strength)
    if (!Number.isFinite(s)) s = 1
    const parts = [resolved.replace(/\\/g, '/'), fmt(s)]
    if (typeof mode === 'string' && mode.trim()) parts.push(mode.trim())
    args.push('--lora', parts.join(':'))
  }
  if (finalLora) pushOne(finalLora, loraStrength ?? body.lora_strength ?? 1, body.lora_mode)
  const lora2 = String(body.lora2 || '').trim()
  if (lora2 && lora2 !== 'none') pushOne(lora2, body.lora2_strength ?? 1, body.lora_mode)
  const extras = Array.isArray(body.extra_loras) ? (body.extra_loras as Array<Record<string, unknown>>) : []
  const seen = new Set<string>()
  const mainName = path.basename(finalLora || '').toLowerCase()
  if (mainName) seen.add(mainName)
  for (const ex of extras) {
    const f = typeof ex?.file === 'string' ? ex.file : ''
    if (!f) continue
    const base = path.basename(f).toLowerCase()
    if (seen.has(base)) continue
    seen.add(base)
    pushOne(f, ex.strength, ex.mode)
  }
}

function pushSampling(args: string[], body: Record<string, unknown>, kind: 'video' | 'image' | 'swap', config?: DirectConfig): void {
  const sampler = String(body.sampler || 'auto')
  if (sampler && sampler !== 'auto') pushFlag(args, '--sampler', sampler)
  const knots = String(body.knots || '').trim()
  if (knots) {
    args.push('--knots', knots)
  } else if (num(body.steps) > 0) {
    args.push('--steps', String(Math.round(num(body.steps))))
  }
  if (body.cfg !== undefined && Number.isFinite(Number(body.cfg))) {
    const cfgv = Number(body.cfg)
    if (cfgv > 0) args.push('--cfg', fmt(cfgv))
  }
  if (body.spectral !== undefined && String(body.spectral).trim() !== '') {
    const sp = String(body.spectral).trim()
    if (sp === 'off' || sp === 'none') args.push('--spectral', 'off')
    else args.push('--spectral', sp.startsWith('speed') || sp.startsWith('on') ? sp : `on:${sp}`)
  }
  if (body.spark_mode !== undefined && String(body.spark_mode) !== '') {
    const sm = String(body.spark_mode).trim().toLowerCase()
    if (sm === 'off') args.push('--spark', 'off')
    else if (sm === 'on' || sm === 'auto') args.push('--spark', 'on')
  } else if (kind !== 'image') {
    // 与 Studio 一致：vram_policy=quality 时默认不强行开 spark，其余档位默认开
    const policy = String(config?.vram_policy || 'auto').toLowerCase()
    if (policy !== 'quality') args.push('--spark', 'on')
  }
}

function refmodSpec(scan: TelaScan | null, ctx: CompileCtx, item: Record<string, unknown>): string {
  const nameRaw = String(item.name || item.path || '').trim()
  if (!nameRaw) return ''
  const name = resolveRef(scan, ctx, nameRaw).replace(/\\/g, '/') || nameRaw
  const strength = Math.max(0, Math.min(1, Number.isFinite(Number(item.strength)) ? Number(item.strength) : 1))
  const copies = Math.max(1, Math.min(10, Math.round(Number.isFinite(Number(item.copies)) ? Number(item.copies) : 1)))
  return `${name}:${fmt(strength)}:${copies}`
}

function pushAdvanced(args: string[], body: Record<string, unknown>, scan: TelaScan | null, ctx: CompileCtx, opts: { allowUpscaler?: boolean } = {}): void {
  // refmods
  const refmods = Array.isArray(body.refmods) ? (body.refmods as Array<Record<string, unknown>>) : []
  for (const rm of refmods) {
    const spec = refmodSpec(scan, ctx, rm)
    if (spec) args.push('--refmod', spec)
  }
  // dials
  const dials = Array.isArray(body.dials)
    ? (body.dials as unknown[])
    : typeof body.dials === 'string' && body.dials.trim()
      ? body.dials.split(/[\n,]/).map((s) => s.trim()).filter(Boolean)
      : []
  for (const d of dials) {
    const raw = String(d || '').trim()
    if (!raw) continue
    const pieces = raw.split(':')
    const head = findModelFile(scan, ctx.modelsDir, pieces[0], ctx.extraDirs) || pieces[0]
    args.push('--dial', [head.replace(/\\/g, '/'), ...pieces.slice(1)].join(':'))
  }
  // dwd
  if (body.dwd_adapter) {
    const file = findModelFile(scan, ctx.modelsDir, String(body.dwd_adapter), ctx.extraDirs) || String(body.dwd_adapter)
    pushFlag(args, '--dwd-adapter', file.replace(/\\/g, '/'))
  }
  // upscaler
  if (opts.allowUpscaler !== false) {
    const spec = buildUpscalerSpec(scan, ctx, {
      upscaler: String(body.upscaler || 'off'),
      scale: Number(body.upscaler_scale ?? 2),
      quant: String(body.upscaler_quant || 'int8'),
      detail: body.upscaler_detail !== undefined ? Number(body.upscaler_detail) : 1,
      interval: body.upscaler_interval !== undefined ? Number(body.upscaler_interval) : 15,
      color_fix: String(body.upscaler_color_fix || 'lab'),
      tile: Number(body.upscaler_tile || 0)
    })
    if (spec) args.push('--upscaler', spec)
  }
  // latent upscaler
  const lu = buildLatentUpscalerSpec(scan, ctx, {
    latent_upscaler: String(body.latent_upscaler || 'off'),
    mode: String(body.latent_upscaler_mode || 'split'),
    s1: num(body.latent_upscaler_s1),
    s2: num(body.latent_upscaler_s2),
    split_sigma: num(body.latent_upscaler_split_sigma),
    denoise: body.latent_upscaler_denoise !== undefined ? Number(body.latent_upscaler_denoise) : 0.45,
    scale: body.latent_upscaler_scale !== undefined ? Number(body.latent_upscaler_scale) : 2,
    size: body.latent_upscaler_size ? String(body.latent_upscaler_size) : '',
    steps: num(body.latent_upscaler_steps),
    sampler: body.latent_upscaler_sampler ? String(body.latent_upscaler_sampler) : ''
  })
  if (lu) args.push('--latent-upscaler', lu)
  // controlnet
  if (body.controlnet && String(body.controlnet) !== 'off' && String(body.controlnet) !== 'none') {
    const file = findModelFile(scan, ctx.modelsDir, String(body.controlnet), ctx.extraDirs) || String(body.controlnet)
    const strength = body.controlnet_strength !== undefined ? Number(body.controlnet_strength) : 1
    const start = body.controlnet_start !== undefined ? Number(body.controlnet_start) : 0
    const end = body.controlnet_end !== undefined ? Number(body.controlnet_end) : 1
    args.push('--controlnet', `${file.replace(/\\/g, '/')}:${fmt(strength)}:${fmt(start)}:${fmt(end)}`)
    if (body.control_media) args.push('--control', String(body.control_media))
  }
  // extra_args
  if (body.extra_args) args.push(...splitExtraArgs(String(body.extra_args)))
}

function previewOpts(ctx: CompileCtx): { on: boolean; fps: number } {
  const mode = String(ctx.config.preview_mode || 'taeh3_24').trim().toLowerCase()
  if (!mode || mode === 'off' || mode === 'none' || mode === '0') return { on: false, fps: 24 }
  const cfgFpsRaw = Number(ctx.config.preview_fps || 24)
  const cfgFps = Number.isFinite(cfgFpsRaw) && cfgFpsRaw > 0 ? cfgFpsRaw : 24
  let fps: number
  if (mode === 'auto' || mode === 'linear') {
    fps = cfgFps
  } else {
    // taeh3_24 → 24，taeh3_12 → 12；不要用 /(\d{1,3})/ 误抓 “taeh3” 里的 3
    const m = /(?:^|[^a-z0-9])(\d{1,3})(?:fps)?$/.exec(mode) || /fps\s*[=:]?\s*(\d{1,3})/.exec(mode)
    fps = m ? Number(m[1]) : cfgFps
  }
  if (!Number.isFinite(fps) || fps <= 0) fps = cfgFps
  return { on: true, fps: Math.max(1, Math.min(30, fps)) }
}

/** 对齐 Studio：h264_nvenc 且未显式配置 preset 时默认 p4，其他编码器不塞 NVENC 预设 */
function pushVideoCodecFlags(args: string[], ctx: CompileCtx): void {
  const codec = String(ctx.config.video_codec || 'h264_nvenc')
  args.push('--video-codec', codec)
  const preset = String(ctx.config.video_preset || '').trim()
  if (preset) args.push('--video-preset', preset)
  else if (codec === 'h264_nvenc') args.push('--video-preset', 'p4')
}

function pushOutput(args: string[], ctx: CompileCtx, outPath: string, promptPath: string, preview: { on: boolean; fps?: number }): void {
  if (preview.on) args.push('--preview', `on:fps=${Math.max(1, Math.round(preview.fps || 24))}`)
  else args.push('--preview', 'off')
  pushFlag(args, '--prompt', `@${promptPath}`)
  args.push('-o', outPath)
}

export interface CompiledPlan {
  cmd: string[]
  effective: Record<string, unknown>
}

export function compileVideoPlan(body: TelaVideoRequest, ctx: CompileCtx): CompiledPlan {
  const raw = body as unknown as Record<string, unknown>
  const scan = scanModelsDirect({ modelsDir: ctx.modelsDir, extraDirs: ctx.extraDirs })
  const submode = String(body.video_submode || 'standard')
  let preferRole: 'fl2va' | 'ref2va' | 'remake_swap' | 'remake_edit' = 'ref2va'
  if (submode === 'fl2va') preferRole = 'fl2va'
  const reqCkpt = String(raw.checkpoint || 'auto')
  const ckpt = resolveAutoCheckpoint(scan, reqCkpt, preferRole, ctx.modelsDir, ctx.extraDirs)
  const reqLora = String(raw.lora ?? 'none')
  const lora = reqLora === '' || reqLora === 'auto' ? resolveAutoLora(scan, 'auto', ckpt, preferRole, ctx.modelsDir, ctx.extraDirs) : resolveAutoLora(scan, reqLora, ckpt, preferRole, ctx.modelsDir, ctx.extraDirs)

  const args: string[] = [ctx.telaExe, 'render']
  args.push('--checkpoint', ckpt.replace(/\\/g, '/'))
  const imageRole = inferCkptRole(ckpt) === 'image'
  if (imageRole) {
    const iv = raw.image_vae ? resolveRef(scan, ctx, String(raw.image_vae)).replace(/\\/g, '/') : 'auto'
    args.push('--image-vae', iv)
  }
  pushQuant(args, raw, ctx, ckpt, submode === 'inpaint' ? 'image' : 'video')
  pushLoras(args, scan, ctx, raw, lora, raw.lora_strength)
  pushGlobalTuning(args, raw, ctx)
  // 采样参数缺省时按加速 LoRA 路线补齐（pika 8step = euler/8；无 LoRA = euler/25），避免引擎按 25 步跑加速权重
  {
    const loraLow = lora.toLowerCase()
    const sampling: Record<string, unknown> = { ...raw }
    if (num(sampling.steps) <= 0 && !String(sampling.knots || '').trim()) {
      if (/pika/.test(loraLow)) sampling.steps = /8step|8_step|turbo_8/.test(loraLow) ? 8 : 6
      else if (/lightx2v/.test(loraLow)) sampling.steps = /4step/.test(loraLow) ? 4 : 8
      else if (/anyflow2|dwd/.test(loraLow)) sampling.steps = 4
      else if (!lora) sampling.steps = 25
    }
    const sp = String(sampling.sampler || 'auto').trim().toLowerCase()
    if (!sp || sp === 'auto') sampling.sampler = 'euler'
    pushSampling(args, sampling, 'video', ctx.config)
  }

  const size = resolveVideoSize(String(body.aspect || '16:9'), String(body.mp || '0.98'), String(raw.size || ''))
  args.push('--size', size)
  const seconds = Number(body.seconds) || 5
  const frames = secondsToH3Frames(seconds)
  args.push('--frames', String(frames))
  const audioArg = (() => {
    const am = String(body.audio_mode || (submode === 'inpaint' ? 'none' : 'generate'))
    if (am === 'custom_file') return body.audio_file || 'generate'
    if (am === 'off' || am === 'none') return 'none'
    return am
  })()
  args.push('--audio', audioArg)
  args.push('--crf', String(Math.max(0, Math.min(51, Math.round(num(raw.crf ?? 16))))))
  args.push('--pix-fmt', String(raw.pix_fmt || 'yuv420p'))
  pushVideoCodecFlags(args, ctx)
  args.push('--seed', String(Number.isFinite(Number(body.seed)) ? Math.round(Number(body.seed)) : -1))

  if (Number(body.cfg || 1) > 1 && body.prompt_neg) args.push('--prompt-neg', `@${ctx.tempDir}/neg.txt`)

  // 参考素材
  const refItems = Array.isArray(body.ref_items)
    ? body.ref_items.filter((x): x is string => typeof x === 'string' && x.trim() !== '')
    : []
  const pushRef = (p: string): void => {
    const t = p.trim()
    if (t) args.push('--ref', t)
  }
  if (submode === 'dub') {
    if (body.dub_video) args.push('--dub', String(body.dub_video))
  } else if (submode === 'extend') {
    if (body.extend_clip) {
      let spec = String(body.extend_clip)
      if (Number(body.extend_frames) > 0) spec += `:${Math.round(Number(body.extend_frames))}`
      if (body.extend_at !== undefined && Number(body.extend_at) >= 0) spec += `:at=${Math.round(Number(body.extend_at))}`
      if (body.extend_no_audio) spec += ':no-audio'
      if (body.extend_soft) spec += ':soft'
      args.push('--extend', spec)
    }
  } else if (submode === 'fl2va') {
    if (body.first_frame) args.push('--first-frame', String(body.first_frame))
    if (body.last_frame) args.push('--last-frame', String(body.last_frame))
    for (const r of refItems) pushRef(r)
  } else if (submode === 'inpaint') {
    if (body.canvas_path) args.push('--canvas', String(body.canvas_path))
    if (body.mask_path) {
      let ms = String(body.mask_path)
      if (body.mask_invert) ms += ':invert'
      if (Number(body.mask_grow) > 0) ms += `:grow=${Math.round(Number(body.mask_grow))}`
      if (Number(body.mask_feather) > 0) ms += `:feather=${Math.round(Number(body.mask_feather))}`
      args.push('--mask', ms)
    }
    if (raw.denoise !== undefined) args.push('--denoise', fmt(Math.max(0.01, Math.min(1, Number(raw.denoise)))))
    if (raw.diff_diffusion) args.push('--diff-diffusion', String(raw.diff_diffusion))
    if (raw.facefix) args.push('--facefix')
    for (const r of refItems) pushRef(r)
    if (body.ref_image && !refItems.length) pushRef(String(body.ref_image))
  } else if (submode === 'shots') {
    for (const r of refItems) pushRef(r)
    if (body.ref_image && !refItems.length) pushRef(String(body.ref_image))
    if (body.first_frame) args.push('--first-frame', String(body.first_frame))
    if (body.last_frame) args.push('--last-frame', String(body.last_frame))
    const shotsPath = path.join(ctx.tempDir, 'shots.json')
    fs.writeFileSync(shotsPath, JSON.stringify(body.shots ?? [], null, 2), 'utf8')
    args.push('--shots', `@${shotsPath}`)
    if (body.shots_follow_first === false) {
      // 引擎逐镜继承首镜参数为默认；关闭时按镜独立档位，由各镜自带字段
    }
  } else {
    // standard / multiref
    for (const r of refItems) pushRef(r)
    if (!refItems.length && body.ref_image) pushRef(String(body.ref_image))
    // Studio 的 multiref 分支会显式下发首尾帧；直连链路不能丢（软首帧仍由 extra_args 追加）
    if (body.first_frame) args.push('--first-frame', String(body.first_frame))
    if (body.last_frame) args.push('--last-frame', String(body.last_frame))
  }

  pushAdvanced(args, raw, scan, ctx)
  pushOutput(args, ctx, ctx.outPath, ctx.promptPath, previewOpts(ctx))
  return { cmd: args, effective: { checkpoint: ckpt, lora, size, frames, submode } }
}

export function compileImagePlan(body: TelaImageRequest, ctx: CompileCtx): CompiledPlan {
  const raw = body as unknown as Record<string, unknown>
  const scan = scanModelsDirect({ modelsDir: ctx.modelsDir, extraDirs: ctx.extraDirs })
  const isInpaint = raw.image_submode === 'inpaint' || (!!raw.canvas_path && !!raw.mask_path)
  // 静帧局部重绘在 Tela 里走 Ref2VA + Pika LoRA，不能用 PDD H3-Image 底模
  const preferRole: 'image' | 'ref2va' = isInpaint ? 'ref2va' : 'image'
  const ckpt = resolveAutoCheckpoint(scan, isInpaint ? 'auto' : String(raw.checkpoint || 'auto'), preferRole, ctx.modelsDir, ctx.extraDirs)
  const lora = resolveAutoLora(scan, String(raw.lora ?? 'none'), ckpt, preferRole, ctx.modelsDir, ctx.extraDirs)
  const args: string[] = [ctx.telaExe, 'render']
  args.push('--checkpoint', ckpt.replace(/\\/g, '/'))
  if (inferCkptRole(ckpt) === 'image') {
    args.push('--image-vae', raw.image_vae ? resolveRef(scan, ctx, String(raw.image_vae)).replace(/\\/g, '/') : 'auto')
  }
  pushQuant(args, raw, ctx, ckpt, 'image')
  pushLoras(args, scan, ctx, raw, lora, raw.lora_strength)
  pushGlobalTuning(args, raw, ctx)
  pushSampling(args, raw, 'image', ctx.config)
  const size = resolveImageSize(String(body.megapixels || '4mp'), String(body.aspect || '16:9'), String(raw.size || ''))
  args.push('--size', size)
  args.push('--frames', '1')
  args.push('--audio', 'none')
  args.push('--seed', String(Number.isFinite(Number(body.seed)) ? Math.round(Number(body.seed)) : -1))
  if (Number(body.cfg || 1) > 1 && body.prompt_neg) args.push('--prompt-neg', `@${ctx.tempDir}/neg.txt`)

  const refImages = Array.isArray(raw.ref_images) ? raw.ref_images : []
  const refList = refImages.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
  for (const r of refList) args.push('--ref', r)
  if (!refList.length && body.ref_image) args.push('--ref', String(body.ref_image))
  if (isInpaint) {
    if (raw.canvas_path) args.push('--canvas', String(raw.canvas_path))
    if (raw.mask_path) {
      let ms = String(raw.mask_path)
      if (raw.mask_invert) ms += ':invert'
      if (Number(raw.mask_grow) > 0) ms += `:grow=${Math.round(Number(raw.mask_grow))}`
      if (Number(raw.mask_feather) > 0) ms += `:feather=${Math.round(Number(raw.mask_feather))}`
      args.push('--mask', ms)
    }
    const dn = raw.denoise !== undefined ? Number(raw.denoise) : 0.75
    args.push('--denoise', fmt(Math.max(0.01, Math.min(1, dn))))
    if (raw.facefix) args.push('--facefix')
    if (raw.diff_diffusion) args.push('--diff-diffusion', String(raw.diff_diffusion))
  }
  pushAdvanced(args, raw, scan, ctx)
  pushOutput(args, ctx, ctx.outPath, ctx.promptPath, { on: false })
  return { cmd: args, effective: { checkpoint: ckpt, lora, size } }
}

export function compileSwapPlan(body: TelaSwapRequest, ctx: CompileCtx): CompiledPlan {
  const raw = body as unknown as Record<string, unknown>
  const scan = scanModelsDirect({ modelsDir: ctx.modelsDir, extraDirs: ctx.extraDirs })
  const engine = String(raw.swap_engine || 'ref2va').toLowerCase()
  const isRemake = engine === 'viggle_swap' || engine === 'viggle_edit'
  const preferRole = engine === 'viggle_edit' ? 'remake_edit' : engine === 'viggle_swap' ? 'remake_swap' : 'ref2va'
  const reqCkpt = String(raw.checkpoint || 'auto')
  const ckpt = isRemake
    ? resolveAutoCheckpoint(scan, reqCkpt, preferRole, ctx.modelsDir, ctx.extraDirs)
    : resolveAutoCheckpoint(scan, reqCkpt, 'ref2va', ctx.modelsDir, ctx.extraDirs)
  const lora = isRemake ? '' : resolveAutoLora(scan, String(raw.lora ?? 'auto'), ckpt, 'ref2va', ctx.modelsDir, ctx.extraDirs)
  const args: string[] = [ctx.telaExe, 'render']
  args.push('--checkpoint', ckpt.replace(/\\/g, '/'))
  if (raw.image_vae) args.push('--image-vae', resolveRef(scan, ctx, String(raw.image_vae)).replace(/\\/g, '/'))
  pushQuant(args, raw, ctx, ckpt, 'swap')
  pushLoras(args, scan, ctx, raw, lora, raw.lora_strength)
  pushGlobalTuning(args, isRemake ? { ...raw, step_cache: undefined } : raw, ctx)
  if (isRemake) {
    // Viggle Remake 固定 euler + cfg1 + 专用 sigma 曲线；步数/采样器/频谱不跟普通 H3 走
    args.push('--sampler', 'euler', '--cfg', '1.0')
    const rk = engine === 'viggle_edit'
      ? '1.0,0.983607,0.96,0.923077,0.857143,0.705882,0.0'
      : '1.0,0.990476,0.965243,0.923077,0.8,0.631579,0.0'
    args.push('--knots', String(raw.knots || rk))
    args.push('--spark', String(raw.spark_mode || 'on'))
  } else {
    pushSampling(args, raw, 'swap', ctx.config)
  }

  const aspect = String(body.aspect || 'auto')
  const mp = String(raw.mp || (isRemake ? '0.57' : '0.98'))
  const size = resolveVideoSize(aspect === 'auto' ? '9:16' : aspect, mp, String(raw.size || ''))
  args.push('--size', size)
  const duration = Number(raw.duration || raw.seconds) || (raw.duration_mode === 'preview_5s' ? 5 : 15)
  const frames = isRemake ? Math.max(1, Math.round(duration * 24)) : secondsToH3Frames(duration)
  args.push('--frames', String(frames))
  const audioRaw = String(body.audio_mode || 'auto').toLowerCase()
  const audio = audioRaw === 'auto' || audioRaw === 'forced' || audioRaw === '' ? 'forced' : audioRaw
  args.push('--audio', audio === 'off' ? 'none' : audio === 'custom_file' ? (String(raw.audio_file || '') || 'generate') : audio)
  args.push('--crf', String(Math.max(0, Math.min(51, Math.round(num(raw.crf ?? 16))))))
  args.push('--pix-fmt', String(raw.pix_fmt || 'yuv420p'))
  pushVideoCodecFlags(args, ctx)
  args.push('--seed', String(Number.isFinite(Number(body.seed)) ? Math.round(Number(body.seed)) : -1))
  if (Number(body.cfg || 1) > 1 && body.prompt_neg) args.push('--prompt-neg', `@${ctx.tempDir}/neg.txt`)

  const pinsRaw = raw.pins !== undefined ? String(raw.pins).trim() : ''
  if (isRemake) args.push('--remake', 'on')
  if (isRemake && pinsRaw) {
    args.push('--pins', pinsRaw)
    const ku = raw.keyframe_until !== undefined && Number.isFinite(Number(raw.keyframe_until)) ? Number(raw.keyframe_until) : 0.9
    args.push('--keyframe-until', fmt(Math.max(0, Math.min(1, ku))))
  }

  // 换人参考图顺序：role_image 在前，extra_ref_images 随后；token 上限按 Studio 口径收紧
  const withMp = (p: string, mp: string): string => {
    const t = p.trim()
    if (!t) return t
    if (/\.[a-z0-9]{2,5}:\S+$/i.test(t)) return t // 已有 :0.5mp / :match 等修饰
    return `${t}:${mp}`
  }
  const refs: string[] = []
  const extraImgs = Array.isArray(body.extra_ref_images) ? body.extra_ref_images.filter(Boolean) : []
  const imgCap = extraImgs.length ? '0.6mp' : '0.92mp'
  if (body.role_image) refs.push(withMp(String(body.role_image), imgCap))
  for (const r of extraImgs) refs.push(isRemake ? String(r) || '' : withMp(String(r) || '', '0.5mp'))
  const guideRaw = body.guide_video ? String(body.guide_video).trim() : ''
  // 参考视频精细度：与 Studio _resolve_guide_mp 同口径（默认 0.23 = 不写后缀；卡通 3D 0.46；Remake 0.28 或由 pins/分辨率决定省略）
  {
    const outMp = (parseInt(size.split('x')[0], 10) * parseInt(size.split('x')[1] || '0', 10)) / 1_000_000 || 0.98
    const gRaw = String(body.guide_mp || 'auto').trim().toLowerCase()
    let g: string
    if (gRaw === '1:1' || gRaw === 'full' || gRaw === 'native') {
      g = isRemake ? '' : fmt(Math.max(0.23, Math.min(2.0, outMp)))
    } else if (gRaw === '' || gRaw === 'auto') {
      if (isRemake) g = pinsRaw || outMp <= 0.45 ? '' : '0.28'
      else g = String(body.char_type || '') === 'cartoon_3d' ? '0.46' : '0.23'
    } else {
      const numG = Number(gRaw.replace(/mp$/, ''))
      if (Number.isFinite(numG) && numG >= 0.05 && numG <= 4.0) {
        g = isRemake ? String(numG) : Math.abs(numG - 0.23) < 1e-6 ? '' : String(numG)
      } else {
        g = isRemake ? '' : ''
      }
    }
    if (guideRaw) {
      const gSpec = g ? withMp(guideRaw, `${g}mp`) : guideRaw
      if (isRemake) {
        // Viggle Remake：引导视频在前（带体积档），随后角色 PNG 卡
        args.push('--ref', gSpec)
        for (const r of refs) if (r) args.push('--ref', r)
      } else {
        // Ref2VA 换人：角色图在前、额外参考图其次，引导视频殿后
        for (const r of refs) if (r) args.push('--ref', r)
        args.push('--ref', gSpec)
      }
    } else {
      for (const r of refs) if (r) args.push('--ref', r)
    }
  }
  if (raw.ref_mask) args.push('--ref-mask', String(raw.ref_mask))
  if (body.use_codecopsd) {
    const codec = (scan?.available_loras ?? []).find((n) => /codecopsd/i.test(n))
    if (codec) {
      args.push('--lora', `${resolveRef(scan, ctx, codec)}:1.0:ref`)
      args.push('--ref-tokens', 'codec')
    }
  } else if (body.ref_tokens && !String(body.ref_tokens).startsWith('pcrg')) {
    // full 以外的 codec/pcrg 由下方通用参数处理
  }
  pushAdvanced(args, raw, scan, ctx)
  pushOutput(args, ctx, ctx.outPath, ctx.promptPath, previewOpts(ctx))
  return { cmd: args, effective: { checkpoint: ckpt, lora, size, frames, swap_engine: engine } }
}

export function compileUpscalePlan(body: TelaUpscaleRequest, ctx: CompileCtx): CompiledPlan {
  const raw = body as unknown as Record<string, unknown>
  const scan = scanModelsDirect({ modelsDir: ctx.modelsDir, extraDirs: ctx.extraDirs })
  const args: string[] = [ctx.telaExe, 'render']
  const spec = buildUpscalerSpec(scan, ctx, {
    upscaler: String(body.upscaler || 'relayvsr-x2'),
    scale: Number(body.scale ?? 2),
    quant: String(body.quant || 'int8'),
    detail: body.detail !== undefined ? Number(body.detail) : 1,
    interval: body.interval !== undefined ? Number(body.interval) : 15,
    color_fix: String(body.color_fix || 'lab'),
    tile: Number(body.tile || 0),
    batch_size: Number(body.batch_size || 0),
    overlap: body.overlap !== undefined ? Number(body.overlap) : 2
  })
  if (!spec) throw new Error('未指定可用的超分模型')
  args.push('--upscaler', spec)
  {
    // 独立超分只接受显存/限流/溢出参数，不接受 DiT 专属的 qkv-chunk/preload-codecs/cuda-graph
    const cfg = ctx.config
    const spill = String(cfg.spill_dir || ctx.spillDir || '').trim()
    if (spill) args.push('--spill-dir', spill)
    if (raw.vram_budget) args.push('--vram-budget', String(raw.vram_budget))
    else {
      const vbm = String(cfg.vram_budget_mode || '').toLowerCase()
      if (vbm && vbm !== 'unlimited' && vbm !== 'auto') {
        const gb = Number(cfg.vram_budget_custom_gb)
        if (gb > 0) args.push('--vram-budget', `${fmt(gb)}gb`)
      }
    }
    const glText = String(raw.gpu_limit ?? cfg.gpu_limit ?? '').trim().toLowerCase()
    if (glText && glText !== 'off' && glText !== 'auto' && glText !== '0' && Number(glText.replace('%', '')) > 0) {
      args.push('--gpu-limit', glText)
    }
  }
  args.push('-i', String(body.input_path))
  args.push('--preview', 'off')
  const isVideoIn = /\.(mp4|mov|mkv|webm|avi)$/i.test(String(body.input_path))
  if (isVideoIn) {
    if (raw.crf !== undefined) args.push('--crf', String(Math.max(0, Math.min(51, Math.round(num(raw.crf))))))
    if (raw.pix_fmt) args.push('--pix-fmt', String(raw.pix_fmt))
    pushVideoCodecFlags(args, ctx)
  }
  if (raw.extra_args) args.push(...splitExtraArgs(String(raw.extra_args)))
  args.push('-o', ctx.outPath)
  return { cmd: args, effective: { upscaler: spec } }
}