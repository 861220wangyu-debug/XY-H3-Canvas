import React, { useEffect, useMemo, useRef, useState } from 'react'
import type { AppConfig } from '@shared/types'
import { callLlm, extractJson, llmMissingHint, llmReady } from '../../lib/ai'
import type { AgentOp } from '../../lib/agent-ops'
import {
  buildDramaGraphOp,
  characterPromptProblems,
  checkGraphSize,
  dramaDurationPlan,
  dramaShotsPlanProblems,
  DRAMA_TIER_RANGES,
  AESTHETIC_DIM_FLOOR,
  AESTHETIC_PASS_SCORE,
  parseAestheticReport,
  errorText,
  parseAssets,
  parseCinema,
  parseOutline,
  parseScript,
  parseShots,
  shotPromptProblems,
  shotBlockingProblems,
  extractShotSection,
  withNoDiegeticMusic,
  scenePromptProblems,
  type DramaAsset,
  type CinemaShot,
  type DramaBrief,
  type DramaCinema,
  type DramaOutline,
  type DramaScript,
  type DramaShots,
  type DramaAestheticReport,
  type AestheticShotScore
} from '../../lib/drama-graph'
import { useApp } from '../../lib/store'
import type { ScriptParse } from '../../lib/script-parse'

/**
 * 短剧工厂 0→1 流水线（画布 Agent 内的一个工作台）。
 * 阶段：简报 → 大纲 → 剧本 → 镜头语言 → 资产提示词 → 分镜提示词 → 校验 → 铺到画布。
 * 每阶段产物都是可编辑的 JSON 文本；确认后保存到项目级 localStorage（h3:drama:<projectId>），
 * 再进入下一阶段。最后一步只铺「资产图节点 + 分镜视频节点 + 引用连线 + 编组」，不自动触发生成。
 */

type Stage = 'brief' | 'outline' | 'script' | 'cinema' | 'assets' | 'shots' | 'verify' | 'done'

interface DramaStore {
  brief: DramaBrief
  stage: Stage
  outlineJson: string
  scriptJson: string
  cinemaJson: string
  assetsJson: string
  shotsJson: string
  aestheticJson: string
  reviewHash: string
  report: string
  /** 是否把 Agent 已上传的剧本附件作为本次简报的故事素材（默认 true） */
  useAttachment?: boolean
}

const DEFAULT_BRIEF: DramaBrief = {
  idea: '',
  genre: '',
  episodes: 1,
  durationMode: 'standard',
  aspect: '9:16',
  shotsPerEpisode: 8,
  style: '',
  targetSeconds: 0
}

function clampBriefInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = Math.round(Number(value))
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, n))
}

function normalizeBrief(b?: Partial<DramaBrief>): DramaBrief {
  return {
    ...DEFAULT_BRIEF,
    ...b,
    episodes: clampBriefInt(b?.episodes, 1, 20, DEFAULT_BRIEF.episodes),
    shotsPerEpisode: clampBriefInt(b?.shotsPerEpisode, 3, 24, DEFAULT_BRIEF.shotsPerEpisode),
    targetSeconds: Math.max(0, Math.round(Number(b?.targetSeconds) || 0))
  }
}

/**
 * 数字输入框：允许用户自由清空、逐位输入，不会在每次按键时被 min/max 强拉回默认值。
 * 输入落在合法区间内即时提交；失焦/回车时对越界值做钳制并回显；Esc 还原。
 */
function BriefNumberInput({
  value,
  min,
  max,
  placeholder,
  allowZero,
  onCommit
}: {
  value: number
  min: number
  max: number
  placeholder?: string
  allowZero?: boolean
  onCommit: (n: number) => void
}): JSX.Element {
  const shown = value === 0 && allowZero ? '' : String(value ?? '')
  const [draft, setDraft] = useState(shown)
  useEffect(() => {
    setDraft(shown)
  }, [shown])
  const draftNum = Number(draft)
  const draftOk =
    !!draft.trim() &&
    Number.isFinite(draftNum) &&
    Number.isInteger(draftNum) &&
    draftNum >= (allowZero ? 0 : min) &&
    draftNum <= max
  const commit = (): void => {
    if (!draft.trim()) {
      if (allowZero) {
        setDraft('')
        onCommit(0)
      } else {
        setDraft(shown)
      }
      return
    }
    const n = Number(draft)
    if (!Number.isFinite(n)) {
      setDraft(shown)
      return
    }
    const v = Math.max(allowZero ? 0 : min, Math.min(max, Math.round(n)))
    setDraft(v === 0 && allowZero ? '' : String(v))
    onCommit(v)
  }
  return (
    <input
      type="number"
      inputMode="numeric"
      step={1}
      min={allowZero ? 0 : min}
      max={max}
      placeholder={placeholder}
      value={draft}
      aria-invalid={!!draft.trim() && !draftOk}
      className={`${FIELD} mt-1 ${draft.trim() && !draftOk ? '!border-rose-400/60' : ''}`}
      onFocus={(e) => {
        setDraft(e.currentTarget.value)
        requestAnimationFrame(() => e.currentTarget.select())
      }}
      onChange={(e) => {
        const raw = e.target.value
        setDraft(raw)
        if (!raw.trim()) return
        const n = Number(raw)
        if (Number.isFinite(n) && Number.isInteger(n) && n >= (allowZero ? 0 : min) && n <= max) onCommit(n)
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          commit()
          e.currentTarget.blur()
        } else if (e.key === 'Escape') {
          setDraft(shown)
          e.currentTarget.blur()
        }
      }}
    />
  )
}

