import React from 'react'
import { Button, Field, Input, Select, Slider, Switch } from './ui'
import { Icon } from './Icon'
import { useComfyOptions, randomSeed } from '../lib/hooks'
import { ASPECT_RATIOS, aspectToSize } from './canvas/sizing'
import { RATIO_TO_ASPECT } from './canvas/presets'
import { MOTION_PRESETS } from '../lib/motions'

/** 比例按钮组 + 百万像素输入，两者共同决定最终宽高 */
export function SizePicker({
  aspect,
  megapixels,
  showRatio = true,
  onChange
}: {
  aspect: string
  megapixels: number
  /** 视频节点把比例放到首页底行，这里只留百万像素 */
  showRatio?: boolean
  onChange: (patch: { aspect?: string; megapixels?: number; width?: number; height?: number }) => void
}): JSX.Element {
  const apply = (nextAspect: string, nextMp: number): void => {
    const [w, h] = aspectToSize(nextAspect, nextMp)
    onChange({ aspect: nextAspect, megapixels: nextMp, width: w, height: h })
  }
  const [w, h] = aspectToSize(aspect, megapixels)

  return (
    <div className="space-y-2.5">
      {showRatio && (
        <Field label="比例">
          <div className="grid grid-cols-4 gap-1.5">
            {ASPECT_RATIOS.map((a) => {
              const active = aspect === a
              const [aw, ah] = a.split(':').map(Number)
              const boxW = aw >= ah ? 18 : Math.max(7, (18 * aw) / ah)
              const boxH = ah >= aw ? 18 : Math.max(7, (18 * ah) / aw)
              return (
                <button
                  key={a}
                  onClick={() => apply(a, megapixels)}
                  className={`flex h-[52px] flex-col items-center justify-center gap-1 rounded-lg border text-[11px] transition-colors ${
                    active
                      ? 'border-white/70 bg-white/[0.08] text-white'
                      : 'border-white/10 bg-white/[0.02] text-white/50 hover:border-white/25 hover:text-white/80'
                  }`}
                >
                  <span className="flex h-[20px] w-[20px] items-center justify-center">
                    <span
                      className={`block rounded-[2px] border ${active ? 'border-white' : 'border-white/40'}`}
                      style={{ width: boxW, height: boxH }}
                    />
                  </span>
                  {a}
                </button>
              )
            })}
          </div>
        </Field>
      )}

      <Field label="分辨率（百万像素）" hint={`${aspect} · 输出尺寸约 ${w} × ${h}`}>
        <div className="flex items-center gap-1.5">
          <Input
            type="number"
            step={0.1}
            min={0.1}
            max={8}
            value={megapixels}
            onChange={(e) => apply(aspect, Number(e.target.value))}
          />
          <span className="shrink-0 text-[11.5px] text-white/40">MP</span>
        </div>
      </Field>
    </div>
  )
}

export interface ImageNodeData {
  prompt: string
  negative: string
  /** 一次生成的张数（1-4，H3/MOSS 批量分支） */
  count: number
  unet: string
  lora: string
  loraStrength: number
  clip: string
  vae: string
  steps: number
  cfg: number
  sampler: string
  scheduler: string
  aspect: string
  megapixels: number
  upscale: boolean
  seed: number
}

export interface VideoNodeData {
  prompt: string
  refImages: string[]
  /** 一次生成的条数（1-4） */
  count: number
  unet: string
  lora: string
  loraStrength: number
  clip: string
  /** 比例（1:1 / 16:9 …），与 megapixels 共同决定 width/height */
  aspect: string
  /** 百万像素，默认 0.6 */
  megapixels: number
  width: number
  height: number
  seconds: number
  fps: number
  seed: number
  steps: number
  shiftVideo: number
  shiftAudio: number
  upscale: number
  audioMode: string
  /** 运镜预设 id（MOTION_PRESETS），空 = 不附加运镜提示词 */
  motion?: string
}

