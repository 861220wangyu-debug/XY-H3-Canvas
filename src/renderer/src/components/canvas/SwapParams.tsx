import React, { useMemo, useState } from 'react'
import { useApp } from '../../lib/store'
import { SAMPLER_OPTIONS, VIDEO_MPS } from '@shared/presets'
import { useTelaScan } from '../../lib/telaModels'
import { UPSCALERS } from './UpscaleParams'
import { LoraPicker } from './LoraPicker'
import { LoraStrengthInput } from './LoraStrengthInput'
import { Thumb } from '../Thumb'
import { Icon } from '../Icon'
import { defaultVideoData } from '../ParamPanels'
import { SWAP_IMG_ROLE_OPTIONS, applySwapRole, swapRoleOf, swapRolePlan } from '../../lib/swap-roles'
import type { CanvasNodeData } from './CanvasNode'
import type { NodeGen } from '@shared/types'

const SEL = 'h-6 w-full rounded-md border border-white/8 bg-white/[0.04] px-1.5 text-[11px] text-white/80 outline-none'
/** 放在 flex 行里的下拉：不能带 w-full，否则会顶出面板（旧版就是这个问题，下拉整条冲出节点框） */
const SEL_NARROW = 'h-6 rounded-md border border-white/8 bg-white/[0.04] px-1 text-[11px] text-white/80 outline-none'
const LBL = 'block space-y-0.5 text-[10px] text-white/40'

/** 三个换人引擎，口径与 Studio「换人/编辑引擎」页一致 */
const ENGINES: Array<{ id: string; label: string; hint: string }> = [
  {
    id: 'ref2va',
    label: 'Ref2VA 经典换人',
    hint: '角色图 + 引导视频：动作、镜头、背景全部沿用原片，只把主体换成角色图里的人。最稳、最像'
  },
  {
    id: 'viggle_swap',
    label: 'Viggle 换人（6步）',
    hint: 'Remake 流派：整帧重绘，人和背景一起重做，风格可偏移，一致性靠关键帧锁定'
  },
  {
    id: 'viggle_edit',
    label: 'Viggle 视频编辑',
    hint: '按指令改视频（换衣服/改天气/加道具），不做主体替换；必须填编辑指令'
  }
]

/** 额外参考的语义直接跟引擎枚举走（outfit/prop/bg/symbol/face/other），
 *  旧版的 scene/clothing/style 引擎并不认，会被写成 "supplementary reference(…)"，等于白设
 *  逐张用途统一在素材列表里选，枚举只在 SWAP_IMG_ROLE_OPTIONS 里维护一份 */

function Section({
  title,
  hint,
  open,
  onToggle,
  children
}: {
  title: string
  hint?: string
  open: boolean
  onToggle: () => void
  children: React.ReactNode
}): JSX.Element {
  return (
    <section className="rounded-md bg-white/[0.035]">
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1.5 text-left hover:bg-white/[0.04]"
      >
        <span className="w-2 shrink-0 text-[9px] leading-none text-white/40">{open ? '▾' : '▸'}</span>
        <span className="shrink-0 text-[10.5px] font-medium text-white/60">{title}</span>
        {hint && <span className="min-w-0 flex-1 truncate text-[9px] text-white/25">{hint}</span>}
      </button>
      {open && <div className="space-y-1.5 px-1.5 pb-2">{children}</div>}
    </section>
  )
}

/**
 * 人物替换节点设置卡。
 *
 * 完全按 Tela Studio「视频换人」这条链路来：素材（角色图 + 原视频 + 额外参考）→
 * 引擎与底座 → 区间与内裁留 → 潜空间二采 → 像素超分，提交到 /api/generate/swap。
 * 分工：面板只决定「发什么」，FFmpeg 取段/裁切/遮主体、分窗、二采、超分都在引擎侧做。
 */
