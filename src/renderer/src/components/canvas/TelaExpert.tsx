import React from 'react'
import { Icon } from '../Icon'
import { useApp } from '../../lib/store'
import { useTelaScan } from '../../lib/telaModels'
import type { NodeGen } from '@shared/types'

const SEL =
  'h-6 w-full rounded-md border border-white/8 bg-white/[0.04] px-1.5 text-[11px] text-white/80 outline-none'
const NUM = SEL + ' tabular-nums'
const BOX = 'h-3.5 w-3.5 rounded border border-white/20 bg-white/[0.06] accent-[#7c5cff]'

const QUANT = ['auto', 'int4', 'int8', 'nvfp4', 'bf16']
const SPARK = ['auto', 'on', 'off']
const CACHE = ['off', 'tea', 'taylor', 'reuse', 'reuse+tea', 'reuse+taylor', 'liteca']
const WINDOW_MODE = ['auto', 'off', 'manual']
const WINDOW_BLEND = ['auto', 'pin', 'pin:carry', 'average', 'warmup']
const ROPE = ['local', 'global']
const ATTN = ['auto', 'int8', 'fp8', 'fp4']
const LORA_MODE = ['auto', 'fold', 'branch', 'ref']
const DIFF = ['auto', 'on', 'off']
const SEED_MODE = ['random', 'increment', 'same']

/** 配方别名 → 面板可读文案：面板上写的就是后端会挂的那一族，不再显示成「未选」 */
const LORA_LABELS: Record<string, string> = {
  auto: '自动（引擎按采样器匹配）',
  none: '不使用 LoRA',
  auto_pika: '自动 · Pika Flex 6步',
  auto_lightx2v: '自动 · LightX2V 8步',
  auto_anyflow2: '自动 · AnyFlow2 4步',
  auto_pih3: '自动 · pi-H3 4步 DWD'
}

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
  const rp = gen.recipeParams ?? {}
  const isImage = kind === 'image'
  /** 本机算力：给 fp8 / fp4 这类要硬件档位的选项做提示，不让它默默选错 */
  const gpuCc = Number(useApp((s) => s.tela?.env?.doctor?.gpu_cc ?? 0))

  const set = (key: string, value: unknown): void => {
    onChange({ recipeParams: { ...rp, [key]: value } })
  }
  const str = (key: string): string => (typeof rp[key] === 'string' ? (rp[key] as string) : '')
  const num = (key: string): string => (typeof rp[key] === 'number' ? String(rp[key]) : '')
  const bool = (key: string): boolean => rp[key] === true

  const label = 'space-y-0.5 text-[10px] text-white/40'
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
        className="flex w-full items-center gap-2 text-left text-[10.5px] font-medium text-white/55 hover:text-white/80"
      >
        <Icon name="chevron" size={11} className={`transition-transform ${open ? '' : '-rotate-90'}`} />
        专家参数
        <span className="font-normal text-white/30">
          {isImage
            ? '模型 / VAE / 量化 / LoRA / 采样 / 超分，与 Tela 工作台图片专家一致'
            : '模型 / 量化 / Sigma / Spark / Cache / 长视频窗口，原样交给 Tela'}
        </span>
      </button>

      {open && (
        <div className="mt-1.5 grid grid-cols-4 gap-1.5">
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
          <label className={label + ' col-span-3'}>
            LoRA
            <select
              className={SEL}
              value={gen.lora ?? ''}
              title={LORA_LABELS[gen.lora ?? ''] ?? gen.lora ?? '不使用 LoRA'}
              onChange={(e) => onChange({ lora: e.target.value })}
            >
              <option value="">不使用 LoRA（不挂载）</option>
              <option value="auto">自动（引擎按采样器匹配）</option>
              {/* 配方下发的是别名（auto_pika / auto_lightx2v …），不在文件列表里，
                  以前这里显示成「不套 LoRA」，让人以为是没挂 LoRA，实际后端挂的是 6 步 Pika。
                  现在按别名给出可读文案，面板所见 = 后端实际用的家族。 */}
              {gen.lora && !(scan?.available_loras ?? []).includes(gen.lora) ? (
                <option value={gen.lora}>{LORA_LABELS[gen.lora] ?? `${gen.lora}（配方）`}</option>
              ) : null}
              {(scan?.available_loras ?? []).map((v, i) => (
                <option key={i} value={v}>
                  {String(v)}
                </option>
              ))}
            </select>
          </label>
          <label className={label}>
            LoRA 强度
            <input
              className={NUM}
              type="number"
              step={0.05}
              value={gen.loraStrength ?? 1}
              onChange={(e) => onChange({ loraStrength: Number(e.target.value) })}
            />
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
              <label className={label + ' col-span-2'}>
                第二个 LoRA
                <select
                  className={SEL}
                  value={str('lora2')}
                  title={str('lora2') || '无'}
                  onChange={(e) => set('lora2', e.target.value)}
                >
                  <option value="">无</option>
                  {str('lora2') && !(scan?.available_loras ?? []).includes(str('lora2')) ? (
                    <option value={str('lora2')}>{str('lora2')}</option>
                  ) : null}
                  {(scan?.available_loras ?? []).map((v, i) => (
                    <option key={i} value={v}>
                      {String(v)}
                    </option>
                  ))}
                </select>
              </label>
              <label className={label}>
                LoRA2 强度
                <input
                  className={NUM}
                  type="number"
                  step={0.05}
                  value={num('lora2_strength') || '1'}
                  onChange={(e) => set('lora2_strength', Number(e.target.value))}
                />
              </label>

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
              <label className={label} title="0 或留空 = 不限；10~100 = 限制显卡功耗百分比">
                GPU 限流 %
                <input className={NUM} type="number" value={num('gpu_limit')} placeholder="0" onChange={(e) => set('gpu_limit', Number(e.target.value))} />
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
              <label className={label + ' col-span-3'}>
                副 LoRA
                <select
                  className={SEL}
                  value={str('lora2')}
                  title={str('lora2') || '不使用副 LoRA'}
                  onChange={(e) => set('lora2', e.target.value)}
                >
                  <option value="">不使用副 LoRA</option>
                  {str('lora2') && !(scan?.available_loras ?? []).includes(str('lora2')) ? (
                    <option value={str('lora2')}>{str('lora2')}（配方）</option>
                  ) : null}
                  {(scan?.available_loras ?? []).map((v, i) => (
                    <option key={i} value={v}>
                      {String(v)}
                    </option>
                  ))}
                </select>
              </label>
              <label className={label}>
                副 LoRA 强度
                <input
                  className={NUM}
                  type="number"
                  step={0.05}
                  value={num('lora2_strength') || '1'}
                  onChange={(e) => set('lora2_strength', Number(e.target.value))}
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
              <label className={label}>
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
              <label className={label}>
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
              <label className={label} title="0 或留空 = 不限；10~100 = 限制显卡功耗百分比">
                GPU 限流 %
                <input className={NUM} type="number" value={num('gpu_limit')} placeholder="0" onChange={(e) => set('gpu_limit', Number(e.target.value))} />
              </label>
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