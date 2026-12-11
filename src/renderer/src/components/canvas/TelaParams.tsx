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

const SEL = 'h-6 rounded-md border border-white/8 bg-white/[0.04] px-1.5 text-[11px] text-white/80 outline-none'

/** 配方写进 recipeParams 的「路线 / 权重」键：混挂会被 Tela 防呆直接拦下 */
const STALE_RECIPE_KEYS = [
  'lora',
  'lora_strength',
  'lora2',
  'lora2_strength',
  'lora_mode',
  'checkpoint',
  'text_encoder',
  'image_vae',
  'denoise'
]

/**
 * Tela 通道参数条（画布节点级）。
 * 只放「有语义」的档位：子模式 / 画幅 / 像素档 / 时长 / 采样器 / 步数 / CFG / 种子 / 批量 / 配方。
 * 未设置的项由设置页「生成默认值」兜底。
 */
export function TelaParams({
  node,
  isVideo,
  onPatch
}: {
  node: CanvasNodeData
  isVideo: boolean
  onPatch: (patch: Partial<CanvasNodeData>) => void
}): JSX.Element | null {
  const config = useApp((s) => s.config)
  const [recipes, setRecipes] = useState<TelaRecipe[]>([])
  const [open, setOpen] = useState(false)
  const gen = node.tela ?? {}
  const backend = gen.backend ?? config?.gen.backend ?? 'tela'

  useEffect(() => {
    if (backend !== 'tela' || !open) return
    void window.api.tela
      .recipes()
      .then(setRecipes)
      .catch(() => setRecipes([]))
  }, [backend, open])

  const submodes = isVideo ? VIDEO_SUBMODES : IMAGE_SUBMODES
  const mps = isVideo ? VIDEO_MPS : IMAGE_MPS
  const current = gen.submode ?? (isVideo ? config?.gen.videoSubmode : config?.gen.imageSubmode) ?? submodes[0].id

  const caps = useApp((s) => s.tela?.caps)
  const samplerVal = gen.sampler ?? config?.gen.sampler ?? 'auto'
  const samplerOpt = SAMPLER_OPTIONS.find((o) => o.id === samplerVal)
  const samplerBlockedNow = !!samplerOpt && samplerBlocked(samplerOpt, caps)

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
   * 取消配方：配方带进来的参数必须一起撤掉。
   * 以前只清 recipeId，recipeParams 与 gen.lora 留在节点上继续往后端送，
   * 于是「底座 FL2VA + REF2VA 的 LoRA」这种跨线组合被防呆拦截，每次生成都失败。
   */
  const clearRecipe = (extra?: Partial<NodeGen>): void => {
    const prev = recipes.find((r) => r.id === gen.recipeId)
    const prevParams = (prev?.params ?? {}) as Record<string, unknown>
    const rp = { ...(gen.recipeParams ?? {}) }
    for (const k of Object.keys(prevParams)) delete rp[k]
    // 节点上没有配方记录（老画布的残留、或列表还没拉回来）时，没人告诉我们配方写过哪些键。
    // 这种情况只摘「路线 / 权重」这几项：这是会被 Tela 防呆拦下的元凶，
    // 而 shift/knots/spark/cache 这类纯调优值多半是专家面板手调的，留着无害。
    if (!prev) for (const k of STALE_RECIPE_KEYS) delete rp[k]
    const had = (k: string): boolean => !prev || k in prevParams // 列表没拉到就整块清，别留错误 LoRA
    set({
      recipeId: '',
      recipeParams: Object.keys(rp).length ? rp : undefined,
      ...(had('lora') ? { lora: undefined } : {}),
      ...(had('lora_strength') ? { loraStrength: undefined } : {}),
      ...(had('sampler') ? { sampler: undefined } : {}),
      ...(had('steps') ? { steps: undefined } : {}),
      ...(had('cfg') ? { cfg: undefined } : {}),
      ...(extra ?? {})
    })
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
        <select className={SEL} value={gen.mp ?? config?.gen.mp ?? 'auto'} onChange={(e) => set({ mp: e.target.value })}>
          {mps.map((v) => (
            <option key={v} value={v}>
              {v === 'auto' ? '自动像素' : v}
            </option>
          ))}
        </select>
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
        <label className="flex items-center gap-1 text-[10.5px] text-white/40">
          采样
          <select
            className={SEL}
            value={samplerVal}
            title={
              samplerBlockedNow
                ? `当前 Tela 引擎不支持 ${samplerVal}（需引擎 ${samplerOpt?.minVer}+），生成会被拒绝`
                : samplerOpt?.hint ?? '采样器'
            }
            onChange={(e) => set({ sampler: e.target.value })}
          >
            {SAMPLER_OPTIONS.map((o) => {
              const blocked = samplerBlocked(o, caps)
              return (
                <option key={o.id} value={o.id} disabled={blocked} title={o.hint}>
                  {o.label}
                  {blocked ? `（引擎 ${o.minVer}+）` : ''}
                </option>
              )
            })}
          </select>
        </label>
        <label className="flex items-center gap-1 text-[10.5px] text-white/40">
          步数
          <input
            className={`${SEL} w-12 tabular-nums`}
            type="number"
            min={0}
            value={gen.steps ?? config?.gen.steps ?? 0}
            onChange={(e) => set({ steps: Number(e.target.value) })}
          />
        </label>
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
            <span className="max-w-[120px] truncate">{recipe ? recipe.name : '采样配方'}</span>
            <span className="text-[9px] text-white/35">{open ? '▲' : '▼'}</span>
          </button>
        )}
      </div>
      {(samplerBlockedNow || (!isVideo && samplerVal !== 'auto')) && (
        <div className={`px-0.5 text-[10px] leading-tight ${samplerBlockedNow ? 'text-rose-300/85' : 'text-white/35'}`}>
          {samplerBlockedNow
            ? `Tela 引擎不支持 ${samplerVal}（需引擎 ${samplerOpt?.minVer}+，当前 ${caps?.best_version ? 'v' + caps.best_version : '版本未知'}），生成会被引擎直接拒绝`
            : `已覆盖底座的自动采样：图片底座默认走内建 6 步 PDD，手动指定采样器后需自己配步数/CFG`}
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
      {config?.gen.expertMode && <TelaExpert gen={gen} kind={isVideo ? 'video' : 'image'} onChange={set} />}
    </div>
  )
}
