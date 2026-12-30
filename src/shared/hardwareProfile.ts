import type { BackendStatus, GenDefaults, HardwareProfile } from './types'
import type { TelaSettingsBody } from './tela'

export type HardwareTier = HardwareProfile['tier']

export interface HardwareInput {
  gpuName?: string
  vramTotalGb?: number
  vramFreeGb?: number
  gpuCc?: number
  ramTotalGb?: number
  ramAvailGb?: number
  hasNvenc?: boolean
}

export interface HardwareRecommendation {
  profile: HardwareProfile
  gen: Partial<GenDefaults>
  telaSettings: Partial<TelaSettingsBody>
}

const nvidiaNameRe = /nvidia|rtx|gtx|quadro|tesla/i

/** 从 Tela 状态里取硬件画像；直连后端和官方 Studio 的 doctor 字段都能吃 */
export function collectHardwareInput(tela: BackendStatus | null): HardwareInput | null {
  const env = tela?.env
  const cfg = (tela?.config ?? {}) as Record<string, unknown>
  const doctor = (env?.doctor ?? {}) as Record<string, unknown>
  const gpus = env?.gpus ?? []
  const activeIndex = Number(env?.active_gpu_device ?? cfg.gpu_device ?? 0) || 0
  const gpu = gpus.find((g) => g.index === activeIndex) ?? gpus[0]
  const gpuName = String(gpu?.name ?? '').trim()
  const vramTotal = Number(doctor.vram_total_gb ?? env?.vram_presets?.vram_total_gb ?? gpu?.vram_total_gb ?? 0)
  const vramFree = Number(doctor.vram_free_gb ?? gpu?.vram_free_gb ?? 0)
  const gpuCc = Number(doctor.gpu_cc ?? gpu?.gpu_cc ?? 0)
  const ramTotal = Number(doctor.ram_total_gb ?? 0)
  const ramAvail = Number(doctor.ram_avail_gb ?? 0)
  if (!gpuName && !(vramTotal > 0) && !(ramTotal > 0)) return null
  return {
    gpuName,
    vramTotalGb: vramTotal > 0 ? Math.round(vramTotal * 10) / 10 : undefined,
    vramFreeGb: vramFree > 0 ? Math.round(vramFree * 10) / 10 : undefined,
    gpuCc: gpuCc > 0 ? gpuCc : undefined,
    ramTotalGb: ramTotal > 0 ? Math.round(ramTotal) : undefined,
    ramAvailGb: ramAvail > 0 ? Math.round(ramAvail) : undefined,
    hasNvenc: tela?.caps?.video_codec_nvenc !== false && nvidiaNameRe.test(gpuName)
  }
}

/** Tela 不可用时，用上次留下的画像重算（手动一键仍可用） */
export function hardwareInputFromProfile(profile?: HardwareProfile): HardwareInput | null {
  if (!profile) return null
  if (!profile.gpuName && !(profile.vramTotalGb > 0) && !(profile.ramTotalGb > 0)) return null
  return {
    gpuName: profile.gpuName,
    vramTotalGb: profile.vramTotalGb,
    gpuCc: profile.gpuCc,
    ramTotalGb: profile.ramTotalGb,
    hasNvenc: nvidiaNameRe.test(profile.gpuName)
  }
}

export function describeHardwareInput(input: HardwareInput | null): string {
  if (!input) return '未检测到可用显卡信息'
  const parts: string[] = []
  if (input.gpuName) parts.push(input.gpuName)
  if (input.vramTotalGb) parts.push(`${input.vramTotalGb}GB 显存`)
  if (input.ramTotalGb) parts.push(`${input.ramTotalGb}GB 内存`)
  if (input.gpuCc) parts.push(`算力 CC ${input.gpuCc}`)
  return parts.join(' · ') || '未检测到可用显卡信息'
}

function tierOf(vramGb: number): HardwareTier {
  if (vramGb >= 24) return 'ultra'
  if (vramGb >= 12) return 'high'
  if (vramGb >= 8) return 'mid'
  return 'low'
}