function fmtSec(sec: number): string {
  const total = Math.max(0, Math.round(sec))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

function hashText(text: string): string {
  let h = 5381
  for (let i = 0; i < text.length; i += 1) h = ((h << 5) + h + text.charCodeAt(i)) | 0
  return `h${(h >>> 0).toString(36)}:${text.length}`
}

const EMPTY_STORE: DramaStore = { brief: DEFAULT_BRIEF, stage: 'brief', outlineJson: '', scriptJson: '', cinemaJson: '', assetsJson: '', shotsJson: '', aestheticJson: '', reviewHash: '', report: '' }

const STEPS: Array<[Stage, string]> = [
  ['brief', '简报'],
  ['outline', '大纲'],
  ['script', '剧本'],
  ['cinema', '镜头语言'],
  ['assets', '资产'],
  ['shots', '分镜提示词'],
  ['verify', '校验'],
  ['done', '铺到画布']
]

const AESTHETIC_DIM_LABELS = [
  ['visualSpecificity', '具体度'],
  ['compositionLight', '构图光影'],
  ['cameraMotivation', '镜头动机'],
  ['focusBlocking', '焦点调度'],
  ['actionFeasibility', '时长可行'],
  ['continuity', '连续性'],
  ['renderability', '可渲染性']
] as const

const DURATION_LABEL: Record<string, string> = {
  standard: '标准 90–120 秒 / 集',
  long: '长档 150–195 秒 / 集',
  manju: '漫剧 60–90 秒 / 集'
}

const SK = {
  factory: 'library/short-drama-factory',
  chars: 'library/novel-characters',
  art: 'library/novel-art',
  script: 'library/novel-script',
  board: 'library/novel-storyboard',
  staging: 'library/novel-staging',
  h3: 'library/h3-prompt-writing',
  pipeline: 'h3-canvas-pipeline',
  cinema: 'library/storyboard-cinema',
  lira: 'library/lira-image-prompt-optimizer',
  filmAssets: 'library/film-lira-assets'
}

const skillCache = new Map<string, string>()
async function readSkill(id: string, file: string, maxChars: number): Promise<string> {
  const key = `${id}::${file}::${maxChars}`
  const hit = skillCache.get(key)
  if (hit != null) return hit
  try {
    const r = await window.api.agent.skill({ id, file, maxChars })
    const text = r.ok && r.text ? r.text : ''
    skillCache.set(key, text)
    return text
  } catch {
    return ''
  }
}

async function readPack(items: Array<[string, string, number]>): Promise<string> {
  const parts = await Promise.all(
    items.map(async ([id, file, cap]) => {
      const t = await readSkill(id, file, cap)
      return t ? `### ${id} / ${file}\n${t}` : ''
    })
  )
  return parts.filter(Boolean).join('\n\n')
}

const JSON_ONLY = '只输出一个合法 JSON 对象，不要 markdown 代码围栏，不要任何解释文字。字符串里的换行一律写成 \\n。'
/** 全流程语言规则：面向人的文字、所有提示词正文一律中文；只有脚本/模型接口必需的技术标记保留英文 */
const LANG_RULE = '【语言规则（最高优先级，覆盖技能文件里的语言写法）】面向用户的所有文字（剧名、本集名、镜头标题、大纲字段值、资产 name、描述、prompt 正文）一律用【中文】书写，不要用英文整段描述；仅以下技术部分保留英文：JSON 键名与枚举值（如 character / scene / prop / id 字段）、H3 提示词段首结构键（subject_definitions: / summary: / retention_analysis: / detailed_description: / overall_soundscape: / non_diegetic_music: / integrated_multimodal_description:）、<Subject N> / <Picture N>、(S1) says: <d>[Chinese] …</d>、[Shot k] / At MM:SS.mmm 时间码。H3 提示词除这些结构键之外，全部用中文写。'

const BTN = 'rounded-md px-3 py-1.5 text-[12px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40'
const BTN_PRIMARY = `${BTN} bg-[#4df2c8] text-black hover:bg-[#7df7db]`
const BTN_GHOST = `${BTN} bg-white/8 text-white/75 hover:bg-white/14`
const TA = 'w-full select-text resize-y rounded-lg border border-white/10 bg-black/30 p-2 font-mono text-[11px] leading-[1.55] text-white/80 outline-none focus:border-[#4df2c8]/40'
/** 附件原文不超过这个字数就直接进大纲提示词；超过就分段提炼成保真摘要 */
const ATTACH_FULL_LIMIT = 20000
const ATTACH_CHUNK = 12000
const ATTACH_MAX_CHUNKS = 12

/** 长剧本附件：按段落切成约 12,000 字一节，逐节让模型压成保真素材摘要（人物/关系/冲突/转折/钩子，不编造） */
async function condenseScript(raw: string, onProgress: (msg: string) => void): Promise<string> {
  const chunks: string[] = []
  let rest = raw
  while (rest.length) {
    let cut = rest.length <= ATTACH_CHUNK ? rest.length : rest.lastIndexOf('\n', ATTACH_CHUNK)
    if (cut < ATTACH_CHUNK * 0.5) cut = ATTACH_CHUNK
    chunks.push(rest.slice(0, cut))
    rest = rest.slice(cut)
  }
  if (chunks.length > ATTACH_MAX_CHUNKS) {
    throw new Error(`附件约 ${raw.length} 字，过长（单次最多约 ${ATTACH_CHUNK * ATTACH_MAX_CHUNKS} 字）；请拆成多个文件分次使用`)
  }
  const summaries: string[] = []
  for (let i = 0; i < chunks.length; i += 1) {
    onProgress(`长剧本分段压缩 ${i + 1}/${chunks.length}…（保留人物、关系、冲突、转折、台词与钩子；需额外调用模型 ${chunks.length} 次）`)
    const r = await callLlm({
      system:
        '你是短剧剧本编辑。下面给出的是用户上传的长剧本的一节。请把它压缩成保真素材摘要（中文，≤650 字）：保留所有人物名与关系、关键事件与因果、冲突与反转、重要台词大意/金句、场景变化、集尾钩子；不要编造，不要评论，只输出摘要正文。',
      user: `第 ${i + 1}/${chunks.length} 节：\n\n${chunks[i]}`,
      temperature: 0.2,
      maxTokens: 1200
    })
    summaries.push(`[${i + 1}/${chunks.length}] ${(r.text || '').trim().slice(0, 900)}`)
  }
  return `（原件 ${raw.length} 字，太长已分成 ${chunks.length} 段提炼；以下是各段素材摘要，写大纲时请以这些事实为准）\n${summaries.join('\n')}`
}
const FIELD = 'h-8 w-full select-text rounded-lg border border-white/10 bg-[#16161b] px-2 text-[12px] text-white/85 outline-none'

function safeOutline(t: string): DramaOutline | null {
  try {
    return parseOutline(t)
  } catch {
    return null
  }
}
function safeAssets(t: string): DramaAsset[] | null {
  try {
    return parseAssets(t)
  } catch {
    return null
  }
}
function safeScript(t: string): DramaScript | null {
  try {
    return parseScript(t)
  } catch {
    return null
  }
}
function safeCinema(t: string): DramaCinema | null {
  try {
    return parseCinema(t)
  } catch {
    return null
  }
}
function safeShots(t: string): DramaShots | null {
  try {
    return parseShots(t)
  } catch {
    return null
  }
}
function safeAesthetic(t: string): DramaAestheticReport | null {
  try {
    return parseAestheticReport(t)
  } catch {
    return null
  }
}

export function DramaStudio({
  onClose,
  onApply,
  projectId,
  config,
  attachment,
  onBusyChange,
  onSettled
}: {
  onClose: () => void
  onApply: (ops: AgentOp[]) => Promise<{ applied: number; errors: string[] }>
  projectId?: string | null
  config: AppConfig | null
  /** Agent 面板里已上传的剧本附件（本地切镜后的结果 + 源文件路径） */
  attachment?: (ScriptParse & { path: string }) | null
  /** 生成任务忙碌状态变化；父组件据此保持后台实例并显示完成气泡。 */
  onBusyChange?: (busy: boolean, progress: string) => void
  /** 一次生成/修复任务从忙碌变为结束时触发；用户仍在短剧页面时父组件不弹气泡。 */
  onSettled?: (result: { ok: boolean; stage: Stage; error?: string }) => void
}): JSX.Element {
  const toast = useApp((s) => s.toast)
  const storageKey = `h3:drama:${projectId || 'default'}`
  const [state, setState] = useState<DramaStore>(() => {
    try {
      const raw = localStorage.getItem(storageKey)
      if (raw) {
        const o = JSON.parse(raw) as Partial<DramaStore>
        return { ...EMPTY_STORE, ...o, brief: normalizeBrief(o.brief) }
      }
    } catch {
      /* ignore */
    }
    return EMPTY_STORE
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [progress, setProgress] = useState('')

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(state))
    } catch {
      /* ignore */
    }
  }, [state, storageKey])

  const busyRef = useRef(false)
  useEffect(() => {
    onBusyChange?.(busy, progress)
  }, [busy, progress, onBusyChange])

  useEffect(() => {
    if (busyRef.current && !busy) {
      onSettled?.({ ok: !error, stage: state.stage, error: error || undefined })
    }
    busyRef.current = busy
  }, [busy, error, onSettled, state.stage])

  const upBrief = (patch: Partial<DramaBrief>): void => setState((s) => ({ ...s, brief: { ...s.brief, ...patch } }))
  const stageIdx = STEPS.findIndex(([k]) => k === state.stage)

  /* ------------------------------ Stage 1：大纲 ------------------------------ */
  const runOutline = async (): Promise<void> => {
    const b = state.brief
    const attachOn = !!attachment && state.useAttachment !== false
    if (!b.idea.trim() && !attachOn) {
      toast('先写下故事想法 / 梗概，或在 Agent 面板上传剧本附件', 'warn')
      return
    }
    if (!llmReady(config)) {
      toast(llmMissingHint(), 'warn')
      return
    }
    const plan = dramaDurationPlan(b)
    if (!plan.feasible) {
      toast(plan.problem, 'warn')
      return
    }
    setBusy(true)
    setError('')
    setProgress('')
    try {
      // 已识别的 Agent 附件：直接读源文件；长剧本（>20,000 字）先分段提炼成保真素材摘要，避免撑爆上下文
      let sourceText = ''
      if (attachOn && attachment) {
        try {
          let raw = await window.api.system.readText(attachment.path)
          raw = String(raw || '').replace(/^\uFEFF/, '')
          if (raw.trim()) {
            let body = raw
            if (raw.length > ATTACH_FULL_LIMIT) {
              setProgress('正在分段压缩长剧本附件…')
              body = await condenseScript(raw, setProgress)
            }
            sourceText = `【用户上传的 Agent 附件《${attachment.title}》（原件 ${raw.length} 字）】\n${body}`
          }
        } catch {
          /* 源文件读不到就退回手填的 idea */
        }
      }
      setProgress('正在生成大纲（短剧工厂 · 立项 / 大纲阶段）…')
      const skill = await readPack([
        [SK.factory, 'SKILL.md', 9000],
        [SK.factory, 'references/character-bible.md', 3000],
        [SK.factory, 'references/first-three-eps-beat-card.md', 4200],
        [SK.factory, 'references/hongguo-beat-sheet.md', 3500]
      ])
      const system = `${skill}\n\n你是 H3-Canvas「短剧工厂」流水线的第 1 阶段：立项与分集大纲。严格按上面的短剧工厂规则工作。\n${LANG_RULE}\n${JSON_ONLY}`
      const user = `请为下面的短剧项目做「商业立项 + 分集大纲 + 角色/场景/道具清单」（只做大纲，不写正文）。

【创作简报】
- 故事想法 / 原始素材：${b.idea.trim() || '（未填写；素材见下方附件）'}
- 题材赛道（可空，由你判断）：${b.genre.trim() || '自行判断'}
- 集数：${plan.episodes}
- 单集时长档：${DURATION_LABEL[b.durationMode] || DURATION_LABEL.standard}
- 成片总时长目标：${plan.totalTarget} 秒（${fmtSec(plan.totalTarget)}；每集约 ${Math.round(plan.perEpisodeTarget)} 秒${plan.explicitTotal ? '，按用户填写的成片总时长平均分配' : ''}）
- 每集建议镜头数：约 ${plan.shotsPerEpisode} 镜（用户设置上限 ${plan.shotsMax}；镜头语言阶段按每镜 5–15 秒最终决定数量和秒数）
- 目标画幅：${b.aspect}
- 风格/受众补充：${b.style.trim() || '无'}

${sourceText ? `【用户上传的剧本/原作附件——这是本次改编的原始素材，请以它为依据，不要忽略】\n${sourceText}\n` : ''}
【输出 JSON 结构（字段名必须一致）】
{
  "title": "剧名",
  "genre": "题材/赛道",
  "logline": "一句话卖点（钩子 + 反转）",
  "world": "时代、地点、世界规则（1–2 句）",
  "characters": [
    {"id":"c1","name":"角色名","role":"主角/对手/配角","identity":"身份","appearance":"稳定外观锚点：年龄、脸型、发型、服装样式与颜色、配饰；全剧不变","personality":"性格","goal":"欲望/目标"}
  ],
  "scenes": [{"id":"s1","name":"主场景名","description":"空间、陈设、色调、光线、时段"}],
  "props": [{"id":"p1","name":"关键道具名","description":"外观 + 剧情作用"}],
  "episodes": [{"no":1,"title":"本集名","summary":"本集冲突与推进（2–3 句）","hook":"集尾钩子/悬念"}]
}

【硬性要求】
1. episodes 长度必须严格等于 ${plan.episodes}（no 从 1 连续递增），一集都不能少/多。
2. 每集内容量必须撑得起约 ${plan.shotsPerEpisode} 个镜头、${Math.round(plan.perEpisodeTarget)} 秒的成片时长（全片 ${plan.totalTarget} 秒）：每集要安排完整的开场钩子、中段推进/反转、集尾悬念，不能只写一个 30–40 秒的小片段。
3. 角色最多 5 个（主要角色 ≤ 3），场景最多 4 个，关键道具最多 3 个；id 只用 c1..c5 / s1..s4 / p1..p3。
3. 每个角色必须写清「外观锚点」（服装颜色、发型、配饰），后续三视图和每集参考图都会沿用；不要用会变化的描述。
4. 遵循短剧工厂的题材节奏、前三集钩子密度、情绪过山车与集尾悬念；每集必须有推进和钩子，禁止水剧情。
5. 只输出 JSON。`
      const raw = extractJson((await callLlm({ system, user, json: true, temperature: 0.55, maxTokens: 6000 })).text)
      const outline = parseOutline(JSON.stringify(raw))
      if (outline.episodes.length !== plan.episodes) {
        throw new Error(`大纲集数不符合简报：要求 ${plan.episodes} 集，模型返回 ${outline.episodes.length} 集。请重新生成本阶段。`)
      }
      setState((s) => ({ ...s, outlineJson: JSON.stringify(outline, null, 2), stage: 'outline' }))
      toast(`大纲已生成：《${outline.title}》，请审阅后确认`, 'ok')
    } catch (e) {
      setError(`大纲生成失败：${errorText(e)}`)
    } finally {
      setBusy(false)
      setProgress('')
    }
  }

  /* ------------------------------ Stage 2：剧本 ------------------------------ */
  const importAttachmentScript = async (): Promise<void> => {
    if (!attachment) return
    try {
      setBusy(true)
      setError('')
      const raw = await window.api.system.readText(attachment.path)
      const text = String(raw || '').replace(/^\uFEFF/, '').trim()
      if (!text) throw new Error('附件内容为空')
      const script: DramaScript = { episodes: [{ no: 1, title: attachment.title || '导入剧本', text }] }
      setState((s) => ({ ...s, scriptJson: JSON.stringify(script, null, 2), stage: 'script' }))
      toast('已导入上传剧本原文', 'ok')
    } catch (e) {
      setError(`导入剧本失败：${errorText(e)}`)
    } finally {
      setBusy(false)
    }
  }

  const runScript = async (outline: DramaOutline): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const plan = dramaDurationPlan(state.brief)
      const skill = await readPack([
        [SK.factory, 'SKILL.md', 9000],
        [SK.factory, 'templates/episode-format.md', 4500],
        [SK.factory, 'references/dialogue-doctor-anti-ai.md', 3500]
      ])
      const episodes: DramaScript['episodes'] = []
      for (const epOutline of outline.episodes) {
        const epNo = epOutline.no
        setProgress(`正在生成第 ${epNo}/${outline.episodes.length} 集剧本…`)
        const epBudget = plan.episodeBudgets[epNo - 1] ?? Math.round(plan.perEpisodeTarget)
        const system = `${skill}\n\n你是 H3-Canvas「短剧工厂」流水线的剧本阶段。严格使用短剧工厂的强画面、台词节奏、冲突推进和集尾钩子规则，但只输出当前一集的可拍摄剧本，不输出大纲解释。\n${LANG_RULE}\n${JSON_ONLY}`
        const user = `依据已确认大纲，撰写第 ${epNo} 集剧本。

【本集目标时长】约 ${epBudget} 秒；场景、动作和台词密度按此时长控制。
【本集大纲】
${JSON.stringify(epOutline)}
【整部大纲】
${JSON.stringify({ title: outline.title, logline: outline.logline, world: outline.world, characters: outline.characters, scenes: outline.scenes, props: outline.props, episodes: outline.episodes })}

【输出 JSON】
{"no":${epNo},"title":"本集标题","text":"完整剧本文本"}

【要求】
1. text 使用短剧工厂标准排版：包含 [场景]、[人物]、动作 △、角色台词；不要输出 JSON 转义说明或 Markdown 代码围栏。
2. 台词必须可逐字进入后续 H3 提示词；动作要可视化，避免无法拍摄的心理概括。
3. 不生成分镜编号、景别表或 H3 提示词，那些是后续阶段的职责。
4. 只输出 JSON。`
        const raw = extractJson((await callLlm({ system, user, json: true, temperature: 0.62, maxTokens: 12000 })).text) as Record<string, unknown>
        const text = String(raw.text ?? raw.script ?? raw.content ?? '').trim()
        if (!text) throw new Error(`第 ${epNo} 集剧本为空`)
        episodes.push({ no: epNo, title: String(raw.title ?? epOutline.title ?? `第 ${epNo} 集`), text })
      }
      const script: DramaScript = { episodes }
      setState((s) => ({ ...s, scriptJson: JSON.stringify(script, null, 2), stage: 'script' }))
      toast(`剧本已生成：${episodes.length} 集`, 'ok')
    } catch (e) {
      setError(`剧本生成失败：${errorText(e)}`)
    } finally {
      setBusy(false)
      setProgress('')
    }
  }

  /* ------------------------------ Stage 3：镜头语言 ------------------------------ */
  const runCinema = async (
    outline: DramaOutline,
    script: DramaScript,
    coverageAssets: DramaAsset[] = []
  ): Promise<DramaCinema | null> => {
    setBusy(true)
    setError('')
    try {
      const plan = dramaDurationPlan(state.brief)
      if (!plan.feasible) throw new Error(plan.problem)
      const cinemaSkill = await readPack([
        [SK.cinema, 'SKILL.md', 7000],
        [SK.cinema, '范式-三层结构.md', 4000],
        [SK.cinema, '反模式清单.md', 2200],
        [SK.cinema, '模板-多分镜.md', 3200]
      ])
      const coverageBrief = coverageAssets.length
        ? JSON.stringify(coverageAssets.map((a) => ({ id: a.id, type: a.type, name: a.name })))
        : ''
      const episodes: DramaCinema['episodes'] = []
      for (const epOutline of outline.episodes) {
        const epNo = epOutline.no
        const epBudget = plan.episodeBudgets[epNo - 1] ?? Math.round(plan.perEpisodeTarget)
        const scriptText = script.episodes.find((e) => e.no === epNo)?.text ?? ''
        if (!scriptText) throw new Error(`缺少第 ${epNo} 集剧本`)
        const targetCount = Math.min(
          plan.shotsMax,
          Math.max(Math.ceil(epBudget / 15), Math.round(epBudget / 10))
        )
        const batches: Array<{ start: number; count: number; target: number; seconds: number[] }> = []
        let used = 0
        for (let start = 0; start < targetCount; start += 8) {
          const count = Math.min(8, targetCount - start)
          const target = start + count >= targetCount ? epBudget - used : Math.floor((epBudget * count) / targetCount)
          const base = Math.floor(target / count)
          const rem = target - base * count
          const seconds = Array.from({ length: count }, (_, j) => base + (j < rem ? 1 : 0))
          if (seconds.some((v) => v < 5 || v > 15)) {
            throw new Error(`第 ${epNo} 集镜头时长无法满足 5–15 秒：${seconds.join(',')}`)
          }
          batches.push({ start, count, target, seconds })
          used += target
        }

        const shots: DramaCinema['episodes'][number]['shots'] = []
        let prevTail = ''
        for (const batch of batches) {
          setProgress(`正在编排第 ${epNo}/${outline.episodes.length} 集镜头语言（${batch.start + 1}–${batch.start + batch.count}）…`)
          const allowedIds = batch.seconds.map((_, j) => `e${epNo}s${String(batch.start + j + 1).padStart(2, '0')}`)
          const system = `${cinemaSkill}\n\n你是 H3-Canvas 短剧工厂的镜头语言导演阶段。只吸收参考 Skill 的景别、构图、运镜、焦点、动作因果和节奏方法；忽略它的追问确认、默认 5–7 镜、声音限制和通用提示词模板。当前阶段不写 H3 六段式 prompt，只输出结构化镜头计划，供下一阶段严格翻译。\n${LANG_RULE}\n${JSON_ONLY}`
          const user = `把下面第 ${epNo} 集剧本编排为镜头语言计划。

【本批镜头】${batch.count} 个；镜头 ID 与秒数必须逐字使用：
${JSON.stringify(batch.seconds.map((sec, j) => ({ id: allowedIds[j], seconds: sec })))}
【上一批结尾衔接】${prevTail || '本批是本集开头'}
【本集大纲】${JSON.stringify(epOutline)}
【本集剧本】
${scriptText.slice(0, 24000)}
${coverageBrief ? `【前序分镜遗漏、需要核对补回的资产】\n${coverageBrief}\n这些资产来自已确认资产清单。请逐项核对剧本：只要剧本中有对应人物、场景、道具或回忆/转场，就必须在本集或所属集的镜头计划中安排可见镜头、合理转场或道具交互；若某项确实不属于当前集，不要硬塞，但不能遗漏剧本明确写到的时空转换、关键道具和回忆人物。\n` : ''}
【输出 JSON】
{"no":${epNo},"title":"${epOutline.title ?? ''}","shots":[{"id":"${allowedIds[0]}","seconds":${batch.seconds[0]},"title":"镜头标题","shotSize":"景别","camera":"运镜","composition":"构图与前后景","focus":"镜头焦点/主要表演者","blocking":"角色初始左右位置、参照物、朝向与简单走位","action":"按时间顺序的主要动作和台词对应关系","dialogue":"本镜台词原文或空字符串","transition":"与下一镜的衔接方式","continuity":"镜尾站位/动作/情绪，供下一镜承接"}]}

【硬要求】
1. 只能输出 ${batch.count} 个镜头，id、顺序、seconds 必须与给定清单完全一致；每个镜头 5–15 秒。
2. 单镜超过 15 秒的内容必须在动作或对白节拍处拆成多个镜头；相邻镜头要在 continuity/transition 写清未完成动作、视线、站位和台词如何承接，不能重置动作。
3. 每个镜头必须明确焦点是谁；对白镜头写清说话者和台词，不要求口型或具体手势设计。
4. blocking 只做导演调度级描述：画面左/中/右、前/中/后景、家具参照物、朝向、起止移动；不写复杂手势。
5. 不生成背景音乐字段，不输出 H3 段首键、<Subject>/<Picture> 或 Markdown。只输出 JSON。`
          let accepted: DramaCinema['episodes'][number]['shots'] | null = null
          let feedback: string[] = []
          for (let attempt = 0; attempt < 3; attempt += 1) {
            try {
              const raw = extractJson((await callLlm({
                system,
                user: `${user}${attempt ? `\n【上次输出问题，必须修正】\n- ${feedback.join('\n- ')}` : ''}`,
                json: true,
                temperature: attempt === 0 ? 0.55 : 0.3,
                maxTokens: 12000
              })).text) as Record<string, unknown>
              const list = Array.isArray(raw.shots) ? raw.shots : []
              const mapped: DramaCinema['episodes'][number]['shots'] = list.map((item, j) => {
                const s = (item ?? {}) as Record<string, unknown>
                return {
                  id: allowedIds[j],
                  seconds: batch.seconds[j],
                  title: String(s.title ?? '').trim(),
                  shotSize: String(s.shotSize ?? '').trim(),
                  camera: String(s.camera ?? '').trim(),
                  composition: String(s.composition ?? '').trim(),
                  focus: String(s.focus ?? '').trim(),
                  blocking: String(s.blocking ?? '').trim(),
                  action: String(s.action ?? '').trim(),
                  dialogue: String(s.dialogue ?? '').trim(),
                  transition: String(s.transition ?? '').trim(),
                  continuity: String(s.continuity ?? '').trim()
                }
              })
              const problems: string[] = []
              if (mapped.length !== batch.count) problems.push(`镜头数必须为 ${batch.count}`)
              mapped.forEach((s, j) => {
                if (!s.shotSize || !s.camera || !s.composition || !s.focus || !s.action) {
                  problems.push(`${allowedIds[j]} 缺少景别、运镜、构图、焦点或动作`)
                }
              })
              if (problems.length) {
                feedback = [...new Set(problems)].slice(0, 8)
                continue
              }
              accepted = mapped
              break
            } catch (e) {
              feedback = [errorText(e)]
            }
          }
          if (!accepted) throw new Error(`第 ${epNo} 集第 ${batch.start + 1}–${batch.start + batch.count} 个镜头语言计划连续失败：${feedback.join('；')}`)
          shots.push(...accepted)
          const last = accepted[accepted.length - 1]
          prevTail = `${last.continuity || last.action || ''} ${last.blocking || ''}`.slice(-500)
        }
        episodes.push({ no: epNo, title: epOutline.title, shots })
      }
      const cinema: DramaCinema = { episodes }
      setState((s) => ({ ...s, cinemaJson: JSON.stringify(cinema, null, 2), stage: 'cinema' }))
      toast(`镜头语言已编排：${episodes.reduce((n, e) => n + e.shots.length, 0)} 镜`, 'ok')
      return cinema
    } catch (e) {
      setError(`镜头语言生成失败：${errorText(e)}`)
      return null
    } finally {
      setBusy(false)
      setProgress('')
    }
  }

  /* ------------------------------ Stage 4：资产提示词 ------------------------------ */
  const runAssets = async (outline: DramaOutline): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const skill = await readPack([
        [SK.chars, 'SKILL.md', 8000],
        [SK.art, 'SKILL.md', 5500],
        [SK.lira, 'SKILL.md', 3500],
        [SK.filmAssets, 'SKILL.md', 1500],
        [SK.pipeline, 'references/asset-prompt-format.md', 14000]
      ])
      const system = `${skill}\n\n你是 H3-Canvas「短剧工厂」流水线的第 2 阶段：为已确认的大纲写「资产图」的出图提示词（Tela H3 图像模型）。\n【重要】上面 asset-prompt-format.md（短剧工厂 · 资产图提示词格式）是画布强制约束，优先级高于其它技能里冲突的语言/写法要求：prompt 一律用【中文】写；角色必须是「左侧【三视图】… / 右侧【面部特写】… / 【画风】…」严格三段式（三段各占一行、固定顺序、不得增删）；场景必须是「场景主图」+「【主场景】/【光线】/【地标】/【材质】/【画风】」严格五段式（六行固定顺序、各占一行、不得增删/合并/调换）。\n${LANG_RULE}\n${JSON_ONLY}`
      const user = `依据下面已确认的短剧大纲，为每个角色 / 场景 / 关键道具各写 1 条可直接用于文生图模型的提示词。

【大纲】
${JSON.stringify(outline)}

【要求】
1. 输出 assets 数组，必须覆盖大纲里的全部角色(c*)、场景(s*)、道具(p*)，id 与 type 原样沿用，不新增不遗漏。
2. type = character（最高优先级，段落格式严格执行）：prompt 必须是严格三段、固定顺序、三段各占一行；段与段之间用一个换行符分隔（JSON 字符串里写成反斜杠 n）。整串 prompt 的第一个字就是「左侧【三视图】」，最后一句是第三段结尾；不空行、不合并、不调换、不增删段落，不加编号、Markdown、引号、前言或后记。
   第一段必须以「左侧【三视图】」开头，只写三视图：<时代/题材>的<年龄/身份>概念设定图，同一角色的正面、侧面、背面三个全身视图。人物为<18至20岁这类年龄、性别、体型、身份>，<面容清瘦、风霜痕迹、发型、神情等稳定特征>；身着<服装：颜色材质、袖口磨白或旧化细节、头饰/钢盔/配饰、下装、鞋履>。三个视图中的脸型、发型、服装、身材比例和气质保持一致。浅灰色无缝影棚背景，地面有轻微投影；画面中不出现任何文字、标签、Logo或水印，除该角色外无其他人物。
   ★ 第一段里绝不能出现“附带一个小幅面部细节特写 / 特写头像 / 面部特写”这类字眼——面部特写只写在第二段。
   第二段必须以「右侧【面部特写】」开头，只写面部：<时代/身份>，眼神…，嘴唇…，眉头…，气质…；皮肤保留自然纹理，不做过度磨皮，呈现<年龄段>真实的面部细节。
   第三段必须以「【画风】」开头：均匀柔和的前侧方影棚布光，中性胶片摄影质感，结合干净的角色模型渲染效果，高细节、写实克制，整体像可用于后续视频生成的统一角色设定参考图。
   把大纲里该角色的 appearance 锚点（年龄、脸型、发型、服装颜色/材质/配饰/鞋履）原样落到三段里，不要泛化、不要换装；aspect 用 "16:9"。
3. type = scene（最高优先级，段落格式严格执行）：prompt 必须是严格六行：第一行固定为「场景主图」，其下固定五个段首标记、顺序固定且各占一行：【主场景】→【光线】→【地标】→【材质】→【画风】（整串 prompt 共 6 行；每行一个段落；用换行分隔，JSON 字符串里写成换行转义）。不得改写标记、增删/合并/调换段落、加编号/Markdown/前言后记/空行；全部中文，不得出现人物、<Picture>/<Subject> 标记、文字/Logo/水印。
   ★ 必须逐字参照 asset-prompt-format.md 里的「场景满分范例」的段落格式与信息密度来写：
   - 【主场景】：先写机位/视角与站位方向、画幅（${state.brief.aspect === '16:9' ? '横版16:9' : state.brief.aspect === '9:16' ? '竖版9:16' : state.brief.aspect}铺满画面）；再从近景→中景→远景写清空间纵深、主要家具/物件、各门/窗/家具在左/右/后的位置、层高与时段/天气/氛围，最后以“画面里没有人。”收尾（空景无人物）。内容须沿用大纲 scenes.description。
   - 【光线】：时段、主光方向/色温/落点、辅助光源与补亮部位、冷暖对比、光质与暗部/明暗关系。
   - 【地标】：逐项写清门/窗/桌/碗/厨房/卧室/道具等关键物件与家具相对摄像机的左/右/前/后/近/远位置与状态（如“防盗门在画面左侧…餐桌在客厅正中…卧室门在餐桌右后方…”），并在末尾写“左右前后关系不可调换。”；空间关系不能含糊或自相矛盾。
   - 【材质】：墙/地/家具/门窗/织物/器皿等表面材质与污渍、磨损、旧化、水汽/油光、褶皱、磕口等细节。
   - 【画风】：写实电影质感等画面质感、色调与明度、光质与暗部、锐度克制、颗粒、景深与构图纵深。
   不得缩写成一段话；aspect 用 "${state.brief.aspect}"（与短剧画幅一致）。
4. type = prop：中文写道具设定图，中性浅色/纯色无缝背景、单件居中、材质纹理与磨损、尺寸参照或握持比例、光线均匀；aspect 用 "16:9"。
5. prompt 一律用【中文】写（不要英文）；角色严格按第 2 条模板（约 180–300 字），场景严格按第 3 条「场景主图」五段式（六行固定段落，内容参考满分范例，约 450–700 字，信息密度不低于范例），道具写清主体、构图、光线、材质、画风与画质（约 80–180 字）；不要要求生成任何文字、标签、水印、界面元素。
6. 不要把多个角色画在同一张角色设定图里；每个角色单独一张。
7. 只输出 JSON：
{"assets":[{"id":"c1","type":"character","name":"角色名","aspect":"16:9","prompt":"..."}]}`
      const raw = extractJson((await callLlm({ system, user, json: true, temperature: 0.5, maxTokens: 6000 })).text)
      const assets = parseAssets(JSON.stringify(raw))
      const badAssets = [...characterPromptProblems(assets), ...scenePromptProblems(assets)]
      if (badAssets.length) throw new Error(`资产提示词未按内置严格格式输出：${badAssets.join('；')}。请重新生成本阶段`)
      setState((s) => ({ ...s, assetsJson: JSON.stringify({ assets }, null, 2), stage: 'assets' }))
      toast(`资产提示词已生成：${assets.length} 项`, 'ok')
    } catch (e) {
      setError(`资产提示词生成失败：${errorText(e)}`)
    } finally {
      setBusy(false)
    }
  }

  /* ------------------------------ Stage 5：分镜提示词 ------------------------------ */
  const runShots = async (
    outline: DramaOutline,
    assets: DramaAsset[],
    script: DramaScript,
    cinema: DramaCinema,
    coverageAssets: DramaAsset[] = []
  ): Promise<boolean> => {
    setBusy(true)
    setError('')
    try {
      const plan = dramaDurationPlan(state.brief)
      if (!plan.feasible) throw new Error(`时长预算无法满足：${plan.problem}`)
      const skill = await readPack([
        [SK.script, 'SKILL.md', 8000],
        [SK.staging, 'SKILL.md', 6000],
        [SK.board, 'SKILL.md', 9000],
        [SK.board, 'references/h3-prompt.md', 3500],
        [SK.board, 'references/shot-writing.md', 4000],
        [SK.h3, 'SKILL.md', 2200],
        [SK.pipeline, 'references/h3-rules.md', 2200],
        [SK.pipeline, 'references/shot-prompt-format.md', 12000]
      ])
      const system = `${skill}\n\n你是 H3-Canvas「短剧工厂」流水线的第 3 阶段：分集分镜 + MiniMax-H3 视频提示词。每次只生成指定的一集/一批镜头；每个 shot 的 prompt 必须严格按 h3-canvas-pipeline/references/shot-prompt-format.md 的强绑定格式写：Ref2VA（asset_refs 非空）用六段格式 subject_definitions:/summary:/retention_analysis:/detailed_description:/overall_soundscape:/non_diegetic_music:；T2VA（asset_refs 为空）用同六段的文字约束版（全文不得出现 <Picture）。该文件优先级最高，覆盖 h3-prompt-writing / h3-rules / novel-storyboard 的默认格式。\n【站位/走位技能】同时按 novel-staging 的站位规则：先确定每镜开场谁在哪件场景家具/道具的哪一侧、站或坐、面朝谁，再写走位轨迹；没有给出的人物入镜时间、站位、走位会由 3D 白模导演台自行猜测，必须写清。\n${LANG_RULE}\n【本阶段语言硬要求】技能文件里“prompt 用英文”的写法被上面的【语言规则】覆盖：镜头标题、集名、描述、以及 video prompt 的正文全部用中文；只保留 H3 段首结构键、<Subject N>/<Picture N>、<d>[Chinese]…</d>、[Shot k] 这些技术标记为英文。\n${JSON_ONLY}`

      const assetBrief = JSON.stringify(assets.map((a) => ({ id: a.id, type: a.type, name: a.name })))
      const coverageBrief = coverageAssets.length
        ? JSON.stringify(coverageAssets.map((a) => ({ id: a.id, type: a.type, name: a.name })))
        : ''
      const assetIds = new Set(assets.map((a) => a.id))
      const epCount = cinema.episodes.length
      const outlineEps = Array.from({ length: epCount }, (_, i) => {
        const ep = outline.episodes.find((x) => x.no === i + 1) ?? outline.episodes[i]
        return ep ? { ...ep, no: i + 1 } : { no: i + 1, title: `第 ${i + 1} 集`, summary: '', hook: '' }
      })
      const scriptByNo = new Map(script.episodes.map((e) => [e.no, e.text]))
      const cinemaByNo = new Map(cinema.episodes.map((e) => [e.no, e]))

      const buildPrompt = (o: {
        epNo: number
        epOutline: (typeof outlineEps)[number]
        scriptText: string
        planned: CinemaShot[]
        prevHint: string
        feedback: string[]
      }): string => {
        const batchCount = o.planned.length
        const batchTargetSec = o.planned.reduce((n, s) => n + s.seconds, 0)
        const planBrief = JSON.stringify(o.planned)
        const retry =
          o.feedback.length > 0
            ? `\n【你上一次的输出不符合要求，必须逐条修正】\n- ${o.feedback.join('\n- ')}\n`
            : ''
        return `依据已确认剧本、镜头语言计划与资产清单，为短剧《${outline.title || ''}》把指定镜头翻译成可直接提交给 MiniMax-H3 视频节点的分镜提示词。

【画幅】${state.brief.aspect}
【全片目标】${epCount} 集；镜头数量、ID、顺序和秒数已由镜头语言阶段锁定，本阶段不得增删镜头或改动秒数。
【本次任务】只生成第 ${o.epNo} 集的 ${batchCount} 个镜头，总时长 ${batchTargetSec} 秒。
【镜头语言计划（最高调度依据）】
${planBrief}
【本集剧本（台词必须逐字使用）】
${o.scriptText.slice(0, 24000)}
${o.prevHint ? `【上一批最后一镜（保证衔接用）】${o.prevHint}\n` : ''}
【本集大纲】
${JSON.stringify(o.epOutline)}
【整部大纲（保持人物、世界观、前后集钩子连贯）】
${JSON.stringify({ title: outline.title, logline: outline.logline, world: outline.world, characters: outline.characters, scenes: outline.scenes, props: outline.props, episodes: outline.episodes })}

【可用资产（asset_refs 只能使用下面的精确 id）】
${assetBrief}
${coverageBrief ? `【上一轮遗漏、本轮必须按镜头计划落实的资产】\n${coverageBrief}\n若本批镜头计划包含对应人物/场景/道具，必须把对应 id 写入 asset_refs，并在 prompt 中使用对应 <Picture N>；若不属于本批，则不要硬塞。\n` : ''}
${retry}
【输出 JSON（只输出第 ${o.epNo} 集、只含本次 ${batchCount} 个镜头）】
{"episodes":[{"no":${o.epNo},"title":"${String(o.epOutline.title ?? '').replace(/"/g, '\\"')}","shots":[{"id":"${o.planned[0]?.id ?? ''}","title":"本镜标题(≤18字)","seconds":${o.planned[0]?.seconds ?? 5},"asset_refs":["c1","s1"],"prompt":"subject_definitions:\\n<Subject 1> 是 <Picture 1> 中的角色…只锁这个角色的外貌和服装。\\n…\\n\\nsummary:\\n[reference generation] …\\n\\nretention_analysis:\\n…\\n\\ndetailed_description:\\n…\\n[Shot 1]\\n00:00.000–00:03.000\\n…\\n\\noverall_soundscape:\\n…\\n\\nnon_diegetic_music:\\nN/A"}]}]}

【硬性规则】
1. 本次输出 episodes 数组只能有 1 集，no = ${o.epNo}；shots 必须**恰好 ${batchCount} 个**，id、顺序、seconds 必须与镜头语言计划逐项一致：${o.planned.map((s) => `${s.id}=${s.seconds}s`).join('，')}；标题 ≤18 字。不能少写、多写、改号或改时长。
2. 每个镜头均为 H3 支持的 5–15 秒整数；镜头内部可按动作/对白节拍写多个 [Shot k] 时间码，但总时间码不得超过该镜 seconds。
3. asset_refs 是资产 id 数组，按顺序对应 prompt 里的 <Picture 1..N> 与 <Subject 1..N>；最多 8 个；只能使用上面资产清单的精确 id（c* / s* / p*）。资产清单非空时每个分镜的 asset_refs 必须至少包含 1 个资产 id（禁止空数组/未知 id）；通常包含出镜角色 c* + 所在场景 s* + 需要的道具 p*。整个项目的每个资产 id 至少要在一个分镜里被引用（本集尽量分配好角色/场景/道具，全集至少覆盖各自场景与主要角色）。
4. prompt 必须严格按 h3-canvas-pipeline/references/shot-prompt-format.md 的强绑定格式书写（本条优先级最高，覆盖其它技能里的 H3/T2VA 默认写法）。六个段首行逐字为 subject_definitions: / summary: / retention_analysis: / detailed_description: / overall_soundscape: / non_diegetic_music:，按此顺序各独占一行，段与段之间恰好空一行，段内逐行不插空行；不加 Markdown/代码围栏/列表/前言后记。正文全部中文，只保留技术标记英文：
   【A. asset_refs 非空 → 参考生视频 Ref2VA 六段式】
   - subject_definitions: 每个资产一行：<Subject k> 是 <Picture k> 中的角色<角色名>。只锁这个角色的外貌和服装。 / <Subject k> 是 <Picture k> 中的场景<场景名>。这是这个分镜里用到的场景图，成片的空间和布景以这张图为准。 / <Subject k> 是 <Picture k> 中的道具<道具名>。只锁这件道具的外形。 （k 从 1 连续，编号与 asset_refs 顺序一致，固定句原样保留）。
   - summary: 第一行以 [reference generation] 开头，用 <Subject N> 概括本镜。
   - retention_analysis: 每个已定义 Subject 一行：<Subject k> (appears in [Shot 1]): fully_preserved - <名称/特征>锁定为 <Picture k>。
   - detailed_description: 第一行中文风格总述；然后 [Shot 1] 独占一行、时间码 MM:SS.mmm–MM:SS.mmm 独占一行、镜头正文；正文可用 <Subject N>/<Picture N> 指代（编号必须已定义），写清景别/机位/运镜/动作/表情/光线/道具交互/声音触发。
   - overall_soundscape: 中文环境声/拟音/混响，不能为空；non_diegetic_music: 必须逐字写 N/A，不生成任何背景音乐、配乐、BGM、乐器或音乐情绪描述。
   【B. asset_refs 为空 → 文生视频 T2VA 文字约束版】
   同样六段/顺序/空行，但整段 prompt 任何位置不得出现 <Picture；subject_definitions 每行改为：<Subject k> 是角色/场景/道具<名称>，文字约束：<稳定特征>。（必须有“文字约束：”）；summary 第一行以 [text generation] 开头；retention_analysis 每行用 按文字约束保持…。（不写“锁定为 <Picture k>”）；detailed_description 版式同 A 的 [Shot 1]/时间码/正文。
5. 【人物调度 / 站位硬约束（写进 detailed_description，直接影响 3D 白模预演是否正确）】每个镜头、每个 [Shot k] 节拍都必须明确写清以下内容，不能只写景别、情绪或模糊动作：
   - 【镜首状态】在该节拍时间码起点写清人物位置：画面左/中/右、前景/中景/后景、站立/坐着/蹲着、面向方向、是否已在画内；如果不在画内，写“镜首未在画内”。
   - 【入画时间与方向】不在画内的人物必须写明入画时间点、入画方向/方式，例如“00:01.200，<Subject 1> 从画面左侧入画，走到画面中央站定”；已经在画内必须写明“镜首 00:00.000 <Subject 1> 已在画面左侧中景”。禁止只写“随后/缓缓/适时/片刻后”等模糊时间词代替时间。
   - 【走位轨迹与动作节点】写清起点→途经点→终点、起止时间、停顿、转身、坐下、坐下前站起、下蹲、跳跃的起跳/落地时间；写清人物相对场景图固定家具/道具的位置关系（例如沙发左侧、茶几后方、圣诞树右前方、门前），走位不得穿过实心家具/道具。
   - 【镜尾状态】写清最后一刻人物的站位、姿态、朝向、是否出画，必须能作为下一镜开场承接；本批下一镜或下一批第一镜必须从上一镜镜尾状态开始（或明确写“切镜/换场”后新站位）。
   - 时间点/时间码必须落在本镜 seconds 时长内；每个有动作的 [Shot k] 都要有明确的起止时间与人物位置。
   - 【机器可读调度句（每个时间区间至少一句，导演台直接按时间码解析，照此句式写最稳）】“MM:SS.mmm <Subject k> 在画面左/中/右（参照物+方位）站定/坐下，面朝X；MM:SS.mmm 起向画面某侧移动，MM:SS.mmm 停在参照物+方位；MM:SS.mmm 镜尾保持某姿态/从某侧出画。” 一个走位动作必须写清起点、方向和终点参照物；可由所属节拍的 MM:SS.mmm–MM:SS.mmm 时间区间统领，不必每句重复时间码，只有区间外或跨区间的独立走位才补单点时间。禁止只写“随后走动/缓缓靠近”而不给时间区间或起止时刻。
   - 白模只负责站位、移动、转身、坐下、下蹲、跳跃等大动作；表情、手势、眼神等小表演继续写在文字里供 H3 联想，不要写成夸张的大姿势。
6. 必须落实镜头语言计划：shotSize/camera/composition/focus 要进入 detailed_description 的景别、运镜、构图和焦点句；blocking/action/continuity 要转成带时间码的站位、走位、动作和镜尾承接。计划中的台词必须逐字进入 <d>[Chinese] …</d>，不得改写、删减或新增对白。
7. 需要台词时写 角色名 (S1) …：<d>[Chinese] 台词原文</d>（主体编号必须是发声角色）；没有台词不写。每镜要有具体可拍的动作与画面变化，相邻镜头按 continuity 承接，不能重复上一镜画面或让动作重置。
8. 输出前逐项自检：本批镜头数 = ${batchCount}；id/seconds 与镜头语言计划一致；每个 seconds ∈ 5..15 整数；所有 asset_refs 合法且非空；每个 prompt 六段齐全/顺序正确/格式正确；每镜 detailed_description 都有镜首状态、入画时间与方向、走位轨迹、镜尾状态；然后只输出 JSON。`
      }

      const episodes: DramaShots['episodes'] = []
      let totalShots = 0
      for (let epIdx = 0; epIdx < epCount; epIdx += 1) {
        const cinemaEp = cinema.episodes[epIdx]
        if (!cinemaEp) throw new Error(`缺少第 ${epIdx + 1} 集镜头语言计划`)
        const epNo = cinemaEp.no
        const epOutline = outlineEps.find((e) => e.no === epNo) ?? outlineEps[epIdx]
        const scriptText = scriptByNo.get(epNo) ?? ''
        const epBudget = cinemaEp.shots.reduce((n, s) => n + s.seconds, 0)
        const epOutlineTitle = String(epOutline?.title ?? cinemaEp.title ?? '').trim() || `第 ${epNo} 集`

        // H3 prompt 较长，每 6 个已锁定镜头一批翻译；镜头数和秒数来自镜头语言阶段。
        const batches: CinemaShot[][] = []
        for (let start = 0; start < cinemaEp.shots.length; start += 6) {
          batches.push(cinemaEp.shots.slice(start, start + 6))
        }

        const epShots: DramaShots['episodes'][number]['shots'] = []
        let prevHint = ''
        let epTitle = epOutlineTitle
        let shotOffset = 0
        for (const plannedBatch of batches) {
          const batch = {
            start: shotOffset,
            count: plannedBatch.length,
            target: plannedBatch.reduce((n, s) => n + s.seconds, 0)
          }
          shotOffset += plannedBatch.length
          setProgress(`正在生成第 ${epNo}/${epCount} 集 · 第 ${batch.start + 1}${batch.count > 1 ? `–${batch.start + batch.count}` : ''} 镜（${cinemaEp.shots.length} 镜 / ${epBudget} 秒）…`)
          let feedback: string[] = []
          let accepted: DramaShots['episodes'][number]['shots'] | null = null
          for (let attempt = 0; attempt < 3; attempt += 1) {
            let raw: unknown
            try {
              const resp = await callLlm({
                system,
                user: buildPrompt({
                  epNo,
                  epOutline,
                  scriptText,
                  planned: plannedBatch,
                  prevHint,
                  feedback: attempt === 0 ? [] : feedback
                }),
                json: true,
                temperature: attempt === 0 ? 0.55 : 0.32,
                maxTokens: 12000
              })
              raw = extractJson(resp.text)
            } catch (e) {
              feedback = [`模型返回不是可解析的 JSON：${errorText(e)}`]
              continue
            }
            try {
              const parsed = parseShots(JSON.stringify(raw))
              if (parsed.episodes.length !== 1) throw new Error(`本次只能返回 1 集，实际返回 ${parsed.episodes.length} 集`)
              const pe = parsed.episodes[0]
              const problems: string[] = []
              if (Number(pe.no) !== epNo) problems.push(`episode.no 必须是 ${epNo}，当前是 ${pe.no}`)
              if (pe.title) epTitle = pe.title
              const fixedShots = pe.shots.map((sh, j) => ({
                ...sh,
                id: plannedBatch[j]?.id ?? sh.id,
                seconds: plannedBatch[j]?.seconds ?? sh.seconds,
                title: sh.title || plannedBatch[j]?.title,
                prompt: withNoDiegeticMusic(sh.prompt)
              }))
              if (fixedShots.length !== batch.count) {
                problems.push(`本批 shots 必须恰好 ${batch.count} 个镜头，实际 ${fixedShots.length} 个`)
              }
              let secSum = 0
              fixedShots.forEach((sh, j) => {
                const sec = sh.seconds ?? 0
                const refs = sh.asset_refs ?? []
                secSum += sec
                if (sh.id !== plannedBatch[j]?.id) problems.push(`第 ${j + 1} 镜 id 必须是 ${plannedBatch[j]?.id}`)
                if (!Number.isInteger(sec) || sec < 5 || sec > 15) {
                  problems.push(`第 ${sh.id} seconds=${sec} 不是 5–15 的整数`)
                }
                if (assets.length === 0) {
                  if (refs.length > 0) problems.push(`第 ${j + 1} 镜没有可用资产，asset_refs 必须为空`)
                } else if (refs.length === 0) {
                  problems.push(`第 ${j + 1} 镜 asset_refs 不能为空（必须引用出镜角色/场景/道具 id）`)
                } else {
                  const badIds = refs.filter((id) => !assetIds.has(id))
                  if (badIds.length) problems.push(`第 ${j + 1} 镜 asset_refs 含未知资产 id：${badIds.join(', ')}`)
                }
                for (const pr of shotPromptProblems(sh.prompt, refs.length > 0)) {
                  problems.push(`第 ${j + 1} 镜 prompt 格式不合格：${pr}`)
                }
                // 3D 导演台需要站位/动作信息；空镜、场景/道具镜头不强制人物调度。
                // 时间区间行可统领整段正文，不要求每个走位分句重复时间码。
                const hasCharacter = refs.some((id) => assets.find((a) => a.id === id)?.type === 'character')
                for (const pr of shotBlockingProblems(sh.prompt, hasCharacter)) {
                  problems.push(`第 ${j + 1} 镜 ${pr}`)
                }
              })
              if (secSum !== batch.target) {
                problems.push(`本批 ${batch.count} 镜的 seconds 合计必须与镜头语言计划一致（${batch.target} 秒），当前是 ${secSum} 秒`)
              }
              if (problems.length === 0) {
                accepted = fixedShots
                break
              }
              feedback = [...new Set(problems)].slice(0, 10)
            } catch (e) {
              feedback = [`输出解析/校验失败：${errorText(e)}`]
            }
          }
          if (!accepted) {
            throw new Error(`第 ${epNo} 集第 ${batch.start + 1}–${batch.start + batch.count} 镜连续 3 次未满足要求：${feedback.slice(0, 4).join('；')}`)
          }
          epShots.push(...accepted)
          totalShots += accepted.length
          const last = accepted[accepted.length - 1]
          const summaryLine = (last?.prompt.split('\n') ?? []).find((line, i, arr) => i > 0 && arr[i - 1].trim() === 'summary:') ?? ''
          // 把上一镜 detailed_description 的尾部（镜尾站位/朝向/是否出画）带给下一批，保证前后镜头衔接
          const lastDetailed = extractShotSection(last?.prompt ?? '', 'detailed_description').trim()
          prevHint = `标题《${last?.title ?? ''}》；${summaryLine.slice(0, 140)}；上一镜镜尾画面与人物调度（下一镜除非明确切镜/换场，否则必须从这里继续）：${lastDetailed.slice(-460)}`
        }

        const epSecSum = epShots.reduce((a, sh) => a + (sh.seconds ?? 0), 0)
        if (epShots.length !== cinemaEp.shots.length) {
          throw new Error(`第 ${epNo} 集镜头数应为 ${cinemaEp.shots.length}，实际 ${epShots.length}`)
        }
        if (epSecSum !== epBudget) {
          throw new Error(`第 ${epNo} 集时长合计应为 ${epBudget} 秒，实际 ${epSecSum} 秒`)
        }
        episodes.push({ no: epNo, title: epTitle || epOutlineTitle, shots: epShots })
      }

      const shots: DramaShots = { episodes }
      const planProblems = dramaShotsPlanProblems(shots, plan)
      if (planProblems.length) throw new Error(`分镜时长/镜头数不符合简报：${planProblems.slice(0, 4).join('；')}`)
      setState((s) => ({ ...s, shotsJson: JSON.stringify(shots, null, 2), stage: 'shots' }))
      toast(`分镜已生成：${episodes.length} 集 / ${totalShots} 镜 / ${plan.totalTarget} 秒（${fmtSec(plan.totalTarget)}）`, 'ok')
      return true
    } catch (e) {
      setError(`分镜提示词生成失败：${errorText(e)}`)
      return false
    } finally {
      setBusy(false)
      setProgress('')
    }
  }

  /* ------------------------------ Stage 7：文本美学评审 + 低分自动重做 ------------------------------ */
  const reviewAesthetic = async (
    shots: DramaShots,
    cinema: DramaCinema,
    script: DramaScript,
    outline: DramaOutline
  ): Promise<DramaAestheticReport> => {
    const skill = await readPack([
      [SK.cinema, 'SKILL.md', 5000],
      [SK.cinema, '范式-三层结构.md', 3000],
      [SK.pipeline, 'references/shot-prompt-format.md', 7000]
    ])
    const episodes: DramaAestheticReport['episodes'] = []

    for (const ce of cinema.episodes) {
      const shotEp = shots.episodes.find((e) => e.no === ce.no)
      const scriptText = script.episodes.find((e) => e.no === ce.no)?.text ?? ''
      for (let start = 0; start < ce.shots.length; start += 6) {
        const plannedBatch = ce.shots.slice(start, start + 6)
        const payload = plannedBatch.map((cs) => {
          const h3 = shotEp?.shots.find((sh) => sh.id === cs.id)
          return {
            id: cs.id,
            seconds: cs.seconds,
            镜头语言: {
              title: cs.title,
              shotSize: cs.shotSize,
              camera: cs.camera,
              composition: cs.composition,
              focus: cs.focus,
              blocking: cs.blocking,
              action: cs.action,
              dialogue: cs.dialogue,
              transition: cs.transition,
              continuity: cs.continuity
            },
            asset_refs: h3?.asset_refs ?? [],
            H3提示词: h3?.prompt ?? ''
          }
        })

        const system = `${skill}\n\n你是 H3-Canvas 短剧工厂的独立美学评审。你评审的是“生成前文本”，不是已经渲染出的视频；只能判断提示词是否具体、可执行、有电影感，并预测它达到合格画面基准的概率。不要因为辞藻华丽就给高分，也不要要求口型、复杂手势或无法在 5–15 秒内完成的动作。\n${LANG_RULE}\n${JSON_ONLY}`
        const user = `评审第 ${ce.no} 集下列镜头。剧本仅用于核对动作/台词是否被准确表达：
${scriptText.slice(0, 12000)}

【本剧风格】${outline.genre ?? ''} / ${state.brief.style}；画幅 ${state.brief.aspect}
【待评镜头 JSON】
${JSON.stringify(payload)}

【评分维度】每项 0–100：
- visualSpecificity：可见主体、动作、环境、材质、光线是否具体，避免空泛形容词。
- compositionLight：景别、前后景、空间层次、光线、色彩和构图是否能形成合格画面。
- cameraMotivation：景别与运镜是否服务叙事，是否存在无意义炫技或模型难执行的复杂运镜。
- focusBlocking：镜头焦点/主要表演者、人物左右位置、参照物、朝向和简单走位是否明确。
- actionFeasibility：5–15 秒内动作和对白密度是否合理，是否塞了过多事件。
- continuity：与相邻镜头的动作、视线、站位、道具、服装和情绪是否承接。
- renderability：H3 六段式、<Subject>/<Picture>、时间码、资产引用和声音字段是否可被模型执行。

【输出 JSON】
{"episodes":[{"no":${ce.no},"shots":[{"id":"镜头ID","dimensions":{"visualSpecificity":0,"compositionLight":0,"cameraMotivation":0,"focusBlocking":0,"actionFeasibility":0,"continuity":0,"renderability":0},"hardVeto":false,"problems":["具体问题"],"rewriteDirectives":["下一轮必须怎么改，可执行、简短"]}]}]}

【硬规则】
1. 必须覆盖给定的 ${plannedBatch.length} 个 ID，不能新增或遗漏。
2. 出现焦点不明、站位互相矛盾、单镜事件严重超载、关键动作无时间顺序、台词与计划不一致、H3 结构无法解析等问题时，hardVeto=true。
3. rewriteDirectives 必须是能直接指导重写的动作句，例如“把中景改为过肩近景并明确苏苏在画面右侧”，不要写“提升质感”这类空话。
4. 只输出 JSON。`

        let accepted: DramaAestheticReport['episodes'][number]['shots'] | null = null
        let feedback: string[] = []
        for (let attempt = 0; attempt < 3; attempt += 1) {
          try {
            const raw = extractJson((await callLlm({
              system,
              user: `${user}${attempt ? `\n【上次输出问题，必须修正】\n- ${feedback.join('\n- ')}` : ''}`,
              json: true,
              temperature: 0.18,
              maxTokens: 12000
            })).text) as Record<string, unknown>
            const normalized = Array.isArray(raw.episodes)
              ? raw
              : { episodes: [{ no: ce.no, shots: Array.isArray(raw.shots) ? raw.shots : [] }] }
            const parsed = parseAestheticReport(JSON.stringify(normalized))
            const got = parsed.episodes.find((e) => e.no === ce.no)?.shots ?? []
            const ids = got.map((s) => s.id)
            const expected = plannedBatch.map((s) => s.id)
            if (got.length !== expected.length || expected.some((id, i) => ids[i] !== id)) {
              feedback = [`必须按顺序返回 ${expected.join('、')}`]
              continue
            }
            accepted = got
            break
          } catch (e) {
            feedback = [errorText(e)]
          }
        }
        if (!accepted) throw new Error(`第 ${ce.no} 集美学评审连续失败：${feedback.join('；')}`)
        episodes.push({ no: ce.no, shots: accepted })
      }
    }
    return { threshold: AESTHETIC_PASS_SCORE, dimFloor: AESTHETIC_DIM_FLOOR, episodes }
  }

  const repairFailedShots = async (
    shots: DramaShots,
    report: DramaAestheticReport,
    cinema: DramaCinema,
    script: DramaScript,
    outline: DramaOutline,
    assets: DramaAsset[]
  ): Promise<DramaShots> => {
    const skill = await readPack([
      [SK.script, 'SKILL.md', 5000],
      [SK.staging, 'SKILL.md', 4000],
      [SK.board, 'SKILL.md', 5000],
      [SK.pipeline, 'references/shot-prompt-format.md', 9000]
    ])
    const next: DramaShots = JSON.parse(JSON.stringify(shots)) as DramaShots
    const targetsByEp = new Map<number, Array<{ cs: CinemaShot; score: AestheticShotScore }>>()

    for (const ep of report.episodes) {
      const ce = cinema.episodes.find((e) => e.no === ep.no)
      if (!ce) continue
      for (const score of ep.shots.filter((s) => !s.pass)) {
        const cs = ce.shots.find((s) => s.id === score.id)
        if (!cs) continue
        const list = targetsByEp.get(ep.no) ?? []
        list.push({ cs, score })
        targetsByEp.set(ep.no, list)
      }
    }

    for (const [epNo, targets] of targetsByEp) {
      const ce = cinema.episodes.find((e) => e.no === epNo)
      if (!ce) continue
      const scriptText = script.episodes.find((e) => e.no === epNo)?.text ?? ''
      const assetBrief = JSON.stringify(assets.map((a) => ({ id: a.id, type: a.type, name: a.name })))

      for (let start = 0; start < targets.length; start += 3) {
        const batch = targets.slice(start, start + 3)
        const ids = batch.map((x) => x.cs.id)
        const currentPayload = batch.map(({ cs, score }) => {
          const old = next.episodes.find((e) => e.no === epNo)?.shots.find((sh) => sh.id === cs.id)
          return {
            镜头计划: cs,
            原H3提示词: old?.prompt ?? '',
            原资产引用: old?.asset_refs ?? [],
            美学问题: score.problems,
            必须修改: score.rewriteDirectives
          }
        })

        const system = `${skill}\n\n你是 H3-Canvas 分镜提示词修复器。只重写评审未通过的指定镜头，严格保持镜头 ID、顺序、秒数、资产 ID 和镜头语言锁定项；不得新增镜头。不要生成口型、具体手势或背景音乐。\n${LANG_RULE}\n${JSON_ONLY}`
        const user = `修复第 ${epNo} 集下列 ${batch.length} 个镜头。

【本集剧本】
${scriptText.slice(0, 18000)}
【资产清单】
${assetBrief}
【需要修复的镜头】
${JSON.stringify(currentPayload)}

【输出 JSON】
{"episodes":[{"no":${epNo},"shots":[{"id":"${ids[0]}","title":"标题","seconds":${batch[0]?.cs.seconds ?? 5},"asset_refs":["c1"],"prompt":"完整 H3 六段式提示词"}]}]}

【硬要求】
1. 只返回 ${ids.join('、')}，seconds 与镜头计划一致（5–15 整数）。
2. 针对“必须修改”逐条落实，但不能改动剧情事实、台词、角色关系和镜头时长。
3. prompt 必须包含 subject_definitions、summary、retention_analysis、detailed_description、overall_soundscape、non_diegetic_music，且 non_diegetic_music 固定为 N/A。
4. detailed_description 必须写清镜首站位、焦点人物、简单走位/动作时间顺序和镜尾承接；不要求口型和复杂手势。
5. 只输出 JSON。`

        try {
          const raw = extractJson((await callLlm({
            system,
            user,
            json: true,
            temperature: 0.42,
            maxTokens: 10000
          })).text)
          const repaired = parseShots(JSON.stringify(raw))
          const targetEp = next.episodes.find((e) => e.no === epNo)
          const repairedEp = repaired.episodes.find((e) => e.no === epNo)
          if (!targetEp || !repairedEp) continue

          for (const sh of repairedEp.shots) {
            const expected = batch.find((x) => x.cs.id === sh.id)?.cs
            const idx = targetEp.shots.findIndex((x) => x.id === sh.id)
            if (!expected || idx < 0 || sh.seconds !== expected.seconds) continue
            const refs = sh.asset_refs ?? []
            const hasCharacter = refs.some((id) => assets.find((a) => a.id === id)?.type === 'character')
            const problems = [
              ...shotPromptProblems(sh.prompt, refs.length > 0),
              ...shotBlockingProblems(sh.prompt, hasCharacter)
            ]
            if (problems.length) continue
            targetEp.shots[idx] = {
              ...targetEp.shots[idx],
              ...sh,
              id: expected.id,
              seconds: expected.seconds,
              prompt: withNoDiegeticMusic(sh.prompt)
            }
          }
        } catch {
          // 单批修复失败时保留原镜头，最终评审会继续标红，避免坏输出覆盖可用内容。
        }
      }
    }
    return next
  }

  const runAestheticGate = async (autoRepair: boolean): Promise<void> => {
    if (!previewOutline || !previewScript || !previewCinema || !previewAssets || !previewShots) return
    if (validation.errors.length) {
      setError('请先修复上方阻断错误，再进行美学评审。')
      return
    }
    setBusy(true)
    setError('')
    try {
      const outline = parseOutline(state.outlineJson)
      const script = parseScript(state.scriptJson)
      const cinema = parseCinema(state.cinemaJson)
      const assets = parseAssets(state.assetsJson)
      let currentShots = parseShots(state.shotsJson)
      let report = await reviewAesthetic(currentShots, cinema, script, outline)

      if (autoRepair) {
        for (let round = 1; round <= 2; round += 1) {
          const failedCount = report.episodes.reduce((n, e) => n + e.shots.filter((s) => !s.pass).length, 0)
          if (!failedCount) break
          setProgress(`美学评审有 ${failedCount} 镜未达 ${AESTHETIC_PASS_SCORE} 分，第 ${round}/2 轮自动重做…`)
          const repaired = await repairFailedShots(currentShots, report, cinema, script, outline, assets)
          const shotsJson = JSON.stringify(repaired, null, 2)
          currentShots = repaired
          setState((s) => ({ ...s, shotsJson }))
          report = await reviewAesthetic(currentShots, cinema, script, outline)
        }
      }

      const reportJson = JSON.stringify(report, null, 2)
      const shotsHash = hashText(JSON.stringify(currentShots, null, 2))
      setState((s) => ({ ...s, aestheticJson: reportJson, reviewHash: shotsHash, stage: 'verify' }))
      const failed = report.episodes.flatMap((e) => e.shots).filter((s) => !s.pass)
      if (failed.length) {
        setError(`仍有 ${failed.length} 个镜头未达到美学基准 ${AESTHETIC_PASS_SCORE} 分；可查看扣分项并手动修改，或再次运行自动重做。`)
      } else {
        toast(`美学评审通过：所有镜头均达到 ${AESTHETIC_PASS_SCORE} 分基准`, 'ok')
      }
    } catch (e) {
      setError(`美学评审失败：${errorText(e)}`)
    } finally {
      setBusy(false)
      setProgress('')
    }
  }

  /* ------------------------------ Stage 8：确认并铺到画布 ------------------------------ */
  const deploy = async (options: { ignoreAestheticFailures?: boolean } = {}): Promise<void> => {
    try {
      const outline = parseOutline(state.outlineJson)
      parseScript(state.scriptJson)
      const cinema = parseCinema(state.cinemaJson)
      const assets = parseAssets(state.assetsJson)
      const shots = parseShots(state.shotsJson)
      for (const ep of shots.episodes) {
        const ce = cinema.episodes.find((e) => e.no === ep.no)
        if (!ce) throw new Error(`第 ${ep.no} 集缺少镜头语言计划。`)
        if (ep.shots.length !== ce.shots.length) throw new Error(`第 ${ep.no} 集镜头数与镜头语言阶段不一致，请重新生成分镜提示词。`)
        ep.shots.forEach((sh, j) => {
          const cs = ce.shots[j]
          if (!cs || sh.id !== cs.id || sh.seconds !== cs.seconds) {
            throw new Error(`${sh.id} 的 ID/时长与镜头语言计划不一致，请回到校验阶段查看。`)
          }
        })
      }
      if (!previewAesthetic || state.reviewHash !== hashText(state.shotsJson)) {
        throw new Error('请先在「校验」阶段运行美学评审；分镜被修改后需要重新评审。')
      }
      const aestheticFailed = previewAesthetic.episodes.flatMap((e) => e.shots).filter((s) => !s.pass)
      if (aestheticFailed.length && !options.ignoreAestheticFailures) {
        throw new Error(`仍有 ${aestheticFailed.length} 个镜头未通过美学基准；可自动重做、手动修改后重新评审，或选择保留评分强制继续。`)
      }
      const fmtProblems: string[] = []
      for (const ep of shots.episodes) {
        for (const sh of ep.shots) {
          for (const pr of shotPromptProblems(sh.prompt, (sh.asset_refs?.length ?? 0) > 0)) fmtProblems.push(`${sh.id}：${pr}`)
        }
      }
      if (fmtProblems.length) {
        throw new Error(`分镜提示词格式不合格（已阻止铺到画布）：${fmtProblems.slice(0, 4).join('；')}。请回到「④ 分镜提示词」按 shot-prompt-format.md 修正 JSON 或点「重新生成本阶段」`)
      }
      const briefPlan = dramaDurationPlan(state.brief)
      const planProblems = briefPlan.feasible ? dramaShotsPlanProblems(shots, briefPlan) : [briefPlan.problem]
      if (planProblems.length) {
        throw new Error(`分镜集数/镜头数/时长不符合简报（已阻止铺到画布）：${planProblems.slice(0, 4).join('；')}。请在「④ 分镜提示词」修正 JSON 或点「重新生成本阶段」`)
      }
      const g = buildDramaGraphOp(state.brief, outline, assets, shots)
      checkGraphSize(g)
      setBusy(true)
      setError('')
      const res = await onApply([g.op])
      const report = `已铺到画布：${g.nodeCount} 个节点（资产图 ${assets.length} 张 + 分镜视频 ${g.nodeCount - assets.length} 个），${g.edgeCount} 条引用连线；指令应用 ${res.applied} 条${res.errors.length ? `，跳过/错误 ${res.errors.length} 条` : ''}。`
      const notes = [
        ...(options.ignoreAestheticFailures && aestheticFailed.length
          ? [`已保留美学评分结果并强制继续：${aestheticFailed.length} 个镜头未达到建议基准。`]
          : []),
        ...g.warnings,
        ...g.errors,
        ...res.errors
      ]
      setState((s) => ({ ...s, stage: 'done', report: report + (notes.length ? `\n${notes.join('\n')}` : '') }))
      toast('已把资产图 + 分镜节点铺到画布，请先跑资产图再跑分镜视频', 'ok')
    } catch (e) {
      setError(`铺到画布失败：${errorText(e)}`)
    } finally {
      setBusy(false)
    }
  }

  /** 导出「④ 分镜提示词」的 JSON 到默认目录（文档\H3-Canvas\storyboards），多分镜工作台导入默认也从这里打开 */
  const exportShotsJson = async (): Promise<void> => {
    if (!previewShots) {
      toast('分镜 JSON 格式有误，请先修正后再导出', 'warn')
      return
    }
    try {
      const dir = await window.api.system.storyboardDir()
      const rawName = (state.brief.idea || '短剧').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 32) || '短剧'
      const selected = await window.api.system.saveFile({
        defaultPath: `${dir}\\${rawName}-分镜-${Date.now()}.json`,
        filters: [{ name: '分镜 JSON', extensions: ['json'] }]
      })
      if (!selected) return
      const ok = await window.api.system.writeText(selected, JSON.stringify(previewShots, null, 2))
      if (!ok) throw new Error('写入失败')
      toast(`已导出分镜 JSON：${selected}`, 'ok')
    } catch (e) {
      toast(`导出分镜 JSON 失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    }
  }

  const rerunMissingCoverage = async (): Promise<void> => {
    if (busy || !previewOutline || !previewScript || !previewAssets || !previewShots) return
    const usedAssetIds = new Set(previewShots.episodes.flatMap((ep) => ep.shots.flatMap((sh) => sh.asset_refs ?? [])))
    const missing = previewAssets.filter((a) => !usedAssetIds.has(a.id))
    if (!missing.length) {
      toast('当前资产都已被分镜引用', 'ok')
      return
    }
    const cinema = await runCinema(previewOutline, previewScript, missing)
    if (!cinema) return
    await runShots(previewOutline, previewAssets, previewScript, cinema, missing)
  }

  /* ------------------------------ 编辑中的摘要 ------------------------------ */
  const previewOutline = useMemo(() => safeOutline(state.outlineJson), [state.outlineJson])
  const previewScript = useMemo(() => safeScript(state.scriptJson), [state.scriptJson])
  const previewCinema = useMemo(() => safeCinema(state.cinemaJson), [state.cinemaJson])
  const previewAssets = useMemo(() => safeAssets(state.assetsJson), [state.assetsJson])
  const previewShots = useMemo(() => safeShots(state.shotsJson), [state.shotsJson])
  const previewAesthetic = useMemo(() => safeAesthetic(state.aestheticJson), [state.aestheticJson])
  const reviewCurrent = Boolean(previewAesthetic && state.reviewHash === hashText(state.shotsJson))
  const failedAestheticShots = useMemo(() => {
    if (!previewAesthetic || !reviewCurrent) return [] as AestheticShotScore[]
    return previewAesthetic.episodes.flatMap((e) => e.shots.filter((s) => !s.pass))
  }, [previewAesthetic, reviewCurrent])
  const aestheticReady = reviewCurrent && Boolean(previewAesthetic) && failedAestheticShots.length === 0
  const shotStats = useMemo(() => {
    if (!previewShots) return null
    const shots = previewShots.episodes.reduce((a, e) => a + e.shots.length, 0)
    const secs = previewShots.episodes.map((e) => e.shots.reduce((a, s) => a + (s.seconds || 0), 0))
    let edges = 0
    let warns: string[] = []
    const fmtWarns: string[] = []
    for (const ep of previewShots.episodes) {
      for (const sh of ep.shots) {
        const ps = shotPromptProblems(sh.prompt, (sh.asset_refs?.length ?? 0) > 0)
        if (ps.length) fmtWarns.push(`分镜 ${sh.id} 提示词格式：${ps[0]}`)
      }
    }
    const briefPlan = dramaDurationPlan(state.brief)
    const planWarns = briefPlan.feasible
      ? dramaShotsPlanProblems(previewShots, briefPlan).map((w) => `时长/镜头数：${w}`)
      : [`时长预算无法满足：${briefPlan.problem}`]
    const allWarns = [...planWarns, ...fmtWarns]
    if (previewOutline && previewAssets) {
      try {
        const g = buildDramaGraphOp(state.brief, previewOutline, previewAssets, previewShots)
        edges = g.edgeCount
        warns = [...g.warnings, ...g.errors, ...allWarns]
      } catch (e) {
        warns = [errorText(e), ...allWarns]
      }
    } else {
      warns = allWarns
    }
    const usedAssetIds = new Set(previewShots.episodes.flatMap((ep) => ep.shots.flatMap((sh) => sh.asset_refs ?? [])))
    const unusedAssets = (previewAssets ?? []).filter((a) => !usedAssetIds.has(a.id))
    return { eps: previewShots.episodes.length, shots, secs, edges, warns, unusedAssets }
  }, [previewShots, previewOutline, previewAssets, state.brief])

  const validation = useMemo(() => {
    const errors: string[] = []
    const warnings: string[] = []
    if (!previewOutline) errors.push('大纲 JSON 无效，请回到大纲阶段修正。')
    if (!previewScript) errors.push('剧本缺失或 JSON 无效，请完成剧本阶段。')
    if (!previewCinema) errors.push('镜头语言计划缺失或 JSON 无效，请完成镜头语言阶段。')
    if (!previewAssets) errors.push('资产提示词缺失或 JSON 无效，请完成资产阶段。')
    if (!previewShots) errors.push('H3 分镜提示词缺失或 JSON 无效，请完成分镜提示词阶段。')
    if (!previewOutline || !previewScript || !previewCinema || !previewAssets || !previewShots) return { errors, warnings }

    const plan = dramaDurationPlan(state.brief)
    if (!plan.feasible) errors.push(plan.problem)
    for (const p of dramaShotsPlanProblems(previewShots, plan)) errors.push(p)

    for (const ep of previewOutline.episodes) {
      if (!previewScript.episodes.some((e) => e.no === ep.no && e.text.trim())) errors.push(`缺少第 ${ep.no} 集剧本正文。`)
      if (!previewCinema.episodes.some((e) => e.no === ep.no && e.shots.length)) errors.push(`缺少第 ${ep.no} 集镜头语言计划。`)
    }

    const assetIds = new Set(previewAssets.map((a) => a.id))
    for (const ce of previewCinema.episodes) {
      let sum = 0
      for (const s of ce.shots) {
        sum += s.seconds
        if (!Number.isInteger(s.seconds) || s.seconds < 5 || s.seconds > 15) errors.push(`镜头语言 ${s.id} 时长必须是 5–15 秒。`)
        if (!s.shotSize || !s.camera || !s.composition || !s.focus || !s.action) errors.push(`镜头语言 ${s.id} 缺少景别/运镜/构图/焦点/动作。`)
      }
      const budget = plan.episodeBudgets[ce.no - 1]
      if (budget != null && sum !== budget) errors.push(`第 ${ce.no} 集镜头语言总时长 ${sum} 秒，应为 ${budget} 秒。`)
    }

    for (const ep of previewShots.episodes) {
      const cinemaEp = previewCinema.episodes.find((e) => e.no === ep.no)
      if (!cinemaEp) {
        errors.push(`分镜包含未知第 ${ep.no} 集。`)
        continue
      }
      if (ep.shots.length !== cinemaEp.shots.length) {
        errors.push(`第 ${ep.no} 集 H3 分镜数 ${ep.shots.length} 与镜头语言 ${cinemaEp.shots.length} 不一致。`)
      }
      ep.shots.forEach((sh, j) => {
        const cs = cinemaEp.shots[j]
        if (cs && sh.id !== cs.id) errors.push(`第 ${ep.no} 集第 ${j + 1} 镜 ID 应为 ${cs.id}，当前为 ${sh.id}。`)
        if (cs && sh.seconds !== cs.seconds) errors.push(`${sh.id} 时长 ${sh.seconds}s 与镜头语言 ${cs.seconds}s 不一致。`)
        const refs = sh.asset_refs ?? []
        if (previewAssets.length > 0 && refs.length === 0) errors.push(`${sh.id} 未引用任何资产。`)
        for (const id of refs) if (!assetIds.has(id)) errors.push(`${sh.id} 引用未知资产 ${id}。`)
        for (const p of shotPromptProblems(sh.prompt, refs.length > 0)) errors.push(`${sh.id}：${p}`)
        const hasCharacter = refs.some((id) => previewAssets.find((a) => a.id === id)?.type === 'character')
        for (const p of shotBlockingProblems(sh.prompt, hasCharacter)) errors.push(`${sh.id}：${p}`)
      })
    }

    try {
      const g = buildDramaGraphOp(state.brief, previewOutline, previewAssets, previewShots)
      errors.push(...g.errors)
      warnings.push(...g.warnings)
    } catch (e) {
      errors.push(errorText(e))
    }
    return { errors: [...new Set(errors)].slice(0, 80), warnings: [...new Set(warnings)].slice(0, 80) }
  }, [previewOutline, previewScript, previewCinema, previewAssets, previewShots, state.brief])

  const close = (): void => {
    // 生成中也允许关闭：父组件只隐藏面板、不卸载实例，LLM 请求和阶段状态继续保留。
    onClose()
  }

  return (
    <div
      className="fixed inset-0 z-[95] flex items-center justify-center bg-black/65 p-4"
      onPointerDown={(e) => e.stopPropagation()}
      onDrop={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
    >
      <div className="flex h-[660px] w-[660px] max-w-[96vw] flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#141418] text-white shadow-2xl">
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-white/[0.06] px-3">
          <span className="flex h-6 w-6 items-center justify-center rounded-full bg-gradient-to-br from-[#7C5CFF] to-[#4DF2C8] text-black">
            <span className="text-[12px]">剧</span>
          </span>
          <span className="text-[13px] font-medium">短剧工厂</span>
          <span className="text-[10.5px] text-white/35">简报 → 大纲 → 剧本 → 镜头语言 → 资产 → 分镜 → 校验 → 画布</span>
          <button
            className="ml-auto rounded-md px-2 py-1 text-[11px] text-white/55 hover:bg-white/8 hover:text-white"
            onClick={close}
            title={busy ? '关闭后任务继续在后台运行，完成后 AI 球会提醒' : '关闭短剧工厂'}
          >
            {busy ? '后台运行并关闭' : '关闭'}
          </button>
        </div>
        <div className="flex shrink-0 items-center gap-1 border-b border-white/[0.06] px-3 py-1.5 text-[10px]">
          {STEPS.map(([k, label], i) => (
            <React.Fragment key={k}>
              <span
                className={`rounded px-1.5 py-0.5 ${
                  i === stageIdx ? 'bg-[#4df2c8]/15 text-[#4df2c8]' : i < stageIdx || state.stage === 'done' ? 'cursor-pointer text-white/45 hover:bg-white/8 hover:text-white/75' : 'text-white/20'
                }`}
                onClick={() => {
                  if (!busy && (i < stageIdx || state.stage === 'done')) setState((s) => ({ ...s, stage: k }))
                }}
              >
                {label}
              </span>
              {i < STEPS.length - 1 ? <span className="text-white/15">→</span> : null}
            </React.Fragment>
          ))}
        </div>

        <div className="scroll-area min-h-0 flex-1 space-y-2.5 overflow-y-auto px-3 py-3 text-[12px] leading-relaxed">
          {error ? (
            <div className="rounded-lg border border-rose-400/25 bg-rose-400/[0.06] px-2.5 py-1.5 text-[11px] leading-relaxed text-rose-200/90">
              {error}
            </div>
          ) : null}
          {busy ? (
            <div className="rounded-lg border border-[#4df2c8]/20 bg-[#4df2c8]/[0.05] px-2.5 py-1.5 text-[11.5px] text-[#8ff5dd]">
              {progress || '模型生成中……长剧本 / 多集分镜可能需要数分钟；可点右上角“后台运行并关闭”，完成后 AI 球会提醒。'}
            </div>
          ) : null}

          {state.stage === 'brief' && !busy ? (
            <>
              <div className="text-white/50">
                填一份简报，流水线会分阶段产出：<span className="text-white/75">大纲</span> → <span className="text-white/75">剧本</span> → <span className="text-white/75">镜头语言计划</span> →{' '}
                <span className="text-white/75">资产提示词</span> → <span className="text-white/75">H3 分镜提示词</span> → <span className="text-white/75">校验并铺到画布</span>。每阶段都会停下让你审阅和修改 JSON。
              </div>
              {attachment ? (
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[#4df2c8]/25 bg-[#4df2c8]/[0.06] px-2.5 py-1.5 text-[11px] text-white/70">
                  <span className="rounded bg-[#4df2c8]/15 px-1.5 py-0.5 text-[10px] text-[#4df2c8]">已识别 Agent 附件</span>
                  <span className="text-white/85">{attachment.title}</span>
                  <span className="text-white/40">
                    {attachment.chars ?? 0} 字 · 本地切分 {attachment.shots.length} 镜
                  </span>
                  <label className="ml-auto flex cursor-pointer items-center gap-1 text-white/60">
                    <input
                      type="checkbox"
                      checked={state.useAttachment !== false}
                      onChange={(e) => setState((s) => ({ ...s, useAttachment: e.target.checked }))}
                    />
                    作为故事素材
                  </label>
                </div>
              ) : (
                <div className="rounded-lg border border-white/8 bg-white/[0.03] px-2.5 py-1.5 text-[10.5px] leading-relaxed text-white/35">
                  也可以不粘贴：在 Agent 面板点「附件」上传剧本（或把 md / txt 拖进 Agent 面板），上传后这里会自动识别附件内容；超过 20,000 字会自动分段压缩成保真素材摘要。
                </div>
              )}
              <label className="block text-[11px] text-white/45">
                故事想法 / 梗概 / 剧本片段（有附件、且勾了「作为故事素材」时可留空）
                <textarea
                  className="mt-1 h-32 w-full resize-y rounded-lg border border-white/10 bg-black/30 p-2 text-[12px] leading-[1.6] text-white/85 outline-none focus:border-[#4df2c8]/40"
                  placeholder="例：被退婚的边疆女将军回到长安，发现未婚夫与继妹早有私情……；或直接粘贴你已有的大纲/剧本片段。"
                  value={state.brief.idea}
                  onChange={(e) => upBrief({ idea: e.target.value })}
                />
              </label>
              <div className="grid grid-cols-3 gap-2">
                <label className="block text-[11px] text-white/45">
                  题材赛道（可空）
                  <input className={`${FIELD} mt-1`} placeholder="自动判断" value={state.brief.genre} onChange={(e) => upBrief({ genre: e.target.value })} />
                </label>
                <label className="block text-[11px] text-white/45">
                  集数（1–20，可直接输入数字）
                  <BriefNumberInput
                    value={state.brief.episodes}
                    min={1}
                    max={20}
                    onCommit={(n) => upBrief({ episodes: n })}
                  />
                </label>
                <label className="block text-[11px] text-white/45">
                  每集镜头数上限（3–24；最终按 5–15 秒/镜编排）
                  <BriefNumberInput
                    value={state.brief.shotsPerEpisode}
                    min={3}
                    max={24}
                    onCommit={(n) => upBrief({ shotsPerEpisode: n })}
                  />
                </label>
                <label className="block text-[11px] text-white/45">
                  单集时长档（按每集计）
                  <select className={`${FIELD} mt-1`} value={state.brief.durationMode} onChange={(e) => upBrief({ durationMode: e.target.value as DramaBrief['durationMode'] })}>
                    <option value="standard">{DRAMA_TIER_RANGES.standard.label}</option>
                    <option value="long">{DRAMA_TIER_RANGES.long.label}</option>
                    <option value="manju">{DRAMA_TIER_RANGES.manju.label}</option>
                  </select>
                </label>
                <label className="block text-[11px] text-white/45">
                  成片总时长目标（秒，留空自动）
                  <BriefNumberInput
                    value={Number(state.brief.targetSeconds || 0)}
                    min={3}
                    max={7200}
                    allowZero
                    placeholder="自动（按档位×集数）"
                    onCommit={(n) => upBrief({ targetSeconds: n })}
                  />
                </label>
                <label className="block text-[11px] text-white/45">
                  画幅
                  <select className={`${FIELD} mt-1`} value={state.brief.aspect} onChange={(e) => upBrief({ aspect: e.target.value })}>
                    <option value="9:16">9:16（竖屏短剧）</option>
                    <option value="16:9">16:9（横屏）</option>
                    <option value="3:4">3:4</option>
                    <option value="1:1">1:1</option>
                  </select>
                </label>
                <label className="col-span-3 text-[11px] text-white/45">
                  风格 / 受众补充
                  <input className={`${FIELD} mt-1`} placeholder="如：古装、强反转、女频" value={state.brief.style} onChange={(e) => upBrief({ style: e.target.value })} />
                </label>
              </div>
              {(() => {
                const p = dramaDurationPlan(state.brief)
                const totalSlot = `${fmtSec(p.totalTarget)}（${p.totalTarget} 秒）`
                return (
                  <div
                    className={`rounded-lg border px-2.5 py-1.5 text-[10.5px] leading-relaxed ${
                      p.feasible
                        ? p.outsideTier
                          ? 'border-amber-400/25 bg-amber-400/[0.06] text-amber-200/85'
                          : 'border-[#35e6c2]/20 bg-[#35e6c2]/[0.05] text-white/55'
                        : 'border-rose-400/30 bg-rose-400/[0.06] text-rose-200/90'
                    }`}
                  >
                    {p.feasible ? (
                      <>
                        <b>时长预算：</b>
                        {p.explicitTotal
                          ? `成片总目标 ${p.totalTarget} 秒（${fmtSec(p.totalTarget)}），平均每集约 ${Math.round(p.perEpisodeTarget)} 秒；`
                          : `${DRAMA_TIER_RANGES[state.brief.durationMode].label}${p.autoClamped ? `（每集上限 ${p.shotsMax} 镜最多 ${p.shotsMax * 15} 秒，自动取 ${p.perEpisodeTarget} 秒/集）` : ''}；`}
                        共 ${p.episodes} 集，建议约 ${p.shotsPerEpisode} 镜/集；镜头语言阶段会按每镜 <b>5–15 秒</b>最终锁定镜头数与秒数，成片总长 <b>{totalSlot}</b>。
                        {p.outsideTier ? ` 当前每集约 ${Math.round(p.perEpisodeTarget)} 秒不在所选档位 ${p.tierMin}–${p.tierMax} 秒/集内，生成会按你填写的总时长执行；想贴合档位可调整总时长、集数或档位。` : ''}
                      </>
                    ) : (
                      <>
                        <b>时长预算无法满足：</b>
                        {p.problem}
                      </>
                    )}
                  </div>
                )
              })()}
              <div className="flex items-center gap-2 pt-1">
                <button className={BTN_PRIMARY} disabled={busy} onClick={() => void runOutline()}>
                  生成大纲 →
                </button>
                {!llmReady(config) ? <span className="text-[11px] text-amber-200/80">先到 设置 → 模型 API 配置接口地址与模型</span> : null}
                <span className="ml-auto text-[10px] text-white/25">产物自动保存在本机项目记录里</span>
              </div>
            </>
          ) : null}

          {state.stage === 'outline' ? (
            <>
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-white/45">
                <span className="text-white/75">{previewOutline?.title || '（大纲 JSON）'}</span>
                {previewOutline ? (
                  <span>
                    角色 {previewOutline.characters.length} · 场景 {previewOutline.scenes.length} · 道具 {previewOutline.props?.length ?? 0} · 分集 {previewOutline.episodes.length}
                  </span>
                ) : (
                  <span className="text-amber-300/80">JSON 格式有误，修正后再确认</span>
                )}
              </div>
              <textarea className={`${TA} h-[360px]`} spellCheck={false} value={state.outlineJson} onChange={(e) => setState((s) => ({ ...s, outlineJson: e.target.value }))} />
              <div className="flex flex-wrap gap-2">
                <button
                  className={BTN_PRIMARY}
                  disabled={busy || !previewOutline}
                  onClick={() => setState((s) => ({ ...s, stage: 'script' }))}
                >
                  确认大纲 → 剧本阶段
                </button>
                <button className={BTN_GHOST} disabled={busy} onClick={() => void runOutline()}>
                  重新生成大纲
                </button>
                <button className={BTN_GHOST} disabled={busy} onClick={() => setState((s) => ({ ...s, stage: 'brief' }))}>
                  ← 改简报
                </button>
              </div>
            </>
          ) : null}

          {state.stage === 'script' ? (
            <>
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-white/45">
                <span className="text-white/75">剧本</span>
                {previewScript ? (
                  <span>{previewScript.episodes.length} 集 · {previewScript.episodes.reduce((n, e) => n + e.text.length, 0)} 字</span>
                ) : state.scriptJson.trim() ? (
                  <span className="text-amber-300/80">内容无法识别；可直接保留纯文本，或以 {'{"episodes":[...]}'} JSON 格式粘贴</span>
                ) : (
                  <span className="text-white/35">尚未生成或粘贴剧本</span>
                )}
                {attachment ? <span className="rounded bg-[#4df2c8]/10 px-1.5 py-0.5 text-[10px] text-[#8ff5dd]">可导入附件原文：{attachment.title}</span> : null}
              </div>
              <textarea
                className={`${TA} h-[380px]`}
                spellCheck={false}
                placeholder="可直接粘贴剧本文本；也可以使用 JSON：{&quot;episodes&quot;:[{&quot;no&quot;:1,&quot;title&quot;:&quot;...&quot;,&quot;text&quot;:&quot;...&quot;}]}"
                value={state.scriptJson}
                onChange={(e) => setState((s) => ({ ...s, scriptJson: e.target.value }))}
              />
              <div className="flex flex-wrap gap-2">
                {previewScript ? (
                  <button
                    className={BTN_PRIMARY}
                    disabled={busy || !previewOutline}
                    onClick={() => {
                      const script = parseScript(state.scriptJson)
                      setState((s) => ({ ...s, scriptJson: JSON.stringify(script, null, 2), stage: 'cinema' }))
                    }}
                  >
                    确认剧本 → 镜头语言
                  </button>
                ) : null}
                <button
                  className={previewScript ? BTN_GHOST : BTN_PRIMARY}
                  disabled={busy || !previewOutline}
                  onClick={() => void runScript(parseOutline(state.outlineJson))}
                >
                  {previewScript ? '重新 AI 生成剧本' : '用短剧工厂生成剧本'}
                </button>
                {attachment ? (
                  <button className={BTN_GHOST} disabled={busy} onClick={() => void importAttachmentScript()}>
                    导入上传剧本原文
                  </button>
                ) : null}
                <button className={BTN_GHOST} disabled={busy} onClick={() => setState((s) => ({ ...s, stage: 'outline' }))}>
                  ← 返回大纲
                </button>
              </div>
              <div className="text-[10px] leading-relaxed text-white/25">
                有完整剧本时优先导入原文；没有上传剧本时，再使用内置短剧工厂按大纲生成。后续镜头语言会锁定镜头数量、顺序和 5–15 秒时长。
              </div>
            </>
          ) : null}

          {state.stage === 'cinema' ? (
            <>
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-white/45">
                <span className="text-white/75">镜头语言</span>
                {previewCinema ? (
                  <span>
                    {previewCinema.episodes.length} 集 · {previewCinema.episodes.reduce((n, e) => n + e.shots.length, 0)} 镜 ·{' '}
                    {previewCinema.episodes.map((e) => e.shots.reduce((n, s) => n + s.seconds, 0)).join(' / ')} 秒
                  </span>
                ) : state.cinemaJson.trim() ? (
                  <span className="text-amber-300/80">镜头计划 JSON 格式有误，可修正后确认，或重新生成</span>
                ) : (
                  <span className="text-white/35">尚未生成镜头语言计划</span>
                )}
              </div>
              <textarea
                className={`${TA} h-[380px]`}
                spellCheck={false}
                placeholder="镜头语言阶段会输出每镜 ID、秒数、景别、运镜、构图、焦点、站位、动作和衔接；也可直接粘贴符合结构的 JSON。"
                value={state.cinemaJson}
                onChange={(e) => setState((s) => ({ ...s, cinemaJson: e.target.value }))}
              />
              <div className="flex flex-wrap gap-2">
                {previewCinema ? (
                  <button
                    className={BTN_PRIMARY}
                    disabled={busy || !previewScript || !previewOutline}
                    onClick={() => setState((s) => ({ ...s, stage: 'assets' }))}
                  >
                    确认镜头计划 → 资产提示词
                  </button>
                ) : null}
                <button
                  className={previewCinema ? BTN_GHOST : BTN_PRIMARY}
                  disabled={busy || !previewOutline || !previewScript}
                  onClick={() => void runCinema(parseOutline(state.outlineJson), parseScript(state.scriptJson))}
                >
                  {previewCinema ? '重新编排镜头语言' : '生成镜头语言'}
                </button>
                <button className={BTN_GHOST} disabled={busy} onClick={() => setState((s) => ({ ...s, stage: 'script' }))}>
                  ← 返回剧本
                </button>
              </div>
              <div className="text-[10px] leading-relaxed text-white/25">
                此阶段决定景别、构图、运镜、焦点、初始站位、简单走位、动作因果和镜头衔接；不生成口型、复杂手势或 H3 六段式提示词。
              </div>
            </>
          ) : null}

          {state.stage === 'assets' ? (
            <>
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-white/45">
                <span className="text-white/75">资产提示词</span>
                {previewAssets ? (
                  previewAssets.map((a) => (
                    <span key={a.id} className="rounded bg-white/8 px-1.5 py-0.5 text-[10px] text-white/60">
                      {a.id} · {a.type === 'character' ? '角色' : a.type === 'scene' ? '场景' : '道具'} · {a.name}
                    </span>
                  ))
                ) : state.assetsJson.trim() ? (
                  <span className="text-amber-300/80">资产 JSON 格式有误，可修正后重试，或重新生成</span>
                ) : (
                  <span className="text-white/35">尚未生成资产提示词</span>
                )}
              </div>
              <textarea
                className={`${TA} h-[360px]`}
                spellCheck={false}
                placeholder="资产阶段会生成角色三视图/面部特写/画风、场景五段式和道具提示词；也可直接粘贴 JSON。"
                value={state.assetsJson}
                onChange={(e) => setState((s) => ({ ...s, assetsJson: e.target.value }))}
              />
              <div className="flex flex-wrap gap-2">
                {previewAssets ? (
                  <button
                    className={BTN_PRIMARY}
                    disabled={busy || !previewOutline || !previewScript || !previewCinema}
                    onClick={() =>
                      void runShots(
                        parseOutline(state.outlineJson),
                        parseAssets(state.assetsJson),
                        parseScript(state.scriptJson),
                        parseCinema(state.cinemaJson)
                      )
                    }
                  >
                    确认资产 → 按镜头计划生成分镜
                  </button>
                ) : null}
                <button
                  className={previewAssets ? BTN_GHOST : BTN_PRIMARY}
                  disabled={busy || !previewOutline}
                  onClick={() => void runAssets(parseOutline(state.outlineJson))}
                >
                  {previewAssets ? '重新生成资产' : '生成资产提示词'}
                </button>
                <button className={BTN_GHOST} disabled={busy} onClick={() => setState((s) => ({ ...s, stage: 'cinema' }))}>
                  ← 返回镜头语言
                </button>
              </div>
            </>
          ) : null}

          {state.stage === 'shots' ? (
            <>
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-white/45">
                <span className="text-white/75">分镜提示词</span>
                {shotStats ? (
                  <span>
                    {shotStats.eps} 集 · {shotStats.shots} 镜 · 每集时长约 {shotStats.secs.join(' / ')} 秒 · 引用连线 {shotStats.edges} 条
                  </span>
                ) : state.shotsJson.trim() ? (
                  <span className="text-amber-300/80">分镜 JSON 格式有误，可修正后重试，或重新生成</span>
                ) : (
                  <span className="text-white/35">尚未生成分镜提示词</span>
                )}
              </div>
              {shotStats && shotStats.warns.length > 0 ? (
                <div className="space-y-0.5 rounded-lg border border-amber-400/25 bg-amber-400/[0.06] px-2.5 py-1.5 text-[10.5px] leading-relaxed text-amber-200/85">
                  {shotStats.warns.map((w, i) => (
                    <div key={i}>⚠ {w}</div>
                  ))}
                </div>
              ) : null}
              <textarea
                className={`${TA} h-[380px]`}
                spellCheck={false}
                placeholder="分镜阶段会按镜头语言锁定的 ID、顺序和秒数生成 H3 六段式提示词；也可直接粘贴 JSON。"
                value={state.shotsJson}
                onChange={(e) => setState((s) => ({ ...s, shotsJson: e.target.value }))}
              />
              <div className="flex flex-wrap gap-2">
                {shotStats ? (
                  <button className={BTN_PRIMARY} disabled={busy || validation.errors.length > 0} onClick={() => setState((s) => ({ ...s, stage: 'verify' }))}>
                    确认分镜 → 进入校验
                  </button>
                ) : null}
                <button
                  className={shotStats ? BTN_GHOST : BTN_PRIMARY}
                  disabled={busy || !previewOutline || !previewAssets || !previewScript || !previewCinema}
                  onClick={() =>
                    void runShots(
                      parseOutline(state.outlineJson),
                      parseAssets(state.assetsJson),
                      parseScript(state.scriptJson),
                      parseCinema(state.cinemaJson)
                    )
                  }
                >
                  {shotStats ? '重新生成分镜' : '按镜头计划生成分镜'}
                </button>
                {shotStats?.unusedAssets.length ? (
                  <button
                    className={`${BTN_GHOST} border-amber-400/30 text-amber-200/90 hover:bg-amber-400/10`}
                    disabled={busy || !previewOutline || !previewScript || !previewAssets || !previewShots}
                    onClick={() => void rerunMissingCoverage()}
                    title="把未引用资产作为遗漏剧情核对项，重新编排镜头语言并按新计划生成分镜"
                  >
                    补排 {shotStats.unusedAssets.length} 个遗漏资产并重生成
                  </button>
                ) : null}
                <button className={BTN_GHOST} disabled={busy || !shotStats} onClick={() => void exportShotsJson()} title="导出当前分镜 JSON 到默认目录（文档\\H3-Canvas\\storyboards），多分镜工作台导入默认也从这里打开">
                  导出分镜 JSON
                </button>
                <button className={BTN_GHOST} disabled={busy} onClick={() => setState((s) => ({ ...s, stage: 'assets' }))}>
                  ← 返回资产
                </button>
              </div>
              <div className="text-[10px] leading-relaxed text-white/25">
                铺到画布只创建节点 / 提示词 / 连线 / 编组，不会自动触发生成：先在画布上点「运行」把资产图跑出来，再运行分镜视频节点，这样上游参考图才有素材可用。
              </div>
            </>
          ) : null}

          {state.stage === 'verify' ? (
            <>
              <div className={`rounded-lg border px-2.5 py-2 text-[11.5px] leading-relaxed ${validation.errors.length ? 'border-rose-400/25 bg-rose-400/[0.06] text-rose-200/90' : 'border-emerald-400/25 bg-emerald-400/[0.06] text-emerald-200/90'}`}>
                {validation.errors.length ? `格式/结构校验发现 ${validation.errors.length} 个阻断问题。` : '格式、时长、镜头 ID、资产引用、站位和画布图结构已通过；还需通过生成前文本美学评审。'}
              </div>

              {validation.errors.length ? (
                <div className="max-h-36 space-y-1 overflow-y-auto rounded-lg border border-rose-400/20 bg-rose-400/[0.04] p-2.5 text-[11px] leading-relaxed">
                  {validation.errors.map((e, i) => <div key={i} className="text-rose-200/85">✕ {e}</div>)}
                </div>
              ) : null}

              {validation.warnings.length ? (
                <div className="max-h-28 space-y-1 overflow-y-auto rounded-lg border border-amber-400/20 bg-amber-400/[0.05] p-2.5 text-[11px] leading-relaxed">
                  {validation.warnings.map((w, i) => <div key={i} className="text-amber-200/85">⚠ {w}</div>)}
                </div>
              ) : null}

              <div className="rounded-lg border border-[#7c5cff]/25 bg-[#7c5cff]/[0.07] px-2.5 py-2 text-[11px] leading-relaxed text-white/70">
                <div className="flex flex-wrap items-center gap-2">
                  <b className="text-white/90">文本美学预测分</b>
                  <span>基准 {AESTHETIC_PASS_SCORE} 分，单项不得低于 {AESTHETIC_DIM_FLOOR} 分；这是生成前提示词可成片性评分，不等同真实视频成片质量。</span>
                </div>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button className={BTN_PRIMARY} disabled={busy || validation.errors.length > 0} onClick={() => void runAestheticGate(true)}>
                    {previewAesthetic ? '重新评审并自动重做低分镜' : '运行美学评审并自动重做'}
                  </button>
                  <button className={BTN_GHOST} disabled={busy || validation.errors.length > 0} onClick={() => void runAestheticGate(false)}>
                    只评分，不自动改
                  </button>
                </div>
              </div>

              <div className="min-h-[180px] flex-1 space-y-2 overflow-y-auto rounded-lg border border-white/8 bg-black/25 p-2.5 text-[11px] leading-relaxed">
                {!previewAesthetic ? (
                  <div className="text-white/45">尚未运行美学评审。评审会检查视觉具体度、构图光影、镜头动机、焦点调度、动作密度、连续性和 H3 可执行性。</div>
                ) : !reviewCurrent ? (
                  <div className="text-amber-200/85">分镜 JSON 在评审后被修改，当前评分已过期，请重新评审。</div>
                ) : (
                  previewAesthetic.episodes.flatMap((ep) =>
                    ep.shots.map((s) => (
                      <div key={s.id} className={`rounded-md border p-2 ${s.pass ? 'border-emerald-400/15 bg-emerald-400/[0.04]' : 'border-rose-400/25 bg-rose-400/[0.06]'}`}>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-white/85">{s.id}</span>
                          <span className={`rounded px-1.5 py-0.5 text-[10px] ${s.pass ? 'bg-emerald-400/15 text-emerald-200' : 'bg-rose-400/15 text-rose-200'}`}>
                            {s.total} 分{s.hardVeto ? ' · 硬伤' : ''}
                          </span>
                          <span className="text-white/35">
                            {AESTHETIC_DIM_LABELS.map(([key, label]) => `${label} ${s.dimensions[key]}`).join(' / ')}
                          </span>
                        </div>
                        {s.problems.length ? (
                          <div className="mt-1 space-y-0.5 text-rose-100/80">
                            {s.problems.slice(0, 4).map((p, i) => <div key={i}>问题：{p}</div>)}
                          </div>
                        ) : null}
                        {!s.pass && s.rewriteDirectives.length ? (
                          <div className="mt-1 space-y-0.5 text-amber-100/80">
                            {s.rewriteDirectives.slice(0, 4).map((d, i) => <div key={i}>修改指令：{d}</div>)}
                          </div>
                        ) : null}
                      </div>
                    ))
                  )
                )}
              </div>

              <div className="flex flex-wrap gap-2">
                <button className={BTN_PRIMARY} disabled={busy || validation.errors.length > 0 || !aestheticReady} onClick={() => void deploy()}>
                  校验与美学评审通过 → 铺到画布
                </button>
                {reviewCurrent && failedAestheticShots.length > 0 && validation.errors.length === 0 ? (
                  <button
                    className={`${BTN} border border-amber-300/25 bg-amber-300/10 text-amber-100 hover:bg-amber-300/[0.18]`}
                    disabled={busy}
                    title="保留当前评分和分镜内容，跳过美学未通过拦截；格式、时长和镜头结构硬校验仍会执行。"
                    onClick={() => void deploy({ ignoreAestheticFailures: true })}
                  >
                    不修改评分，强制铺到画布（{failedAestheticShots.length} 镜未达建议分）
                  </button>
                ) : null}
                <button className={BTN_GHOST} disabled={busy} onClick={() => setState((s) => ({ ...s, stage: 'shots' }))}>
                  ← 返回分镜修改
                </button>
                <button className={BTN_GHOST} disabled={busy} onClick={() => setState((s) => ({ ...s, stage: 'cinema' }))}>
                  返回镜头语言
                </button>
              </div>
            </>
          ) : null}

          {state.stage === 'done' ? (
            <>
              <div className="whitespace-pre-wrap rounded-lg border border-emerald-400/25 bg-emerald-400/[0.06] px-2.5 py-2 text-[11.5px] leading-relaxed text-emerald-200/90">
                {state.report || '已铺到画布。'}
              </div>
              <div className="text-[11px] leading-relaxed text-white/40">
                下一步：在画布上先运行 <span className="text-white/70">资产·角色 / 场景 / 道具</span> 的图片节点；生成完成后，再逐镜运行 <span className="text-white/70">EP 分镜视频</span> 节点（它们的上游参考图此时才有产物）。提示词里 <span className="text-white/60">&lt;Picture 1..N&gt;</span> 的顺序 = 连入该分镜的资产连线顺序。
              </div>
              <div className="flex flex-wrap gap-2">
                <button className={BTN_GHOST} disabled={busy} onClick={() => setState((s) => ({ ...s, stage: 'verify' }))}>
                  ← 回到校验结果
                </button>
                <button
                  className={BTN_GHOST}
                  disabled={busy}
                  onClick={() => {
                    if (window.confirm('清空这次短剧流水线的简报和各阶段产物，重新开始？（已铺到画布的节点不受影响）')) {
                      setState({ ...EMPTY_STORE, brief: { ...DEFAULT_BRIEF } })
                    }
                  }}
                >
                  新建一部短剧
                </button>
                <button className={BTN_PRIMARY} disabled={busy} onClick={onClose}>
                  完成
                </button>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  )
}
