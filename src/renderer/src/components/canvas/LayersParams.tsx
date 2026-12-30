import React, { useState } from 'react'
import { Icon } from '../Icon'
import { useTelaScan } from '../../lib/telaModels'
import { UPSCALERS } from './UpscaleParams'
import { resolveImageSize, resolveVideoSize, scaleSize, sizeIssue } from '../../lib/telaSize'
import type { NodeGen } from '@shared/types'
import type { TelaCaps } from '@shared/tela'

const SEL =
  'h-6 w-full rounded-md border border-white/8 bg-white/[0.04] px-1.5 text-[11px] text-white/80 outline-none'
const NUM = SEL + ' tabular-nums'
const LABEL = 'space-y-0.5 text-[10px] text-white/40'

/** 未装权重时的统一说法：说清「去哪装」，不让控件点了没反应 */
function missingHint(what: string, where: string): string {
  return `${what}未安装：把权重放到 ${where}（或到设置页的模型管家下载），选中后即可用。`
}

/**
 * Split 二采的自动拆步，逐条对齐 studio 的 `_auto_split_latent_steps`：
 * 引擎要求 S1+S2 == 本次 --steps，面板用它来显示「自动会拆成几+几」。
 */
function luAutoSplit(total: number): [number, number] {
  const preset: Record<number, [number, number]> = {
    2: [1, 1],
    3: [2, 1],
    4: [3, 1],
    5: [3, 2],
    6: [4, 2],
    7: [5, 2],
    8: [6, 2],
    10: [7, 3],
    15: [10, 5],
    25: [17, 8]
  }
  if (!Number.isFinite(total) || total < 2) return [2, 1]
  const hit = preset[Math.round(total)]
  if (hit) return hit
  const s2 = Math.max(1, Math.round(total * 0.3))
  return [Math.max(1, total - s2), s2]
}

/**
 * 增强层参数（tela v0.5.20 能力）：潜空间放大 / 多 LoRA / 结构控制 / 转向向量 / 无级尺寸。
 * 这些位不是每个人都会用，但必须「在」——默认全部关闭，开着才有键发给后端。
 * 每项都带可用性标识：引擎没有这个位、或者本机没装权重，都会直接写在控件旁边。
 */