const ASPECTS = [
  '16:9 (Widescreen)',
  '9:16 (Portrait)',
  '4:3 (Standard)',
  '3:4 (Portrait)',
  '1:1 (Square)',
  '21:9 (Cinematic)'
]

const RES_PRESETS = [
  { label: '864×480', w: 864, h: 480 },
  { label: '1152×640', w: 1152, h: 640 },
  { label: '1312×736', w: 1312, h: 736 },
  { label: '480×864', w: 480, h: 864 },
  { label: '720×1280', w: 720, h: 1280 }
]

export function ImageParams({
  value,
  onChange
}: {
  value: ImageNodeData
  onChange: (patch: Partial<ImageNodeData>) => void
}): JSX.Element {
  const { options, reload, loading } = useComfyOptions()
  return (
    <div className="space-y-2.5">
      <Field label="主模型">
        <Select options={options?.unets ?? []} value={value.unet} onChange={(v) => onChange({ unet: v })} allowEmpty />
      </Field>
      <Field label="LoRA">
        <div className="flex gap-1.5">
          <div className="flex-1">
            <Select options={options?.loras ?? []} value={value.lora} onChange={(v) => onChange({ lora: v })} allowEmpty />
          </div>
          <Button icon="refresh" onClick={() => void reload()} loading={loading} />
        </div>
      </Field>
      <Field label={`LoRA 强度 ${value.loraStrength.toFixed(2)}`}>
        <Slider value={value.loraStrength} min={0} max={3} step={0.05} onChange={(v) => onChange({ loraStrength: v })} />
      </Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label="CLIP">
          <Select options={options?.clips ?? []} value={value.clip} onChange={(v) => onChange({ clip: v })} allowEmpty />
        </Field>
        <Field label="VAE">
          <Select options={options?.vaes ?? []} value={value.vae} onChange={(v) => onChange({ vae: v })} allowEmpty />
        </Field>
      </div>
      <SizePicker
        aspect={Object.entries(RATIO_TO_ASPECT).find(([, v]) => v === value.aspect)?.[0] ?? '16:9'}
        megapixels={value.megapixels}
        onChange={(p) =>
          onChange({
            aspect: p.aspect ? (RATIO_TO_ASPECT[p.aspect] ?? value.aspect) : value.aspect,
            megapixels: p.megapixels ?? value.megapixels
          })
        }
      />
      <div className="grid grid-cols-2 gap-2">
        <Field label="采样器">
          <Select options={options?.samplers ?? []} value={value.sampler} onChange={(v) => onChange({ sampler: v })} allowEmpty />
        </Field>
        <Field label="调度器">
          <Select
            options={options?.schedulers ?? []}
            value={value.scheduler}
            onChange={(v) => onChange({ scheduler: v })}
            allowEmpty
          />
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Field label="步数">
          <Input type="number" value={value.steps} onChange={(e) => onChange({ steps: Number(e.target.value) })} />
        </Field>
        <Field label="CFG">
          <Input type="number" step={0.1} value={value.cfg} onChange={(e) => onChange({ cfg: Number(e.target.value) })} />
        </Field>
      </div>
      <div className="rounded-lg border border-white/8 bg-white/[0.02] px-2.5 py-1.5">
        <Switch checked={value.upscale} onChange={(v) => onChange({ upscale: v })} label="VOSR 2.0 放大 2×" />
      </div>
      <Field label="种子">
        <div className="flex gap-1.5">
          <Input type="number" value={value.seed} onChange={(e) => onChange({ seed: Number(e.target.value) })} />
          <Button icon="refresh" onClick={() => onChange({ seed: randomSeed() })} />
        </div>
      </Field>
    </div>
  )
}