/** 按显存/算力/内存给出画布与 Tela 的推荐档位（不写死模型文件名，避免换模型后失效） */
export function recommendHardwareConfig(input: HardwareInput, now = Date.now()): HardwareRecommendation {
  const vram = Math.max(0, Number(input.vramTotalGb) || 0)
  const cc = Number(input.gpuCc) || 0
  const ram = Math.max(0, Number(input.ramTotalGb) || 0)
  const tier = tierOf(vram)
  const low = tier === 'low'
  const mid = tier === 'mid'
  const ultra = tier === 'ultra'
  const nvidia = input.hasNvenc ?? nvidiaNameRe.test(String(input.gpuName || ''))

  const videoMp = low ? (vram > 0 && vram <= 6 ? '0.4' : '0.5') : mid ? '0.98' : '2.0'
  const videoSeconds = ultra ? 10 : 5
  const attn = cc === 0 || cc >= 8 ? 'int8' : 'auto'
  const vramPolicy: TelaSettingsBody['vram_policy'] = low ? 'low_vram' : ultra ? 'quality' : 'auto'
  const budgetMode: TelaSettingsBody['vram_budget_mode'] = low || mid ? 'custom' : 'unlimited'
  const budgetGb = low
    ? Math.max(4, Math.floor(vram - 1))
    : mid
      ? Math.max(4, Math.floor(vram - 2))
      : 0
  const textQuant: TelaSettingsBody['text_quant'] = low || mid ? 'w4a8' : 'int8'
  const videoCodec: TelaSettingsBody['video_codec'] = nvidia ? 'h264_nvenc' : 'libx264'
  const videoPreset = nvidia ? 'p4' : 'medium'
  const vaeDec = low || mid ? 'int8' : 'int8:bf16'
  const spark = low ? 'auto' : 'on'

  const videoRecipe: Record<string, unknown> = {
    dit_quant: 'int8',
    attn_quant: attn,
    vae_enc_quant: 'int8',
    vae_dec_quant: vaeDec,
    cuda_graph: 'auto',
    swiglu_quant: 'on',
    spark_mode: spark,
    step_cache: 'off',
    spectral: 'off',
    ref_tokens: 'full',
    ref_vlm_drop: 'auto',
    ref_cache: 'off',
    guide_megapixels: 0.23,
    window_mode: 'auto',
    prefix_noise_aug: 0,
    crf: 15
  }
  const imageRecipe: Record<string, unknown> = {
    dit_quant: 'int8',
    attn_quant: attn,
    cuda_graph: 'auto',
    spectral: 'off'
  }

  const gen: Partial<GenDefaults> = {
    backend: 'tela',
    expertMode: true,
    videoSubmode: 'multiref',
    imageSubmode: 'standard',
    aspect: '16:9',
    mp: videoMp,
    seconds: videoSeconds,
    sampler: 'auto',
    steps: 0,
    cfg: 1,
    denoise: 0.75,
    batchCount: 1,
    batchSeedMode: 'random',
    recipeId: ''
  }

  const telaSettings: Partial<TelaSettingsBody> = {
    gpu_device: 0,
    vram_policy: vramPolicy,
    vram_budget_mode: budgetMode,
    vram_budget_custom_gb: budgetGb,
    ram_budget_mode: 'auto',
    ram_budget_custom_gb: 0,
    text_quant: textQuant,
    preview_mode: 'auto',
    gpu_limit: 0,
    video_codec: videoCodec,
    video_preset: videoPreset
  }

  const summaryParts = [
    `${videoMp}MP / ${videoSeconds}s`,
    `DiT int8`,
    `注意力 ${attn}`,
    `VAE 解码 ${vaeDec}`,
    `Spark ${spark === 'on' ? '开' : '自动'}`,
    'Step Cache 关',
    'Spectral 关',
    nvidia ? `NVENC ${videoPreset}` : `x264 ${videoPreset}`
  ]

  const profile: HardwareProfile = {
    autoApplied: true,
    appliedAt: now,
    gpuName: String(input.gpuName || '未知显卡'),
    vramTotalGb: vram,
    gpuCc: cc || undefined,
    ramTotalGb: ram,
    tier,
    summary: summaryParts.join(' · '),
    recipeParams: videoRecipe,
    imageRecipeParams: imageRecipe
  }

  return { profile, gen, telaSettings }
}

/** 节点自己填过的 recipeParams 优先；没填的项才用硬件推荐兜底 */
export function recipeParamsWithHardware(
  profile: HardwareProfile | undefined,
  nodeRecipe: unknown,
  kind: 'video' | 'image' | 'swap'
): Record<string, unknown> {
  const base = kind === 'video' ? profile?.recipeParams : kind === 'image' ? profile?.imageRecipeParams ?? profile?.recipeParams : undefined
  const own = nodeRecipe && typeof nodeRecipe === 'object' && !Array.isArray(nodeRecipe) ? (nodeRecipe as Record<string, unknown>) : {}
  const merged: Record<string, unknown> = { ...(base ?? {}), ...own }
  for (const key of Object.keys(merged)) {
    if (merged[key] === undefined) delete merged[key]
  }
  return merged
}