export function LayersParams({
  gen,
  kind,
  hasRefImage,
  hasRefVideo,
  caps,
  onChange,
  defaultOpen,
  sections = 'all'
}: {
  gen: NodeGen
  kind: 'video' | 'image' | 'swap'
  hasRefImage?: boolean
  hasRefVideo?: boolean
  caps?: TelaCaps
  onChange: (patch: NodeGen) => void
  /** 专家模式下默认展开：分区就在面板里，不用先点一次才知道有哪些能力 */
  defaultOpen?: boolean
  /** all = 画布完整增强层；upscale = 只露「潜空间二采 + 生成后像素超分」（多分镜工作台复用） */
  sections?: 'all' | 'upscale'
}): JSX.Element {
  const [open, setOpen] = useState(!!defaultOpen)
  const [busy, setBusy] = useState(false)
  // 与专家参数共用同一份清单缓存：展开瞬间就有选项，不再等磁盘扫描
  const scan = useTelaScan()

  /** 引导素材：选本地图片/视频 → 上传到 Tela → 存绝对路径（mapping 直接当 control_media 发） */
  const pickControlMedia = async (): Promise<void> => {
    const picked = await window.api.system.openFile({
      filters: [{ name: '图片或视频', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'mp4', 'mov', 'webm', 'mkv'] }]
    })
    const p = (picked ?? [])[0]
    if (!p) return
    setBusy(true)
    try {
      const up = await window.api.tela.upload(p)
      if (up?.ok && up.path) {
        // 选了独立素材就把模式切到 custom：否则面板看着有素材、mapping 按 ref1/video 取连线，属于隐性不一致
        onChange({ controlnetMedia: up.path, controlnetMediaName: up.orig_name || up.filename || '引导素材', controlnetMode: 'custom' })
      }
    } catch {
      /* 上传失败保持原值：静默失败比清空更安全 */
    } finally {
      setBusy(false)
    }
  }

  const luOn = (gen.latentUpscaler ?? '') !== '' && gen.latentUpscaler !== 'off'
  const luMode = (gen.latentUpscalerMode ?? 'split') as 'split' | 'refine' | 'upscale_only'
  /**
   * 本次实际总步数：Sigmas（knots）优先于步数——studio 的编译顺序是 `if valid_knots: --knots / elif steps: --steps`。
   * Split 的 S1+S2 必须等于这个值，否则引擎报 `does not match`，所以面板要能自己算出来。
   */
  const luTotalSteps = (() => {
    const kn = String(gen.recipeParams?.knots ?? '').trim()
    if (kn) {
      const n = kn.split(',').filter((x) => x.trim()).length - 1
      if (n >= 2) return n
    }
    const s = Number(gen.steps ?? 0)
    return Number.isFinite(s) && s > 0 ? s : 0
  })()
  const luSizeRaw = (gen.latentUpscalerSize ?? '').trim()
  const luScaleRaw = String(Number(gen.latentUpscalerScale ?? 2) || 2)
  /** 有显式 W×H 就是「自定义」，否则按倍率档显示 */
  const luScaleSel = luSizeRaw ? 'custom' : luScaleRaw
  // 一段输出的实际像素：跟后端同一张 VIDEO_SIZE_MAP / IMAGE_SIZE_MAP 换算，用来实时显示二采目标
  const customWH =
    Number(gen.sizeW ?? 0) >= 256 && Number(gen.sizeH ?? 0) >= 256 ? `${Math.round(Number(gen.sizeW))}x${Math.round(Number(gen.sizeH))}` : ''
  const baseSize =
    kind === 'image'
      ? resolveImageSize(gen.aspect ?? '', gen.mp ?? '4mp', customWH)
      : resolveVideoSize(gen.aspect ?? '', gen.mp ?? '0.98', customWH)
  // 倍率档算出来的像素只是「按倍率放大再 32 对齐」的预估，真实尺寸由引擎定，所以加 ≈
  const luScaledTarget = scaleSize(baseSize, Number(gen.latentUpscalerScale ?? 2))
  const luTarget = luSizeRaw || (luScaledTarget ? `≈${luScaledTarget}` : '')
  /** 目标倍率 / 分辨率：切档位时把另一头的值清干净，避免 scale 和 size 同时被发给后端 */
  const pickLuScale = (v: string): void => {
    if (v === 'custom') {
      setGen({ latentUpscalerSize: luSizeRaw || scaleSize(baseSize, 2) || '1920x1088', latentUpscalerScale: 2 })
    } else {
      setGen({ latentUpscalerScale: Number(v) || 2, latentUpscalerSize: '' })
    }
  }

  const extraCount = (gen.extraLoras ?? []).filter((l) => l?.file).length
  const cnOn = (gen.controlnetMode ?? 'off') !== 'off'
  const sizeOn = Number(gen.sizeW ?? 0) >= 256 && Number(gen.sizeH ?? 0) >= 256
  const dialCount = (gen.dials ?? '').split(/[\n,]/).filter((s) => s.trim()).length
  const postOn = !!gen.postUpscale && (gen.upscaler ?? 'off') !== 'off'
  const refmodCount = (gen.refmods ?? []).filter((m) => m?.name).length

  const upscaleOnly = sections === 'upscale'
  // 一行摘要：收起时也知道自己开了什么，不用每次展开确认
  const summary = [
    luOn ? `潜放大 ${gen.latentUpscaler}${luSizeRaw ? ` ${luSizeRaw}` : ` ×${luScaleRaw}`}` : '',
    ...(upscaleOnly
      ? []
      : [
          extraCount ? `+${extraCount} LoRA` : '',
          cnOn ? '结构控制' : '',
          sizeOn ? `${Math.round(Number(gen.sizeW) / 32) * 32}×${Math.round(Number(gen.sizeH) / 32) * 32}` : '',
          dialCount ? `转向 ${dialCount}` : '',
          refmodCount ? `RefMod ${refmodCount}` : '',
          gen.refSizeMode && gen.refSizeMode !== 'auto' ? `参考 ${gen.refSizeMode}` : '',
          String(gen.recipeParams?.spectral ?? 'off') !== 'off' ? `Spectral ${String(gen.recipeParams?.spectral)}` : ''
        ]),
    postOn ? `生成后超分 ${gen.upscaler || 'relayvsr'} ×${gen.upscalerScale ?? 2}` : ''
  ]
    .filter(Boolean)
    .join(' · ')

  const canLatent = kind !== 'image'
  const canControl = kind !== 'image'
  // Spark 复用是 tela v0.5.20 起才有的开关；老引擎留着这个下拉只会让人以为改了参数
  const canSpark = kind !== 'image' && caps?.spark_reblock_reuse !== false

  return (
    <div className="rounded-lg border border-white/8 bg-black/20 px-2 py-1.5">
      <button
        data-nodrag
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation()
          setOpen((v) => !v)
        }}
        className="flex w-full items-center gap-2 text-left text-[10.5px] text-white/50 hover:text-white/75"
      >
        <Icon name="chevron" size={11} className={`shrink-0 transition-transform ${open ? '' : '-rotate-90'}`} />
        <span className="shrink-0 whitespace-nowrap">{upscaleOnly ? '二采与超分' : '增强层'}</span>
        <span className="min-w-0 flex-1 truncate text-[10px] font-normal text-white/30">
          {summary || (upscaleOnly ? '潜空间二采 / 生成后像素超分' : '潜空间放大 / 多 LoRA / 结构控制 / 无级尺寸')}
        </span>
      </button>

      {open && (
        <div className="mt-1.5 space-y-2">
          {/* 潜空间放大 */}
          {canLatent && (
            <section className="rounded-md bg-white/[0.03] p-1.5">
              <div className="mb-1 flex items-center gap-1.5">
                <span className="text-[10.5px] text-white/60">潜空间二采</span>
                {caps?.latent_upscaler === false ? (
                  <span className="rounded bg-amber-400/15 px-1 text-[9px] text-amber-200/80">需引擎 v0.5.20+</span>
                ) : (
                  <span className="rounded bg-[#4df2c8]/12 px-1 text-[9px] text-[#4df2c8]/80">引擎已支持</span>
                )}
                {luOn && luTarget ? (
                  <span
                    className="mono ml-auto rounded bg-[#7c5cff]/15 px-1 text-[9px] text-[#b9a7ff]/90"
                    title={`一段输出 ${baseSize || '未知'}，二采后 ${luTarget}`}
                  >
                    目标 {luTarget}
                  </span>
                ) : (
                  <span className="ml-auto text-[9px] text-white/25">默认关 · 比像素超分更保细节</span>
                )}
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                <label className={LABEL + ' col-span-2'}>
                  权重
                  <select
                    className={SEL}
                    value={luOn ? (gen.latentUpscaler as string) : ''}
                    title={gen.latentUpscaler || '关闭'}
                    onChange={(e) => setGen({ latentUpscaler: e.target.value })}
                  >
                    <option value="">关闭</option>
                    {luOn && !(scan?.available_latent_upscalers ?? []).includes(gen.latentUpscaler as string) ? (
                      <option value={gen.latentUpscaler as string}>{gen.latentUpscaler}</option>
                    ) : null}
                    {(scan?.available_latent_upscalers ?? []).map((v) => (
                      <option key={v} value={v}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
                <label className={LABEL}>
                  模式
                  <select
                    className={SEL}
                    value={gen.latentUpscalerMode ?? 'split'}
                    onChange={(e) => setGen({ latentUpscalerMode: e.target.value as NodeGen['latentUpscalerMode'] })}
                  >
                    <option value="split">split 二采</option>
                    <option value="refine">refine 同模型</option>
                    <option value="upscale_only">纯放大</option>
                  </select>
                </label>
                <label className={LABEL}>
                  目标倍率 / 分辨率
                  <select className={SEL} value={luScaleSel} onChange={(e) => pickLuScale(e.target.value)}>
                    <option value="2">2×（默认）</option>
                    <option value="1.5">1.5×</option>
                    <option value="custom">自定义 W×H</option>
                    {luScaleSel !== '2' && luScaleSel !== '1.5' && luScaleSel !== 'custom' ? (
                      <option value={luScaleSel}>{luScaleSel}×（节点原值）</option>
                    ) : null}
                  </select>
                </label>

                {luOn && (
                  <label className={LABEL}>
                    精炼步数 steps
                    <select
                      className={SEL}
                      value={String(gen.latentUpscalerSteps ?? 0)}
                      title="latent_upscaler_steps：1 或 2 步精炼（tela v0.5.23+）；不选由引擎按模式自动决定"
                      onChange={(e) => setGen({ latentUpscalerSteps: Number(e.target.value) || undefined })}
                    >
                      <option value="0">自动（引擎默认）</option>
                      <option value="1">1 步</option>
                      <option value="2">2 步</option>
                    </select>
                  </label>
                )}

                {/* 自定义目标尺寸：后端要求宽高都是 32 的倍数，填错会直接报硬冲突，这里先拦一道 */}
                {luOn && luScaleSel === 'custom' && (
                  <>
                    <label className={LABEL + ' col-span-2'}>
                      目标 W×H（32 对齐）
                      <input
                        className={NUM}
                        placeholder="如 1920x1088"
                        value={gen.latentUpscalerSize ?? ''}
                        onChange={(e) =>
                          onChange({ latentUpscalerSize: e.target.value.replace(/[^0-9xX×]/g, '').replace(/[×X]/g, 'x') })
                        }
                      />
                    </label>
                    <div className="col-span-2 flex items-end text-[9.5px] leading-relaxed text-white/30">
                      {sizeIssue(gen.latentUpscalerSize ?? '') ? (
                        <span className="text-amber-300/85">{sizeIssue(gen.latentUpscalerSize ?? '')}</span>
                      ) : (
                        `一段输出 ${baseSize || '按后端档位'}；2× 应该是 ≈${scaleSize(baseSize, 2) || '—'}`
                      )}
                    </div>
                  </>
                )}

                {/* split：一段 / 二段的步数拆分 + 分界 sigma（留空都由引擎按总步数自动拆） */}
                {luOn && luMode === 'split' && (
                  <>
                    <label className={LABEL}>
                      一段低分步数 S1
                      <input
                        className={NUM}
                        type="number"
                        min={0}
                        max={32}
                        placeholder="自动"
                        value={gen.latentUpscalerS1 ?? ''}
                        onChange={(e) =>
                          onChange({ latentUpscalerS1: e.target.value === '' ? undefined : Math.max(0, Math.round(Number(e.target.value))) })
                        }
                      />
                    </label>
                    <label className={LABEL}>
                      二段高分步数 S2
                      <input
                        className={NUM}
                        type="number"
                        min={0}
                        max={32}
                        placeholder="自动"
                        value={gen.latentUpscalerS2 ?? ''}
                        onChange={(e) =>
                          onChange({ latentUpscalerS2: e.target.value === '' ? undefined : Math.max(0, Math.round(Number(e.target.value))) })
                        }
                      />
                    </label>
                    <label className={LABEL}>
                      分界 sigma
                      <input
                        className={NUM}
                        type="number"
                        step={0.05}
                        min={0.05}
                        max={0.95}
                        placeholder="自动"
                        value={gen.latentUpscalerSplitSigma ?? ''}
                        onChange={(e) =>
                          onChange({
                            latentUpscalerSplitSigma:
                              e.target.value === '' ? undefined : Math.min(0.95, Math.max(0.05, Number(e.target.value)))
                          })
                        }
                      />
                    </label>
                    <div className="col-span-4 text-[9px] leading-relaxed text-white/28">
                      {(() => {
                        const luTotal = luTotalSteps
                        const a = Number(gen.latentUpscalerS1)
                        const b = Number(gen.latentUpscalerS2)
                        const given = Number.isFinite(a) && a > 0 && Number.isFinite(b) && b > 0
                        if (given && luTotal > 0 && a + b !== luTotal) {
                          return (
                            <span className="text-amber-300/85">
                              S1+S2 = {a + b}，与本次总步数 {luTotal} 不符，引擎会拒绝（`--steps {luTotal} does not match {a}+{b}`）
                            </span>
                          )
                        }
                        if (given) {
                          return (
                            <span className={luTotal > 0 ? 'text-white/40' : 'text-white/28'}>
                              {luTotal > 0 ? `S1+S2 = ${a + b}，与总步数 ${luTotal} 一致` : `S1+S2 = ${a + b}（总步数在引擎侧，务必对齐）`}
                            </span>
                          )
                        }
                        const sp = luTotal > 0 ? luAutoSplit(luTotal) : null
                        return (
                          <>
                            留空 = 引擎按本次总步数自动拆
                            {sp && luTotal > 0 ? (
                              <span className="text-white/45">
                                 {' '}
                                ：{luTotal} 步 → <b className="font-medium">{sp[0]}+{sp[1]}</b>
                              </span>
                            ) : (
                              <span className="text-white/25">（总步数未定：先设「步数」或 Sigmas，这里才能算出拆法）</span>
                            )}
                            <br />
                            常用档位：4→3+1、6→4+2、8→6+2、15→10+5、25→17+8；其他按 30% 取二段
                          </>
                        )
                      })()}
                    </div>
                  </>
                )}

                {/* refine：同模型二采只吃 denoise，二段步数由引擎按 denoise 推 */}
                {luOn && luMode === 'refine' && (
                  <>
                    <label className={LABEL}>
                      二段重绘 denoise
                      <input
                        className={NUM}
                        type="number"
                        step={0.05}
                        min={0.05}
                        max={1}
                        value={gen.latentUpscalerDenoise ?? 0.45}
                        onChange={(e) => onChange({ latentUpscalerDenoise: Number(e.target.value) })}
                      />
                    </label>
                    <div className="col-span-3 flex items-end text-[9px] leading-relaxed text-white/28">
                      二段高分精修步数 = max(min(一段步数, 4), ceil(一段步数 × denoise))；官方直跑默认 0.45
                    </div>
                  </>
                )}
                {luOn && luMode === 'upscale_only' && (
                  <div className="col-span-4 text-[9px] leading-relaxed text-white/28">
                    纯放大不再重绘：不吃 S1 / S2 / denoise，只用倍率或 W×H；与 pi-H3 DWD 适配器互斥。
                  </div>
                )}

                <div className="col-span-4 text-[9.5px] leading-relaxed text-white/28">
                  {scan && (scan.available_latent_upscalers ?? []).length === 0
                    ? missingHint('潜空间放大权重', 'models/latent_upscale_models')
                    : 'split 会在后半程换模型二采（引擎自动按 4→3+1 / 6→4+2 拆步）；已经开像素超分时两段会串联，显存不够先关一个。'}
                </div>
                {luOn && luMode === 'refine' && Number(gen.latentUpscalerDenoise ?? 0.45) > 0.6 && (
                  <div className="col-span-4 text-[9.5px] leading-relaxed text-amber-300/80">
                    重绘 denoise {Number(gen.latentUpscalerDenoise)} 偏高：二采会把一段画出来的细节大面积重画掉，成片会发软发糊。官方直跑默认 0.45，保细节建议 ≤0.5。
                  </div>
                )}
                {/* L3 硬冲突前置提示：split 与长视频分窗底层互斥，提交后才报错就是白跑一轮 */}
                {luOn && luMode === 'split' && Number(gen.seconds ?? 0) > 22 && (
                  <div className="col-span-4 text-[9.5px] leading-relaxed text-rose-300/85">
                    {gen.seconds}s 超过 22s 安全线会自动分窗；split 二采依赖 `--stop-after-step`，引擎明确禁止与分窗同用，现在提交会被直接拦下。改成 refine（同模型二采），或把时长压回 22s 以内。
                  </div>
                )}
                {luOn && gen.submode === 'shots' && caps?.shots_upscaler_fixed === false && (
                  <div className="col-span-4 text-[9.5px] leading-relaxed text-amber-300/85">
                    分镜多段 + 潜空间二采需引擎 v0.5.20+，当前引擎没报这个能力位，提交会被拦。先升引擎，或只给单镜开二采。
                  </div>
                )}
              </div>
            </section>
          )}

          {/* 生成后像素超分：视频 / 图片都吃，勾上就和生成走同一条任务，直接出放大结果 */}
          <section className="rounded-md bg-white/[0.03] p-1.5">
            <div className="mb-1 flex items-center gap-1.5">
              <span className="text-[10.5px] text-white/60">生成后像素超分</span>
              {caps?.upscaler === false ? (
                <span className="rounded bg-amber-400/15 px-1 text-[9px] text-amber-200/80">需引擎 v0.5.19+</span>
              ) : null}
              <span className="ml-auto text-[9px] text-white/25">--upscaler</span>
            </div>
            <div className="mb-1 grid grid-cols-2 gap-1">
              <button
                className={`h-6 rounded-md text-[10.5px] ${
                  postOn ? 'bg-white/[0.06] text-white/45 hover:bg-white/10' : 'bg-white/[0.08] text-white'
                }`}
                onClick={() => onChange({ postUpscale: false })}
              >
                关闭
              </button>
              <button
                className={`h-6 rounded-md text-[10.5px] ${
                  postOn ? 'bg-emerald-500/25 text-emerald-100' : 'bg-white/[0.06] text-white/60 hover:bg-white/10'
                }`}
                onClick={() => onChange({ postUpscale: true, upscaler: gen.upscaler && gen.upscaler !== 'off' ? gen.upscaler : 'relayvsr' })}
              >
                开启像素超分
              </button>
            </div>
            <div className={`grid grid-cols-4 gap-1.5 ${postOn ? '' : 'pointer-events-none opacity-40'}`}>
              <label className={LABEL + ' col-span-2'}>
                超分引擎
                <select className={SEL} value={gen.upscaler && gen.upscaler !== 'off' ? gen.upscaler : 'relayvsr'} onChange={(e) => onChange({ upscaler: e.target.value })}>
                  {UPSCALERS.map((u) => (
                    <option key={u.id} value={u.id} title={u.hint}>
                      {u.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className={LABEL}>
                放大倍率
                <select className={SEL} value={String(gen.upscalerScale ?? 2)} onChange={(e) => onChange({ upscalerScale: Number(e.target.value) })}>
                  {[2, 1.5, 3, 4].map((n) => (
                    <option key={n} value={n}>
                      ×{n}
                    </option>
                  ))}
                </select>
              </label>
              <label className={LABEL}>
                权重精度
                <select className={SEL} value={gen.upscalerQuant ?? 'int8'} onChange={(e) => onChange({ upscalerQuant: e.target.value })}>
                  <option value="int8">INT8 / 自动 ConvRot</option>
                  <option value="bf16">BF16</option>
                </select>
              </label>
              <label className={LABEL}>
                锐度细节
                <input
                  className={NUM}
                  type="number"
                  step={0.05}
                  min={0}
                  max={1}
                  value={gen.upscalerDetail ?? 1}
                  onChange={(e) => onChange({ upscalerDetail: Number(e.target.value) })}
                />
              </label>
              <label className={LABEL}>
                关键帧间隔（帧）
                <input
                  className={NUM}
                  type="number"
                  step={1}
                  min={1}
                  value={gen.upscalerInterval ?? 15}
                  onChange={(e) => onChange({ upscalerInterval: Number(e.target.value) })}
                />
              </label>
              <label className={LABEL + ' col-span-2'}>
                超分后色彩修复
                <select
                  className={SEL}
                  value={gen.upscalerColorFix ?? 'lab'}
                  onChange={(e) => onChange({ upscalerColorFix: e.target.value })}
                  title="studio 的 --color-fix：lab 是默认（不发参数），其余三档会显式传给 SeedVR2"
                >
                  <option value="lab">lab（默认，原色对齐）</option>
                  <option value="wavelet">wavelet 小波对齐</option>
                  <option value="adain">adain 色彩统计迁移</option>
                  <option value="off">off 不做修复</option>
                </select>
              </label>
            </div>
            {postOn && (
              <div className="mt-1 text-[9.5px] leading-relaxed text-white/28">
                超分在同一条任务里接着跑，耗时与显存都会明显上升；SeedVR2 两档更吃显存，12G 卡建议先试 RelayVSR。
              </div>
            )}
            {postOn && kind === 'image' && String(gen.mp ?? '') === '16mp' && (
              <div className="mt-1 rounded bg-amber-400/10 px-1.5 py-1 text-[9.5px] leading-relaxed text-amber-200/85">
                当前是 16MP 图片：画布不会向 Studio 发 <code>--upscaler</code>（5120×2880 再 ×2 会到 59MP，超分器会在墙面、天空、皮肤等平坦区注入细颗粒）——本次不会执行超分。要超分请把像素档改成 8MP 或 4MP 再生成。
              </div>
            )}
          </section>

          {!upscaleOnly && (
            <>
          {/*
            LiteCa 步缓存（tela v0.5.24 的 --step-cache）：多步采样里跨步复用料，
            官方实测多步视频 1.7~1.8×。走 recipeParams 原样透传，不开独立通道。
          */}
          {canLatent && (
            <section className="rounded-md bg-white/[0.03] p-1.5">
              <div className="mb-1 flex items-center gap-1.5">
                <span className="text-[10.5px] text-white/60">步缓存 LiteCa</span>
                {caps?.step_cache === false ? (
                  <span className="rounded bg-amber-400/15 px-1 text-[9px] text-amber-200/80">需引擎 v0.5.24+</span>
                ) : (
                  <span className="rounded bg-[#4df2c8]/12 px-1 text-[9px] text-[#4df2c8]/80">可提速 1.7~1.8×</span>
                )}
                <span className="ml-auto text-[9px] text-white/25">步数越多省得越多</span>
              </div>
              <label className={LABEL}>
                模式
                <select
                  className={SEL}
                  value={String(gen.recipeParams?.step_cache ?? 'off')}
                  disabled={caps?.step_cache === false}
                  onChange={(e) => onChange({ recipeParams: { ...(gen.recipeParams ?? {}), step_cache: e.target.value } })}
                >
                  <option value="off">关闭（默认）</option>
                  <option value="tea">tea</option>
                  <option value="taylor">taylor</option>
                  <option value="reuse">reuse（复用步）</option>
                  <option value="reuse+tea">reuse+tea</option>
                  <option value="reuse+taylor">reuse+taylor</option>
                  <option value="liteca">liteca（LiteCa · 需 v0.5.24+）</option>
                </select>
              </label>
            </section>
          )}

          {/*
            Spectral Tracing（tela v0.5.23 的 --spectral）：粗到细扩散，在粗步只算缩小的画面（speed 连参考一起缩），
            走 recipeParams 原样透传（ImageGenReq / VideoGenReq / SwapGenReq 都继承 CommonGenMixin.spectral）。
          */}
          <section className="rounded-md bg-white/[0.03] p-1.5">
            <div className="mb-1 flex items-center gap-1.5">
              <span className="text-[10.5px] text-white/60">Spectral 频谱轨迹缓存</span>
              {caps?.spectral === false ? (
                <span className="rounded bg-amber-400/15 px-1 text-[9px] text-amber-200/80">需引擎 v0.5.23+</span>
              ) : (
                <span className="rounded bg-[#4df2c8]/12 px-1 text-[9px] text-[#4df2c8]/80">可提速 · 粗步降分辨率</span>
              )}
            </div>
            <label className={LABEL}>
              模式
              <select
                className={SEL}
                value={String(gen.recipeParams?.spectral ?? 'off')}
                disabled={caps?.spectral === false}
                onChange={(e) => onChange({ recipeParams: { ...(gen.recipeParams ?? {}), spectral: e.target.value } })}
              >
                <option value="off">off（关闭 · 默认）</option>
                <option value="on">on（粗步缩小生成画面，参考保持全分辨率）</option>
                <option value="speed">speed（连密集参考一起缩 · 最省 · 需 v0.5.24+）</option>
              </select>
            </label>
            <div className="mt-1 text-[9px] leading-relaxed text-white/25">
              仅支持 lcm / euler / piflow / res_multistep / dpmpp_2m 采样器；与分窗、续写、配音、Remake、局部重绘、结构控制、潜空间放大、强引导等互斥（后端会拦）。
            </div>
          </section>

          {/* 多 LoRA */}
          <section className="rounded-md bg-white/[0.03] p-1.5">
            <div className="mb-1 flex items-center gap-1.5">
              <span className="shrink-0 text-[10.5px] text-white/60">追加 LoRA</span>
              <button
                className="ml-auto shrink-0 whitespace-nowrap rounded bg-white/8 px-1.5 py-0.5 text-[10px] text-white/70 hover:bg-white/14"
                onClick={() => setGen({ extraLoras: [...(gen.extraLoras ?? []), { file: '', strength: 1 }] })}
              >
                + 追加
              </button>
            </div>
            <div className="mb-1 text-[9px] leading-snug text-white/25">可无限叠加，后端自动去重并与主 LoRA 合并</div>
            {(gen.extraLoras ?? []).map((l, i) => (
              <div key={i} className="mb-1 grid grid-cols-6 items-center gap-1">
                <select
                  className={SEL + ' col-span-4'}
                  value={l.file}
                  onChange={(e) => {
                    const next = [...(gen.extraLoras ?? [])]
                    next[i] = { ...next[i], file: e.target.value }
                    setGen({ extraLoras: next })
                  }}
                >
                  <option value="">选择 LoRA 文件</option>
                  {l.file && !(scan?.available_loras ?? []).includes(l.file) ? <option value={l.file}>{l.file}</option> : null}
                  {(scan?.available_loras ?? []).map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
                <input
                  className={NUM}
                  type="number"
                  step={0.05}
                  value={l.strength}
                  onChange={(e) => {
                    const next = [...(gen.extraLoras ?? [])]
                    next[i] = { ...next[i], strength: Number(e.target.value) }
                    setGen({ extraLoras: next })
                  }}
                />
                <button
                  className="h-6 rounded bg-white/8 text-[10px] text-white/50 hover:bg-rose-500/20 hover:text-rose-200"
                  onClick={() => setGen({ extraLoras: (gen.extraLoras ?? []).filter((_, k) => k !== i) })}
                >
                  移除
                </button>
              </div>
            ))}
            {(gen.extraLoras ?? []).length > 1 && (
              <div className="text-[9.5px] text-amber-200/70">
                叠了两个以上加速 LoRA 或折叠在量化 DiT 上时，越多条越容易画质塌陷；一条加速 + 一条风格是稳的组合。
              </div>
            )}
          </section>

          {/* 参考模块 RefMod：选已有模块 + 强度 + 份数（studio 的 refmods 字段，以前画布一个都没发） */}
          <section className="rounded-md bg-white/[0.03] p-1.5">
            <div className="mb-1 flex items-center gap-1.5">
              <span className="shrink-0 text-[10.5px] text-white/60">参考模块 RefMod</span>
              <button
                className="ml-auto shrink-0 whitespace-nowrap rounded bg-white/8 px-1.5 py-0.5 text-[10px] text-white/70 hover:bg-white/14"
                onClick={() => setGen({ refmods: [...(gen.refmods ?? []), { name: '', strength: 1, copies: 1 }] })}
              >
                + 挂模块
              </button>
            </div>
            <div className="mb-1 text-[9px] leading-snug text-white/25">参考图之外再挂一层预训练修饰，权重越界后端直接忽略</div>
            {(gen.refmods ?? []).map((m, i) => (
              <div key={i} className="mb-1 grid grid-cols-6 items-center gap-1">
                <select
                  className={SEL + ' col-span-3'}
                  value={m.name}
                  onChange={(e) => {
                    const next = [...(gen.refmods ?? [])]
                    next[i] = { ...next[i], name: e.target.value }
                    setGen({ refmods: next })
                  }}
                >
                  <option value="">选择模块</option>
                  {m.name && !(scan?.available_refmods ?? []).includes(m.name) ? <option value={m.name}>{m.name}</option> : null}
                  {(scan?.available_refmods ?? []).map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
                <input
                  className={NUM}
                  type="number"
                  step={0.05}
                  min={0}
                  max={1}
                  title="强度 0-1"
                  value={m.strength}
                  onChange={(e) => {
                    const next = [...(gen.refmods ?? [])]
                    next[i] = { ...next[i], strength: Number(e.target.value) }
                    setGen({ refmods: next })
                  }}
                />
                <input
                  className={NUM}
                  type="number"
                  step={1}
                  min={1}
                  max={10}
                  title="份数 1-10（份数越大占位越多）"
                  value={m.copies ?? 1}
                  onChange={(e) => {
                    const next = [...(gen.refmods ?? [])]
                    next[i] = { ...next[i], copies: Number(e.target.value) }
                    setGen({ refmods: next })
                  }}
                />
                <button
                  className="h-6 rounded bg-white/8 text-[10px] text-white/50 hover:bg-rose-500/20 hover:text-rose-200"
                  onClick={() => setGen({ refmods: (gen.refmods ?? []).filter((_, k) => k !== i) })}
                >
                  移除
                </button>
              </div>
            ))}
            {(gen.refmods ?? []).length > 0 && (
              <div className="text-[9.5px] leading-relaxed text-white/28">
                {scan && (scan.available_refmods ?? []).length === 0
                  ? missingHint('参考模块权重', 'models/refmods')
                  : '中间两格依次是强度（0-1）和份数（1-10）；有的模块自带画面，会额外占参考图槽，参考图别放满 9 张。'}
              </div>
            )}
          </section>

          {/* 参考图约束 + 潜放大目标尺寸：以前这两项后端都收，画布没入口 */}
          <section className="rounded-md bg-white/[0.03] p-1.5">
            <div className="mb-1 flex items-center gap-1.5">
              <span className="text-[10.5px] text-white/60">参考图上限</span>
              <span className="ml-auto text-[9px] text-white/25">--ref 后缀：:max / :match / :0.92mp</span>
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              <label className={LABEL + ' col-span-2'}>
                参考图上限
                <select
                  className={SEL}
                  value={gen.refSizeMode ?? 'auto'}
                  onChange={(e) => setGen({ refSizeMode: e.target.value as NodeGen['refSizeMode'] })}
                  title="引擎默认按自己的上限夹；选具体档会给参考图加 :max / :0.92mp 后缀"
                >
                  <option value="auto">交给引擎（不加后缀）</option>
                  <option value="max">:max 按引擎上限</option>
                  <option value="0.92mp">:0.92mp 压到 0.92MP（省显存，参考细节会掉）</option>
                  {kind === 'image' ? <option value="match">:match 对齐首帧</option> : null}
                </select>
              </label>
              {canLatent && (
                <div className="col-span-2 flex items-end text-[9.5px] leading-relaxed text-white/30">
                  潜放大目标尺寸已并进上面的「潜空间二采 → 目标倍率 / 分辨率」
                </div>
              )}
              {!canLatent && (
                <div className="col-span-2 text-[9.5px] leading-relaxed text-white/25">
                  图片链路没有潜空间放大（studio 的 ImageGenReq 不带这组字段），要放大用下面的生成后超分。
                </div>
              )}
              <div className="col-span-4 text-[9.5px] leading-relaxed text-white/28">
                参考图上限是「生成时喂给引擎的参考图分辨率」，压小能省显存、比例失真更少。
              </div>
              {gen.refSizeMode === '0.92mp' && (
                <div className="col-span-4 text-[9.5px] leading-relaxed text-amber-300/80">
                  当前把参考图压到 0.92MP 再送进模型：身份、服饰纹理、材质细节都会先丢一层，多参还原度明显下降。后端直跑是不压的，想对齐直跑效果请改回「交给引擎」。
                </div>
              )}
            </div>
          </section>


          {/* 结构控制 */}
          {canControl && (
            <section className="rounded-md bg-white/[0.03] p-1.5">
              <div className="mb-1 flex items-center gap-1.5">
                <span className="text-[10.5px] text-white/60">结构控制</span>
                {caps?.controlnet === false ? (
                  <span className="rounded bg-amber-400/15 px-1 text-[9px] text-amber-200/80">需引擎 v0.5.20+</span>
                ) : null}
                <span className="ml-auto text-[9px] text-white/25">ControlNet-Union v2</span>
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                <label className={LABEL + ' col-span-2'}>
                  权重文件
                  <select
                    className={SEL}
                    value={gen.controlnetFile ?? ''}
                    onChange={(e) => setGen({ controlnetFile: e.target.value, controlnetMode: e.target.value ? gen.controlnetMode ?? 'ref1' : 'off' })}
                  >
                    <option value="">未启用</option>
                    {gen.controlnetFile && !(scan?.available_controlnets ?? []).includes(gen.controlnetFile) ? (
                      <option value={gen.controlnetFile}>{gen.controlnetFile}</option>
                    ) : null}
                    {(scan?.available_controlnets ?? []).map((v) => (
                      <option key={v} value={v}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
                {/* 引导素材：面板里单独挑一张图 / 一段视频，优先于连入的参考素材 */}
                <div className="col-span-4 flex items-center gap-1">
                  <button
                    className="h-6 flex-1 truncate rounded bg-white/[0.06] px-1.5 text-[10.5px] text-white/55 hover:bg-white/12 hover:text-white"
                    onClick={() => void pickControlMedia()}
                    title="单独选引导图/视频（不依赖节点连线）；会和强度/起止一起发给引擎"
                  >
                    {busy ? '上传中…' : gen.controlnetMediaName ? `引导素材：${gen.controlnetMediaName}` : '选择引导视频或图片'}
                  </button>
                  {gen.controlnetMedia ? (
                    <button
                      className="h-6 w-6 rounded bg-white/[0.06] text-[10.5px] text-white/40 hover:bg-white/12 hover:text-white"
                      onClick={() => onChange({ controlnetMedia: '', controlnetMediaName: '' })}
                      title="清除引导素材，改用节点连入的素材"
                    >
                      ×
                    </button>
                  ) : null}
                </div>
                <label className={LABEL}>
                  控制素材
                  <select
                    className={SEL}
                    value={gen.controlnetMode ?? 'ref1'}
                    onChange={(e) => setGen({ controlnetMode: e.target.value as NodeGen['controlnetMode'] })}
                  >
                    <option value="ref1">第 1 张参考图{hasRefImage ? '' : '（未连入）'}</option>
                    <option value="video">连入视频{hasRefVideo ? '' : '（未连入）'}</option>
                    {(gen.controlnetMedia ?? '').trim() ? (
                      <option value="custom">自定义：{gen.controlnetMediaName || '已选素材'}</option>
                    ) : null}
                  </select>
                </label>
                <label className={LABEL}>
                  强度
                  <input
                    className={NUM}
                    type="number"
                    step={0.05}
                    min={0}
                    max={2}
                    value={gen.controlnetStrength ?? 1}
                    onChange={(e) => setGen({ controlnetStrength: Number(e.target.value) })}
                  />
                </label>
                <label className={LABEL}>
                  起止
                  <span className="flex gap-1">
                    <input
                      className={NUM}
                      type="number"
                      step={0.05}
                      value={gen.controlnetStart ?? 0}
                      onChange={(e) => setGen({ controlnetStart: Number(e.target.value) })}
                    />
                    <input
                      className={NUM}
                      type="number"
                      step={0.05}
                      value={gen.controlnetEnd ?? 1}
                      onChange={(e) => setGen({ controlnetEnd: Number(e.target.value) })}
                    />
                  </span>
                </label>
                <div className="col-span-4 text-[9.5px] leading-relaxed text-white/28">
                  {scan && (scan.available_controlnets ?? []).length === 0
                    ? missingHint('ControlNet-Union 权重', 'models/controlnet')
                    : '与 NVFP4 / Remake / StepCache 互斥：同时开会直接被后端拦下。'}
                </div>
              </div>
            </section>
          )}

          {/* 分镜：逐镜重抽 + 拆段导出 */}
          {gen.submode === 'shots' && (
            <section className="rounded-md bg-white/[0.03] p-1.5">
              <div className="mb-1 flex items-center gap-1.5">
                <span className="text-[10.5px] text-white/60">分镜</span>
                <span className="text-[9px] text-white/25">
                  提示词用 || 或换行分镜；检测切镜写入的镜头长度会按秒逐镜生效
                </span>
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                <label className={LABEL + ' col-span-2'}>
                  只重抽第几镜
                  <select
                    className={SEL}
                    value={Number(gen.shotOnly ?? 0)}
                    onChange={(e) => setGen({ shotOnly: Number(e.target.value) })}
                  >
                    <option value={0}>全部（整段）</option>
                    {shotIndexList().map((n) => (
                      <option key={n} value={n}>
                        第 {n} 镜
                      </option>
                    ))}
                  </select>
                </label>
                <label className="col-span-2 mt-3 flex items-center gap-1.5 text-[10.5px] text-white/60">
                  <input
                    type="checkbox"
                    className="h-3.5 w-3.5 rounded border border-white/20 bg-white/[0.06] accent-[#7c5cff]"
                    checked={!!gen.shotsSplitExport}
                    onChange={(e) => setGen({ shotsSplitExport: e.target.checked })}
                  />
                  按镜拆成多段导出
                </label>
                <label className="col-span-4 flex items-center gap-1.5 text-[10.5px] text-white/60">
                  <input
                    type="checkbox"
                    className="h-3.5 w-3.5 rounded border border-white/20 bg-white/[0.06] accent-[#7c5cff]"
                    checked={gen.shotsFollowFirst !== false}
                    onChange={(e) => setGen({ shotsFollowFirst: e.target.checked })}
                  />
                  后续镜头沿用首镜采样参数
                  <span className="text-[9px] text-white/25">关掉 = 每镜各跑自己的档位，曝光/风格可能不连续</span>
                </label>
              </div>
              {(gen.shotsPlan?.length ?? 0) > 1 && (
                <div className="mt-1 text-[9.5px] text-white/30">
                  {`当前镜头表：${(gen.shotsPlan ?? []).map((s, i) => `#${i + 1} ${s.seconds}s`).join(' · ')}`}
                </div>
              )}
            </section>
          )}

          {/* 无级尺寸 + 附加开关 */}
          <section className="rounded-md bg-white/[0.03] p-1.5">
            <div className="grid grid-cols-4 gap-1.5">
              <label className={LABEL}>
                宽 W
                <input
                  className={NUM}
                  type="number"
                  step={32}
                  value={gen.sizeW ?? ''}
                  placeholder="auto"
                  onChange={(e) => setGen({ sizeW: Number(e.target.value) || undefined })}
                />
              </label>
              <label className={LABEL}>
                高 H
                <input
                  className={NUM}
                  type="number"
                  step={32}
                  value={gen.sizeH ?? ''}
                  placeholder="auto"
                  onChange={(e) => setGen({ sizeH: Number(e.target.value) || undefined })}
                />
              </label>
              <button
                className="mt-3 h-6 rounded bg-white/8 text-[10.5px] text-white/65 hover:bg-white/14"
                onClick={() => setGen({ sizeW: gen.sizeH, sizeH: gen.sizeW })}
                title="横竖互换"
              >
                ⇄ 互换
              </button>
              <button
                className="mt-3 h-6 rounded bg-white/8 text-[10.5px] text-white/50 hover:bg-white/14"
                onClick={() => setGen({ sizeW: undefined, sizeH: undefined })}
              >
                清空
              </button>

              {canSpark && (
                <label className={LABEL + ' col-span-2'} title="Spark 带权 block 复用，省时间；个别画面会轻微变化。默认 auto 交给引擎：≥7.5MP 会自动开启（需 tela v0.5.20+）">
                  Spark 复用
                  <select
                    className={SEL}
                    value={gen.sparkReblockReuse ?? ''}
                    onChange={(e) => setGen({ sparkReblockReuse: (e.target.value || undefined) as NodeGen['sparkReblockReuse'] })}
                  >
                    <option value="">auto</option>
                    <option value="on">on</option>
                    <option value="off">off</option>
                  </select>
                </label>
              )}
              <label className={LABEL + (canSpark ? ' col-span-2' : ' col-span-4')} title="画质贴近参考图的色彩分布，减轻偏色">
                色彩迁移
                <select
                  className={SEL}
                  value={gen.colorMatch ?? 'off'}
                  onChange={(e) => setGen({ colorMatch: e.target.value as NodeGen['colorMatch'] })}
                >
                  <option value="off">off</option>
                  <option value="reinhard">reinhard</option>
                </select>
              </label>
            </div>
            <div className="mt-1 text-[9.5px] leading-relaxed text-white/28">
              填了 W/H 就以它为准（自动 32 对齐、上限 2560；图片 6144），画幅与像素档不再生效。
            </div>
          </section>

          {/* 转向向量 */}
          <section className="rounded-md bg-white/[0.03] p-1.5">
            <div className="mb-1 flex items-center gap-1.5">
              <span className="text-[10.5px] text-white/60">转向向量 Dial</span>
              {caps?.dial === false ? (
                <span className="rounded bg-amber-400/15 px-1 text-[9px] text-amber-200/80">需引擎 v0.5.20+</span>
              ) : null}
              <span className="ml-auto text-[9px] text-white/25">一行一条 name[:strength[:hold]]</span>
            </div>
            <textarea
              className="h-12 w-full resize-y rounded-md border border-white/8 bg-black/40 px-1.5 py-1 font-mono text-[10.5px] text-white/75 outline-none"
              value={gen.dials ?? ''}
              placeholder="例：cinematic:0.8&#10;例：warm_tone:1:hold"
              onChange={(e) => setGen({ dials: e.target.value })}
            />
            {(scan?.available_dials ?? []).length === 0 && (
              <div className="mt-0.5 text-[9.5px] text-white/28">{missingHint('转向向量文件', 'models/dials')}</div>
            )}
          </section>
            </>
          )}
        </div>
      )}
    </div>
  )

  /** 只负责增强层字段，上层把 patch 合进 node.tela */
  function setGen(patch: NodeGen): void {
    onChange(patch)
  }

  /** 可选的镜号：有镜头表按表长度，否则给 1–8 兜底（后端按提示词实际段数取） */
  function shotIndexList(): number[] {
    const n = gen.shotsPlan?.length || 8
    return Array.from({ length: Math.min(20, n) }, (_, i) => i + 1)
  }
}