/** 运镜预设选择：左列 20 项 + 悬停/选中即右侧循环播放预览视频 */
function MotionPicker({ value, onChange }: { value: string; onChange: (v: string) => void }): JSX.Element {
  const [open, setOpen] = React.useState(false)
  const [hoverId, setHoverId] = React.useState<string | null>(null)
  const current = MOTION_PRESETS.find((m) => m.id === value)
  const previewId = hoverId ?? value
  const preview = MOTION_PRESETS.find((m) => m.id === previewId)

  return (
    <div className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        className="flex h-8 w-full items-center justify-between rounded-lg border border-white/10 bg-white/[0.04] px-2 text-[12.5px] text-white/85 hover:border-white/25"
      >
        <span className={current ? '' : 'text-white/40'}>{current ? current.name : '无 / 自由运镜'}</span>
        <Icon name="chevron" className="size-3.5 rotate-90 text-white/40" />
      </button>
      {open && (
        <div className="absolute z-50 mt-1 flex w-[340px] gap-2 rounded-xl border border-white/10 bg-[#151515]/95 p-2 shadow-2xl backdrop-blur">
          <div className="max-h-[300px] w-[150px] shrink-0 space-y-0.5 overflow-y-auto">
            <button
              onClick={() => {
                onChange('')
                setOpen(false)
              }}
              onMouseEnter={() => setHoverId(null)}
              className={`w-full rounded-md px-2 py-1.5 text-left text-[12px] ${
                !value ? 'bg-white/[0.12] text-white' : 'text-white/60 hover:bg-white/[0.06]'
              }`}
            >
              无 / 自由运镜
            </button>
            {MOTION_PRESETS.map((m) => (
              <button
                key={m.id}
                onClick={() => {
                  onChange(m.id)
                  setOpen(false)
                }}
                onMouseEnter={() => setHoverId(m.id)}
                className={`w-full rounded-md px-2 py-1.5 text-left text-[12px] ${
                  value === m.id ? 'bg-white/[0.12] text-white' : 'text-white/60 hover:bg-white/[0.06]'
                }`}
              >
                {m.name}
              </button>
            ))}
          </div>
          <div className="w-[180px] shrink-0">
            {preview && (
              <>
                <video
                  key={preview.id}
                  src={preview.video}
                  className="h-[102px] w-full rounded-lg bg-black object-cover"
                  autoPlay
                  loop
                  muted
                  playsInline
                />
                <div className="mt-1.5 text-[12px] font-medium text-white/90">{preview.name}</div>
                <div className="mt-1 line-clamp-5 text-[10.5px] leading-[1.5] text-white/45">{preview.prompt}</div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

export function VideoParams({
  value,
  onChange
}: {
  value: VideoNodeData
  onChange: (patch: Partial<VideoNodeData>) => void
}): JSX.Element {
  const { options, reload, loading } = useComfyOptions()
  return (
    <div className="space-y-2.5">
      <Field label="主模型">
        <Select options={options?.unets ?? []} value={value.unet} onChange={(v) => onChange({ unet: v })} allowEmpty />
      </Field>
      <Field label="PDD LoRA" hint="H3 8 步节点只认 *_comfyui_pdd.safetensors">
        <div className="flex gap-1.5">
          <div className="flex-1">
            <Select
              options={(options?.pddLoras?.length ? options.pddLoras : options?.loras) ?? []}
              value={value.lora}
              onChange={(v) => onChange({ lora: v })}
              allowEmpty
            />
          </div>
          <Button icon="refresh" onClick={() => void reload()} loading={loading} />
        </div>
      </Field>
      <Field label={`LoRA 强度 ${value.loraStrength.toFixed(2)}`}>
        <Slider value={value.loraStrength} min={0} max={2} step={0.05} onChange={(v) => onChange({ loraStrength: v })} />
      </Field>
      <Field label="CLIP">
        <Select options={options?.clips ?? []} value={value.clip} onChange={(v) => onChange({ clip: v })} allowEmpty />
      </Field>
      <SizePicker
        aspect={value.aspect ?? '16:9'}
        megapixels={value.megapixels ?? 0.6}
        showRatio={false}
        onChange={(patch) => onChange(patch)}
      />
      <Field label={`时长 ${value.seconds}s`}>
        <Slider value={value.seconds} min={1} max={15} step={1} onChange={(v) => onChange({ seconds: v })} suffix="s" />
      </Field>
      <div className="grid grid-cols-3 gap-2">
        <Field label="帧率">
          <Input type="number" value={value.fps} onChange={(e) => onChange({ fps: Number(e.target.value) })} />
        </Field>
        <Field label="步数">
          <Input type="number" value={value.steps} onChange={(e) => onChange({ steps: Number(e.target.value) })} />
        </Field>
        <Field label="放大">
          <Input
            type="number"
            step={0.1}
            value={value.upscale}
            onChange={(e) => onChange({ upscale: Number(e.target.value) })}
          />
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Shift V">
          <Input type="number" value={value.shiftVideo} onChange={(e) => onChange({ shiftVideo: Number(e.target.value) })} />
        </Field>
        <Field label="Shift A">
          <Input type="number" value={value.shiftAudio} onChange={(e) => onChange({ shiftAudio: Number(e.target.value) })} />
        </Field>
      </div>
      <Field label="音频">
        <Select
          options={[
            { value: 'native', label: '原生同步音频' },
            { value: 'silent', label: '静音' }
          ]}
          value={value.audioMode}
          onChange={(v) => onChange({ audioMode: v })}
        />
      </Field>
      <Field label="运镜" hint="选中后自动把该运镜的专业摄影提示词附加到生成提示词末尾">
        <MotionPicker value={value.motion ?? ''} onChange={(v) => onChange({ motion: v })} />
      </Field>
      <Field label="种子">
        <div className="flex gap-1.5">
          <Input type="number" value={value.seed} onChange={(e) => onChange({ seed: Number(e.target.value) })} />
          <Button icon="refresh" onClick={() => onChange({ seed: randomSeed() })} />
        </div>
      </Field>
    </div>
  )
}

export function defaultImageData(c?: {
  imageUnet: string
  imageLora: string
  imageClip: string
  imageVae: string
  imageSteps: number
  imageCfg: number
  imageSampler: string
  imageScheduler: string
  imageUpscale: boolean
  imageAspect: string
  imageMegapixels: number
}): ImageNodeData {
  return {
    prompt: '',
    negative: 'worst quality, bad anatomy, watermark, jpeg artifact',
    count: 1,
    unet: c?.imageUnet ?? '',
    lora: c?.imageLora ?? '',
    loraStrength: 1.5,
    clip: c?.imageClip ?? '',
    vae: c?.imageVae ?? '',
    steps: c?.imageSteps ?? 25,
    cfg: c?.imageCfg ?? 3,
    sampler: c?.imageSampler ?? 'er_sde',
    scheduler: c?.imageScheduler ?? 'simple',
    aspect: c?.imageAspect ?? '16:9 (Widescreen)',
    megapixels: c?.imageMegapixels ?? 2,
    upscale: c?.imageUpscale ?? true,
    seed: randomSeed()
  }
}

export function defaultVideoData(c?: {
  videoUnet: string
  videoLora: string
  videoClip?: string
  videoWidth: number
  videoHeight: number
  videoSeconds: number
  videoFps: number
}): VideoNodeData {
  const aspect = '16:9'
  const megapixels = 0.6
  const [width, height] = aspectToSize(aspect, megapixels)
  return {
    prompt: '',
    refImages: [],
    count: 1,
    unet: c?.videoUnet ?? '',
    lora: c?.videoLora ?? '',
    loraStrength: 1,
    clip: c?.videoClip ?? '',
    aspect,
    megapixels,
    width,
    height,
    seconds: c?.videoSeconds ?? 5,
    fps: c?.videoFps ?? 24,
    seed: randomSeed(),
    steps: 8,
    shiftVideo: 12,
    shiftAudio: 3,
    upscale: 1.5,
    audioMode: 'native',
    motion: ''
  }
}
