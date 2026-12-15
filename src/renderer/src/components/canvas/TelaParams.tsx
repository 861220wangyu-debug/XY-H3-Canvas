import React, { useEffect, useMemo, useState } from 'react'
import { useApp } from '../../lib/store'
import {
  IMAGE_MPS,
  IMAGE_SUBMODES,
  SAMPLER_OPTIONS,
  SECONDS,
  VIDEO_MPS,
  VIDEO_SUBMODES,
  samplerBlocked
} from '@shared/presets'
import { useTelaScan } from '../../lib/telaModels'
import { UPSCALERS } from './UpscaleParams'
import type { CanvasNodeData } from './CanvasNode'
import type { NodeGen } from '@shared/types'
import type { TelaRecipe } from '@shared/tela'
import { TelaExpert } from './TelaExpert'
import { LayersParams } from './LayersParams'
import { clearRecipePatch } from '../../lib/recipe'

const SEL = 'h-6 w-full rounded-md border border-white/8 bg-white/[0.04] px-1.5 text-[11px] text-white/80 outline-none'
const LBL = 'block space-y-0.5 text-[10px] text-white/40'
/** 后端单次生成的安全秒数线（studio 的 MAX_SAFE_SINGLE_PASS_SECONDS），超过会自动分窗 */
const MAX_SINGLE_PASS_SEC = 22

/** 分区容器：新手 / 专家两档共用，标题行 + 右侧附加动作 */
function Block({
  title,
  hint,
  right,
  children
}: {
  title: string
  hint?: string
  right?: React.ReactNode
  children: React.ReactNode
}): JSX.Element {
  return (
    <section className="rounded-md bg-white/[0.035] px-1.5 py-1.5">
      <div className="mb-1 flex items-center gap-1.5">
        <span className="shrink-0 text-[10.5px] font-medium text-white/60">{title}</span>
        {hint && <span className="min-w-0 flex-1 truncate text-[9px] text-white/25">{hint}</span>}
        {right && <div className="ml-auto flex shrink-0 items-center gap-1">{right}</div>}
      </div>
      {children}
    </section>
  )
}

/** 折叠分区：默认收起，点标题展开。节点面板只常显「模式 / 分辨率 / 比例 / 时长」，其余都收在这层下面 */
function Fold({
  title,
  hint,
  children,
  defaultOpen
}: {
  title: string
  hint?: string
  children: React.ReactNode
  defaultOpen?: boolean
}): JSX.Element {
  const [open, setOpen] = useState(!!defaultOpen)
  return (
    <section className="rounded-md bg-white/[0.035]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1.5 text-left hover:bg-white/[0.04]"
      >
        <span className="w-2 shrink-0 text-[9px] leading-none text-white/40">{open ? '▾' : '▸'}</span>
        <span className="shrink-0 text-[10.5px] font-medium text-white/60">{title}</span>
        {hint && <span className="min-w-0 flex-1 truncate text-[9px] text-white/25">{hint}</span>}
      </button>
      {open && <div className="space-y-1.5 px-1.5 pb-1.5">{children}</div>}
    </section>
  )
}

/**
 * Tela 通道参数条（画布节点级）。
 *
 * 常驻只留 4 项：模式 / 分辨率 / 画面比例 / 时长（图片节点第 4 格给批量）。
 * 其余全部收进「更多参数」折叠层，默认收起：
 * - 新手：素材 / 输出细节（音轨、连跑、自定义分辨率）/ 画质配方·LoRA·放大
 * - 专家：生成补充 / 采样与调度 / 增强层 / 模型与引擎
 * 模式开关在节点面板顶部，切换后整块面板即时重排。
 */
