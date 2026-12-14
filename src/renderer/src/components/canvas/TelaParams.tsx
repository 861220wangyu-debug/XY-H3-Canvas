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
import type { CanvasNodeData } from './CanvasNode'
import type { NodeGen } from '@shared/types'
import type { TelaRecipe } from '@shared/tela'
import { TelaExpert } from './TelaExpert'
import { LayersParams } from './LayersParams'
import { clearRecipePatch } from '../../lib/recipe'

const SEL = 'h-6 rounded-md border border-white/8 bg-white/[0.04] px-1.5 text-[11px] text-white/80 outline-none'

/**
 * Tela 通道参数条（画布节点级）。
 * 只放「有语义」的档位：子模式 / 画幅 / 像素档 / 时长 / 采样器 / 步数 / CFG / 种子 / 批量 / 配方。
 * 未设置的项由设置页「生成默认值」兜底。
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
  const [recipes, setRecipes] = useState<TelaRecipe[]>([])
  const [open, setOpen] = useState(false)
  const gen = node.tela ?? {}
  const backend = gen.backend ?? config?.gen.backend ?? 'tela'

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

  return (
    <div className="space-y-1.5 rounded-lg bg-[#7c5cff]/[0.07] px-2 py-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="flex items-center gap-1 text-[10.5px] font-medium text-[#b9aaff]">
          <span className="h-1.5 w-1.5 rounded-full bg-[#4df2c8]" />
          TELA
        </span>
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
        <select className={SEL} value={gen.aspect ?? config?.gen.aspect ?? '16:9'} onChange={(e) => applyAspectFrame(e.target.value)}>
          {['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', 'auto'].map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </select>
        <select className={SEL} value={mpVal} onChange={(e) => set({ mp: e.target.value })} title={mpStale ? `旧值 ${mpRaw} 后端没有映射，实际按 ${mpVal} 跑` : undefined}>
          {mps.map((v) => (
            <option key={v} value={v}>
              {v === 'auto' ? (isVideo ? '自动像素（按 0.98 跑）' : '自动像素') : v}
            </option>
          ))}
        </select>
        {mpStale && (
          <div className="col-span-2 -mt-1 px-0.5 text-[9px] leading-tight text-amber-300/70">
            这个节点存的是 {mpRaw}，{isVideo ? '视频' : '图片'}没有这一档，实际按 {mpVal} 跑
          </div>
        )}
        {isVideo && (
          <select
            className={SEL}
            value={String(gen.seconds ?? config?.gen.seconds ?? 5)}
            onChange={(e) => set({ seconds: Number(e.target.value) })}
          >
            {SECONDS.map((v) => (
              <option key={v} value={v}>
                {v}s
              </option>
            ))}
          </select>
        )}
        {isVideo && (
          <label className="flex items-center gap-1 text-[10.5px] text-white/40">
            音轨
            <select
              className={SEL}
              value={gen.audioMode ?? 'generate'}
              title="AI 生成=引擎合成 32kHz 立体声；继承原声=用参考视频的音轨；外部音轨=用连入的音频素材；静音=不保留音轨"
              onChange={(e) => set({ audioMode: e.target.value as NodeGen['audioMode'] })}
            >
              <option value="generate">AI 生成 32kHz 立体声</option>
              <option value="forced">继承参考视频原声</option>
              <option value="custom_file">上传外部音轨驱动</option>
              <option value="none">静音输出</option>
            </select>
          </label>
        )}
        <label className="flex items-center gap-1 text-[10.5px] text-white/40">
          采样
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
        <label className="flex items-center gap-1 text-[10.5px] text-white/40">
          步数
          <input
            className={`${SEL} w-12 tabular-nums ${stepsLocked ? 'cursor-not-allowed opacity-40' : ''}`}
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
        {(() => {
          /**
           * Sigmas 与步数的真实优先级：studio 是 `if valid_knots: --knots / elif steps: --steps`，
           * 也就是 **填了 Sigmas 就跑 Sigmas，面板步数不生效**。以前这个行为是静默的，现在明说。
           */
          const kn = String(gen.recipeParams?.knots ?? '').trim()
          const n = kn ? kn.split(',').filter((s) => s.trim()).length - 1 : 0
          if (n < 2) return null
          return (
            <span
              className="rounded bg-amber-400/12 px-1.5 py-0.5 text-[9.5px] text-amber-200/85"
              title="Tela 的 --knots 优先于 --steps（后端编译顺序就是这样）：填了 Sigma knots 就按曲线跑，步数框不生效。要按步数跑，请到专家层清空 Sigma knots。"
            >
              实际按 Sigmas {n} 步跑（步数框不生效）
            </span>
          )
        })()}
        <label className="flex items-center gap-1 text-[10.5px] text-white/40">
          CFG
          <input
            className={`${SEL} w-12 tabular-nums`}
            type="number"
            step={0.1}
            value={gen.cfg ?? config?.gen.cfg ?? 1}
            onChange={(e) => set({ cfg: Number(e.target.value) })}
          />
        </label>
        <label className="flex items-center gap-1 text-[10.5px] text-white/40">
          种子
          <input
            className={`${SEL} w-20 tabular-nums`}
            type="number"
            value={gen.seed ?? config?.gen.seed ?? -1}
            onChange={(e) => set({ seed: Number(e.target.value) })}
          />
        </label>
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
        {/* 采样配方来自 Tela 内置方案，当前全部是视频向（FL2VA / 长视频窗口 / Spark），图片节点不展示 */}
        {isVideo && (
          <button
            className="ml-auto flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] text-white/55 hover:bg-white/8 hover:text-white"
            onClick={() => setOpen((v) => !v)}
            title="配方（Tela /api/recipes）"
          >
            <span className="max-w-[120px] truncate">{recipe ? recipe.name : gen.recipeId ? '已选配方' : '采样配方'}</span>
            <span className="text-[9px] text-white/35">{open ? '▲' : '▼'}</span>
          </button>
        )}
      </div>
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
          首尾帧路线只有首帧 / 尾帧两个 keyframe 槽，连进来的参考图会被引擎直接丢弃。要同时保住参考对象，请切到「多参考」子模式，由续拍的首帧软锁负责锁上一镜尾帧。
        </div>
      )}
      {isVideo && open && (
        <div className="max-h-40 space-y-0.5 overflow-auto rounded-md bg-black/30 p-1">
          <button
            className={`flex w-full items-center gap-2 rounded px-2 py-1 text-left text-[11px] ${
              gen.recipeId ? 'text-white/60 hover:bg-white/6' : 'bg-white/10 text-white'
            }`}
            onClick={() => clearRecipe()}
          >
            不使用配方（走全局默认）
          </button>
          {recipes.map((r) => (
            <button
              key={r.id}
              className={`flex w-full items-center gap-2 rounded px-2 py-1 text-left text-[11px] ${
                gen.recipeId === r.id ? 'bg-[#7c5cff]/20 text-white' : 'text-white/60 hover:bg-white/6'
              }`}
              onClick={() => applyRecipe(r.id)}
              title={r.desc}
            >
              <span className="truncate">{r.name}</span>
              {r.badge && <span className="ml-auto shrink-0 rounded bg-white/8 px-1 text-[9.5px] text-white/45">{r.badge}</span>}
            </button>
          ))}
          {recipes.length === 0 && (
            <div className="px-2 py-1 text-[11px] text-white/35">Tela 没有返回配方（服务未连接或还没保存配方）</div>
          )}
        </div>
      )}
      {/* 增强层：潜空间放大 / 多 LoRA / 结构控制 / 无级尺寸 / 转向向量 */}
      <LayersParams
        gen={gen}
        kind={isVideo ? 'video' : 'image'}
        hasRefImage={hasRefImage}
        hasRefVideo={hasRefVideo}
        caps={caps}
        onChange={set}
      />
      {config?.gen.expertMode && <TelaExpert gen={gen} kind={isVideo ? 'video' : 'image'} onChange={set} />}
    </div>
  )
}
