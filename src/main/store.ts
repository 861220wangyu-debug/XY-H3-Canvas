import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import type { AppConfig, ComfyConfig, GenDefaults, LlmConfig, Provider, TelaConfig, UiPrefs } from '@shared/types'

const CONFIG_VERSION = 1

export const defaultLlm: LlmConfig = {
  baseUrl: '',
  apiKey: '',
  model: '',
  visionModel: '',
  temperature: 0.35,
  timeoutMs: 120_000
}

export const defaultTela: TelaConfig = {
  baseUrl: 'http://127.0.0.1:17860',
  enabled: true,
  pollMs: 1200,
  timeoutMs: 1000 * 60 * 90,
  autoUploadRefs: true,
  /** 画布启动时自动拉起内置 Tela（豆包调优后的默认） */
  launchOnStart: true,
  engineQkvChunk: '',
  enginePreloadCodecs: ''
}

/**
 * 生成默认值：沿用豆包在 %APPDATA%\TWY画布\twy.config.json 里调好的档位
 * （expertMode / 全能参考 / 0.98MP / 10s / CFG 1），装到别人机器上开箱即用。
 * 老用户的本地配置会覆盖这里的默认值，不会被改掉。
 */
export const defaultGen: GenDefaults = {
  backend: 'tela',
  expertMode: true,
  videoSubmode: 'multiref',
  imageSubmode: 'standard',
  aspect: '16:9',
  mp: '0.98',
  seconds: 10,
  sampler: 'auto',
  steps: 0,
  cfg: 1,
  denoise: 0.75,
  latentUpscalerSteps: 0,
  lora: '',
  loraStrength: 1,
  seed: -1,
  batchCount: 1,
  batchSeedMode: 'random',
  recipeId: '',
  negative: ''
}

export const defaultComfy: ComfyConfig = {
  baseUrl: 'http://127.0.0.1:8188',
  clientId: '',
  videoUnet: 's3_raw_int8.safetensors',
  videoLora: 'MiniMax-H3-Ref2VA-Acc-8Step_comfyui_pdd-T8.safetensors',
  videoClip: 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors',
  videoWidth: 864,
  videoHeight: 480,
  videoSeconds: 5,
  videoFps: 24,
  imageUnet: 'moss_image_sft_int8_convrot.safetensors',
  imageLora: 'Moss_image\\MOSS_Semi-realistic_Render.safetensors',
  imageClip: 'qwen3.5_9b_int8_convrot.safetensors',
  imageVae: 'flux2-vae_small.safetensors',
  imageSteps: 25,
  imageCfg: 3,
  imageSampler: 'er_sde',
  imageScheduler: 'simple',
  imageUpscale: true,
  imageAspect: '16:9 (Widescreen)',
  imageMegapixels: 2,
  timeoutMs: 1000 * 60 * 30
}

export const defaultUi: UiPrefs = {
  theme: 'dark',
  accent: '#38f0c0',
  reduceMotion: false,
  language: 'zh-CN'
}

function defaultConfig(): AppConfig {
  return {
    version: CONFIG_VERSION,
    providers: [],
    llm: { ...defaultLlm },
    comfy: { ...defaultComfy },
    tela: { ...defaultTela },
    gen: { ...defaultGen },
    ui: { ...defaultUi },
    syncLocalAssets: false,
    autoCleanMissingAssets: true
  }
}

export class Store {
  private file: string
  private cache: AppConfig

  constructor() {
    const root = path.join(app.getPath('userData'))
    fs.mkdirSync(root, { recursive: true })
    this.file = path.join(root, 'twy.config.json')
    this.cache = this.load()
  }

  get dir(): string {
    return path.dirname(this.file)
  }

  private load(): AppConfig {
    try {
      if (!fs.existsSync(this.file)) return defaultConfig()
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<AppConfig>
      const base = defaultConfig()
      return {
        ...base,
        ...raw,
        llm: { ...base.llm, ...(raw.llm ?? {}) },
        comfy: { ...base.comfy, ...(raw.comfy ?? {}) },
        tela: { ...base.tela, ...(raw.tela ?? {}) },
        gen: { ...base.gen, ...(raw.gen ?? {}) },
        ui: { ...base.ui, ...(raw.ui ?? {}) },
        providers: Array.isArray(raw.providers) ? raw.providers : []
      }
    } catch {
      return defaultConfig()
    }
  }

  save(): void {
    fs.writeFileSync(this.file, JSON.stringify(this.cache, null, 2), 'utf8')
  }

  all(): AppConfig {
    return this.cache
  }

  patch(patch: Partial<AppConfig>): AppConfig {
    this.cache = {
      ...this.cache,
      ...patch,
      llm: { ...this.cache.llm, ...(patch.llm ?? {}) },
      comfy: { ...this.cache.comfy, ...(patch.comfy ?? {}) },
      tela: { ...this.cache.tela, ...(patch.tela ?? {}) },
      gen: { ...this.cache.gen, ...(patch.gen ?? {}) },
      ui: { ...this.cache.ui, ...(patch.ui ?? {}) },
      providers: (patch.providers as Provider[] | undefined) ?? this.cache.providers
    }
    this.save()
    return this.cache
  }

  upsertProvider(p: Provider): Provider {
    const idx = this.cache.providers.findIndex((x) => x.id === p.id)
    if (idx >= 0) this.cache.providers[idx] = { ...this.cache.providers[idx], ...p }
    else this.cache.providers.push(p)
    this.save()
    return p
  }

  removeProvider(id: string): void {
    this.cache.providers = this.cache.providers.filter((p) => p.id !== id)
    this.save()
  }
}