export function SwapParams({
  node,
  onPatch,
  onRun,
  onCancel,
  onClose,
  upstreamNodes
}: {
  node: CanvasNodeData
  onPatch: (patch: Partial<CanvasNodeData>) => void
  onRun: () => void
  onCancel?: () => void
  onClose: () => void
  upstreamNodes?: CanvasNodeData[]
}): JSX.Element {
  const toast = useApp((s) => s.toast)
  const caps = useApp((s) => s.tela?.caps)
  const scan = useTelaScan()
  const gen = node.tela ?? {}
  const set = (patch: NodeGen): void => onPatch({ tela: { ...gen, ...patch } })
  /**
   * 专家项（DiT/注意力精度、文本编码器、DNA 缓存、CRF…）全部走 recipeParams：
   * 这一层由 mapping 的 RECIPE_KEYS 原样透传，面板只负责把它们露出来，
   * 不必给每个字段再开一条独立通道（否则同一参数会两处下发、互相打架）。
   */
  const rp = gen.recipeParams ?? {}
  const setRecipe = (key: string, value: string): void =>
    onPatch({ tela: { ...gen, recipeParams: { ...rp, [key]: value } } })

  const [openEngine, setOpenEngine] = useState(true)
  const [openMedia, setOpenMedia] = useState(true)
  const [openRange, setOpenRange] = useState(true)
  const [openPost, setOpenPost] = useState(false)
  const [openSampler, setOpenSampler] = useState(false)
  const [openAdv, setOpenAdv] = useState(false)
  const [watching, setWatching] = useState(false)
  const [shotSec, setShotSec] = useState(String(gen.swapStartSec ?? 0))

  const engine = (gen.submode === 'viggle_swap' || gen.submode === 'viggle_edit' ? gen.submode : 'ref2va') as string
  const isRemake = engine === 'viggle_swap'
  const isEdit = engine === 'viggle_edit'
  const engineMeta = ENGINES.find((e) => e.id === engine) ?? ENGINES[0]

  /** 上游只有「有产物」的图/视频能当素材，空节点连进来等于没连 */
  const imgs = useMemo(() => (upstreamNodes ?? []).filter((n) => n.kind === 'image' && n.assetPath), [upstreamNodes])
  const vids = useMemo(() => (upstreamNodes ?? []).filter((n) => n.kind === 'video' && n.assetPath), [upstreamNodes])
  /** 主角/额外参考的划分只认 swap-roles 这一处规则，跟提交链路用的是同一个函数 */
  const plan = useMemo(() => swapRolePlan(gen, imgs), [gen, imgs])
  const roleId = plan.roleId
  const roleImg = imgs.find((n) => n.id === roleId)
  const extraImgs = useMemo(
    () => plan.extraIds.map((id) => imgs.find((n) => n.id === id)).filter((n): n is CanvasNodeData => !!n),
    [plan, imgs]
  )
  const extraRoles = plan.extraRoles
  const guide = vids[0]

  const durMode: 'preview_5s' | 'full' = gen.swapDurMode === 'full' ? 'full' : 'preview_5s'
  /** 默认跟 Tela / Studio 一致用简洁单句：六段式是给通用视频写的，换人会把原片镜头信息重复一遍 */
  const promptStyle = gen.swapPromptStyle ?? 'concise'
  const keepBg = gen.swapKeepBg !== false
  const blurMode = gen.swapBlurMode ?? 'none'
  /** 参考调制器与结构控制：列表/开关都是节点级选择，交给 refmodBits / proBits 原样下发 */
  const refmodList = gen.refmods ?? []
  const cnMode = gen.controlnetMode ?? 'off'
  const patchRefmod = (i: number, patch: Partial<{ name: string; strength: number; copies: number }>): void =>
    set({ refmods: refmodList.map((m, k) => (k === i ? { ...m, ...patch } : m)) })
  /** 提示词沿用视频节点那一份（node.video.prompt）：提交链路、历史提示词、AI 优化都读它 */
  const promptText = node.video?.prompt ?? ''
  const setPrompt = (v: string): void => onPatch({ video: { ...(node.video ?? defaultVideoData()), prompt: v } })

  const watch = async (): Promise<void> => {
    if (!guide?.assetPath) return toast('先把视频节点连进来再「看片写词」', 'warn')
    setWatching(true)
    try {
      const res = await window.api.tela.watchPrompt({
        videoPath: guide.assetPath,
        roleImage: roleImg?.assetPath ?? '',
        extraImages: extraImgs.map((n) => n.assetPath as string),
        extraRoles,
        sceneNote: gen.swapSceneNote ?? '',
        swapEngine: engine,
        promptStyle,
        keepBg,
        blurMode,
        seconds: durMode === 'preview_5s' ? 5 : undefined,
        notes: promptText
      })
      const text = String(res.prompt ?? res.text ?? '').trim()
      if (!text) return toast('看片没写回提示词，检查设置里的 LLM 通道是否可用', 'warn')
      setPrompt(text)
      toast('已写入换人提示词', 'ok')
    } catch (e) {
      toast(`看片写词失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally {
      setWatching(false)
    }
  }

  const missing: string[] = []
  if (!guide?.assetPath) missing.push('原视频')
  if (!roleImg?.assetPath) missing.push('角色图')
  if (engine === 'viggle_edit' && !promptText.trim()) missing.push('编辑指令')

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 px-1">
        <Icon name="wand" size={14} className="text-[#13d5ff]" />
        <span className="text-[13px] font-medium text-white/90">人物替换</span>
        <span className="rounded bg-white/[0.06] px-1.5 py-[1px] text-[10px] text-white/45">{engineMeta.label}</span>
        <span className="min-w-0 flex-1 truncate text-[10px] text-white/30">{engineMeta.hint}</span>
        <button className="text-white/35 hover:text-white" onClick={onClose}>
          <Icon name="x" size={13} />
        </button>
      </div>

      {/* 01 引擎与底座复刻：三档引擎 + 加速/风格 LoRA */}
      <Section title="01 换人引擎与底座" hint={isRemake ? 'Viggle Remake·6步' : isEdit ? '编辑·6步' : 'Ref2VA·经典'} open={openEngine} onToggle={() => setOpenEngine((v) => !v)}>
        <div className="grid grid-cols-3 gap-1.5">
          {ENGINES.map((e) => (
            <button
              key={e.id}
              type="button"
              onClick={() => {
                // 切引擎要顺手把互斥项归位，否则引擎会拒跑：编辑不遮主体、重制不吃 LoRA
                set({
                  submode: e.id,
                  ...(e.id === 'viggle_edit' ? { swapBlurMode: 'none' } : {}),
                  ...(e.id === 'ref2va' ? { swapKeyframeUntil: undefined, swapPins: undefined } : {})
                })
              }}
              title={e.hint}
              className={`rounded-md px-2 py-1.5 text-[11px] transition-colors ${
                engine === e.id ? 'bg-[#13d5ff] font-medium text-black' : 'bg-white/[0.05] text-white/60 hover:bg-white/[0.09]'
              }`}
            >
              {e.label}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <label className={LBL}>
            主模型底座
            <select className={SEL} value={String(gen.recipeParams?.checkpoint ?? 'auto')} onChange={(e) => onPatch({ tela: { ...gen, recipeParams: { ...(gen.recipeParams ?? {}), checkpoint: e.target.value } } })}>
              <option value="auto">自动匹配当前换人底座</option>
              {(scan?.available_dit ?? []).map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <div className={LBL + ' min-w-0'}>
            加速 / 风格 LoRA
            <LoraPicker
              value={String(gen.lora ?? 'auto')}
              loras={isRemake || isEdit ? [] : (scan?.available_loras ?? [])}
              details={scan?.available_loras_detail}
              leadingOption={{
                value: 'auto',
                label: isRemake || isEdit ? 'Remake 不用 LoRA' : '自动匹配推荐 LoRA'
              }}
              disabled={isRemake || isEdit}
              onChange={(v) => set({ lora: v })}
            />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <label className={LBL}>
            LoRA 强度
            <LoraStrengthInput
              className={SEL}
              value={gen.loraStrength ?? 1}
              onChange={(v) => set({ loraStrength: v })}
            />
          </label>
          <label className={LBL}>
            角色类型
            <select className={SEL} value={gen.swapCharType ?? 'realistic'} onChange={(e) => set({ swapCharType: e.target.value })}>
              <option value="realistic">真人写实</option>
              <option value="cartoon_3d">3D 卡通</option>
            </select>
          </label>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <label className={LBL}>
            参考 Token 裁剪
            <select className={SEL} value={gen.swapRefTokens ?? 'full'} onChange={(e) => set({ swapRefTokens: e.target.value })}>
              <option value="full">full（完整参考·默认）</option>
              {/* codec 走 CodecOPSD 码流分析器：Windows 包直到 tela v0.5.24 才编入 codec_gazer，
                  没这个能力位就置灰，否则用户选了也只会被引擎静默降级回 full */}
              <option value="codec" disabled={caps?.codec_gazer !== true}>
                {caps?.codec_gazer === true ? 'codec（提速 1.8×）' : 'codec（需引擎 0.5.24+）'}
              </option>
              <option value="pcrg">pcrg（动态裁剪）</option>
            </select>
          </label>
          <label className={LBL}>
            DNA 参考缓存
            <select className={SEL} value={String(rp.ref_cache ?? '')} onChange={(e) => setRecipe('ref_cache', e.target.value)}>
              <option value="">关闭（引擎默认）</option>
              <option value="auto">auto（参考 ≥35% 自动加速）</option>
              <option value="dna">dna（强制开启 · 约 1.45×）</option>
            </select>
          </label>
        </div>
        {/* LiteCa 步缓存：tela v0.5.24 的 --step-cache，多步采样跨步复用，官方实测 1.7~1.8× */}
        <div className="grid grid-cols-2 gap-1.5">
          <label className={LBL}>
            步缓存（提速 1.7×）
            <select
              className={SEL}
              value={String(rp.step_cache ?? 'off')}
              disabled={caps?.step_cache === false}
              onChange={(e) => setRecipe('step_cache', e.target.value)}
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
          <div className="flex items-end pb-1 text-[9px] leading-tight text-white/25">
            {caps?.step_cache === false ? '需引擎 v0.5.24+' : '步数越多省得越多；低步数 + 高动态收益会打折'}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <label className={LBL}>
            Spectral 频谱轨迹缓存
            <select
              className={SEL}
              value={String(rp.spectral ?? 'off')}
              disabled={caps?.spectral === false}
              onChange={(e) => setRecipe('spectral', e.target.value)}
            >
              <option value="off">off（关闭 · 默认）</option>
              <option value="on">on（粗步缩小生成画面，参考保持全分辨率）</option>
              <option value="speed">speed（连密集参考一起缩 · 最省 · 需 v0.5.24+）</option>
            </select>
          </label>
          <div className="flex items-end pb-1 text-[9px] leading-tight text-white/25">
            {caps?.spectral === false
              ? '需引擎 v0.5.23+'
              : 'tela v0.5.23+；仅支持 lcm / euler / piflow / res_multistep / dpmpp_2m，且与分窗/Remake/续写/潜空间放大等互斥'}
          </div>
        </div>

        {String(rp.spectral ?? 'off') !== 'off' &&
          (isRemake || !!(gen.swapPins ?? '').trim() || Number.isFinite(gen.swapKeyframeUntil)) && (
            <div className="flex items-center gap-2 rounded bg-amber-400/10 px-2 py-1 text-[10px] leading-relaxed text-amber-200/85">
              <span>
                Spectral 与当前换人设置互斥：
                {isRemake ? 'Viggle 换人（Remake / --remake）' : ''}
                {isRemake && (!!(gen.swapPins ?? '').trim() || Number.isFinite(gen.swapKeyframeUntil)) ? '、' : ''}
                {!!(gen.swapPins ?? '').trim() || Number.isFinite(gen.swapKeyframeUntil) ? '关键帧锚定（关键帧号 / 锁定比例）' : ''}
                。后端会拦；改用 Ref2VA 并清空关键帧锚定，或关闭 Spectral。
              </span>
              <button
                type="button"
                className="ml-auto shrink-0 rounded bg-white/10 px-1.5 py-0.5 text-white/80 hover:bg-white/20"
                onClick={() => setRecipe('spectral', 'off')}
              >
                关闭 Spectral
              </button>
            </div>
          )}
        <div className="grid grid-cols-3 gap-1.5">
          <label className={LBL}>
            DiT 精度
            <select className={SEL} value={String(rp.dit_quant ?? 'auto')} onChange={(e) => setRecipe('dit_quant', e.target.value)}>
              <option value="auto">自动</option>
              <option value="nvfp4">nvfp4（50 系）</option>
              <option value="nvfp4a8">nvfp4a8</option>
              <option value="w4a8">w4a8（INT4）</option>
              <option value="int8">int8</option>
            </select>
          </label>
          <label className={LBL}>
            注意力精度
            <select className={SEL} value={String(rp.attn_quant ?? 'auto')} onChange={(e) => setRecipe('attn_quant', e.target.value)}>
              <option value="auto">自动</option>
              <option value="fp4">fp4（50 系 ~1.2×）</option>
              <option value="fp8">fp8（40/50 系）</option>
              <option value="int8">int8（30 系）</option>
            </select>
          </label>
          <label className={LBL}>
            文本编码器
            <select className={SEL} value={String(rp.text_encoder ?? 'auto')} onChange={(e) => setRecipe('text_encoder', e.target.value)}>
              <option value="auto">自动匹配</option>
              {(scan?.available_text_encoders ?? []).map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label className={LBL + ' col-span-3'} title="换用小 Qwen3-VL（2B/4B/8B）时，必须同时选择对应的 Plato Key 才能投影到 H3 的 5120 维">
            小文本编码器投影（Plato Key）
            <select className={SEL} value={String(rp.plato_key ?? '')} onChange={(e) => setRecipe('plato_key', e.target.value)}>
              <option value="">不使用（32B 编码器默认）</option>
              {String(rp.plato_key ?? '') && !(scan?.available_plato_keys ?? []).includes(String(rp.plato_key)) ? (
                <option value={String(rp.plato_key)}>{String(rp.plato_key)}</option>
              ) : null}
              {(scan?.available_plato_keys ?? []).map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </label>
        </div>
      </Section>

      {/* 02 素材：角色图槽位 + 额外参考语义 + 原视频 + 看片写词 */}
      <Section
        title="02 角色图、原视频与定向指令"
        hint={guide?.assetPath ? `参考·${guide.assetName ?? '视频'}${roleImg ? ` · 角色·${roleImg.assetName ?? '图'}` : ''}` : '缺原视频'}
        open={openMedia}
        onToggle={() => setOpenMedia((v) => !v)}
      >
        {/* 每张上游图一行：缩略图 + 文件名 + 用途。用途按节点 id 存，主角色唯一，
            其余可选 服装配饰/手持道具/背景环境/符号元素/角色补充/通用补充/不使用 */}
        <div className="space-y-1 rounded-md bg-black/20 p-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] text-white/40">角色与参考（每张图单独指定用途）</span>
            {imgs.length > 1 && (
              <span className="shrink-0 text-[9.5px] text-white/25">
                共 {imgs.length} 张 · 角色：{imgs.findIndex((n) => n.id === roleId) >= 0 ? `图${imgs.findIndex((n) => n.id === roleId) + 1}` : '未指定'}
              </span>
            )}
          </div>
          {imgs.length ? (
            <div className="space-y-1">
              {imgs.map((n, i) => {
                const role = swapRoleOf(gen, n.id, i)
                return (
                  <div
                    key={n.id}
                    className={`flex min-w-0 items-center gap-1.5 rounded px-1 py-0.5 ${
                      role === 'role' ? 'bg-[#4df2c8]/10' : role === 'none' ? 'opacity-45' : 'hover:bg-white/[0.04]'
                    }`}
                  >
                    <span className="w-6 shrink-0 text-[9.5px] text-white/30">图{i + 1}</span>
                    <Thumb path={n.assetPath} size={160} className="h-8 w-8 shrink-0 rounded object-cover" />
                    <span className="min-w-0 flex-1 truncate text-[10.5px] text-white/60" title={n.assetName ?? ''}>
                      {n.assetName ?? '图片'}
                    </span>
                    <select
                      className={`${SEL_NARROW} w-[84px] shrink-0 ${role === 'role' ? 'border-[#4df2c8]/50 font-medium text-[#4df2c8]' : ''}`}
                      value={role}
                      onChange={(e) => onPatch({ tela: { ...gen, ...applySwapRole(gen, imgs, n.id, e.target.value) } })}
                      title={SWAP_IMG_ROLE_OPTIONS.find((r) => r.id === role)?.hint}
                    >
                      {SWAP_IMG_ROLE_OPTIONS.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.label}
                        </option>
                      ))}
                    </select>
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="py-1 text-[11px] text-rose-300/80">还没有图片接入：把角色图节点连到本节点左侧</div>
          )}
        </div>

        <div className="flex items-center gap-1.5 rounded-md bg-black/20 p-1.5">
          {guide?.assetPath ? (
            <>
              <Thumb path={guide.assetPath} size={120} className="h-9 w-9 shrink-0 rounded object-cover" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[11px] text-white/75">{guide.assetName ?? '原视频'}</div>
                <div className="text-[9.5px] text-white/30">
                  引导视频 · {durMode === 'full' ? '全长输出（长片自动分窗）' : '取 5 秒试片'}
                </div>
              </div>
            </>
          ) : (
            <div className="flex-1 text-[11px] text-rose-300/80">缺原视频：把视频节点连进来，换人靠它提供动作与镜头</div>
          )}
          <button
            type="button"
            disabled={watching || !guide?.assetPath}
            onClick={() => void watch()}
            className="flex shrink-0 items-center gap-1 rounded-md bg-white/[0.08] px-2 py-1 text-[10.5px] text-white/75 hover:bg-white/[0.14] disabled:opacity-40"
            title="让 LLM 看参考图与视频帧网格，写一段可直接用的换人提示词"
          >
            <Icon name="sparkle" size={11} />
            {watching ? '看片中…' : '看片写词'}
          </button>
        </div>

        <label className={LBL}>
          {isEdit ? '视频编辑指令（必填）' : '定向指令 / 提示词'}
          <textarea
            value={promptText}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder={isEdit ? '例：把主角的外套换成黑色皮衣，保留动作与镜头' : '描述新主体：外貌、服装、气质；留空由引擎按参考图自动写'}
            className="h-16 w-full resize-none rounded-md border border-white/8 bg-white/[0.04] px-2 py-1.5 text-[11px] leading-relaxed text-white/80 outline-none placeholder:text-white/25"
          />
        </label>
        <div className="grid grid-cols-2 gap-1.5">
          <label className={LBL}>
            提示词风格
            <select className={SEL} value={promptStyle} onChange={(e) => set({ swapPromptStyle: e.target.value })}>
              <option value="h3_6section">H3 六段式（镜头/主体/动作/场景/光/声）</option>
              <option value="concise">简短直述</option>
            </select>
          </label>
          <label className={LBL}>
            场景补充（可选）
            <input
              className={SEL}
              value={gen.swapSceneNote ?? ''}
              onChange={(e) => set({ swapSceneNote: e.target.value })}
              placeholder="例：古宅正堂，烛光，雨声"
            />
          </label>
        </div>
        {/* 关键帧锚定只在重制/换人流有用：Ref2VA 是整段重绘，pins 会被引擎忽略（切引擎时已清空） */}
        <div className="grid grid-cols-2 gap-1.5">
          <label className={LBL}>
            关键帧锚定（留空=自由换人）
            <input
              className={`${SEL} disabled:opacity-40`}
              disabled={engine === 'ref2va'}
              value={gen.swapPins ?? ''}
              onChange={(e) => set({ swapPins: e.target.value })}
              placeholder="帧号如 12,184"
            />
          </label>
          <label className={LBL}>
            锁定到原片比例（0–1）
            <input
              type="number"
              step={0.05}
              min={0}
              max={1}
              className={`${SEL} disabled:opacity-40`}
              disabled={engine === 'ref2va'}
              value={Number.isFinite(gen.swapKeyframeUntil) ? String(gen.swapKeyframeUntil) : ''}
              onChange={(e) => {
                const v = Number(e.target.value)
                set({ swapKeyframeUntil: e.target.value === '' || !Number.isFinite(v) ? undefined : Math.max(0, Math.min(1, v)) })
              }}
              placeholder="留空=0.9"
            />
          </label>
        </div>
      </Section>

      {/* 03 区间与内裁留：时长档 / 起始秒 / 保留背景 / 遮原主体 */}
      <Section
        title="03 画幅、区间与内裁留控制"
        hint={`${gen.aspect ?? 'auto'} · ${gen.mp ?? '0.98'}MP · ${durMode === 'full' ? '全长' : '5s 试片'}`}
        open={openRange}
        onToggle={() => setOpenRange((v) => !v)}
      >
        <div className="grid grid-cols-2 gap-1.5">
          <label className={LBL}>
            输出时长档
            <select
              className={SEL}
              value={durMode}
              onChange={(e) => {
                const v = e.target.value as 'preview_5s' | 'full'
                // seconds 一并写回：老逻辑和队列面板都读它，别留两套互相打架的时长
                set({ swapDurMode: v, seconds: v === 'preview_5s' ? 5 : Number(gen.seconds ?? 15) })
              }}
            >
              <option value="preview_5s">5 秒试片（先验证像不像）</option>
              <option value="full">全长输出（跟原视频同长）</option>
            </select>
          </label>
          <label className={LBL}>
            从第几秒取段（仅试片）
            <input
              type="number"
              step={0.1}
              min={0}
              disabled={durMode !== 'preview_5s'}
              className={`${SEL} disabled:opacity-40`}
              value={shotSec}
              onChange={(e) => {
                setShotSec(e.target.value)
                set({ swapStartSec: Math.max(0, Number(e.target.value) || 0) })
              }}
            />
          </label>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <label className={LBL}>
            画幅
            <select className={SEL} value={gen.aspect ?? 'auto'} onChange={(e) => set({ aspect: e.target.value })}>
              <option value="auto">跟随原视频（推荐）</option>
              <option value="9:16">9:16 竖屏</option>
              <option value="16:9">16:9 横屏</option>
              <option value="1:1">1:1 方形</option>
              <option value="3:4">3:4 竖版</option>
              <option value="4:3">4:3 横版</option>
            </select>
          </label>
          <label className={LBL}>
            像素档（MP）
            <select className={SEL} value={String(gen.mp ?? '0.98')} onChange={(e) => set({ mp: e.target.value })}>
              {VIDEO_MPS.map((v) => (
                <option key={v} value={v}>
                  {v === 'auto' ? '跟随原视频' : `${v} MP`}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <label className={LBL}>
            原背景
            <select className={SEL} value={keepBg ? 'keep' : 'rebuild'} onChange={(e) => set({ swapKeepBg: e.target.value === 'keep' })}>
              <option value="keep">保留原背景（只换人）</option>
              <option value="rebuild">连背景一起重做</option>
            </select>
          </label>
          <label className={LBL}>
            遮掉原主体（防鬼影）
            <select
              className={SEL}
              disabled={isEdit || isRemake}
              value={isEdit || isRemake ? 'none' : blurMode}
              onChange={(e) => set({ swapBlurMode: e.target.value })}
            >
              <option value="none">不遮（原主体完全被替换时用）</option>
              <option value="head_only">只遮头肩（头部特写明显时用）</option>
              <option value="full_body">遮全身（原主体轮廓透出来时用）</option>
            </select>
          </label>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <label className={LBL}>
            引导视频精细度
            <select className={SEL} value={gen.swapGuideMp ?? 'auto'} onChange={(e) => set({ swapGuideMp: e.target.value })}>
              <option value="auto">自动（按引擎/角色优化）</option>
              <option value="1:1">1:1（原片同分辨率）</option>
              <option value="0.28">0.28 MP（提速 27%）</option>
              <option value="0.23">0.23 MP（极速）</option>
              <option value="0.46">0.46 MP（保轮廓）</option>
              <option value="0.7">0.70 MP（高精）</option>
            </select>
          </label>
          <label className={LBL}>
            音轨策略
            <select className={SEL} value={gen.swapAudioMode ?? 'auto'} onChange={(e) => set({ swapAudioMode: e.target.value as NodeGen['swapAudioMode'] })}>
              <option value="auto">自动继承原声（推荐）</option>
              <option value="generate">AI 重新配音</option>
              <option value="none">静音</option>
            </select>
          </label>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <label className={LBL}>
            角色图是三视图
            <select
              className={SEL}
              value={gen.swapIsTurnaround ? 'on' : 'off'}
              onChange={(e) => set({ swapIsTurnaround: e.target.value === 'on' })}
            >
              <option value="off">否（单张人像）</option>
              <option value="on">是（正/侧/背三视图）</option>
            </select>
          </label>
          <label className={LBL}>
            参考遮罩路径（白=换 黑=留）
            <input
              className={SEL}
              value={gen.swapRefMask ?? ''}
              onChange={(e) => set({ swapRefMask: e.target.value.trim() || undefined })}
              placeholder="留空=整幅都换"
            />
          </label>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <label className={LBL}>
            封装画质 CRF（越小越清晰）
            <input
              type="number"
              min={0}
              max={51}
              className={SEL}
              value={String(rp.crf ?? 16)}
              onChange={(e) => setRecipe('crf', e.target.value)}
              placeholder="引擎默认 16"
            />
          </label>
          <label className={LBL}>
            VAE 编码精度
            <select className={SEL} value={String(rp.vae_enc_quant ?? 'auto')} onChange={(e) => setRecipe('vae_enc_quant', e.target.value)}>
              <option value="auto">auto（默认 int8）</option>
              <option value="int8">int8</option>
              <option value="fp16">fp16</option>
            </select>
          </label>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <label className={LBL}>
            VAE 解码精度
            <select className={SEL} value={String(rp.vae_dec_quant ?? 'int8')} onChange={(e) => setRecipe('vae_dec_quant', e.target.value)}>
              <option value="int8">int8（无缝羽化·默认）</option>
              <option value="int8:bf16">int8:bf16（BF16 高画质）</option>
              <option value="int4">int4（仅 30 系省显存）</option>
              <option value="fp16">fp16（需独立 FP16 VAE）</option>
            </select>
          </label>
          <div className="text-[9.5px] leading-relaxed text-white/25">
            30 系 12G 建议：DiT/注意力 auto、VAE 解码 int8，显存吃紧再降 int4。
          </div>
        </div>
        {/* 长片分窗：studio 03 区那组「长视频分窗 / 接缝融合 / Spark」，全长输出时决定能不能跑完 */}
        <div className="grid grid-cols-3 gap-1.5">
          <label className={LBL}>
            长片分窗
            <select className={SEL} value={String(rp.window_mode ?? 'auto')} onChange={(e) => setRecipe('window_mode', e.target.value)}>
              <option value="auto">自动滑窗（推荐）</option>
              <option value="off">强制单次直出</option>
              <option value="manual">手动指定滑窗</option>
            </select>
          </label>
          <label className={LBL}>
            接缝融合
            <select className={SEL} value={String(rp.window_blend ?? 'auto')} onChange={(e) => setRecipe('window_blend', e.target.value)}>
              <option value="auto">自动</option>
              <option value="pin">锚定</option>
              <option value="average">平均</option>
              <option value="warmup">预热</option>
            </select>
          </label>
          <label className={LBL}>
            Spark 稀疏注意力
            <select className={SEL} value={String(rp.spark_mode ?? 'auto')} onChange={(e) => setRecipe('spark_mode', e.target.value)}>
              <option value="auto">自动</option>
              <option value="on">强制开（提速）</option>
              <option value="off">强制关</option>
            </select>
          </label>
        </div>
        {rp.window_mode === 'manual' ? (
          <div className="grid grid-cols-2 gap-1.5">
            <label className={LBL}>
              每窗帧数（141 ≈ 5.9 秒）
              <input
                type="number"
                min={33}
                className={SEL}
                value={String(rp.window_frames ?? 141)}
                onChange={(e) => setRecipe('window_frames', e.target.value)}
              />
            </label>
            <label className={LBL}>
              重叠帧数
              <input
                type="number"
                min={0}
                className={SEL}
                value={String(rp.window_overlap ?? 39)}
                onChange={(e) => setRecipe('window_overlap', e.target.value)}
              />
            </label>
          </div>
        ) : null}
      </Section>

      {/* 04/05 后处理 + 采样：默认收起，展开才发 */}
      <Section title="04 后处理：潜空间二采 / 像素超分" open={openPost} onToggle={() => setOpenPost((v) => !v)}>
        <div className="grid grid-cols-2 gap-1.5">
          <label className={LBL}>
            潜空间二采
            <select
              className={SEL}
              value={gen.latentUpscaler && gen.latentUpscaler !== 'off' ? gen.latentUpscaler : ''}
              onChange={(e) => set({ latentUpscaler: e.target.value })}
            >
              <option value="">关闭（标准单段直出）</option>
              {(scan?.available_latent_upscalers ?? []).map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label className={LBL}>
            像素超分
            <select
              className={SEL}
              value={gen.upscaler ?? 'off'}
              onChange={(e) => {
                // 只写 upscaler 不够：提交链路要 postUpscale 为真才把 --upscaler 发出去，
                // 旧版选了超分但开关没打开 → 面板显示 2×、实际输出还是原分辨率
                set({ upscaler: e.target.value, postUpscale: e.target.value !== 'off' })
              }}
            >
              <option value="off">关闭</option>
              {UPSCALERS.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        {gen.latentUpscaler && gen.latentUpscaler !== 'off' ? (
          <>
            <div className="grid grid-cols-3 gap-1.5">
              <label className={LBL}>
                二采模式
                <select
                  className={SEL}
                  value={gen.latentUpscalerMode ?? 'split'}
                  onChange={(e) => set({ latentUpscalerMode: e.target.value as NodeGen['latentUpscalerMode'] })}
                >
                  <option value="split">split（两段调度）</option>
                  <option value="refine">refine（精修）</option>
                  <option value="upscale_only">仅放大</option>
                </select>
              </label>
              <label className={LBL}>
                目标倍率
                <select className={SEL} value={String(gen.latentUpscalerScale ?? 2)} onChange={(e) => set({ latentUpscalerScale: Number(e.target.value) })}>
                  <option value="1.5">1.5×</option>
                  <option value="2">2×</option>
                </select>
              </label>
              <label className={LBL}>
                去噪强度
                <input
                  type="number"
                  step={0.05}
                  min={0}
                  max={1}
                  className={SEL}
                  value={String(gen.latentUpscalerDenoise ?? 0.45)}
                  onChange={(e) => set({ latentUpscalerDenoise: Number(e.target.value) })}
                />
              </label>
              <label className={LBL}>
                精炼步数 steps
                <select
                  className={SEL}
                  value={String(gen.latentUpscalerSteps ?? 0)}
                  onChange={(e) => set({ latentUpscalerSteps: Number(e.target.value) || undefined })}
                >
                  <option value="0">自动</option>
                  <option value="1">1 步</option>
                  <option value="2">2 步</option>
                </select>
              </label>
            </div>
            {(gen.latentUpscalerMode ?? 'split') === 'split' ? (
              <div className="grid grid-cols-3 gap-1.5">
                <label className={LBL}>
                  一段步数 S1（0=自动）
                  <input
                    type="number"
                    min={0}
                    className={SEL}
                    value={String(gen.latentUpscalerS1 ?? 0)}
                    onChange={(e) => set({ latentUpscalerS1: Math.max(0, Math.round(Number(e.target.value) || 0)) })}
                  />
                </label>
                <label className={LBL}>
                  二段步数 S2（0=自动）
                  <input
                    type="number"
                    min={0}
                    className={SEL}
                    value={String(gen.latentUpscalerS2 ?? 0)}
                    onChange={(e) => set({ latentUpscalerS2: Math.max(0, Math.round(Number(e.target.value) || 0)) })}
                  />
                </label>
                <label className={LBL}>
                  分界 sigma（0=自动）
                  <input
                    type="number"
                    step={0.01}
                    min={0}
                    max={1}
                    className={SEL}
                    value={String(gen.latentUpscalerSplitSigma ?? 0)}
                    onChange={(e) => set({ latentUpscalerSplitSigma: Number(e.target.value) })}
                  />
                </label>
              </div>
            ) : null}
          </>
        ) : null}
        {gen.upscaler && gen.upscaler !== 'off' ? (
          <>
            <div className="grid grid-cols-3 gap-1.5">
              <label className={LBL}>
                超分倍率
                <select className={SEL} value={String(gen.upscalerScale ?? 2)} onChange={(e) => set({ upscalerScale: Number(e.target.value) })}>
                  <option value="1">1×（去噪重构）</option>
                  <option value="2">2×</option>
                  <option value="4">4×</option>
                </select>
              </label>
              <label className={LBL}>
                权重精度
                <select className={SEL} value={String(gen.upscalerQuant ?? 'int8')} onChange={(e) => set({ upscalerQuant: e.target.value })}>
                  <option value="int8">INT8（默认·省显存）</option>
                  <option value="bf16">bf16（更锐·吃显存）</option>
                </select>
              </label>
              <label className={LBL}>
                锐度 detail
                <input
                  type="number"
                  step={0.1}
                  min={0}
                  max={3}
                  className={SEL}
                  value={String(gen.upscalerDetail ?? 1)}
                  onChange={(e) => set({ upscalerDetail: Number(e.target.value) })}
                />
              </label>
            </div>
            <label className={LBL}>
              关键帧间隔 interval（15 = 每 15 帧回灌一次细节）
              <input
                type="number"
                min={1}
                max={120}
                className={SEL}
                value={String(gen.upscalerInterval ?? 15)}
                onChange={(e) => set({ upscalerInterval: Math.max(1, Math.round(Number(e.target.value) || 15)) })}
              />
            </label>
          </>
        ) : null}
      </Section>

      <Section title="05 采样与抽卡" open={openSampler} onToggle={() => setOpenSampler((v) => !v)}>
        <div className="grid grid-cols-3 gap-1.5">
          <label className={LBL}>
            采样器
            <select className={SEL} value={gen.sampler ?? 'auto'} onChange={(e) => set({ sampler: e.target.value })}>
              <option value="auto">自动</option>
              {SAMPLER_OPTIONS.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.id}
                </option>
              ))}
            </select>
          </label>
          <label className={LBL}>
            步数
            <input
              type="number"
              min={0}
              className={SEL}
              value={String(gen.steps ?? 0)}
              onChange={(e) => set({ steps: Math.max(0, Math.round(Number(e.target.value) || 0)) })}
            />
          </label>
          <label className={LBL}>
            CFG
            <input
              type="number"
              step={0.1}
              min={0}
              className={SEL}
              value={String(gen.cfg ?? 1)}
              onChange={(e) => set({ cfg: Number(e.target.value) })}
            />
          </label>
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          <label className={LBL}>
            种子
            <input
              type="number"
              className={SEL}
              value={String(gen.seed ?? -1)}
              onChange={(e) => set({ seed: Math.round(Number(e.target.value) || -1) })}
            />
          </label>
          <label className={LBL}>
            连跑次数
            <input
              type="number"
              min={1}
              max={10}
              className={SEL}
              value={String(gen.batchCount ?? 1)}
              onChange={(e) => set({ batchCount: Math.min(10, Math.max(1, Math.round(Number(e.target.value) || 1))) })}
            />
          </label>
          <label className={LBL}>
            种子策略
            <select className={SEL} value={gen.batchSeedMode ?? 'random'} onChange={(e) => set({ batchSeedMode: e.target.value as NodeGen['batchSeedMode'] })}>
              <option value="random">随机</option>
              <option value="increment">递增</option>
              <option value="same">同种子</option>
            </select>
          </label>
        </div>
      </Section>

      {/* 06 提示词精修与进阶（studio 02 下半 + 结构控制）：默认收起，用了才展开 */}
      <Section
        title="06 提示词精修 · 参考调制 · 结构控制"
        hint={[gen.swapRoleDesc ? '角色特征' : '', refmodList.length ? `RefMod ${refmodList.length}` : '', cnMode !== 'off' ? 'ControlNet' : ''].filter(Boolean).join(' · ') || '可选'}
        open={openAdv}
        onToggle={() => setOpenAdv((v) => !v)}
      >
        <div className="grid grid-cols-1 gap-1.5">
          <label className={LBL}>
            新角色特征（留空=引擎看角色图自己写）
            <textarea
              value={gen.swapRoleDesc ?? ''}
              onChange={(e) => set({ swapRoleDesc: e.target.value })}
              placeholder="例：30 岁女性，短发，黑色皮衣，冷峻气质，身高 165"
              className="h-12 w-full resize-none rounded-md border border-white/8 bg-white/[0.04] px-2 py-1 text-[11px] leading-relaxed text-white/80 outline-none placeholder:text-white/25"
            />
          </label>
          <label className={LBL}>
            原视频描述（留空=引擎按抽帧理解）
            <textarea
              value={gen.swapTargetDesc ?? ''}
              onChange={(e) => set({ swapTargetDesc: e.target.value })}
              placeholder="例：街头夜拍，跟拍运镜，行人穿大衣走过霓虹灯"
              className="h-12 w-full resize-none rounded-md border border-white/8 bg-white/[0.04] px-2 py-1 text-[11px] leading-relaxed text-white/80 outline-none placeholder:text-white/25"
            />
          </label>
        </div>

        {/* RefMod 参考调制器：一条 = 一个参考文件 + 强度 + 份数 */}
        <div className="space-y-1 rounded-md bg-black/20 p-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[10px] text-white/40">Reference Modulator（参考调制）</span>
            <button
              type="button"
              className="rounded bg-white/[0.08] px-1.5 py-[1px] text-[9.5px] text-white/60 hover:bg-white/[0.14]"
              onClick={() => set({ refmods: [...refmodList, { name: '', strength: 1, copies: 1 }] })}
            >
              + 添加
            </button>
          </div>
          {refmodList.length ? (
            refmodList.map((m, i) => (
              <div key={i} className="flex min-w-0 items-center gap-1">
                <select
                  className={`${SEL_NARROW} min-w-0 flex-1`}
                  value={m.name}
                  onChange={(e) => patchRefmod(i, { name: e.target.value })}
                >
                  <option value="">选择 RefMod 文件</option>
                  {(scan?.available_refmods ?? []).map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  step={0.05}
                  min={0}
                  max={1}
                  title="强度"
                  className={`${SEL_NARROW} w-[54px]`}
                  value={String(m.strength ?? 1)}
                  onChange={(e) => patchRefmod(i, { strength: Number(e.target.value) })}
                />
                <input
                  type="number"
                  min={1}
                  max={10}
                  title="份数"
                  className={`${SEL_NARROW} w-[44px]`}
                  value={String(m.copies ?? 1)}
                  onChange={(e) => patchRefmod(i, { copies: Number(e.target.value) })}
                />
                <button
                  type="button"
                  className="shrink-0 rounded px-1 text-[10px] text-white/35 hover:text-rose-300"
                  onClick={() => set({ refmods: refmodList.filter((_, k) => k !== i) })}
                >
                  <Icon name="x" size={10} />
                </button>
              </div>
            ))
          ) : (
            <div className="text-[9.5px] text-white/25">未挂载。RefMod 用来锚定风格/场景质感，留空不影响换人</div>
          )}
        </div>

        {/* 结构控制 ControlNet：素材来源跟着换人素材走 */}
        <div className="grid grid-cols-3 gap-1.5">
          <label className={LBL}>
            结构控制
            <select
              className={SEL}
              value={cnMode}
              onChange={(e) => {
                const m = e.target.value as NodeGen['controlnetMode']
                /**
                 * 提交链路要求「开了结构控制 + 有具体模型文件」才发 --controlnet，
                 * 面板只写一个 off/on 会被静默丢弃：选素材来源时顺手把首个可用模型填进去。
                 */
                const first = (scan?.available_controlnets ?? [])[0] ?? ''
                set({
                  controlnetMode: m,
                  ...(m !== 'off' && !(gen.controlnetFile ?? '').trim() && first ? { controlnetFile: first } : {})
                })
              }}
            >
              <option value="off">关闭</option>
              <option value="ref1">用角色图做结构</option>
              <option value="video">用原视频做结构</option>
            </select>
          </label>
          <label className={LBL}>
            ControlNet 模型
            <select
              className={SEL}
              disabled={cnMode === 'off'}
              value={gen.controlnetFile ?? ''}
              onChange={(e) => set({ controlnetFile: e.target.value })}
            >
              <option value="">自动选择</option>
              {(scan?.available_controlnets ?? []).map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label className={LBL}>
            强度 / 起 / 止
            <div className="flex gap-1">
              <input
                type="number"
                step={0.05}
                min={0}
                max={2}
                className={`${SEL_NARROW} min-w-0 flex-1`}
                value={String(gen.controlnetStrength ?? 1)}
                onChange={(e) => set({ controlnetStrength: Number(e.target.value) })}
              />
              <input
                type="number"
                step={0.05}
                min={0}
                max={1}
                className={`${SEL_NARROW} min-w-0 flex-1`}
                value={String(gen.controlnetStart ?? 0)}
                onChange={(e) => set({ controlnetStart: Number(e.target.value) })}
              />
              <input
                type="number"
                step={0.05}
                min={0}
                max={1}
                className={`${SEL_NARROW} min-w-0 flex-1`}
                value={String(gen.controlnetEnd ?? 1)}
                onChange={(e) => set({ controlnetEnd: Number(e.target.value) })}
              />
            </div>
          </label>
        </div>

        <label className={LBL}>
          特征方向向量 Dial（一行一条，file:强度:保持）
          <textarea
            value={gen.dials ?? ''}
            onChange={(e) => set({ dials: e.target.value })}
            placeholder={(scan?.available_dials ?? []).length ? '例：xxx.safetensors:0.8' : '未检测到 Dial 文件，留空即可'}
            className="h-10 w-full resize-none rounded-md border border-white/8 bg-white/[0.04] px-2 py-1 text-[10.5px] leading-relaxed text-white/80 outline-none placeholder:text-white/25"
          />
        </label>
      </Section>

      {missing.length > 0 && (
        <div className="rounded-md bg-rose-500/10 px-2 py-1.5 text-[10.5px] text-rose-300/90">
          还缺：{missing.join(' / ')} —— 补齐才能提交
        </div>
      )}

      <div className="flex items-center gap-2 pt-0.5">
        {node.status === 'running' ? (
          <button
            type="button"
            onClick={onCancel}
            className="flex items-center gap-1 rounded-md bg-rose-500/80 px-3 py-1.5 text-[11.5px] font-medium text-white hover:bg-rose-500"
          >
            <Icon name="stop" size={12} /> 停止（{Math.round((node.progress ?? 0) * 100)}%）
          </button>
        ) : (
          <button
            type="button"
            onClick={onRun}
            disabled={missing.length > 0}
            className="flex items-center gap-1.5 rounded-md bg-white px-3.5 py-1.5 text-[12px] font-medium text-black hover:bg-white/90 disabled:opacity-40"
          >
            <Icon name="wand" size={13} /> 开始换人
          </button>
        )}
        <span className="min-w-0 flex-1 truncate text-[10px] text-white/30">
          {node.error ? <span className="text-rose-300/85">{node.error}</span> : `${durMode === 'full' ? '全长' : '5 秒试片'} · ${engineMeta.label} · 约 ${durMode === 'full' ? '小时级' : '十几分钟'}（3060 12G 实测）`}
        </span>
      </div>
    </div>
  )
}
