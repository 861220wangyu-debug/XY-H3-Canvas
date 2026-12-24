import React, { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '../Icon'
import { useTelaScan } from '../../lib/telaModels'
import { assetUrl, useApp } from '../../lib/store'
import { useAnimatedPresence } from '../../lib/useAnimatedPresence'
import { LoraPicker } from './LoraPicker'
import { aspectToSize, megapixelsOf } from './sizing'
import { CAMERA_ANGLE_ITEMS, CAMERA_ITEMS, EFFECT_GROUPS, LIGHTING_ITEMS, SHOT_SIZE_ITEMS } from './effects'
import { PillSelect, ToolButton } from './PanelControls'
import { AssetPicker } from './EffectsPanel'
import { collectRefs } from '../../lib/ai'
import { Thumb } from '../Thumb'
import type { PromptHistoryEntry } from '@shared/types'
import type { CanvasNodeData } from './CanvasNode'

/** 控件密度与 H3 的 TelaParams / LayersParams 同一套（原来这里 h-7/11.5px 比画布粗一号，面板看着像另一个软件） */
const SEL =
  'h-6 w-full rounded-md border border-white/8 bg-white/[0.04] px-1.5 text-[11px] text-white/80 outline-none focus:border-white/25'
const NUM = SEL + ' tabular-nums'
/** 同一行排的控件用：去掉 w-full，宽度由调用处给（w-full 与 w-[..] 同级，容易打架） */
const SEL_ROW = SEL.replace('w-full ', '')
const NUM_ROW = SEL_ROW + ' tabular-nums'
const LABEL = 'text-[11px] text-white/40'

/** fork 引擎的三族（MOSS-Image / Qwen-Image 2.1 / Krea 2）——与主进程 forkImage.ts 的口径保持一致 */
type ForkFamily = {
  id: string
  label: string
  /** 底模文件名判定家族 */
  test: RegExp
  /** LoRA 文件名判定家族（MOSS 的 LoRA 有叫 KOOK-MOSS 的，Krea 的有叫 Krea_2 的，得单独放宽） */
  loraTest: RegExp
  /** 本家族能用的 VAE（按主进程 forkImage.ts 的默认顺序） */
  vaes: string[]
  /** 本家族配套的文本编码器 */
  teAccept: RegExp
  steps: number
  cfg: number
  /** 引擎自带加速（MOSS 的 spectrum + 负向跳层，作者 preset 口径） */
  accel?: boolean
}

const FAMILIES: ForkFamily[] = [
  {
    id: 'moss',
    label: 'MOSS-Image',
    test: /moss_image/i,
    loraTest: /moss/i,
    vaes: ['flux2-vae_small.safetensors', 'flux2-vae.safetensors'],
    teAccept: /qwen3[._]?5|qwen35/i,
    steps: 25,
    cfg: 2.5,
    accel: true
  },
  {
    id: 'qwen',
    label: 'Qwen-Image 2.1',
    test: /qwen_image_2\.1/i,
    loraTest: /qwen[_\s-]?image|qwen21|qwen_?2\.1/i,
    vaes: ['qwen_image_2.1_vae_bf16.safetensors', 'qwen_image_vae.safetensors'],
    teAccept: /qwen3vl[_-]?8b|qwen_image_2\.1_pe/i,
    steps: 8,
    cfg: 1
  },
  {
    id: 'krea2',
    label: 'Krea 2',
    test: /krea[_\s-]?2/i,
    loraTest: /krea[_\s-]?2/i,
    vaes: ['qwen_image_vae.safetensors'],
    teAccept: /qwen3vl[_-]?4b/i,
    steps: 8,
    cfg: 1
  }
]

/**
 * 画幅：档位常量是 fork 自己的（三族档位与 H3 的 1K/2K/4K 不是一回事），
 * 宽高换算直接借用 H3 现成的 aspectToSize（32 对齐，32 也是 16 的整数倍，引擎照样吃）。
 */
const FORK_RATIOS = ['1:1', '4:3', '3:4', '16:9', '9:16', '21:9'] as const

/** 档位表：side = 1:1 时的边长；mp 用它算，保证 1M=1024²、2M=1440²、4M=2048² 与实测矩阵一致。
 *  只保留 ≥1M 的档位（1M 以下出图质量明显掉，面板不给选） */
const FORK_TIERS = [
  { id: '1M', side: 1024 },
  { id: '1.5M', side: 1232 },
  { id: '2M', side: 1440 },
  { id: '3M', side: 1728 },
  { id: '4M', side: 2048 }
] as const

/** 各家族能到哪一档 + 为什么（12G 显存 / 16G 内存本机实测，见 _verify/matrix/size-matrix*.csv） */
const FAMILY_MP_CAP: Record<string, string> = { moss: '4M', qwen: '4M', krea2: '1.5M' }
const FAMILY_CAP_NOTE: Record<string, string> = {
  moss: '4M 实测可出图，但 25 步单张约 11 分钟，3M 约 6–7 分钟',
  qwen: '4M 实测可出图（8 步约 2 分钟），靠 spill 到内存跑',
  krea2: '2M/3M/4M 实测 OOM（13.5G int8 权重 + 12G 显存），上限 1.5M（约 2 分钟）'
}
/** 短边下限：低于 512 的组合出图质量会崩（21:9 在低档位就是这种） */
const MIN_SIDE = 512

/** 比例字符串 → 宽高比 */
const ratioOf = (id: string): number => {
  const [w, h] = id.split(':').map(Number)
  return w && h ? w / h : 1
}

/** 旧尺寸判断：宽高命中不到任何档位 → 面板标「旧尺寸」，但保留原值不动 */
const nearestRatio = (ratio: number): string =>
  FORK_RATIOS.reduce(
    (best, id) => (Math.abs(Math.log(ratioOf(id) / ratio)) < Math.abs(Math.log(ratioOf(best) / ratio)) ? id : best),
    FORK_RATIOS[0] as string
  )

const familyOf = (ckpt: string): ForkFamily | null =>
  FAMILIES.find((f) => f.test.test(ckpt.split(/[\\/]/).pop() ?? ckpt)) ?? null

/** 画面辅助九组用的就是 H3 那份预设表（EFFECT_GROUPS / CAMERA_* / SHOT_SIZE / LIGHTING），不另抄一份 */
const GROUP_STYLE = EFFECT_GROUPS.find((g) => g.key === 'style')!.items
const GROUP_COLOR = EFFECT_GROUPS.find((g) => g.key === 'color')!.items
const GROUP_COMP = EFFECT_GROUPS.find((g) => g.key === 'composition')!.items
const GROUP_RHYTHM = EFFECT_GROUPS.find((g) => g.key === 'rhythm')!.items
const GROUP_FX = EFFECT_GROUPS.find((g) => g.key === 'fx')!.items

/**
 * MOSS-Image / Qwen-Image 2.1 / Krea 2 图片节点的设置卡。
 * 刻意不复用 H3 那套 GeneratePanel / TelaParams：这三族是 fork 引擎直连，只有
 * 底模 + 模式 + 提示词 + 画幅 + 步数/cfg/seed（外加本家族的 LoRA / VAE / 编码器），
 * 摆在一起会让 H3 的参考图、子模式、Spark、窗口、超分这些参数看起来“也该填”，实际一个都不生效。
 */
export function ForkImageParams({
  node,
  onPatch,
  onRun,
  onCancel,
  onClose,
  onDelete,
  upstreamNodes,
  onImportLocal
}: {
  node: CanvasNodeData
  onPatch: (patch: Partial<CanvasNodeData>) => void
  onRun: () => void
  onCancel?: () => void
  onClose: () => void
  onDelete: () => void
  /** 上游连线节点（collectRefs 的第二顺位来源，按连线顺序） */
  upstreamNodes?: CanvasNodeData[]
  /** 「素材导入 → 本地文件」：与 H3 节点同一条路（选文件 → 进项目素材库 → 写回节点内容） */
  onImportLocal?: () => void
}): JSX.Element {
  const scan = useTelaScan()
  const toast = useApp((s) => s.toast)
  const assets = useApp((s) => s.assets)
  const projectId = useApp((s) => s.currentProjectId)
  const tela = node.tela ?? {}
  const rp = tela.recipeParams ?? {}
  const ckpt = String(rp['checkpoint'] ?? '').trim()
  const family = familyOf(ckpt)
  const running = node.status === 'running'
  /** 生成模式：文生图 / 改图（改图 = 底模 + --ref 参考图），默认文生图。
   *  MOSS 不支持改图：即便旧工程残留 edit 状态，这里也按文生图呈现 */
  const storedMode: 't2i' | 'edit' = tela.forkMode === 'edit' ? 'edit' : 't2i'
  const forkMode: 't2i' | 'edit' = family?.id === 'moss' ? 't2i' : storedMode

  /** 素材导入（照搬 H3 的 AssetPicker：本地文件 / 素材库两路；上游走连线，三路都进参考图列表） */
  const [pickerOpen, setPickerOpen] = useState(false)
  /** 提示词历史：与 H3 节点同一份数据（promptHistory kind='image'）、同一套弹层与交互（全选 / 删除选中 / 清空 / 填入）
   *  fork 生成时也会 add 一条，上限与去重规则由主进程统一管（9999 条） */
  const histKind = 'image' as const
  const [histOpen, setHistOpen] = useState(false)
  /** 保持历史弹层挂载到收缩动画结束（H3 同款 hook） */
  const histShown = useAnimatedPresence(histOpen, 200)
  const [hist, setHist] = useState<PromptHistoryEntry[]>([])
  const [histSel, setHistSel] = useState<Set<string>>(new Set())
  /** 画面辅助：默认收起，只留一行摘要（与 H3 节点一致，用同一批 PillSelect 与同一份预设表） */
  const [visionOpen, setVisionOpen] = useState(false)

  const setTela = (patch: Record<string, unknown>): void => onPatch({ tela: { ...tela, ...patch } as CanvasNodeData['tela'] })
  const setRp = (key: string, value: string): void =>
    onPatch({ tela: { ...tela, recipeParams: { ...rp, [key]: value } } as CanvasNodeData['tela'] })
  /** 画面辅助：与 H3 节点同一个 vision 字段、同一个写入方式 */
  const setVision = (key: string, v: string | undefined): void => onPatch({ vision: { ...(node.vision ?? {}), [key]: v } })
  const visionPicks = [
    node.vision?.style,
    node.vision?.color,
    node.vision?.composition,
    node.vision?.shotSize,
    node.vision?.cameraAngle,
    node.vision?.lighting,
    node.vision?.rhythm,
    node.vision?.camera,
    node.vision?.fx
  ].filter((x): x is string => !!x)

  // 历史提示词：与 H3 节点同一套读取 / 选择 / 删除 / 清空 / 填回逻辑
  useEffect(() => {
    if (!histOpen || !projectId) return
    let alive = true
    void window.api.promptHistory.list(projectId, histKind).then((list) => {
      if (alive) setHist(list)
    })
    return () => {
      alive = false
    }
  }, [histOpen, projectId])
  const histToggle = (id: string): void =>
    setHistSel((s) => {
      const next = new Set(s)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const histDelete = async (): Promise<void> => {
    if (!projectId || histSel.size === 0) return
    setHist(await window.api.promptHistory.remove(projectId, histKind, [...histSel]))
    setHistSel(new Set())
  }
  const histClear = async (): Promise<void> => {
    if (!projectId) return
    setHist(await window.api.promptHistory.clear(projectId, histKind))
    setHistSel(new Set())
    toast('图片历史提示词已清空', 'ok')
  }
  const applyHistory = (text: string): void => {
    onPatch({ image: { ...(node.image ?? { prompt: '' }), prompt: text } as CanvasNodeData['image'] })
    setHistOpen(false)
  }

  // 清单只读 scan.fork（主进程单独收的三族文件），不再从 H3 的 available_* 里捞：
  // 两边模型不混，H3 节点的下拉也不会出现 moss/krea 的东西
  const fk = scan?.fork
  const infoOf = (n: string): { format: string; ok: boolean; reason?: string } | undefined =>
    (fk?.checkpointInfo ?? []).find((i) => i.file === n)
  const ckptInfo = ckpt ? infoOf(ckpt) : undefined
  const ckpts = (fk?.checkpoints ?? []).filter((n) => FAMILIES.some((f) => f.test.test(n)))
  const loras = family ? (fk?.loras ?? []).filter((n) => family.loraTest.test(n)) : []
  const vaes = family ? (fk?.vaes ?? []).filter((n) => family.vaes.includes(n)) : []
  const encoders = family ? (fk?.textEncoders ?? []).filter((n) => family.teAccept.test(n)) : (fk?.textEncoders ?? [])
  // 多 LoRA：新字段 tela.loras（[{file,strength}]）；旧工程的单值 tela.lora 读成一行，不回写旧字段口径
  const loraRows: Array<{ file: string; strength: number }> = Array.isArray(tela.loras) && tela.loras.length
    ? tela.loras.map((r) => ({ file: String(r?.file ?? ''), strength: Number(r?.strength ?? 1) }))
    : String(tela.lora ?? '').trim()
      ? [{ file: String(tela.lora), strength: Number(tela.loraStrength ?? 1) }]
      : []
  /** 同时镜像 tela.lora = 第一个有文件的行：主进程的老路径（MOSS 忽略提示、配方快照）还在读单值字段。
   *  空行要保留（否则点「+ 添加 LoRA」加的是一行没选文件的行，会被立刻过滤掉，看起来像没反应）；
   *  主进程下发前自己会 .filter(r => r.file) 掉空行 */
  const writeLoras = (rows: Array<{ file: string; strength: number }>): void => {
    const held = rows.slice(0, 4)
    const first = held.find((r) => r.file)
    setTela({ loras: held, lora: first?.file ?? '', loraStrength: first?.strength ?? 1 })
  }
  const setRow = (i: number, patch: Partial<{ file: string; strength: number }>): void =>
    writeLoras(loraRows.map((r, idx) => (idx === i ? { ...r, ...patch } : r)))
  /** MOSS 分支引擎不实现社区 LoRA：UI 上不装作能挂，点「添加」直接说原因 */
  const loraBlocked = family?.id === 'moss'
  const addRow = (): void => {
    if (!family) {
      toast('先选底模，再挂 LoRA', 'warn')
      return
    }
    if (loraBlocked) {
      toast('MOSS 分支不实现社区 LoRA，挂了也会被引擎忽略', 'warn')
      return
    }
    const base = loraRows.length ? loraRows : [{ file: '', strength: 1 }]
    if (base.length >= 4) {
      toast('最多 4 个 LoRA', 'warn')
      return
    }
    // 没有行时面板上那一个选择框就是第 1 行，点「添加」应该真的多出一行
    writeLoras([...base, { file: '', strength: 1 }])
  }
  const delRow = (i: number): void => writeLoras(loraRows.filter((_, idx) => idx !== i))
  const vaeVal = String(rp['image_vae'] ?? '')
  const teVal = String(rp['text_encoder'] ?? '')

  // ── 画幅：档位 + 比例两级选择，不开放手填宽高 ──
  const storedW = Number(tela.sizeW ?? 1024)
  const storedH = Number(tela.sizeH ?? 1024)
  // aspect 存比例档 id；旧工程存旧预设宽高比（如 "896:1152"）→ 按宽高反推最近比例
  const storedAspect = (FORK_RATIOS as readonly string[]).includes(String(tela.aspect ?? ''))
    ? String(tela.aspect)
    : nearestRatio(storedW / storedH)
  /** 当前宽高是否正好等于某档位 × 当前比例的换算结果（不等就是旧尺寸） */
  const tierOf = (w: number, h: number): string | null => {
    for (const t of FORK_TIERS) {
      const [tw, th] = aspectToSize(storedAspect, (t.side * t.side) / 1_000_000)
      if (tw === Math.round(w) && th === Math.round(h)) return t.id
    }
    return null
  }
  const activeTier = tierOf(storedW, storedH) ?? '1M'
  const legacySize = tierOf(storedW, storedH) === null
  const mpCap = FAMILY_MP_CAP[family?.id ?? ''] ?? '2M'
  const capNote = FAMILY_CAP_NOTE[family?.id ?? ''] ?? ''
  /** 上限收档：超过 cap 的档位一律夹到 cap（面板上也会灰掉并写明原因） */
  const clampTier = (tierId: string): string => {
    const i = FORK_TIERS.findIndex((t) => t.id === tierId)
    const ci = FORK_TIERS.findIndex((t) => t.id === mpCap)
    if (i < 0) return '1M'
    return FORK_TIERS[ci < 0 ? i : Math.min(i, ci)].id
  }
  /** 该比例在当前档位下会不会把短边压到 512 以下（21:9 在 0.5M 及以下就是这种） */
  const ratioTooSmall = (ratioId: string): boolean => {
    const tier = FORK_TIERS.find((t) => t.id === activeTier) ?? FORK_TIERS[0]
    const [w, h] = aspectToSize(ratioId, (tier.side * tier.side) / 1_000_000)
    return Math.min(w, h) < MIN_SIDE
  }

  const applySize = (tierId: string, ratioId: string): void => {
    const tier = FORK_TIERS.find((t) => t.id === tierId) ?? FORK_TIERS[0]
    const [w, h] = aspectToSize(ratioId, (tier.side * tier.side) / 1_000_000)
    setTela({ sizeW: w, sizeH: h, aspect: ratioId })
  }

  const pickMp = (tierId: string): void => {
    const lv = clampTier(tierId)
    if (lv !== tierId) toast(`${family?.label ?? '当前家族'} 在本机上限定 ${mpCap}，已自动降到 ${lv}`, 'warn')
    applySize(lv, storedAspect)
  }

  const pickRatio = (ratioId: string): void => applySize(activeTier, ratioId)

  /** 换底模时把步数/cfg 带到该家族的推荐值：小白不用知道 MOSS 是 25 步、Krea 是 8 步；
   *  跨家族切换要顺手清掉上一族的 LoRA / VAE / 编码器，否则会带着别人的配置静默回落 */
  const pickCheckpoint = (name: string): void => {
    const fam = familyOf(name)
    const crossFamily = fam?.id !== family?.id
    const nextRp = crossFamily
      ? { checkpoint: name }
      : { ...rp, checkpoint: name }
    // 新家族上限更低时，当前档位自动降到上限档；MOSS 不支持改图，切过去退回文生图
    const nextTier = clampTier(activeTier)
    const [nextW, nextH] = aspectToSize(storedAspect, (Number(FORK_TIERS.find((t) => t.id === nextTier)?.side ?? 1024) ** 2) / 1_000_000)
    onPatch({
      tela: {
        ...tela,
        ...(fam ? { steps: fam.steps, cfg: fam.cfg } : {}),
        // 跨家族切换：上一族的 LoRA 文件对新城不通用，整组清掉（含镜像的单值字段）
        ...(crossFamily ? { lora: '', loraStrength: 1, loras: [] } : {}),
        ...(fam?.id === 'moss' ? { forkMode: 't2i' } : {}),
        sizeW: nextW,
        sizeH: nextH,
        aspect: storedAspect,
        recipeParams: nextRp
      } as CanvasNodeData['tela']
    })
  }

  // ── 参考图：直接用 H3 节点的 collectRefs（lib/ai.ts），不再自拼一套 ──
  // 顺序＝本节点内容 assetPath（素材导入进来的图 / 上一次生成写回的图）→ 上游连线 → node.refs → @引用，
  // 去重、只留图片、上限 8（引擎 --ref 上限）。这个顺序就是 <image1…N>，界面上的编号照它排。
  const upstreamList = upstreamNodes ?? []
  const refAll = collectRefs(node, upstreamList, 8)
  /** 面板上取消勾选的（node.refPick 里没有的不下发）；顺序永远是 collectRefs 顺序 */
  const refKept = (node.refPick ?? []).filter((p) => refAll.includes(p))
  const refList = refKept.length ? refAll.filter((p) => refKept.includes(p)) : refAll
  const ORIGIN_LABEL = { self: '本节点', up: '上游', ref: '参考' } as const
  const refOrigin = (p: string): keyof typeof ORIGIN_LABEL =>
    p === node.assetPath ? 'self' : upstreamList.some((u) => u.assetPath === p) ? 'up' : 'ref'
  const refName = (p: string): string =>
    upstreamList.find((u) => u.assetPath === p)?.assetName ??
    assets.find((a) => a.filePath === p)?.fileName ??
    p.split(/[\\/]/).pop() ??
    p
  const refOn = (p: string): boolean => forkMode === 'edit' && refList.includes(p)
  /** 勾 / 取消勾：只决定下发不下发；顺序不跟着勾选走动 */
  const toggleRef = (p: string): void => {
    if (forkMode !== 'edit') return
    onPatch({ refPick: (refOn(p) ? refList.filter((x) => x !== p) : [...refList, p]).slice(0, 8) })
  }
  /** 素材导入（素材库挑）：与 H3 的 AssetPicker 完全同一条语义 —— 变成节点内容，同时它就在项目素材库里 */
  const pickAsset = (a: { filePath: string; fileName: string; width?: number; height?: number }): void => {
    onPatch({ assetPath: a.filePath, assetName: a.fileName, assetWidth: a.width, assetHeight: a.height })
    setPickerOpen(false)
    toast('已设为节点内容（参考图第一张，也可给下游当输入）', 'ok')
  }

  // Qwen 细节强化档：9 步（另一套 knots，主进程下发）；关 = 家族默认 8 步
  const qwenBoost = Number(tela.steps ?? family?.steps ?? 8) === 9
  const toggleBoost = (on: boolean): void => setTela({ steps: on ? 9 : 8 })

  const needRefs = forkMode === 'edit'
  const runDisabled = !ckpt || (!!ckptInfo && !ckptInfo.ok) || (needRefs && refList.length === 0)

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <Icon name="sparkle" size={13} className="text-[#13d5ff]" />
        <div className="text-[12.5px] text-white/85">{family ? `${family.label} 图片` : 'MOSS / Qwen / Krea 图片'}</div>
        <span className="rounded bg-white/6 px-1.5 py-0.5 text-[9.5px] text-white/45" title="这三族由 fork 版 tela 引擎直连完成，不进 Tela 队列、不占 H3 的显存常驻">fork 引擎直连</span>
        <div className="ml-auto flex items-center gap-0.5">
          <button onClick={onClose} className="rounded-md px-1 py-0.5 text-white/35 hover:bg-white/6 hover:text-white/80" title="收起">
            <Icon name="x" size={13} />
          </button>
          <button onClick={onDelete} className="rounded-md px-1 py-0.5 text-white/35 hover:bg-rose-500/15 hover:text-rose-300" title="删除节点">
            <Icon name="trash" size={13} />
          </button>
        </div>
      </div>

      {/* 画面辅助：九组 PillSelect，组件与预设表全部复用 H3 节点那套（PanelControls + effects.ts）。
          文生图：生成时由 Workspace 用 buildVisionPrefix 拼到提示词前面；
          改图：默认不拼（风格句会污染「保持原图」的指令），要拼得自己勾上 */}
      <div className="space-y-1">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setVisionOpen((v) => !v)}
            title={visionOpen ? '收起画面辅助' : '展开画面辅助'}
            className="flex h-6 min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 text-[11px] text-white/40 transition-colors hover:bg-white/[0.05] hover:text-white/75"
          >
            <Icon name="wand" size={11} className="shrink-0 opacity-70" />
            <span className="shrink-0 text-white/55">画面辅助</span>
            {visionOpen ? (
              <span className="truncate text-white/25">风格 · 配色 · 构图 · 光影 · 特效</span>
            ) : visionPicks.length > 0 ? (
              <span className="truncate text-white/35">
                {visionPicks.slice(0, 3).join(' · ')}
                {visionPicks.length > 3 ? ` +${visionPicks.length - 3}` : ''}
              </span>
            ) : (
              <span className="truncate text-white/20">未选</span>
            )}
            <Icon name="chevron" size={10} className={`ml-auto shrink-0 text-white/25 transition-transform duration-300 ${visionOpen ? '-rotate-90' : 'rotate-90'}`} />
          </button>
        </div>
        <div
          className="ui-fold-grid transition-[grid-template-rows,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
          style={{ gridTemplateRows: visionOpen ? '1fr' : '0fr', opacity: visionOpen ? 1 : 0, pointerEvents: visionOpen ? 'auto' : 'none' }}
          aria-hidden={!visionOpen}
        >
          <div className="min-h-0 overflow-hidden">
            <div className="grid grid-cols-3 gap-1 pb-0.5 pt-0.5">
              <PillSelect icon="image" label="风格" options={GROUP_STYLE} value={node.vision?.style} onPick={(v) => setVision('style', v)} />
              <PillSelect icon="sparkle" label="配色" options={GROUP_COLOR} value={node.vision?.color} onPick={(v) => setVision('color', v)} />
              <PillSelect icon="grid" label="构图" options={GROUP_COMP} value={node.vision?.composition} onPick={(v) => setVision('composition', v)} />
              <PillSelect icon="maximize" label="景别" options={SHOT_SIZE_ITEMS} value={node.vision?.shotSize} onPick={(v) => setVision('shotSize', v)} />
              <PillSelect icon="eye" label="机位" options={CAMERA_ANGLE_ITEMS} value={node.vision?.cameraAngle} onPick={(v) => setVision('cameraAngle', v)} />
              <PillSelect icon="sparkle" label="光影" options={LIGHTING_ITEMS} value={node.vision?.lighting} onPick={(v) => setVision('lighting', v)} />
              <PillSelect icon="film" label="节奏" options={GROUP_RHYTHM} value={node.vision?.rhythm} onPick={(v) => setVision('rhythm', v)} />
              <PillSelect icon="eye" label="相机" options={CAMERA_ITEMS} value={node.vision?.camera} onPick={(v) => setVision('camera', v)} />
              <PillSelect icon="wand" label="特效" options={GROUP_FX} value={node.vision?.fx} onPick={(v) => setVision('fx', v)} />
            </div>
            {forkMode === 'edit' ? (
              <label
                className="flex cursor-pointer items-center gap-1.5 px-1 pb-0.5 text-[10px] text-white/45"
                title="改图默认不拼这些风格句（会盖掉「保持原图」）；勾上才拼"
              >
                <input
                  type="checkbox"
                  checked={tela.visionInEdit === true}
                  onChange={(e) => setTela({ visionInEdit: e.target.checked })}
                  className="h-3 w-3 accent-[#13d5ff]"
                />
                改图时也拼风格句（默认关）
              </label>
            ) : null}
          </div>
        </div>
      </div>

      {/* 01 底模（标签内联，不单独占一行） */}
      <div className="space-y-1">
        <label className="flex items-center gap-1.5">
          <span className={LABEL + ' shrink-0'}>01 · 底模</span>
          <select className={SEL} value={ckpt} onChange={(e) => pickCheckpoint(e.target.value)}>
            <option value="">选择底模（MOSS-Image / Qwen-Image 2.1 / Krea 2）</option>
            {ckpts.map((n) => {
              const info = infoOf(n)
              return (
                <option key={n} value={n} disabled={!!info && !info.ok}>
                  {n}
                  {info ? (info.ok ? ` · ${info.format}` : ' · 不可用') : ''}
                </option>
              )
            })}
            {ckpt && !ckpts.includes(ckpt) ? <option value={ckpt}>{ckpt}</option> : null}
          </select>
        </label>
        {ckptInfo && !ckptInfo.ok ? (
          <div className="text-[10px] leading-relaxed text-rose-300/85">跑不了：{ckptInfo.reason}</div>
        ) : null}
        {!ckpts.length ? (
          <div className="text-[10px] leading-relaxed text-amber-300/80">
            没找到 MOSS/Qwen/Krea 底模：确认模型目录里有 moss_image_* / qwen_image_2.1_* / krea2_*，再点设置里「刷新清单」
          </div>
        ) : null}
      </div>

      {/* 02 生成模式 */}
      <div className="space-y-1">
        <div className="flex items-center gap-1.5">
          <span className={LABEL + ' shrink-0'}>02 · 生成模式</span>
          <button
            type="button"
            onClick={() => setTela({ forkMode: 't2i' })}
            title="只按提示词出图"
            className={`rounded-md border px-2 py-0.5 text-[11px] ${
              forkMode === 't2i'
                ? 'border-[#13d5ff]/60 bg-[#13d5ff]/10 text-[#8ee9ff]'
                : 'border-white/10 bg-white/[0.03] text-white/60 hover:bg-white/[0.07]'
            }`}
          >
            文生图
          </button>
          <button
            type="button"
            disabled={!ckpt || family?.id === 'moss'}
            title={family?.id === 'moss' ? 'MOSS 缺 Edit LoRA，暂不支持改图' : '用参考图改图（上游图片可直接当参考图）'}
            onClick={() => setTela({ forkMode: 'edit' })}
            className={`rounded-md border px-2 py-0.5 text-[11px] disabled:cursor-not-allowed disabled:opacity-40 ${
              forkMode === 'edit'
                ? 'border-[#13d5ff]/60 bg-[#13d5ff]/10 text-[#8ee9ff]'
                : 'border-white/10 bg-white/[0.03] text-white/60 hover:bg-white/[0.07]'
            }`}
          >
            改图
          </button>
        </div>
        {/* 素材 / 参考图：文生图、改图、MOSS 都常显（导入不是改图专属）；
            列表就是 H3 的 collectRefs 结果，编号即 <image1…N> */}
        <div className="space-y-1 rounded-md bg-white/[0.03] px-1.5 py-1">
          <div className="flex items-center gap-1.5">
            <span
              className="text-[10px] text-white/35"
              title="与 H3 节点同一份 collectRefs：本节点内容（导入的素材 / 上一次出的图）→ 上游连线 → 参考图 → @引用；去重、只留图片、最多 8 张，顺序即 <image1…N>"
            >
              {forkMode === 'edit' ? (
                <>
                  参考图 {refList.length}/{refAll.length} · 编号即 <code className="text-white/45">&lt;image1…N&gt;</code>
                </>
              ) : (
                <>已挂素材 {refAll.length}/8 · 文生图不下发 --ref</>
              )}
            </span>
            <div className="ml-auto flex items-center gap-1">
              <ToolButton icon="upload" label="素材导入" onClick={() => setPickerOpen(true)} />
            </div>
          </div>
          {refAll.length === 0 ? (
            <div className={forkMode === 'edit' ? 'text-[10px] text-amber-300/80' : 'text-[10px] text-white/30'}>
              {forkMode === 'edit'
                ? '改图至少 1 张参考图：点「素材导入」选本地文件/素材库，从上游连一张图，或先在本节点文生图出一张再回来'
                : '还没有素材：点「素材导入」挑本地文件或素材库，导入后进项目素材库并挂在本节点'}
            </div>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {refAll.map((p) => {
                const src = refOrigin(p)
                const on = refOn(p)
                const ord = refList.indexOf(p) + 1
                return (
                  <div
                    key={p}
                    data-ref={p}
                    data-ref-src={src}
                    data-ref-on={on ? '1' : '0'}
                    data-ref-ord={on ? String(ord) : ''}
                    className={`group/ref relative h-12 w-12 overflow-hidden rounded-md border bg-black/25 ${
                      on ? 'border-[#13d5ff]/60' : 'border-white/10'
                    }`}
                    title={`${on ? `第 ${ord} 张 · ` : ''}${ORIGIN_LABEL[src]} · ${refName(p)}`}
                  >
                    <button
                      type="button"
                      onClick={() => toggleRef(p)}
                      disabled={forkMode !== 'edit'}
                      title={forkMode === 'edit' ? (on ? '取消勾选（这张不下发 --ref）' : '勾选当参考图') : '切到改图后才能当 --ref'}
                      className="block h-full w-full disabled:cursor-default"
                    >
                      <Thumb path={p} size={160} className={`h-full w-full object-cover ${forkMode === 'edit' && !on ? 'opacity-40' : ''}`} />
                    </button>
                    {/* 编号：H3 的 refs 行同款紧贴左上角；文生图不参与 --ref，显示破折号 */}
                    <span className="absolute left-0 top-0 rounded-br bg-black/75 px-1 text-[9px] tabular-nums text-white/85">
                      {on ? ord : '—'}
                    </span>
                    <span
                      className={`absolute bottom-0 left-0 right-0 truncate bg-black/60 px-1 text-[8.5px] ${
                        src === 'up' ? 'text-white/50' : src === 'self' ? 'text-[#8ee9ff]/85' : 'text-amber-300/75'
                      }`}
                    >
                      {ORIGIN_LABEL[src]}
                    </span>
                    {/* node.refs 里的参考图照 H3 的 × 删掉；assetPath（节点内容）与上游不在这行删 */}
                    {src === 'ref' ? (
                      <button
                        className="absolute right-0 top-0 hidden rounded bg-black/80 p-0.5 text-white/70 group-hover/ref:block"
                        title="从参考图里删掉这张"
                        onClick={() => onPatch({ refs: (node.refs ?? []).filter((x) => x !== p) })}
                      >
                        <Icon name="x" size={8} />
                      </button>
                    ) : null}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>

      {/* 03 提示词（含负向 / 历史） */}
      <div className="space-y-1">
        <div className="flex items-center gap-1">
          <div className={LABEL + ' flex-1'}>03 · 提示词</div>
          {/* 历史入口与 H3 节点同一个位置、同一个图标按钮 */}
          <button
            className="flex h-6 w-6 items-center justify-center rounded-md text-white/40 hover:bg-white/8 hover:text-white"
            onClick={() => setHistOpen(true)}
            title="历史提示词"
          >
            <Icon name="clock" size={12} />
          </button>
        </div>
        <textarea
          value={node.image?.prompt ?? ''}
          onChange={(e) => onPatch({ image: { ...(node.image ?? { prompt: '' }), prompt: e.target.value } as CanvasNodeData['image'] })}
          rows={4}
          placeholder="描述画面：主体、镜头、光线、质感…"
          className="scroll-area w-full resize-y rounded-md border border-white/8 bg-white/[0.04] px-1.5 py-1 text-[11.5px] leading-snug text-white/85 outline-none placeholder:text-white/25 focus:border-white/25"
        />
        {/* MOSS 默认 CFG 2.5，引擎对 CFG>1 强制要负向提示词；留空会自动补一条兜底，不会一生成就报错 */}
        <div className="flex items-center gap-1.5">
          <span className="shrink-0 text-[10px] text-white/30">负向</span>
          <input
            value={String(tela.negative ?? '')}
            onChange={(e) => setTela({ negative: e.target.value })}
            placeholder={Number(tela.cfg ?? family?.cfg ?? 0) > 1 ? '留空自动用「低质量, 模糊, 畸形」' : '不用填'}
            title="MOSS 的 CFG>1 必须有负向提示词，留空会自动补一条兜底"
            className="h-6 w-full rounded-md border border-white/8 bg-white/[0.04] px-1.5 text-[11px] text-white/80 outline-none placeholder:text-white/25 focus:border-white/25"
          />
        </div>
      </div>

      {/* 04 · 画幅 + 05 · 采样：同一行。档位 / 比例用 H3 选项卡同款下拉（原生 select + SEL 样式），
          三族统一，不再有按钮组；尺寸只读回显跟在右侧 */}
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={LABEL + ' shrink-0'}>04 · 画幅</span>
          <select
            className={SEL_ROW + ' w-[104px] shrink-0'}
            value={activeTier}
            onChange={(e) => pickMp(e.target.value)}
            title={`档位：${family?.label ?? '本家族'} 本机上限 ${mpCap}${capNote ? `（${capNote}）` : ''}，宽高按 32 对齐`}
          >
            {FORK_TIERS.map((lv) => {
              const capped = clampTier(lv.id) !== lv.id
              return (
                <option key={lv.id} value={lv.id}>
                  {capped ? `${lv.id}（上限 ${mpCap}）` : `${lv.id} · ${lv.side}²`}
                </option>
              )
            })}
          </select>
          <select
            className={SEL_ROW + ' w-[104px] shrink-0'}
            value={storedAspect}
            onChange={(e) => pickRatio(e.target.value)}
            title={`画幅比例（当前 ${storedW} × ${storedH}，${megapixelsOf(storedW, storedH).toFixed(2)} MP）`}
          >
            {FORK_RATIOS.map((id) => {
              const tooSmall = ratioTooSmall(id)
              return (
                <option key={id} value={id} disabled={tooSmall}>
                  {tooSmall ? `${id}（短边<${MIN_SIDE}）` : id}
                </option>
              )
            })}
          </select>
          <span className={LABEL + ' shrink-0'}>05 · 采样</span>
          {family?.id === 'qwen' ? (
            // Qwen 只有两套固定 knots：8 步（工作流 sigma 曲线）/ 9 步（细节强化），不给自由填
            <select
              className={SEL_ROW + ' w-[116px] shrink-0'}
              value={qwenBoost ? '9' : '8'}
              onChange={(e) => toggleBoost(e.target.value === '9')}
              title="Qwen 走工作流固定 knots：8 步是标准 sigma 曲线，9 步是另一套细节强化曲线"
            >
              <option value="8">8 步 · 标准</option>
              <option value="9">9 步 · 细节强化</option>
            </select>
          ) : (
            <label className="flex items-center gap-1">
              <span className="shrink-0 text-[10px] text-white/30">步数</span>
              <input
                type="number"
                className={NUM_ROW + ' w-[52px] shrink-0'}
                value={Number(tela.steps ?? family?.steps ?? 25)}
                min={1}
                max={80}
                onChange={(e) => setTela({ steps: Math.max(1, Math.min(80, Number(e.target.value) || 1)) })}
              />
            </label>
          )}
          <label className="flex items-center gap-1">
            <span className="shrink-0 text-[10px] text-white/30">CFG</span>
            <input
              type="number"
              className={NUM_ROW + ' w-[50px] shrink-0'}
              value={Number(tela.cfg ?? family?.cfg ?? 2.5)}
              min={0}
              max={20}
              step={0.1}
              onChange={(e) => setTela({ cfg: Number(e.target.value) || 0 })}
            />
          </label>
          <span
            className="ml-auto shrink-0 text-[9.5px] tabular-nums text-white/35"
            title={legacySize ? '这张卡存的是旧尺寸，会按当前档位换算' : `${family?.label ?? '本家族'} 本机上限 ${mpCap}${capNote ? `：${capNote}` : ''}（宽高按 32 对齐）`}
          >
            {storedW}×{storedH} · {megapixelsOf(storedW, storedH).toFixed(2)}MP
            {legacySize ? <span className="ml-1 text-amber-300/60">旧尺寸</span> : null}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-1" title="种子里填 -1 = 每次随机，填固定值可复现">
            <span className="shrink-0 text-[10px] text-white/30">种子</span>
            <input
              type="number"
              className={NUM_ROW + ' w-[96px] shrink-0'}
              value={Number(tela.seed ?? -1)}
              onChange={(e) => setTela({ seed: Number(e.target.value) })}
            />
            <button
              type="button"
              onClick={() => setTela({ seed: Math.floor(Math.random() * 2 ** 31) })}
              title="掷一个新种子（之后固定用它复现）"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-white/35 hover:bg-white/8 hover:text-white"
            >
              <Icon name="refresh" size={11} />
            </button>
            <button
              type="button"
              onClick={() => setTela({ seed: -1 })}
              title="每次生成都换种子"
              className={`flex h-6 shrink-0 items-center rounded-md px-1 text-[10px] ${
                Number(tela.seed ?? -1) === -1 ? 'bg-white/10 text-white/80' : 'text-white/35 hover:bg-white/8 hover:text-white'
              }`}
            >
              随机
            </button>
          </label>
          {family?.accel ? (
            <label
              className="flex items-center gap-1.5 text-[10px] text-white/40"
              title="作者 preset 口径：25 步压到 13 步，约 1.9 倍；关掉更接近原图细节"
            >
              <input
                type="checkbox"
                checked={tela.accelerate !== false}
                onChange={(e) => setTela({ accelerate: e.target.checked })}
                className="h-3 w-3 accent-[#7c5cff]"
              />
              Spectrum 加速
            </label>
          ) : null}
        </div>
      </div>

      {/* 06 可选：LoRA 常显不折叠（用户要一眼看到），VAE / 编码器收进可折叠的一行 */}
      <div className="space-y-1">
        <div className="flex items-center gap-1.5">
          <span className={LABEL + ' shrink-0'}>06 · 可选</span>
          <span className="text-[10px] text-white/25">
            {loraBlocked ? 'MOSS 不支持社区 LoRA' : `LoRA 最多 4 个`}
          </span>
          <button
            type="button"
            onClick={addRow}
            className="ml-auto rounded-md border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-[10px] text-white/60 hover:bg-white/[0.08] hover:text-white"
            title={loraBlocked ? 'MOSS 分支不实现社区 LoRA' : '追加一个 LoRA（同一文件不会重复下发，--lora 按顺序叠加）'}
          >
            + 添加 LoRA
          </button>
        </div>
        <div className="space-y-1">
          {family && !loras.length ? (
            <div className="text-[10px] text-white/25">{family.label} 没有已安装的 LoRA，留空即可</div>
          ) : null}
          {/* 没有行时也留一个选择框：LoRA 选项栏常显，不再需要先点「添加」才出现 */}
          {(loraRows.length ? loraRows : [{ file: '', strength: 1 }]).map((row, i) => (
            <div key={`${row.file}-${i}`} className="grid grid-cols-[1fr_72px_22px] items-center gap-1">
              <LoraPicker
                value={row.file}
                loras={loras}
                details={scan?.available_loras_detail}
                disabled={loraBlocked}
                noneLabel={loraRows.length > 1 ? `LoRA ${i + 1}：未选` : '不使用 LoRA'}
                onChange={(v) => {
                  if (!v) {
                    if (loraRows.length) delRow(i)
                    return
                  }
                  if (loraRows.some((r, idx) => idx !== i && r.file === v)) {
                    toast('同一个 LoRA 只能挂一次', 'warn')
                    return
                  }
                  if (loraRows.length) setRow(i, { file: v })
                  else writeLoras([{ file: v, strength: 1 }])
                }}
              />
              <input
                type="number"
                min={0}
                max={2}
                step={0.05}
                value={row.strength}
                disabled={!row.file}
                title="LoRA 强度（0–2，默认 1）"
                onChange={(e) => {
                  const n = Number(e.target.value)
                  setRow(i, { strength: Number.isFinite(n) ? Math.max(0, Math.min(2, n)) : 1 })
                }}
                className={NUM + ' text-center disabled:opacity-35'}
              />
              <button
                type="button"
                onClick={() => delRow(i)}
                disabled={!loraRows.length}
                className="rounded-md py-0.5 text-white/30 hover:bg-rose-500/15 hover:text-rose-300 disabled:opacity-25 disabled:hover:bg-transparent"
                title="移除这个 LoRA"
              >
                <Icon name="x" size={12} />
              </button>
            </div>
          ))}
          {loraBlocked ? (
            <span className="text-[10px] text-amber-300/60">MOSS 分支不实现社区 LoRA，这里挂了引擎也会忽略</span>
          ) : null}
          {!fk?.loras?.length ? (
            <span className="text-[10px] text-white/25">清单里没有 LoRA 文件，点设置里「刷新清单」重扫</span>
          ) : null}
        </div>
        <details className="rounded-md border border-white/8 bg-white/[0.02] px-1.5 py-1">
          <summary className="cursor-pointer text-[10.5px] text-white/40" title="只列本家族配套的：MOSS→qwen3.5-9B，Qwen 2.1→qwen3vl-8B，Krea 2→qwen3vl-4B">
            VAE / 文本编码器
          </summary>
          <div className="mt-1 grid grid-cols-2 gap-1.5">
            <select className={SEL} value={vaeVal} onChange={(e) => setRp('image_vae', e.target.value)} title="VAE">
              <option value="">VAE · 家族默认</option>
              {vaes.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
              {vaeVal && !vaes.includes(vaeVal) ? <option value={vaeVal}>{vaeVal}</option> : null}
            </select>
            <select className={SEL} value={teVal} onChange={(e) => setRp('text_encoder', e.target.value)} title="文本编码器">
              <option value="">编码器 · 家族默认</option>
              {encoders.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
              {teVal && !encoders.includes(teVal) ? <option value={teVal}>{teVal}</option> : null}
            </select>
          </div>
        </details>
      </div>

      {/* 素材导入：H3 同一个 AssetPicker（素材库挑 / 选本地文件两路），两条路都写回节点内容 */}
      <AssetPicker
        open={pickerOpen}
        kind="image"
        assets={assets}
        onPick={pickAsset}
        onLocalFile={() => {
          setPickerOpen(false)
          onImportLocal?.()
        }}
        onClose={() => setPickerOpen(false)}
      />

      {node.error ? (
        <div className="scroll-area max-h-32 overflow-y-auto rounded-lg border border-rose-500/25 bg-rose-500/8 p-2 text-[11px] leading-relaxed text-rose-200/90">
          {node.error}
        </div>
      ) : null}

      <div className="flex items-center gap-2">
        {running ? (
          <button
            onClick={onCancel}
            className="flex h-7 flex-1 items-center justify-center gap-1.5 rounded-lg border border-rose-400/30 bg-rose-500/10 text-[12px] text-rose-200 hover:bg-rose-500/20"
          >
            <Icon name="stop" size={12} /> 停止生成
          </button>
        ) : (
          <button
            onClick={onRun}
            disabled={runDisabled}
            title={needRefs && refList.length === 0 ? '改图需要参考图：点「素材导入」选本地图或素材库图，或从上游连一张图片进来' : undefined}
            className="flex h-7 flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#7c5cff] text-[12px] font-medium text-white hover:bg-[#8b6dff] disabled:cursor-not-allowed disabled:bg-white/8 disabled:text-white/35"
          >
            <Icon name="play" size={12} /> 开始生成
          </button>
        )}
      </div>

      {/* 历史提示词弹层：结构与交互照搬 H3 节点（同项目、同 kind='image'、同 9999 上限与去重） */}
      {histShown &&
        createPortal(
          <div
            className={`ui-dialog-root fixed inset-0 z-[95] flex items-center justify-center bg-black/65 p-8 ${histOpen ? 'ui-dialog-in' : 'ui-dialog-out'}`}
            onClick={() => setHistOpen(false)}
          >
            <div
              className="ui-dialog-card flex h-[68vh] w-[620px] flex-col rounded-2xl border border-white/10 bg-[#11131c] p-3 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
              onWheel={(e) => e.stopPropagation()}
            >
              <div className="mb-2 flex items-center gap-2">
                <Icon name="clock" size={13} className="shrink-0 text-[#13d5ff]" />
                <span className="text-[12.5px] text-white/80">历史提示词 · 图片</span>
                <span className="text-[10.5px] text-white/30">{hist.length} / 9999</span>
                <div className="ml-auto flex items-center gap-1">
                  <button
                    className="rounded-md px-1.5 py-0.5 text-[10.5px] text-white/45 hover:bg-white/8 hover:text-white"
                    onClick={() => setHistSel(new Set(hist.map((h) => h.id)))}
                  >
                    全选
                  </button>
                  <button
                    className="rounded-md px-1.5 py-0.5 text-[10.5px] text-white/45 hover:bg-white/8 hover:text-white disabled:opacity-35"
                    disabled={histSel.size === 0}
                    onClick={() => setHistSel(new Set())}
                  >
                    取消
                  </button>
                  <button
                    className="rounded-md px-1.5 py-0.5 text-[10.5px] text-[#ff8a8a] hover:bg-[#ff8a8a]/12 disabled:opacity-35"
                    disabled={histSel.size === 0}
                    onClick={() => void histDelete()}
                  >
                    删除选中{histSel.size > 0 ? ` ${histSel.size}` : ''}
                  </button>
                  <button
                    className="rounded-md px-1.5 py-0.5 text-[10.5px] text-white/35 hover:bg-white/8 hover:text-[#ff8a8a]"
                    onClick={() => void histClear()}
                  >
                    清空
                  </button>
                  <button className="ml-1 flex h-7 w-7 items-center justify-center rounded-md text-white/45 hover:bg-white/10 hover:text-white" onClick={() => setHistOpen(false)} title="关闭">
                    <Icon name="x" size={13} />
                  </button>
                </div>
              </div>
              <div className="min-h-0 flex-1 space-y-1 overflow-auto pr-0.5">
                {hist.map((h) => (
                  <div key={h.id} className="flex items-start gap-2 rounded-lg bg-white/[0.035] px-2 py-1.5 hover:bg-white/[0.07]">
                    <input
                      type="checkbox"
                      className="mt-1 shrink-0 accent-[#13d5ff]"
                      checked={histSel.has(h.id)}
                      onChange={() => histToggle(h.id)}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="line-clamp-3 whitespace-pre-wrap text-[11.5px] leading-[1.6] text-white/75">{h.text}</div>
                      <div className="mt-0.5 text-[10px] text-white/28">{new Date(h.at).toLocaleString()}</div>
                    </div>
                    <button
                      className="shrink-0 rounded-md bg-white/8 px-1.5 py-0.5 text-[10.5px] text-white/70 hover:bg-[#13d5ff]/20 hover:text-white"
                      onClick={() => applyHistory(h.text)}
                      title="填回这个节点的提示词"
                    >
                      填入
                    </button>
                  </div>
                ))}
                {hist.length === 0 && (
                  <div className="py-12 text-center text-[12px] text-white/30">还没有图片历史提示词：点一次生成就会自动记一条</div>
                )}
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  )
}