export function TelaParams({
  node,
  isVideo,
  onPatch,
  hasRefImage,
  hasRefVideo
}: {
  node: CanvasNodeData
  isVideo: boolean
  onPatch: (patch: Partial<CanvasNodeData>) => void
  hasRefImage?: boolean
  hasRefVideo?: boolean
}): JSX.Element | null {
  const config = useApp((s) => s.config)
  const patchConfig = useApp((s) => s.patchConfig)
  /** 新手面板里遇到「细节在专家层」的玩法时，一键切过去，不用自己去找开关 */
  const toExpert = (): void => {
    if (config) void patchConfig({ gen: { ...config.gen, expertMode: true } })
  }
  const [recipes, setRecipes] = useState<TelaRecipe[]>([])
  const scan = useTelaScan()
  const gen = node.tela ?? {}
  const backend = gen.backend ?? config?.gen.backend ?? 'tela'
  const expert = !!config?.gen.expertMode

  useEffect(() => {
    // 面板一出现就拉一次：配方名要显示在按钮上，不能等下拉展开才知道自己选了什么
    if (backend !== 'tela' || !isVideo) return
    void window.api.tela
      .recipes()
      .then(setRecipes)
      .catch(() => setRecipes([]))
  }, [backend, isVideo])

  const submodes = isVideo ? VIDEO_SUBMODES : IMAGE_SUBMODES
  const mps = isVideo ? VIDEO_MPS : IMAGE_MPS
  /**
   * 像素档兜底：图片只有 4mp/8mp/16mp（后端 IMAGE_SIZE_MAP 就这么三档），
   * 历史节点里存过 0.98 / 1mp / 2mp 这类无效值，下拉会显示空白，让人以为「没选」。
   * 这里按真实会发出去的值显示，并单独标出「旧值已按 X 跑」。
   */
  const mpList: readonly string[] = mps
  const mpRaw = String(gen.mp ?? (isVideo ? config?.gen.mp ?? '0.98' : '4mp'))
  const mpFallback = isVideo ? '0.98' : '4mp'
  const mpVal = mpList.includes(mpRaw) ? mpRaw : mpFallback
  const mpStale = !mpList.includes(mpRaw)
  /**
   * 时长：固定档位之外允许自定义。范围对齐工作台的秒数输入（0.5 起、0.1 步进），
   * 画布是单镜生成，封顶 60 秒；超过后端 22 秒的单次安全线会自动分窗，面板给提示。
   */
  const CUSTOM_SEC = '__custom'
  const secNow = Number(gen.seconds ?? config?.gen.seconds ?? 5)
  const secPreset = (SECONDS as readonly number[]).includes(secNow)
  const [secDraft, setSecDraft] = useState(String(secNow))
  const [secOpen, setSecOpen] = useState(!secPreset)
  // 外部改了秒数（分镜检测写入总时长、AI 优化、切节点）时同步草稿；正在输入框里打字就不覆盖
  useEffect(() => {
    const el = document.activeElement
    if (!el || el.tagName !== 'INPUT') setSecDraft(String(secNow))
  }, [secNow])
  const current = gen.submode ?? (isVideo ? config?.gen.videoSubmode : config?.gen.imageSubmode) ?? submodes[0].id

  const caps = useApp((s) => s.tela?.caps)
  const samplerVal = gen.sampler ?? config?.gen.sampler ?? 'auto'
  const samplerOpt = SAMPLER_OPTIONS.find((o) => o.id === samplerVal)
  const samplerBlockedNow = !!samplerOpt && samplerBlocked(samplerOpt, caps)
  /** 图片底座（H3-Image / Moss SFT）内嵌 6 步 PDD，官方要求省略步数与采样器；面板据此锁定这两项 */
  const ckRaw = String(gen.recipeParams?.checkpoint ?? '').trim().toLowerCase()
  const stepsLocked = !isVideo && (!ckRaw || ckRaw === 'auto' || ckRaw.includes('image'))

  const set = (patch: NodeGen): void => onPatch({ tela: { ...gen, ...patch } })

  /** 改画幅时同步改节点框：空节点立刻变成目标比例，避免 9:16 还套 16:9 的框 */
  const applyAspectFrame = (aspect: string): void => {
    if (node.assetPath) {
      set({ aspect })
      return
    }
    const [a, b] = aspect.split(':').map(Number)
    if (!a || !b) {
      set({ aspect })
      return
    }
    const CAP = 460
    let w = node.w
    let h = Math.round((w * b) / a)
    if (h > CAP) {
      h = CAP
      w = Math.max(160, Math.round((h * a) / b))
    }
    onPatch({ tela: { ...gen, aspect }, w, h })
  }

  const recipe = useMemo(() => recipes.find((r) => r.id === gen.recipeId), [recipes, gen.recipeId])

  /**
   * piflow「4 步」不是单点参数：它背后是 pi-H3 DWD 适配器 + FL2VA INT8 底座 + 4 步 + CFG1 + 不挂 LoRA。
   * 以前只改采样器，其余留给后端自己补 —— 后端补出来的是一套 6 步 Pika，跟面板写的 4 步打架。
   * 现在选「piflow · 4步」就把这条路线要求的伴生参数一次写到节点上，面板上能看见、发出去也一致。
   */
  const pickSampler = (id: string): void => {
    if (id !== 'piflow') {
      set({ sampler: id })
      return
    }
    onPatch({
      tela: {
        ...gen,
        sampler: 'piflow',
        steps: 4,
        cfg: 1,
        lora: '',
        recipeParams: {
          ...(gen.recipeParams ?? {}),
          dwd_adapter: 'auto_pih3',
          knots: '',
          shift: '',
          step_cache: 'off',
          window_mode: 'off'
        }
      }
    })
  }

  const piflowOnDwd = samplerVal === 'piflow' && (gen.recipeParams?.dwd_adapter ?? '') !== ''
  const piflowWrongRoute = samplerVal === 'piflow' && isVideo && current !== 'fl2va'

  /**
   * 取消配方：配方带进来的参数必须一起撤掉。
   * 以前只清 recipeId，recipeParams 与 gen.lora 留在节点上继续往后端送，
   * 于是「底座 FL2VA + REF2VA 的 LoRA」这种跨线组合被防呆拦截，每次生成都失败。
   */
  const clearRecipe = (extra?: Partial<NodeGen>): void => {
    const prev = recipes.find((r) => r.id === gen.recipeId)
    set(clearRecipePatch(gen, prev?.params as Record<string, unknown> | undefined, extra))
  }

  const applyRecipe = (id: string): void => {
    const hit = recipes.find((r) => r.id === id)
    if (!hit) {
      clearRecipe()
      return
    }
    const p = (hit.params ?? {}) as Record<string, unknown>
    // 换配方时先把上一个配方写进去的键摘掉，否则 A 的 LoRA 会带到 B 上
    const prevParams = (recipes.find((r) => r.id === gen.recipeId)?.params ?? {}) as Record<string, unknown>
    const rp = { ...(gen.recipeParams ?? {}) }
    for (const k of Object.keys(prevParams)) delete rp[k]
    Object.assign(rp, p)
    set({
      recipeId: id,
      // 原样透传：knots / spark_* / step_cache / window_* 等采样细节由 Tela 解释
      recipeParams: rp,
      // 新配方没带的采样项回落到全局默认，不继承上一个配方的值
      sampler: typeof p.sampler === 'string' ? p.sampler : undefined,
      steps: typeof p.steps === 'number' ? p.steps : undefined,
      cfg: typeof p.cfg === 'number' ? p.cfg : undefined,
      lora: typeof p.lora === 'string' ? p.lora : undefined,
      loraStrength: typeof p.lora_strength === 'number' ? p.lora_strength : undefined,
      ...(typeof p.aspect === 'string' ? { aspect: p.aspect } : {}),
      ...(typeof p.mp === 'string' ? { mp: p.mp } : {}),
      ...(typeof p.seconds === 'number' ? { seconds: p.seconds } : {})
    })
  }

  if (backend !== 'tela') {
    return (
      <div className="rounded-lg bg-white/[0.03] px-2.5 py-1.5 text-[11px] text-white/45">
        ComfyUI 通道（预留）：在设置里把生成后端切到 Tela 即可调用本地 Tela 引擎。
      </div>
    )
  }

  /* ---------- 复用片段 ---------- */
  const loraList = scan?.available_loras ?? []
  const refCount = (node.refs ?? []).length + (isVideo ? (node.video?.refImages ?? []).length : 0)
  const refmodCount = (gen.refmods ?? []).filter((m) => m?.name).length
  /** 新手隐藏的采样项若在节点上已有值：不静默吃，明说「按已存值跑」 */
  const manualSampling =
    (gen.steps ?? 0) > 0 || (gen.sampler ?? 'auto') !== 'auto' || gen.cfg !== undefined
      ? `步数 ${gen.steps ?? 0} · 采样 ${gen.sampler ?? 'auto'} · CFG ${gen.cfg ?? config?.gen.cfg ?? 1}`
      : ''

  const loraSelect = (
    <label className={LBL}>
      主 LoRA
      <select
        className={SEL}
        value={gen.lora ?? ''}
        title={gen.lora || '不使用 LoRA（不挂载）'}
        onChange={(e) => set({ lora: e.target.value })}
      >
        <option value="">不使用 LoRA（不挂载）</option>
        {gen.lora && !loraList.includes(gen.lora) ? <option value={gen.lora}>{gen.lora}（配方）</option> : null}
        {loraList.map((v) => (
          <option key={v} value={v}>
            {v}
          </option>
        ))}
      </select>
    </label>
  )

  const loraStrengthInput = (
    <label className={LBL}>
      强度
      <input
        className={SEL + ' tabular-nums'}
        type="number"
        step={0.05}
        min={0}
        max={2}
        value={gen.loraStrength ?? 1}
        onChange={(e) => set({ loraStrength: Number(e.target.value) })}
      />
    </label>
  )

  const postUpscaleBlock = (
    <>
      <label className={LBL}>
        生成后超分
        <select
          className={SEL}
          value={gen.postUpscale ? gen.upscaler || 'relayvsr' : ''}
          title="勾选后在生成任务末尾直接串联一次超分，不必另建超分节点"
          onChange={(e) => set({ postUpscale: !!e.target.value, upscaler: e.target.value || undefined })}
        >
          <option value="">关闭（直出原分辨率）</option>
          {UPSCALERS.map((u) => (
            <option key={u.id} value={u.id} title={u.hint}>
              {u.label}
            </option>
          ))}
        </select>
      </label>
      {gen.postUpscale && (
        <label className={LBL}>
          倍率
          <select
            className={SEL}
            value={String(gen.upscalerScale ?? 2)}
            onChange={(e) => set({ upscalerScale: Number(e.target.value) })}
          >
            <option value="1">1×（去噪重构）</option>
            <option value="2">2×</option>
            <option value="4">4×</option>
          </select>
        </label>
      )}
    </>
  )

  const latentBlock = (
    <label className={LBL + ' col-span-2'}>
      潜空间二采
      <select
        className={SEL}
        value={gen.latentUpscaler && gen.latentUpscaler !== 'off' ? gen.latentUpscaler : ''}
        title="比像素超分更保细节：后半程换放大的潜空间重采一次，默认关"
        onChange={(e) => set({ latentUpscaler: e.target.value })}
      >
        <option value="">关闭（标准单段直出）</option>
        {gen.latentUpscaler && gen.latentUpscaler !== 'off' && !(scan?.available_latent_upscalers ?? []).includes(gen.latentUpscaler) ? (
          <option value={gen.latentUpscaler}>{gen.latentUpscaler}</option>
        ) : null}
        {(scan?.available_latent_upscalers ?? []).map((v) => (
          <option key={v} value={v}>
            {v}
          </option>
        ))}
      </select>
    </label>
  )

  const warnings = (
    <>
      {(stepsLocked || samplerBlockedNow || (!isVideo && samplerVal !== 'auto')) && (
        <div className={`px-0.5 text-[10px] leading-tight ${samplerBlockedNow ? 'text-rose-300/85' : 'text-white/35'}`}>
          {stepsLocked
            ? '图片底座内嵌 6 步 PDD（euler · CFG 1.0）：步数与采样器已锁定，官方要求省略 --steps/--sampler，硬覆盖会让细节变软'
            : samplerBlockedNow
              ? `Tela 引擎不支持 ${samplerVal}（需引擎 ${samplerOpt?.minVer}+，当前 ${caps?.best_version ? 'v' + caps.best_version : '版本未知'}），生成会被引擎直接拒绝`
              : `已覆盖底座的自动采样：图片底座默认走内建 6 步 PDD，手动指定采样器后需自己配步数/CFG`}
        </div>
      )}
      {isVideo && samplerVal === 'piflow' && (
        <div className={`px-0.5 text-[10px] leading-tight ${piflowWrongRoute ? 'text-rose-300/85' : 'text-white/40'}`}>
          {piflowWrongRoute
            ? 'piflow 走 pi-H3 DWD 4步，只支持首尾帧 FL2VA + INT8 底座；当前子模式发出去会被引擎拒绝'
            : piflowOnDwd
              ? '面板已落地：DWD auto_pih3 · 4 步 · CFG 1.0 · 不挂 LoRA（引擎不会再自行套 6 步 Pika）'
              : 'piflow 需要 pi-H3 DWD 适配器；当前未选适配器，引擎会拒绝'}
        </div>
      )}
      {isVideo && !!(gen.softFirstFrame ?? '').trim() && (
        <div className="flex items-center gap-2 px-0.5 text-[10px] leading-tight text-[#13d5ff]/80">
          <span className="min-w-0 flex-1 truncate">
            {current === 'fl2va'
              ? '首帧软锁：当前是首尾帧模式，已由原生 first_frame 接管，这项不重复追加'
              : `首帧软锁：${String(gen.softFirstFrame).split(/[\\/]/).pop()} 以 --first-frame 追加，参考图同时生效`}
          </span>
          <button
            className="shrink-0 rounded bg-white/8 px-1.5 py-0.5 text-white/60 hover:bg-white/15 hover:text-white"
            onClick={() => set({ softFirstFrame: '' })}
            title="清除首帧引导，这个节点就退化成纯多参考生成"
          >
            清除
          </button>
        </div>
      )}
      {isVideo && current === 'fl2va' && !!hasRefImage && (
        <div className="px-0.5 text-[10px] leading-tight text-amber-300/85">
          首尾帧路线只有首帧 / 尾帧两个 keyframe 槽，连进来的参考图会被引擎直接丢弃。要同时保住参考对象，请切到「全能参考」子模式，由续拍的首帧软锁负责锁上一镜尾帧。
        </div>
      )}
    </>
  )

  return (
    <div className="space-y-1.5 rounded-lg bg-[#7c5cff]/[0.07] px-2 py-1.5">
      {/* 顶部标识：当前档位 + 引擎位（模式切换在节点面板顶栏） */}
      <div className="flex items-center gap-1.5">
        <span className="flex items-center gap-1 text-[10.5px] font-medium text-[#b9aaff]">
          <span className="h-1.5 w-1.5 rounded-full bg-[#4df2c8]" />
          TELA
        </span>
        <span className="truncate text-[9.5px] text-white/25">
          {isVideo ? `${gen.aspect ?? config?.gen.aspect ?? '16:9'} · ${mpVal} · ${gen.seconds ?? config?.gen.seconds ?? 5}s` : `${gen.aspect ?? config?.gen.aspect ?? '16:9'} · ${mpVal}`}
        </span>
      </div>

      {/* 常驻 4 项：模式 / 分辨率 / 比例 / 时长。其余全部收进下面的「更多参数」，默认折叠 */}
      <section className="rounded-md bg-white/[0.035] px-1.5 py-1.5">
        <div className="grid grid-cols-4 gap-1.5">
          <label className={LBL + ' col-span-2'}>
            模式
            <select
              className={SEL}
              value={current}
              title={submodes.find((s) => s.id === current)?.hint}
              onChange={(e) => {
                const next = e.target.value
                // 换底座 = 换路线，旧配方（含它的 LoRA）大概率跨线，留着只会被 Tela 拦下
                if (gen.recipeId) clearRecipe({ submode: next })
                else set({ submode: next })
              }}
            >
              {submodes.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
          <label className={LBL}>
            分辨率
            <select
              className={SEL}
              value={mpVal}
              onChange={(e) => set({ mp: e.target.value })}
              title={
                mpStale
                  ? `旧值 ${mpRaw} 后端没有映射，实际按 ${mpVal} 跑`
                  : isVideo
                    ? 'auto = 0.98MP（Tela 视频默认档）'
                    : 'auto = 按底座原生尺寸'
              }
            >
              {mps.map((v) => (
                <option key={v} value={v}>
                  {v === 'auto' ? '自动' : v}
                </option>
              ))}
            </select>
          </label>
          <label className={LBL}>
            比例
            <select className={SEL} value={gen.aspect ?? config?.gen.aspect ?? '16:9'} onChange={(e) => applyAspectFrame(e.target.value)}>
              {['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', 'auto'].map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          {isVideo ? (
            <label className={LBL}>
              时长
              <select
                className={SEL}
                value={secPreset ? String(secNow) : CUSTOM_SEC}
                title={secPreset ? undefined : `自定义 ${secNow}s`}
                onChange={(e) => {
                  const v = e.target.value
                  if (v === CUSTOM_SEC) {
                    // 切到自定义：先把当前值当草稿，输入框里能接着改
                    setSecDraft(String(secNow))
                    setSecOpen(true)
                    return
                  }
                  setSecOpen(false)
                  set({ seconds: Number(v) })
                }}
              >
                {SECONDS.map((v) => (
                  <option key={v} value={v}>
                    {v}s
                  </option>
                ))}
                <option value={CUSTOM_SEC}>自定义</option>
              </select>
            </label>
          ) : (
            <label className={LBL}>
              批量
              <select
                className={SEL}
                value={String(gen.batchCount ?? config?.gen.batchCount ?? 1)}
                onChange={(e) => set({ batchCount: Number(e.target.value) })}
              >
                {[1, 2, 3, 4, 6, 8, 10].map((n) => (
                  <option key={n} value={n}>
                    ×{n}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        {isVideo && secOpen && (
          <div className="mt-1.5 flex items-center gap-1.5">
            <span className="shrink-0 text-[9.5px] text-white/40">自定义时长</span>
            <input
              className="h-6 w-16 shrink-0 rounded-md border border-white/8 bg-white/[0.04] px-1.5 text-[11px] tabular-nums text-white/80 outline-none"
              type="number"
              min={0.5}
              max={60}
              step={0.1}
              value={secDraft}
              placeholder="0.5–60"
              onChange={(e) => {
                const text = e.target.value
                setSecDraft(text)
                const v = Number(text)
                // 只把合法值写进节点，输入中途的半截数字（"7." 之类）先留在草稿里
                if (text !== '' && Number.isFinite(v) && v >= 0.5 && v <= 60) {
                  set({ seconds: Math.round(v * 10) / 10 })
                }
              }}
              onBlur={() => {
                if (secDraft === '' || !Number.isFinite(Number(secDraft))) setSecDraft(String(secNow))
              }}
            />
            <span className="shrink-0 text-[9.5px] text-white/35">秒</span>
            <button
              className="ml-auto shrink-0 rounded bg-white/8 px-1.5 py-0.5 text-[9.5px] text-white/55 hover:bg-white/15 hover:text-white"
              onClick={() => {
                // 退出自定义：沿用最近一个固定档（当前值不在档位里就回到 5s）
                setSecOpen(false)
                if (!secPreset) {
                  setSecDraft('5')
                  set({ seconds: 5 })
                }
              }}
              title="回到固定档位选择"
            >
              收起
            </button>
          </div>
        )}
        {isVideo && secNow > MAX_SINGLE_PASS_SEC && (
          <div className="mt-1 px-0.5 text-[9px] leading-tight text-amber-300/70">
            当前 {secNow}s 超过单次 {MAX_SINGLE_PASS_SEC}s 安全线，后端会自动分窗，耗时与显存占用都会上升
          </div>
        )}
        {mpStale && (
          <div className="mt-1 px-0.5 text-[9px] leading-tight text-amber-300/70">
            这个节点存的是 {mpRaw}，{isVideo ? '视频' : '图片'}没有这一档，实际按 {mpVal} 跑
          </div>
        )}
      </section>

      {expert ? (
        <>
          <Fold title="更多参数" hint="音轨 · 批量 · 采样 · 配方 · 增强层 · 模型">
            <Block title="生成补充" hint="音轨 / 批量 / 种子">
            <div className="grid grid-cols-3 gap-1.5">
              {isVideo && (
                <label className={LBL}>
                  音轨
                  <select
                    className={SEL}
                    value={gen.audioMode ?? 'generate'}
                    title="AI 生成=引擎合成 32kHz 立体声；继承原声=用参考视频的音轨；外部音轨=用连入的音频素材；静音=不保留音轨"
                    onChange={(e) => set({ audioMode: e.target.value as NodeGen['audioMode'] })}
                  >
                    <option value="generate">AI 生成 32kHz</option>
                    <option value="forced">继承参考原声</option>
                    <option value="custom_file">外部音轨</option>
                    <option value="none">静音</option>
                  </select>
                </label>
              )}
              {isVideo && (
                <label className={LBL}>
                  批量 / 种子
                  <div className="flex gap-1">
                    <select
                      className={SEL}
                      value={String(gen.batchCount ?? config?.gen.batchCount ?? 1)}
                      onChange={(e) => set({ batchCount: Number(e.target.value) })}
                    >
                      {[1, 2, 3, 4, 6, 8, 10].map((n) => (
                        <option key={n} value={n}>
                          ×{n}
                        </option>
                      ))}
                    </select>
                    <input
                      className={SEL + ' tabular-nums'}
                      type="number"
                      title="种子：-1 = 随机"
                      value={gen.seed ?? config?.gen.seed ?? -1}
                      onChange={(e) => set({ seed: Number(e.target.value) })}
                    />
                  </div>
                </label>
              )}
            </div>
          </Block>

          {/* ② 采样与调度：决定怎么去噪 */}
          <Block
            title="采样与调度"
            hint="Sigmas 优先于步数"
            right={
              isVideo ? (
                <select
                  className="h-6 max-w-[150px] rounded-md border border-white/8 bg-white/[0.04] px-1.5 text-[10.5px] text-white/70 outline-none"
                  value={gen.recipeId ?? ''}
                  title="采样配方（Tela /api/recipes）：选中后覆盖下面的采样项"
                  onChange={(e) => (e.target.value ? applyRecipe(e.target.value) : clearRecipe())}
                >
                  <option value="">配方：自动</option>
                  {recipes.map((r) => (
                    <option key={r.id} value={r.id} title={r.desc}>
                      {r.name}
                    </option>
                  ))}
                </select>
              ) : undefined
            }
          >
            <div className="grid grid-cols-4 gap-1.5">
              <label className={LBL + ' col-span-2'}>
                采样器
                <select
                  className={SEL + (stepsLocked ? ' cursor-not-allowed opacity-40' : '')}
                  value={stepsLocked ? 'auto' : samplerVal}
                  disabled={stepsLocked}
                  title={
                    stepsLocked
                      ? '图片底座内嵌 6 步 PDD（euler 1.0）：官方要求省略 --sampler，改采样器会让细节变软'
                      : samplerBlockedNow
                        ? `当前 Tela 引擎不支持 ${samplerVal}（需引擎 ${samplerOpt?.minVer}+），生成会被拒绝`
                        : samplerOpt?.hint ?? '采样器'
                  }
                  onChange={(e) => pickSampler(e.target.value)}
                >
                  {SAMPLER_OPTIONS.map((o) => {
                    // piflow 绑死 pi-H3 DWD + FL2VA INT8 底座，多参 / 文生 / 首尾帧以外的路线选了必被引擎拒绝
                    const offRoute = o.id === 'piflow' && isVideo && current !== 'fl2va'
                    const blocked = samplerBlocked(o, caps) || offRoute
                    return (
                      <option key={o.id} value={o.id} disabled={blocked} title={o.hint}>
                        {o.label}
                        {offRoute ? '（仅首尾帧 FL2VA）' : blocked && !offRoute ? `（引擎 ${o.minVer}+）` : ''}
                      </option>
                    )
                  })}
                </select>
              </label>
              <label className={LBL}>
                步数
                <input
                  className={SEL + ' tabular-nums' + (stepsLocked ? ' cursor-not-allowed opacity-40' : '')}
                  type="number"
                  min={0}
                  disabled={stepsLocked}
                  title={
                    stepsLocked
                      ? '图片底座内嵌 6 步 PDD：官方要求省略 --steps/--sampler/--shift，面板步数已锁定（要手调请先在专家层换非 image 底座）'
                      : '0 = 交给引擎：原生路线走 25 步，挂了蒸馏 LoRA 时由 LoRA 家族决定步数'
                  }
                  value={stepsLocked ? 6 : gen.steps ?? config?.gen.steps ?? 0}
                  onChange={(e) => set({ steps: Number(e.target.value) })}
                />
              </label>
              <label className={LBL}>
                CFG
                <input
                  className={SEL + ' tabular-nums'}
                  type="number"
                  step={0.1}
                  value={gen.cfg ?? config?.gen.cfg ?? 1}
                  onChange={(e) => set({ cfg: Number(e.target.value) })}
                />
              </label>
            </div>
            {(() => {
              /**
               * Sigmas 与步数的真实优先级：studio 是 `if valid_knots: --knots / elif steps: --steps`，
               * 也就是 **填了 Sigmas 就跑 Sigmas，面板步数不生效**。以前这个行为是静默的，现在明说。
               */
              const kn = String(gen.recipeParams?.knots ?? '').trim()
              const n = kn ? kn.split(',').filter((s) => s.trim()).length - 1 : 0
              if (n < 2) return null
              return (
                <div className="mt-1">
                  <span
                    className="rounded bg-amber-400/12 px-1.5 py-0.5 text-[9.5px] text-amber-200/85"
                    title="Tela 的 --knots 优先于 --steps（后端编译顺序就是这样）：填了 Sigma knots 就按曲线跑，步数框不生效。要按步数跑，请到专家层清空 Sigma knots。"
                  >
                    实际按 Sigmas {n} 步跑（步数框不生效）
                  </span>
                </div>
              )
            })()}
            {(recipe || gen.recipeId) && (
              <div className="mt-1 truncate px-0.5 text-[9.5px] text-white/30">
                当前配方：{recipe?.name ?? gen.recipeId}
                {recipe?.desc ? ` · ${recipe.desc}` : ''}
              </div>
            )}
          </Block>

          {/* ③ 条件与放大：RefMod / 参考档 / 二采 / 超分 / 结构控制 / 分镜都在「增强层」里 */}
          <LayersParams
            gen={gen}
            kind={isVideo ? 'video' : 'image'}
            hasRefImage={hasRefImage}
            hasRefVideo={hasRefVideo}
            caps={caps}
            onChange={set}
          />
            <TelaExpert gen={gen} kind={isVideo ? 'video' : 'image'} onChange={set} />
          </Fold>
          {warnings}
        </>
      ) : (
        <>
          <Fold title="更多参数" hint="素材 · 音轨 · 连跑 · 配方 · LoRA · 放大">
            <Block title="素材" hint={isVideo ? '参考图走连线和 @，不用在这里加' : '参考图走连线和 @'}>
            <div className="flex flex-wrap items-center gap-2 text-[9.5px] text-white/35">
              <span>参考 {refCount} 项</span>
              {isVideo && <span>视频素材 {hasRefVideo ? '已接入' : '无'}</span>}
              <span>RefMod {refmodCount || '未挂'}</span>
              <span className="text-white/20">挂载模块 / 结构控制等进阶项在专家模式</span>
            </div>
          </Block>

          {/* 新手 ② 输出细节：比例 / 分辨率 / 时长已在上面常驻，这里只放补充项 */}
          <Block title="输出细节" hint="音轨 / 连跑次数 / 自定义分辨率">
            <div className="grid grid-cols-2 gap-1.5">
              {isVideo && (
                <label className={LBL}>
                  音频输出
                  <select
                    className={SEL}
                    value={gen.audioMode ?? 'generate'}
                    onChange={(e) => set({ audioMode: e.target.value as NodeGen['audioMode'] })}
                  >
                    <option value="generate">AI 生成 32kHz 立体声</option>
                    <option value="forced">继承参考原声</option>
                    <option value="custom_file">外部音轨</option>
                    <option value="none">静音输出</option>
                  </select>
                </label>
              )}
              {isVideo && (
                <label className={LBL}>
                  连跑次数
                  <select
                    className={SEL}
                    value={String(gen.batchCount ?? config?.gen.batchCount ?? 1)}
                    onChange={(e) => set({ batchCount: Number(e.target.value) })}
                  >
                    {[1, 2, 3, 4, 6, 8, 10].map((n) => (
                      <option key={n} value={n}>
                        ×{n}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className={LBL + ' col-span-2'}>
                自定义分辨率（留空 = 用上面的档位，32 对齐）
                <div className="flex items-center gap-1">
                  <input
                    className={SEL + ' tabular-nums'}
                    type="number"
                    step={32}
                    placeholder="宽"
                    value={gen.sizeW ?? ''}
                    onChange={(e) => set({ sizeW: e.target.value ? Number(e.target.value) : undefined })}
                  />
                  <span className="shrink-0 text-[10px] text-white/30">×</span>
                  <input
                    className={SEL + ' tabular-nums'}
                    type="number"
                    step={32}
                    placeholder="高"
                    value={gen.sizeH ?? ''}
                    onChange={(e) => set({ sizeH: e.target.value ? Number(e.target.value) : undefined })}
                  />
                  <span className="shrink-0 text-[9.5px] tabular-nums text-white/30">
                    {gen.sizeW && gen.sizeH ? `${((Number(gen.sizeW) * Number(gen.sizeH)) / 1e6).toFixed(2)}MP` : '按档位'}
                  </span>
                </div>
              </label>
            </div>
          </Block>

          {/* 新手 ③ 画质配方 · LoRA · 放大 */}
          <Block title="画质配方 · 放大" hint={isVideo ? '配方 = 采样流派，选中会覆盖采样项' : '图片走底座内嵌 6 步'}>
            <div className="grid grid-cols-2 gap-1.5">
              {isVideo && (
                <label className={LBL + ' col-span-2'}>
                  推理流派 / 画质配方
                  <select
                    className={SEL}
                    value={gen.recipeId ?? ''}
                    onChange={(e) => (e.target.value ? applyRecipe(e.target.value) : clearRecipe())}
                  >
                    <option value="">自动推荐（不用配方）</option>
                    {recipes.map((r) => (
                      <option key={r.id} value={r.id} title={r.desc}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {loraSelect}
              {loraStrengthInput}
              {isVideo && latentBlock}
              {postUpscaleBlock}
            </div>
            {manualSampling && (
              <div className="mt-1 flex items-center gap-2 px-0.5 text-[9.5px] leading-tight text-white/35">
                <span className="min-w-0 flex-1 truncate">这个节点存着手动采样：{manualSampling}（仍会照原值下发）</span>
                <button
                  className="shrink-0 rounded bg-white/8 px-1.5 py-0.5 text-white/60 hover:bg-white/15 hover:text-white"
                  onClick={() => set({ steps: 0, sampler: 'auto', cfg: undefined })}
                  title="清成引擎默认，交给 LoRA 家族与底座决定步数"
                >
                  恢复默认
                </button>
              </div>
            )}
            {gen.postUpscale && (gen.upscaler ?? '') && (
              <div className="mt-1 px-0.5 text-[9.5px] text-white/30">
                生成完成后自动串一次 {gen.upscaler} ×{gen.upscalerScale ?? 2}，不用另建超分节点。
              </div>
            )}
          </Block>
          </Fold>
          {/* 分镜这类玩法在专家层才有细节控件：选了就提示一句并给一键入口，不能「选了却没地方调」 */}
          {isVideo && current === 'shots' && (
            <div className="flex items-center gap-2 rounded-md bg-amber-400/10 px-1.5 py-1 text-[10px] text-amber-200/85">
              <span className="min-w-0 flex-1 leading-tight">分镜的镜头表 / 拆段导出 / 跟随首镜等参数在专家模式</span>
              <button
                className="shrink-0 rounded bg-white/10 px-1.5 py-0.5 text-white/70 hover:bg-white/20 hover:text-white"
                onClick={toExpert}
              >
                切专家
              </button>
            </div>
          )}
          {warnings}
        </>
      )}
    </div>
  )
}
