import React from 'react'
import { Icon } from '../Icon'
import { useApp } from '../../lib/store'
import { useTelaScan } from '../../lib/telaModels'
import { LoraPicker } from './LoraPicker'
import { LoraStrengthInput } from './LoraStrengthInput'
import { recipeParamsWithHardware } from '@shared/hardwareProfile'
import type { NodeGen } from '@shared/types'

const SEL =
  'h-6 w-full rounded-md border border-white/8 bg-white/[0.04] px-1.5 text-[11px] text-white/80 outline-none'
const NUM = SEL + ' tabular-nums'
const BOX = 'h-3.5 w-3.5 rounded border border-white/20 bg-white/[0.06] accent-[#7c5cff]'

const QUANT = ['auto', 'int4', 'int8', 'nvfp4', 'bf16']
const SPARK = ['auto', 'on', 'off']
const CACHE = ['off', 'tea', 'taylor', 'reuse', 'reuse+tea', 'reuse+taylor', 'liteca']
const SPECTRAL = ['off', 'on', 'speed']
const WINDOW_MODE = ['auto', 'off', 'manual']
const WINDOW_BLEND = ['auto', 'pin', 'pin:carry', 'average', 'warmup']
const ROPE = ['local', 'global']
const ATTN = ['auto', 'int8', 'fp8', 'fp4']
const LORA_MODE = ['auto', 'fold', 'branch', 'ref']
const DIFF = ['auto', 'on', 'off']
const SEED_MODE = ['random', 'increment', 'same']
/** Tela v0.5.26 全部 10 个 Flow-Matching 采样器（双采二段同样可选） */
const DUAL_SAMPLERS = ['euler', 'lcm', 'piflow', 'res_2s', 'euler_ancestral', 'res_multistep', 'dpmpp_2m', 'dpmpp_2m_sde', 'er_sde', 'dpmpp_3m_sde']

/**
 * 专家模式参数（写到 node.tela.recipeParams，原样透传给 Tela）。
 * 字段集与 Tela 工作台一致：图片节点对齐 /api/generate/image 的 ImageGenReq，视频节点对齐 VideoGenReq。
 * 之前图片节点共用视频那套，导致出现 Window / CRF / Spark 等只对视频生效的项，而图片真正的
 * image_vae / attn_quant / upscaler / keep_raw_prompt 等反而没入口。
 */
export function TelaExpert({
  gen,
  kind,
  onChange
}: {
  gen: NodeGen
  kind: 'image' | 'video'
  onChange: (patch: NodeGen) => void
}): JSX.Element {
  // 模型清单走全应用共享缓存：挂载即取，展开时不会先空一拍
  const scan = useTelaScan()
  const [open, setOpen] = React.useState(false)
  const hwProfile = useApp((s) => s.config?.hardwareProfile)
  const isImage = kind === 'image'
  // 节点自己填过的项优先；没填过的专家参数用硬件推荐兜底（真实提交同样按这个口径合并）
  const rp = recipeParamsWithHardware(hwProfile, gen.recipeParams, kind)
  /** 本机算力：给 fp8 / fp4 这类要硬件档位的选项做提示，不让它默默选错 */
  const gpuCc = Number(useApp((s) => s.tela?.env?.doctor?.gpu_cc ?? 0))

  const set = (key: string, value: unknown): void => {
    onChange({ recipeParams: { ...rp, [key]: value } })
  }
  const str = (key: string): string => (typeof rp[key] === 'string' ? (rp[key] as string) : '')
  const num = (key: string): string => (typeof rp[key] === 'number' ? String(rp[key]) : '')
  const bool = (key: string): boolean => rp[key] === true

  // 同分辨率双阶段接力（Dual-Pass Handoff）：Tela v0.5.26 两段都要求单段直出
  const dualEnabled = bool('dual_pass_enabled')
  const dualSubmode = String(gen.submode || 'standard').toLowerCase()
  const dualSubmodeBlocked = ['shots', 'inpaint', 'dub', 'extend'].includes(dualSubmode)
  const dualConflicts = [
    str('dwd_adapter').trim() ? 'DWD 适配器' : '',
    str('spectral').trim() && !['off', 'none'].includes(str('spectral').trim().toLowerCase()) ? 'Spectral' : '',
    str('latent_upscaler').trim() && !['off', 'none'].includes(str('latent_upscaler').trim().toLowerCase()) ? '潜空间二采' : '',
    str('controlnet').trim() && !['off', 'none'].includes(str('controlnet').trim().toLowerCase()) ? 'ControlNet' : ''
  ].filter(Boolean)
  const dualBlocked = dualSubmodeBlocked || dualConflicts.length > 0
  const dualTotalSteps = (() => {
    const kn = String(rp.knots ?? '').trim()
    if (kn) {
      const parts = kn.split(',').map((s) => s.trim()).filter(Boolean)
      return Math.max(0, parts.length - 1)
    }
    const st = Number(gen.steps ?? 0)
    return Number.isFinite(st) && st > 0 ? Math.round(st) : 0
  })()

  const label = 'space-y-0.5 text-[10px] text-white/40'
  const loraGateBlock = (
    <div className="col-span-4 rounded-md border border-white/[0.06] bg-white/[0.02] p-1.5">
      <div className="mb-1 flex items-center gap-2 text-[10px] text-white/45">
        LoRA 门控
        <span className="text-[9px] text-white/25">tela v0.6.3 · 留空不启用；填 sigma 自动按 branch 挂载</span>
      </div>
      <div className="grid grid-cols-4 gap-1.5">
        <label className={label} title="主 LoRA 生效的 sigma 区间，格式 lo..hi（0..1），如 0..0.5">
          主 LoRA sigma
          <input className={NUM} value={str('lora_sigma')} placeholder="0..0.5" onChange={(e) => set('lora_sigma', e.target.value.trim())} />
        </label>
        <label className={label} title="主 LoRA 只挂载指定 DiT block，如 0..41 或 0,5..12">
          主 LoRA blocks
          <input className={NUM} value={str('lora_blocks')} placeholder="0..41" onChange={(e) => set('lora_blocks', e.target.value.trim())} />
        </label>
        <label className={label} title="副 LoRA 生效的 sigma 区间（lo..hi），需配 branch；留空不启用">
          副 LoRA sigma
          <input className={NUM} value={str('lora2_sigma')} placeholder="0..0.5" onChange={(e) => set('lora2_sigma', e.target.value.trim())} />
        </label>
        <label className={label} title="副 LoRA 只挂载指定 block，如 0,5..12；与 ref 模式互斥">
          副 LoRA blocks
          <input className={NUM} value={str('lora2_blocks')} placeholder="0,5..12" onChange={(e) => set('lora2_blocks', e.target.value.trim())} />
        </label>
      </div>
    </div>
  )

  const checkbox = (key: string, text: string, title?: string): JSX.Element => (
    <label className="flex items-center gap-1.5 pt-3 text-[10px] text-white/45" title={title}>
      <input type="checkbox" className={BOX} checked={bool(key)} onChange={(e) => set(key, e.target.checked)} />
      {text}
    </label>
  )

  return (
    <div className="rounded-lg border border-white/8 bg-black/25 p-2">
      <button
        data-nodrag
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation()
          setOpen((v) => !v)
        }}
        className="flex w-full items-start gap-2 text-left text-[10.5px] font-medium text-white/55 hover:text-white/80"
      >
        <Icon name="chevron" size={11} className={`mt-0.5 shrink-0 transition-transform ${open ? '' : '-rotate-90'}`} />
        <span className="shrink-0 whitespace-nowrap">专家参数</span>
        <span className="min-w-0 flex-1 font-normal leading-snug text-white/30">
          {isImage
            ? '模型 / VAE / 量化 / LoRA / 采样 / 超分，与 Tela 工作台图片专家一致'
            : '模型 / 量化 / Sigma / Spark / Cache / 长视频窗口，原样交给 Tela'}
        </span>
      </button>

      {open && (
        <div className="mt-1.5 grid grid-cols-4 gap-1.5">
          <section className="col-span-4 rounded-lg border border-white/[0.07] bg-white/[0.025] p-2">
            <label className="flex cursor-pointer items-center gap-2 text-[10.5px] text-white/65">
              <input
                type="checkbox"
                className={BOX}
                checked={!bool('expert_override')}
                onChange={(e) => set('expert_override', !e.target.checked)}
              />
              启用防呆保护与冲突提示
              <span className="ml-auto text-[9.5px] text-white/30">
                {bool('expert_override') ? '自由实验：软警告可覆盖' : '默认联动策略'}
              </span>
            </label>
            <p className="mt-1 text-[9.5px] leading-relaxed text-white/35">
              关闭后对应 Tela 的 expert_override，仅允许把可降级的软冲突/推荐值提示放行；缺少必填文件、非法数值，以及 Spectral × 视频续写/分窗/ControlNet/局部重绘等必崩硬互斥仍会被后端拦截。
            </p>
            {bool('expert_override') && (
              <p className="mt-1 rounded-md bg-amber-400/10 px-1.5 py-1 text-[9.5px] leading-relaxed text-amber-200/80">
                自由实验模式不会修复硬冲突。若提交仍报“参数冲突拦截”，请按错误信息关闭其中一个互斥功能；例如 Spectral 与视频续写不能同时开启。
              </p>
            )}
          </section>

          {/* 模型文件名普遍 30+ 字符，原生下拉展开面板宽度 = 控件宽度，
              挤在 1/4 格里必然截断，所以长名字段单独占整行 */}
          <label className={label + ' col-span-4'}>
            主模型
            <select
              className={SEL}
              value={str('checkpoint')}
              title={str('checkpoint') || 'auto'}
              onChange={(e) => set('checkpoint', e.target.value)}
            >
              <option value="">自动（按子模式挑底座）</option>
              {/* 清单还没到、或这个文件不在清单里时，先把当前值显示出来：
                  否则 select 的 value 对不上任何 option，看起来就像没选上 */}
              {str('checkpoint') && !(scan?.available_dit ?? []).includes(str('checkpoint')) ? (
                <option value={str('checkpoint')}>{str('checkpoint')}</option>
              ) : null}
              {(scan?.available_dit ?? []).map((v, i) => (
                <option key={i} value={v}>
                  {String(v)}
                </option>
              ))}
            </select>
          </label>
          <label className={label + ' col-span-4'}>
            文本编码器
            <select
              className={SEL}
              value={str('text_encoder')}
              title={str('text_encoder') || 'auto'}
              onChange={(e) => set('text_encoder', e.target.value)}
            >
              <option value="">auto</option>
              {str('text_encoder') && !(scan?.available_text_encoders ?? []).includes(str('text_encoder')) ? (
                <option value={str('text_encoder')}>{str('text_encoder')}</option>
              ) : null}
              {(scan?.available_text_encoders ?? []).map((v, i) => (
                <option key={i} value={v}>
                  {String(v)}
                </option>
              ))}
            </select>
          </label>
          <label className={label + ' col-span-4'} title="Plato Key：把 2B/4B/8B 的小 Qwen3-VL 编码器投影回 H3 的 5120 维；换小文本编码器时必须同时选对应 Plato Key（放 models/plato_keys）">
            Plato Key（小文本编码器投影）
            <select
              className={SEL}
              value={str('plato_key')}
              title={str('plato_key') || '不使用（32B 编码器默认）'}
              onChange={(e) => set('plato_key', e.target.value)}
            >
              <option value="">不使用（32B 编码器默认）</option>
              {str('plato_key') && !(scan?.available_plato_keys ?? []).includes(str('plato_key')) ? (
                <option value={str('plato_key')}>{str('plato_key')}</option>
              ) : null}
              {(scan?.available_plato_keys ?? []).map((v, i) => (
                <option key={i} value={v}>
                  {String(v)}
                </option>
              ))}
            </select>
          </label>
          <label className={label + ' col-span-2'} title="显式指定 Qwen2 Tokenizer 目录（含 tokenizer.json 或 vocab.json + merges.txt）；留空使用引擎内置">
            Tokenizer 目录
            <input
              className={NUM}
              value={str('tokenizer')}
              placeholder="留空 = 内置 tokenizer"
              onChange={(e) => set('tokenizer', e.target.value)}
            />
          </label>

          {isImage ? (
            <>
              <label className={label}>
                图片 VAE
                <select className={SEL} value={str('image_vae') || 'auto'} onChange={(e) => set('image_vae', e.target.value)}>
                  <option value="auto">auto</option>
                  <option value="off">off（不重编码）</option>
                  {str('image_vae') && str('image_vae') !== 'off' && !(scan?.available_image_vaes ?? []).includes(str('image_vae')) ? (
                    <option value={str('image_vae')}>{str('image_vae')}</option>
                  ) : null}
                  {(scan?.available_image_vaes ?? []).map((v, i) => (
                    <option key={i} value={v}>
                      {String(v)}
                    </option>
                  ))}
                </select>
              </label>
              <label className={label}>
                LoRA 模式
                <select className={SEL} value={str('lora_mode') || 'auto'} onChange={(e) => set('lora_mode', e.target.value)}>
                  {LORA_MODE.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <div className={label + ' col-span-2 min-w-0'}>
                第二个 LoRA
                <LoraPicker
                  value={str('lora2')}
                  loras={scan?.available_loras ?? []}
                  details={scan?.available_loras_detail}
                  noneLabel="不使用副 LoRA"
                  onChange={(v) => set('lora2', v)}
                />
              </div>
              <label className={label}>
                LoRA2 强度
                <LoraStrengthInput
                  className={NUM}
                  value={typeof rp['lora2_strength'] === 'number' ? rp['lora2_strength'] : 1}
                  onChange={(v) => set('lora2_strength', v)}
                />
              </label>
              {loraGateBlock}

              <label className={label}>
                DiT 量化
                <select className={SEL} value={str('dit_quant') || 'auto'} onChange={(e) => set('dit_quant', e.target.value)}>
                  {QUANT.map((v) => (
                    <option key={String(v)} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <label className={label}>
                注意力量化
                <select className={SEL} value={str('attn_quant') || 'auto'} onChange={(e) => set('attn_quant', e.target.value)}>
                  {ATTN.map((v) => (
                    <option key={String(v)} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
                {/* fp8 注意力从 3090/4090 那一档（sm_89）才有硬件加速，3060 属于 sm_86，选了不加速还可能报错 */}
                {gpuCc > 0 && gpuCc < 89 && (str('attn_quant') === 'fp8') && (
                  <span className="mt-0.5 block text-[9px] leading-tight text-amber-300/80">
                    本机算力 sm_{gpuCc}：fp8 注意力需 sm_89 及以上，选它会退回普通注意力
                  </span>
                )}
              </label>
              <label className={label}>
                CUDA Graph
                <select className={SEL} value={str('cuda_graph') || 'auto'} onChange={(e) => set('cuda_graph', e.target.value)}>
                  {['auto', 'on', 'off'].map((v) => (
                    <option key={String(v)} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <label className={label}>
                批种子模式
                <select
                  className={SEL}
                  value={gen.batchSeedMode ?? 'random'}
                  onChange={(e) => onChange({ batchSeedMode: e.target.value as NodeGen['batchSeedMode'] })}
                >
                  {SEED_MODE.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>

              <label className={label}>
                Shift
                <input className={NUM} value={str('shift')} placeholder="如 6/3" onChange={(e) => set('shift', e.target.value)} />
              </label>
              <label className={label}>
                Sigma knots
                <input
                  className={NUM}
                  value={str('knots')}
                  placeholder="1,0.97,0.92,0.8,0.57,0.33,0"
                  onChange={(e) => set('knots', e.target.value)}
                />
              </label>
              <label className={label}>
                重绘强度 denoise
                <input
                  className={NUM}
                  type="number"
                  step={0.05}
                  value={gen.denoise ?? 0.75}
                  onChange={(e) => onChange({ denoise: Number(e.target.value) })}
                />
              </label>

              <label className="col-span-2 space-y-0.5 text-[10px] text-white/40">
                负面提示词
                <input
                  className={NUM}
                  value={gen.negative ?? ''}
                  placeholder="worst quality, bad anatomy..."
                  onChange={(e) => onChange({ negative: e.target.value })}
                />
              </label>
              <label className="col-span-2 space-y-0.5 text-[10px] text-white/40">
                额外 CLI 参数
                <input
                  className={NUM}
                  value={str('extra_args')}
                  placeholder="原样追加，如 --preview-scale 2"
                  onChange={(e) => set('extra_args', e.target.value)}
                />
              </label>

              <div className="col-span-1">{checkbox('keep_raw_prompt', '保留原始提示词', '开启后 Tela 不再自动加 Portrait of the character from <Picture 1> 之类的前缀')}</div>
              <label className={label + ' pt-2.5'}>
                差分扩散
                <select className={SEL} value={str('diff_diffusion') || 'auto'} onChange={(e) => set('diff_diffusion', e.target.value)}>
                  {DIFF.map((v) => (
                    <option key={String(v)} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <label className={label} title="Ideogram 4.6 编辑时保留原图背景（on/off）；留空走引擎默认 on">
                Snapback
                <select className={SEL} value={str('snapback')} onChange={(e) => set('snapback', e.target.value)}>
                  <option value="">默认</option>
                  <option value="on">on</option>
                  <option value="off">off</option>
                </select>
              </label>
              <div className="col-span-2">{checkbox('facefix', '人脸精修 facefix', '需要局部重绘遮罩，静帧局部重绘模式下才生效')}</div>

              <label className={label + ' pt-2.5'} title="需 tela v0.5.19+ 且本地有超分权重（RelayVSR / SeedVR2）">
                超分引擎
                <input
                  className={NUM}
                  value={str('upscaler') === '' || str('upscaler') === 'off' ? '' : str('upscaler')}
                  placeholder="off（留空即关闭）"
                  onChange={(e) => set('upscaler', e.target.value.trim() || 'off')}
                />
              </label>
              <label className={label + ' pt-2.5'}>
                超分倍数
                <input className={NUM} type="number" step={0.5} value={num('upscaler_scale') || '2'} onChange={(e) => set('upscaler_scale', Number(e.target.value))} />
              </label>
              <label className={label + ' pt-2.5'}>
                超分量化
                <select className={SEL} value={str('upscaler_quant') || 'int8'} onChange={(e) => set('upscaler_quant', e.target.value)}>
                  {['int8', 'bf16', 'fp16'].map((v) => (
                    <option key={String(v)} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <label className={label + ' pt-2.5'}>
                细节强度
                <input
                  className={NUM}
                  type="number"
                  step={0.1}
                  value={num('upscaler_detail') || '1'}
                  onChange={(e) => set('upscaler_detail', Number(e.target.value))}
                />
              </label>
              <div className="col-span-4 text-[9.5px] leading-relaxed text-white/25">
                超分是 Tela 引擎 v0.5.19+ 的能力；当前若版本更低会直接报参数冲突，留空即关闭。想先解决大画幅发脏，更稳的做法是降 mp 出图再单独放大。
              </div>
            </>
          ) : (
            <>
              <div className={label + ' col-span-3 min-w-0'}>
                副 LoRA
                <LoraPicker
                  value={str('lora2')}
                  loras={scan?.available_loras ?? []}
                  details={scan?.available_loras_detail}
                  noneLabel="不使用副 LoRA"
                  onChange={(v) => set('lora2', v)}
                />
              </div>
              <label className={label}>
                副 LoRA 强度
                <LoraStrengthInput
                  className={NUM}
                  value={typeof rp['lora2_strength'] === 'number' ? rp['lora2_strength'] : 1}
                  onChange={(v) => set('lora2_strength', v)}
                />
              </label>
              <label className={label + ' col-span-4'} title="pi-H3 DWD 适配器：低比特分支的蒸馏权重，选了就走 DWD 推理链路">
                DWD 适配器
                <select
                  className={SEL}
                  value={str('dwd_adapter')}
                  title={str('dwd_adapter') || '不使用 DWD'}
                  onChange={(e) => set('dwd_adapter', e.target.value)}
                >
                  <option value="">不使用 DWD</option>
                  {str('dwd_adapter') && !(scan?.available_dwd_adapters ?? []).includes(str('dwd_adapter')) ? (
                    <option value={str('dwd_adapter')}>{str('dwd_adapter')}（配方）</option>
                  ) : null}
                  {(scan?.available_dwd_adapters ?? []).map((v, i) => (
                    <option key={i} value={v}>
                      {String(v)}
                    </option>
                  ))}
                </select>
              </label>

              <label className={label}>
                LoRA 挂载模式
                <select className={SEL} value={str('lora_mode') || 'auto'} onChange={(e) => set('lora_mode', e.target.value)}>
                  {LORA_MODE.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              {loraGateBlock}
              <label className={label}>
                DiT 量化
                <select className={SEL} value={str('dit_quant') || 'auto'} onChange={(e) => set('dit_quant', e.target.value)}>
                  {QUANT.map((v) => (
                    <option key={String(v)} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <label className={label}>
                VAE 编码
                <select className={SEL} value={str('vae_enc_quant') || 'auto'} onChange={(e) => set('vae_enc_quant', e.target.value)}>
                  <option value="auto">auto（默认 int8）</option>
                  <option value="int8">int8</option>
                  <option value="fp16">fp16</option>
                </select>
              </label>
              <label className={label}>
                VAE 解码
                <select className={SEL} value={str('vae_dec_quant') || 'auto'} onChange={(e) => set('vae_dec_quant', e.target.value)}>
                  <option value="auto">auto（默认 int8）</option>
                  <option value="int8">int8（默认无缝羽化）</option>
                  <option value="int8:bf16">int8:bf16（BF16 高画质）</option>
                  <option value="fp16">fp16（原生半精度 · 需 fp16 VAE 权重）</option>
                  <option value="int4">int4（仅 30 系省显存）</option>
                </select>
                {str('vae_dec_quant') === 'fp16' && (
                  <span className="mt-0.5 block text-[9px] leading-tight text-amber-300/80">
                    需 models/vae 下有 minimax_h3_video_vae_fp16.safetensors；缺失时引擎会直接报缺权重
                  </span>
                )}
              </label>
              <label className={label} title="显式指定 3D 视频 VAE 编码器权重；留空走引擎默认 minimax_h3_video_vae_fp16">
                视频 VAE 编码器
                <select className={SEL} value={str('video_vae')} onChange={(e) => set('video_vae', e.target.value)}>
                  <option value="">默认</option>
                  {str('video_vae') && !(scan?.available_image_vaes ?? []).includes(str('video_vae')) ? (
                    <option value={str('video_vae')}>{str('video_vae')}</option>
                  ) : null}
                  {(scan?.available_image_vaes ?? []).map((v, i) => (
                    <option key={i} value={v}>
                      {String(v)}
                    </option>
                  ))}
                </select>
              </label>
              <label className={label} title="显式指定仅解码阶段使用的 Video VAE；留空走引擎默认 int8 解码权重">
                视频 VAE 解码器
                <select className={SEL} value={str('video_vae_decode')} onChange={(e) => set('video_vae_decode', e.target.value)}>
                  <option value="">默认</option>
                  {str('video_vae_decode') && !(scan?.available_image_vaes ?? []).includes(str('video_vae_decode')) ? (
                    <option value={str('video_vae_decode')}>{str('video_vae_decode')}</option>
                  ) : null}
                  {(scan?.available_image_vaes ?? []).map((v, i) => (
                    <option key={i} value={v}>
                      {String(v)}
                    </option>
                  ))}
                </select>
              </label>
              <label className={label} title="显式指定 BigVGAN 音频 VAE；留空走引擎默认 minimax_h3_audio_vae_fp32">
                音频 VAE
                <select className={SEL} value={str('audio_vae')} onChange={(e) => set('audio_vae', e.target.value)}>
                  <option value="">默认</option>
                  {str('audio_vae') && !(scan?.available_image_vaes ?? []).includes(str('audio_vae')) ? (
                    <option value={str('audio_vae')}>{str('audio_vae')}</option>
                  ) : null}
                  {(scan?.available_image_vaes ?? []).map((v, i) => (
                    <option key={i} value={v}>
                      {String(v)}
                    </option>
                  ))}
                </select>
              </label>
              <label className={label} title="CUDA Graph 仅支持自动 / 显式开关">
                CUDA Graph
                <select className={SEL} value={str('cuda_graph') || 'auto'} onChange={(e) => set('cuda_graph', e.target.value)}>
                  {['auto', 'on', 'off'].map((v) => (
                    <option key={String(v)} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>

              <label className={label}>
                Shift
                <input className={NUM} value={str('shift')} placeholder="如 6/3" onChange={(e) => set('shift', e.target.value)} />
              </label>
              <label className={label}>
                Sigma knots
                <input
                  className={NUM}
                  value={str('knots')}
                  placeholder="1,0.97,0.92,0.8,0.57,0.33,0"
                  onChange={(e) => set('knots', e.target.value)}
                />
              </label>
              {/* 图片链路后端固定按分辨率决定 spark（≥7.5MP 自动开），传进来的值会被覆盖，
                  所以图片节点不给这个下拉，免得改了没反应 */}
              {!isImage && (
                <label className={label} title="auto：交给引擎按分辨率决定；手动选 off 会覆盖引擎判断">
                  Spark
                  <select className={SEL} value={str('spark_mode') || 'auto'} onChange={(e) => set('spark_mode', e.target.value)}>
                    {SPARK.map((v) => (
                      <option key={String(v)} value={v}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className={label}>
                Spark tau
                <input className={NUM} type="number" step={0.1} value={num('spark_tau')} onChange={(e) => set('spark_tau', Number(e.target.value))} />
              </label>

              <label className={label}>
                Step Cache
                <select className={SEL} value={str('step_cache') || 'off'} onChange={(e) => set('step_cache', e.target.value)}>
                  {CACHE.map((v) => (
                    <option key={String(v)} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <label className={label}>
                Cache 阈值
                <input
                  className={NUM}
                  type="number"
                  step={0.01}
                  value={num('step_cache_thresh')}
                  onChange={(e) => set('step_cache_thresh', Number(e.target.value))}
                />
              </label>
              {(str('step_cache') || '').includes('taylor') && (
                <label className={label} title="Taylor 外推系数，范围 [-1, 2]；0 = 直接沿用上一步，负值更保守">
                  Cache Alpha
                  <input
                    className={NUM}
                    type="number"
                    step={0.05}
                    min={-1}
                    max={2}
                    value={num('step_cache_alpha')}
                    placeholder="-0.15"
                    onChange={(e) => set('step_cache_alpha', e.target.value === '' ? '' : Number(e.target.value))}
                  />
                </label>
              )}
              {/* 块级 KV 复用：Tela 0.5.26 新增 reuse / reuse-blocks / reuse-anchor / reuse-schedule */}
              <label className={label} title="块级 KV 复用；on = 复用 60% 块并自动切 step-cache=reuse，off = 关闭">
                块级复用 reuse
                <select className={SEL} value={str('reuse')} onChange={(e) => set('reuse', e.target.value)}>
                  <option value="">默认 off</option>
                  <option value="on">on</option>
                  <option value="off">off</option>
                </select>
              </label>
              <label className={label} title="复用块数（0..block_count）；> 0 会自动切 step-cache=reuse">
                复用块数
                <input
                  className={NUM}
                  type="number"
                  min={0}
                  step={1}
                  value={num('reuse_blocks')}
                  placeholder="自动"
                  onChange={(e) => set('reuse_blocks', e.target.value === '' ? '' : Number(e.target.value))}
                />
              </label>
              <label className={label} title="从第 k 步才开始参与块级 KV 复用">
                复用起始步
                <input
                  className={NUM}
                  type="number"
                  min={0}
                  step={1}
                  value={num('reuse_anchor')}
                  placeholder="0"
                  onChange={(e) => set('reuse_anchor', e.target.value === '' ? '' : Number(e.target.value))}
                />
              </label>
              <label className={label} title="flat 固定复用块数；adaptive 按 48% → 60% → 72% 递进">
                复用调度
                <select className={SEL} value={str('reuse_schedule')} onChange={(e) => set('reuse_schedule', e.target.value)}>
                  <option value="">默认</option>
                  <option value="flat">flat</option>
                  <option value="adaptive">adaptive</option>
                </select>
              </label>
              <label className={label} title="量化 DiT MLP 的融合 SwiGLU+量化核；off 切回 BF16 SwiGLU 再量化">
                SwiGLU quant
                <select className={SEL} value={str('swiglu_quant')} onChange={(e) => set('swiglu_quant', e.target.value)}>
                  <option value="">默认 on</option>
                  <option value="on">on</option>
                  <option value="off">off</option>
                </select>
              </label>
              <label className={label} title="严格快速路径：内核或 CUDA Graph 无法启用时直接失败，而不是静默降级">
                严格快速路径
                <select className={SEL} value={str('strict_fastpath')} onChange={(e) => set('strict_fastpath', e.target.value)}>
                  <option value="">默认 off</option>
                  <option value="on">on</option>
                  <option value="off">off</option>
                </select>
              </label>
              <label
                className={label}
                title="Spectral 频谱轨迹缓存：on 需 v0.5.23+，speed 需 v0.5.24+；与续写、分窗、ControlNet、局部重绘、潜空间二采等存在硬互斥"
              >
                Spectral
                <select className={SEL} value={str('spectral') || 'off'} onChange={(e) => set('spectral', e.target.value)}>
                  {SPECTRAL.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <label className={label}>
                Window 模式
                <select className={SEL} value={str('window_mode') || 'auto'} onChange={(e) => set('window_mode', e.target.value)}>
                  {WINDOW_MODE.map((v) => (
                    <option key={String(v)} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <label className={label + ' col-span-2'}>
                窗口帧 / 重叠
                <span className="flex gap-1">
                  <input
                    className={NUM}
                    type="number"
                    step={17}
                    value={num('window_frames')}
                    placeholder="141"
                    onChange={(e) => set('window_frames', Number(e.target.value))}
                  />
                  <input
                    className={NUM}
                    type="number"
                    step={17}
                    value={num('window_overlap')}
                    placeholder="39"
                    onChange={(e) => set('window_overlap', Number(e.target.value))}
                  />
                </span>
              </label>

              <label className={label}>
                Window 融合
                <select className={SEL} value={str('window_blend') || 'auto'} onChange={(e) => set('window_blend', e.target.value)}>
                  {WINDOW_BLEND.map((v) => (
                    <option key={String(v)} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <label className={label} title="Tela v0.6.0+：前缀噪声增强（0..0.5）。仅视频续写或 Window 融合 pin/warmup 时有意义；0 或留空保持默认。与局部重绘 / 配音 / facefix 互斥">
                前缀噪声增强
                <input
                  className={NUM}
                  type="number"
                  min={0}
                  max={0.5}
                  step={0.01}
                  value={num('prefix_noise_aug')}
                  placeholder="0（关闭）"
                  onChange={(e) => set('prefix_noise_aug', e.target.value === '' ? '' : Number(e.target.value))}
                />
              </label>
              <label className={label}>
                RoPE
                <select className={SEL} value={str('window_rope') || 'local'} onChange={(e) => set('window_rope', e.target.value)}>
                  {ROPE.map((v) => (
                    <option key={String(v)} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <label className={label + ' col-span-2'}>
                CRF / 像素格式
                <span className="flex gap-1">
                  <input className={NUM} type="number" value={num('crf')} placeholder="16" onChange={(e) => set('crf', Number(e.target.value))} />
                  <select className={SEL} value={str('pix_fmt') || 'yuv420p'} onChange={(e) => set('pix_fmt', e.target.value)}>
                    {['yuv420p', 'yuv444p', 'yuv420p10le'].map((v) => (
                      <option key={String(v)} value={v}>
                        {v}
                      </option>
                    ))}
                  </select>
                </span>
              </label>
              {str('pix_fmt') === 'yuv420p10le' && (
                <div className="col-span-4 -mt-1 text-[9.5px] leading-relaxed text-amber-300/80">
                  10bit（High10）在画布的预览解码里普遍偏灰、偏软，容易误判成「画面糊」；文件本身是 10bit 更耐调色。要肉眼看准，先切回 yuv420p 再比。
                </div>
              )}
              <label className={label}>
                重绘强度 denoise
                <input
                  className={NUM}
                  type="number"
                  step={0.05}
                  value={gen.denoise ?? 0.75}
                  onChange={(e) => onChange({ denoise: Number(e.target.value) })}
                />
              </label>

              {/* Spark 进阶三件：留空（null）就不下发，交给引擎按模式自选 */}
              <label className={label} title="预热到这个进度才开始复用 block，留空交给引擎">
                Spark warmup
                <input
                  className={NUM}
                  type="number"
                  step={0.05}
                  value={num('spark_warmup')}
                  placeholder="自动"
                  onChange={(e) => set('spark_warmup', e.target.value === '' ? null : Number(e.target.value))}
                />
              </label>
              <label className={label} title="潜空间行数低于该值就不启用 Spark 复用（短视频保护）">
                Spark min rows
                <input
                  className={NUM}
                  type="number"
                  step={1}
                  value={num('spark_min_rows')}
                  placeholder="自动"
                  onChange={(e) => set('spark_min_rows', e.target.value === '' ? null : Number(e.target.value))}
                />
              </label>
              <label className={label} title="稀疏 topk 比例，留空走引擎默认">
                Spark topk
                <input
                  className={NUM}
                  type="number"
                  step={0.05}
                  value={num('spark_topk')}
                  placeholder="自动"
                  onChange={(e) => set('spark_topk', e.target.value === '' ? null : Number(e.target.value))}
                />
              </label>
              <label className={label} title="参考潜空间的缓存策略：dna 复用上一条参考编码，多镜同角色最省时">
                参考缓存
                <select className={SEL} value={str('ref_cache') || 'off'} onChange={(e) => set('ref_cache', e.target.value)}>
                  {['off', 'auto', 'dna'].map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <label className={label} title="参考 token 剪枝：full 完整；codec 需配 CodecOPSD :ref LoRA；pcrg 免训练剪枝（与分窗/多视频部分互斥）">
                参考 token 策略
                <select className={SEL} value={str('ref_tokens') || 'full'} onChange={(e) => set('ref_tokens', e.target.value)}>
                  <option value="full">full（完整）</option>
                  <option value="codec">codec</option>
                  <option value="pcrg">pcrg</option>
                </select>
              </label>
              <label className={label} title="引导视频编码前的像素预算（MP），默认 0.23；v0.6.2+ 同时用于解码时缩放参考图/引导视频（不放大）；单条 :Xmp 仍优先">
                引导视频预算 MP
                <input
                  className={NUM}
                  type="number"
                  step={0.01}
                  min={0.01}
                  value={num('guide_megapixels')}
                  placeholder="0.23"
                  onChange={(e) => set('guide_megapixels', e.target.value === '' ? '' : Number(e.target.value))}
                />
              </label>
              <label className={label} title="全部参考图的像素预算（MP），留空 = 跟随输出画幅；单张 :0.5mp / :max 仍优先">
                参考图预算 MP
                <input
                  className={NUM}
                  type="number"
                  step={0.01}
                  min={0.01}
                  value={num('sheet_megapixels')}
                  placeholder="跟随画幅"
                  onChange={(e) => set('sheet_megapixels', e.target.value === '' ? '' : Number(e.target.value))}
                />
              </label>

              <label className={label}>
                注意力量化
                <select className={SEL} value={str('attn_quant') || 'auto'} onChange={(e) => set('attn_quant', e.target.value)}>
                  {ATTN.map((v) => (
                    <option key={String(v)} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <label className={label} title="auto = 按显存决定；on = 参考 VLM 编码用完即丢，省显存">
                Ref VLM 丢弃
                <select className={SEL} value={str('ref_vlm_drop') || 'auto'} onChange={(e) => set('ref_vlm_drop', e.target.value)}>
                  {['auto', 'on', 'off'].map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <label className={label} title="精修阶段的权重常驻位置：host = 放到内存，省显存但换模型慢">
                Refiner 驻留
                <select className={SEL} value={str('refiner_residency') || 'auto'} onChange={(e) => set('refiner_residency', e.target.value)}>
                  <option value="auto">auto</option>
                  <option value="host">host（内存常驻，省显存）</option>
                </select>
              </label>


              <label className={label} title="embed = 写进视频元数据；sidecar = 另存 .json；none = 不记录">
                参数元数据
                <select className={SEL} value={str('metadata_mode') || 'embed'} onChange={(e) => set('metadata_mode', e.target.value)}>
                  {['embed', 'sidecar', 'none'].map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>

              <label className={label} title="CFG 之外的独立引导强度，留空用 cfg 的线性策略">
                Guidance
                <input className={NUM} value={str('guidance')} placeholder="留空 = 不单独指定" onChange={(e) => set('guidance', e.target.value)} />
              </label>
              <label className={label} title="Skipped Layer Guidance，形如 7,0.5 起止层与权重；留空关闭">
                SLG
                <input className={NUM} value={str('slg')} placeholder="留空 = 关闭" onChange={(e) => set('slg', e.target.value)} />
              </label>
              <section className="col-span-4 rounded-lg border border-[#7c5cff]/25 bg-[#7c5cff]/[0.06] p-2">
                <label className="flex cursor-pointer items-start gap-2 text-[10.5px] text-white/70" title="一采跑到第 k 步把 x0/audio_state 落成 latent，二采不重建画布、从同一 sigma 尾部续跑；两段都会强制单段直出（--window-frames 0）">
                  <input
                    type="checkbox"
                    className={BOX + ' mt-0.5 shrink-0'}
                    checked={dualEnabled}
                    disabled={!dualEnabled && dualBlocked}
                    onChange={(e) => {
                      if (e.target.checked && dualBlocked) return
                      set('dual_pass_enabled', e.target.checked)
                    }}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block">同分辨率双阶段接力（Dual-Pass）</span>
                    <span className="mt-0.5 block text-[9px] leading-snug text-white/30">v0.5.26+ · --stop-after-step → --canvas + --resume-step</span>
                  </span>
                </label>
                {dualBlocked && (
                  <p className="mt-1 rounded bg-rose-400/10 px-1.5 py-1 text-[9px] leading-relaxed text-rose-200/85">
                    {dualSubmodeBlocked
                      ? `当前模式（${dualSubmode}）不支持双采：Tela 仅在常规 / 多图参考 / 首尾帧单段视频上支持 --stop-after-step；多分镜队列、局部重绘、配音、延长请关闭双采。`
                      : `与 ${dualConflicts.join(' / ')} 互斥：请先关闭对应功能，或关闭双采。`}
                  </p>
                )}
                {dualEnabled && (
                  <>
                    <div className="mt-1.5 grid grid-cols-4 gap-1.5">
                      <label className={label} title={`一采跑到第 k 步提前交棒（1..总步数-1）；留空自动取总步数-2${dualTotalSteps ? `，当前总步数 ${dualTotalSteps}` : ''}`}>
                        切分步数 k
                        <input
                          className={NUM}
                          type="number"
                          min={1}
                          max={dualTotalSteps > 1 ? dualTotalSteps - 1 : undefined}
                          step={1}
                          value={num('dual_pass_split_step')}
                          placeholder={dualTotalSteps > 1 ? `自动（${Math.max(1, dualTotalSteps - 2)}）` : '自动（总步数-2）'}
                          onChange={(e) => set('dual_pass_split_step', e.target.value === '' ? null : Number(e.target.value))}
                        />
                      </label>
                      <label className={label} title="二采使用的采样器（缺省 euler）">
                        二采采样器
                        <select className={SEL} value={str('dual_pass_sampler') || 'euler'} onChange={(e) => set('dual_pass_sampler', e.target.value)}>
                          {DUAL_SAMPLERS.map((v) => (
                            <option key={v} value={v}>
                              {v}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className={label} title="二采 Spark 模式；缺省 off 与 Studio 一致">
                        二采 Spark
                        <select className={SEL} value={str('dual_pass_spark_mode') || 'off'} onChange={(e) => set('dual_pass_spark_mode', e.target.value)}>
                          <option value="off">off</option>
                          <option value="on">on</option>
                        </select>
                      </label>
                      <label className={label} title="二采只挂这一支 LoRA；强度不夹值，支持负数与超过 2">
                        二采 LoRA 强度
                        <LoraStrengthInput
                          className={NUM}
                          value={typeof rp['dual_pass_lora_strength'] === 'number' ? rp['dual_pass_lora_strength'] : 1}
                          disabled={(str('dual_pass_lora') || '').toLowerCase() === 'none'}
                          onChange={(v) => set('dual_pass_lora_strength', v)}
                        />
                      </label>
                      <label className={label + ' col-span-4'} title="留空沿用一采主 LoRA；none = 二采裸跑不挂 LoRA；选文件 = 二采切换成该 LoRA（一采的副 LoRA/追加 LoRA 不会带入二采）">
                        二采主 LoRA
                        <select className={SEL} value={str('dual_pass_lora')} title={str('dual_pass_lora') || '沿用一采主 LoRA'} onChange={(e) => set('dual_pass_lora', e.target.value)}>
                          <option value="">沿用一采主 LoRA</option>
                          <option value="none">不使用 LoRA（裸跑）</option>
                          {str('dual_pass_lora') && str('dual_pass_lora') !== 'none' && !(scan?.available_loras ?? []).includes(str('dual_pass_lora')) ? (
                            <option value={str('dual_pass_lora')}>{str('dual_pass_lora')}</option>
                          ) : null}
                          {(scan?.available_loras ?? []).map((v, i) => (
                            <option key={i} value={v}>
                              {String(v)}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                    <p className="mt-1 text-[9px] leading-relaxed text-white/35">
                      两段同分辨率、不经过 VAE 来回；二采固定单段直出（自动关闭分窗、step-cache 与 ref-cache）。与 DWD、Spectral、潜空间二采、ControlNet、多图以外的多模式/分镜队列互斥；长片若依赖自动分窗请关闭双采。二采的像素超分（--upscaler）只挂在第二段。
                    </p>
                  </>
                )}
              </section>

              <section className="col-span-4 rounded-lg border border-white/[0.07] bg-white/[0.025] p-2">
                <div className="mb-1 flex items-center gap-2 text-[10.5px] text-white/60">
                  多段 Latent 合并解码
                  <span className="text-[9px] text-white/30">tela decode · v0.6.0+ 单次连续解码，减少接缝</span>
                </div>
                <textarea
                  className="scroll-area h-16 w-full resize-none rounded-md border border-white/8 bg-white/[0.04] p-1.5 text-[10.5px] leading-relaxed text-white/80 outline-none placeholder:text-white/20"
                  value={str('latent_decode_inputs')}
                  placeholder={'每行一个 .safetensors 路径（第一行如 E:/out/seg1.safetensors）\n第二段起可加 :overlap=auto 或 :overlap=17'}
                  onChange={(e) => set('latent_decode_inputs', e.target.value)}
                />
                <div className="mt-1 grid grid-cols-4 gap-1.5">
                  <label className={label + ' col-span-2'} title="未在每行写 :overlap= 时，从第二段起统一使用；auto 由引擎按 5+17k 相位自动选">
                    默认重叠帧（overlap）
                    <input
                      className={NUM}
                      value={str('latent_decode_overlap')}
                      placeholder="auto（可填 5+17k）"
                      onChange={(e) => set('latent_decode_overlap', e.target.value.trim())}
                    />
                  </label>
                  <div className="col-span-2 self-end text-[9px] leading-relaxed text-white/30">
                    填了就跳过本次 render，直接把这些 latent 连续解码到本节点输出；使用当前 CRF / 像素格式 / 编码器 / VAE 解码设置。
                  </div>
                </div>
              </section>

              <label className="col-span-4 space-y-0.5 text-[10px] text-white/40">
                额外 CLI 参数
                <input
                  className={NUM}
                  value={str('extra_args')}
                  placeholder="原样追加到命令末尾，如 --no-fast"
                  onChange={(e) => set('extra_args', e.target.value)}
                />
              </label>
            </>
          )}

          {!scan && (
            <div className="col-span-4 mt-1 text-[10px] text-white/30">
              模型清单还在读取（或 Tela 未连接）：已选的值会先按原样显示，清单到了自动补全。
            </div>
          )}
        </div>
      )}
    </div>
  )
}