import React, { useEffect, useMemo, useState } from 'react'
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
  errorText,
  parseAssets,
  parseOutline,
  parseShots,
  shotPromptProblems,
  scenePromptProblems,
  type DramaAsset,
  type DramaBrief,
  type DramaOutline,
  type DramaShots
} from '../../lib/drama-graph'
import { useApp } from '../../lib/store'
import type { ScriptParse } from '../../lib/script-parse'

/**
 * 短剧工厂 0→1 流水线（画布 Agent 内的一个工作台）。
 * 阶段：简报 → 大纲 → 资产提示词 → 分镜提示词 → 铺到画布。
 * 每阶段产物都是可编辑的 JSON 文本；确认后保存到项目级 localStorage（h3:drama:<projectId>），
 * 再进入下一阶段。最后一步只铺「资产图节点 + 分镜视频节点 + 引用连线 + 编组」，不自动触发生成。
 */

type Stage = 'brief' | 'outline' | 'assets' | 'shots' | 'done'

interface DramaStore {
  brief: DramaBrief
  stage: Stage
  outlineJson: string
  assetsJson: string
  shotsJson: string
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

const EMPTY_STORE: DramaStore = { brief: DEFAULT_BRIEF, stage: 'brief', outlineJson: '', assetsJson: '', shotsJson: '', report: '' }

const STEPS: Array<[Stage, string]> = [
  ['brief', '① 简报'],
  ['outline', '② 大纲'],
  ['assets', '③ 资产提示词'],
  ['shots', '④ 分镜提示词'],
  ['done', '⑤ 已铺到画布']
]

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
  h3: 'library/h3-prompt-writing',
  pipeline: 'h3-canvas-pipeline',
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
const TA = 'w-full resize-y rounded-lg border border-white/10 bg-black/30 p-2 font-mono text-[11px] leading-[1.55] text-white/80 outline-none focus:border-[#4df2c8]/40'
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
const FIELD = 'h-8 w-full rounded-lg border border-white/10 bg-[#16161b] px-2 text-[12px] text-white/85 outline-none'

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
function safeShots(t: string): DramaShots | null {
  try {
    return parseShots(t)
  } catch {
    return null
  }
}

export function DramaStudio({
  onClose,
  onApply,
  projectId,
  config,
  attachment
}: {
  onClose: () => void
  onApply: (ops: AgentOp[]) => Promise<{ applied: number; errors: string[] }>
  projectId?: string | null
  config: AppConfig | null
  /** Agent 面板里已上传的剧本附件（本地切镜后的结果 + 源文件路径） */
  attachment?: (ScriptParse & { path: string }) | null
}): JSX.Element {
  const toast = useApp((s) => s.toast)
  const storageKey = `h3:drama:${projectId || 'default'}`
  const [state, setState] = useState<DramaStore>(() => {
    try {
      const raw = localStorage.getItem(storageKey)
      if (raw) {
        const o = JSON.parse(raw) as Partial<DramaStore>
        return { ...EMPTY_STORE, ...o, brief: { ...DEFAULT_BRIEF, ...(o.brief ?? {}) } }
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
- 每集计划镜头数：${plan.shotsPerEpisode} 镜（用户设置上限 ${plan.shotsMax}，每镜 1–15 秒）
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
2. 每集内容量必须撑得起 ${plan.shotsPerEpisode} 个镜头、${Math.round(plan.perEpisodeTarget)} 秒的成片时长（全片 ${plan.totalTarget} 秒）：每集要安排完整的开场钩子、中段推进/反转、集尾悬念，不能只写一个 30–40 秒的小片段。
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

  /* ------------------------------ Stage 2：资产提示词 ------------------------------ */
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

  /* ------------------------------ Stage 3：分镜提示词 ------------------------------ */
  const runShots = async (outline: DramaOutline, assets: DramaAsset[]): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const plan = dramaDurationPlan(state.brief)
      if (!plan.feasible) throw new Error(`时长预算无法满足：${plan.problem}`)
      const skill = await readPack([
        [SK.script, 'SKILL.md', 8000],
        [SK.board, 'SKILL.md', 9000],
        [SK.board, 'references/h3-prompt.md', 3500],
        [SK.board, 'references/shot-writing.md', 4000],
        [SK.h3, 'SKILL.md', 2200],
        [SK.pipeline, 'references/h3-rules.md', 2200],
        [SK.pipeline, 'references/shot-prompt-format.md', 12000]
      ])
      const system = `${skill}\n\n你是 H3-Canvas「短剧工厂」流水线的第 3 阶段：分集分镜 + MiniMax-H3 视频提示词。每次只生成指定的一集/一批镜头；每个 shot 的 prompt 必须严格按 h3-canvas-pipeline/references/shot-prompt-format.md 的强绑定格式写：Ref2VA（asset_refs 非空）用六段格式 subject_definitions:/summary:/retention_analysis:/detailed_description:/overall_soundscape:/non_diegetic_music:；T2VA（asset_refs 为空）用同六段的文字约束版（全文不得出现 <Picture）。该文件优先级最高，覆盖 h3-prompt-writing / h3-rules / novel-storyboard 的默认格式。\n${LANG_RULE}\n【本阶段语言硬要求】技能文件里“prompt 用英文”的写法被上面的【语言规则】覆盖：镜头标题、集名、描述、以及 video prompt 的正文全部用中文；只保留 H3 段首结构键、<Subject N>/<Picture N>、<d>[Chinese]…</d>、[Shot k] 这些技术标记为英文。\n${JSON_ONLY}`

      const assetBrief = JSON.stringify(assets.map((a) => ({ id: a.id, type: a.type, name: a.name })))
      const assetIds = new Set(assets.map((a) => a.id))
      const epCount = plan.episodes
      const epShotCount = plan.shotsPerEpisode
      const outlineEps = Array.from({ length: epCount }, (_, i) => {
        const ep = outline.episodes[i]
        return ep ? { ...ep, no: i + 1 } : { no: i + 1, title: `第 ${i + 1} 集`, summary: '', hook: '' }
      })

      const buildPrompt = (o: {
        epNo: number
        epOutline: (typeof outlineEps)[number]
        epIndex: number
        epTargetSec: number
        totalEpShots: number
        shotStart: number
        batchCount: number
        batchTargetSec: number
        prevHint: string
        feedback: string[]
      }): string => {
        const avg = (o.batchTargetSec / o.batchCount).toFixed(1)
        const retry =
          o.feedback.length > 0
            ? `\n【你上一次的输出不符合要求，必须逐条修正】\n- ${o.feedback.join('\n- ')}\n`
            : ''
        return `依据已确认的大纲与资产清单，为短剧《${outline.title || ''}》写分镜，并为每个分镜产出可直接提交给 MiniMax-H3 视频节点的分镜提示词。

【画幅】${state.brief.aspect}
【全片目标】${epCount} 集，成片总时长 ${plan.totalTarget} 秒（${fmtSec(plan.totalTarget)}）；每集目标约 ${Math.round(plan.perEpisodeTarget)} 秒；每集恰好 ${epShotCount} 个镜头。
【本次任务】只生成第 ${o.epNo} 集（共 ${epCount} 集）的第 ${o.shotStart}–${o.shotStart + o.batchCount - 1} 个镜头（本批 ${o.batchCount} 个；本集共 ${o.totalEpShots} 个）。
【本批秒数硬约束】本批 ${o.batchCount} 个镜头的 seconds 相加必须**恰好等于 ${o.batchTargetSec} 秒**（平均 ${avg} 秒/镜，每镜只能是 1–15 的整数秒）。本集全部 ${o.totalEpShots} 镜合计 ${o.epTargetSec} 秒。
${o.prevHint ? `【上一批最后一镜（保证衔接用）】${o.prevHint}\n` : ''}
【本集大纲】
${JSON.stringify(o.epOutline)}
【整部大纲（保持人物、世界观、前后集钩子连贯）】
${JSON.stringify({ title: outline.title, logline: outline.logline, world: outline.world, characters: outline.characters, scenes: outline.scenes, props: outline.props, episodes: outline.episodes })}

【可用资产（asset_refs 只能使用下面的精确 id）】
${assetBrief}
${retry}
【输出 JSON（只输出第 ${o.epNo} 集、只含本次 ${o.batchCount} 个镜头）】
{"episodes":[{"no":${o.epNo},"title":"${String(o.epOutline.title ?? '').replace(/"/g, '\\"')}","shots":[{"id":"e${o.epNo}s${String(o.shotStart).padStart(2, '0')}","title":"本镜标题(≤18字)","seconds":${Math.round(o.batchTargetSec / o.batchCount)},"asset_refs":["c1","s1"],"prompt":"subject_definitions:\\n<Subject 1> 是 <Picture 1> 中的角色…只锁这个角色的外貌和服装。\\n…\\n\\nsummary:\\n[reference generation] …\\n\\nretention_analysis:\\n…\\n\\ndetailed_description:\\n…\\n[Shot 1]\\n00:00.000–00:03.000\\n…\\n\\noverall_soundscape:\\n…\\n\\nnon_diegetic_music:\\nN/A"}]}]}

【硬性规则】
1. 本次输出 episodes 数组只能有 1 集，no = ${o.epNo}；该集 shots 数组必须**恰好 ${o.batchCount} 个**镜头，按顺序 id 为 ${Array.from({ length: o.batchCount }, (_, j) => `e${o.epNo}s${String(o.shotStart + j).padStart(2, '0')}`).join('、')}；标题 ≤18 字。不能少写镜头，也不能多写。
2. seconds 是 1–15 的整数；本批 ${o.batchCount} 个镜头的 seconds 总和必须**恰好等于 ${o.batchTargetSec} 秒**（不是大约，不是上限，是精确相等）；本集全部 ${o.totalEpShots} 镜合计必须恰好 ${o.epTargetSec} 秒。建议按“${avg} 秒左右”分配（例如 9 秒/镜），自行核验求和后再输出。
3. asset_refs 是资产 id 数组，按顺序对应 prompt 里的 <Picture 1..N> 与 <Subject 1..N>；最多 8 个；只能使用上面资产清单的精确 id（c* / s* / p*）。资产清单非空时每个分镜的 asset_refs 必须至少包含 1 个资产 id（禁止空数组/未知 id）；通常包含出镜角色 c* + 所在场景 s* + 需要的道具 p*。整个项目的每个资产 id 至少要在一个分镜里被引用（本集尽量分配好角色/场景/道具，全集至少覆盖各自场景与主要角色）。
4. prompt 必须严格按 h3-canvas-pipeline/references/shot-prompt-format.md 的强绑定格式书写（本条优先级最高，覆盖其它技能里的 H3/T2VA 默认写法）。六个段首行逐字为 subject_definitions: / summary: / retention_analysis: / detailed_description: / overall_soundscape: / non_diegetic_music:，按此顺序各独占一行，段与段之间恰好空一行，段内逐行不插空行；不加 Markdown/代码围栏/列表/前言后记。正文全部中文，只保留技术标记英文：
   【A. asset_refs 非空 → 参考生视频 Ref2VA 六段式】
   - subject_definitions: 每个资产一行：<Subject k> 是 <Picture k> 中的角色<角色名>。只锁这个角色的外貌和服装。 / <Subject k> 是 <Picture k> 中的场景<场景名>。这是这个分镜里用到的场景图，成片的空间和布景以这张图为准。 / <Subject k> 是 <Picture k> 中的道具<道具名>。只锁这件道具的外形。 （k 从 1 连续，编号与 asset_refs 顺序一致，固定句原样保留）。
   - summary: 第一行以 [reference generation] 开头，用 <Subject N> 概括本镜。
   - retention_analysis: 每个已定义 Subject 一行：<Subject k> (appears in [Shot 1]): fully_preserved - <名称/特征>锁定为 <Picture k>。
   - detailed_description: 第一行中文风格总述；然后 [Shot 1] 独占一行、时间码 MM:SS.mmm–MM:SS.mmm 独占一行、镜头正文；正文可用 <Subject N>/<Picture N> 指代（编号必须已定义），写清景别/机位/运镜/动作/表情/光线/道具交互/声音触发。
   - overall_soundscape: 中文环境声/拟音/混响，不能为空；non_diegetic_music: 中文配乐情绪或 N/A。
   【B. asset_refs 为空 → 文生视频 T2VA 文字约束版】
   同样六段/顺序/空行，但整段 prompt 任何位置不得出现 <Picture；subject_definitions 每行改为：<Subject k> 是角色/场景/道具<名称>，文字约束：<稳定特征>。（必须有“文字约束：”）；summary 第一行以 [text generation] 开头；retention_analysis 每行用 按文字约束保持…。（不写“锁定为 <Picture k>”）；detailed_description 版式同 A 的 [Shot 1]/时间码/正文。
5. 需要台词时写 角色名 (S1) …：<d>[Chinese] 台词原文</d>（主体编号必须是发声角色）；没有台词不写。每镜要有具体可拍的动作与画面变化，一集内镜头按顺序连贯、不重复上一镜画面。
6. 输出前逐项自检：本批镜头数 = ${o.batchCount}；每个 seconds ∈ 1..15 整数；本批 seconds 求和 = ${o.batchTargetSec}；所有 asset_refs 合法且非空；每个 prompt 六段齐全/顺序正确/格式正确；然后只输出 JSON。`
      }

      const episodes: DramaShots['episodes'] = []
      let totalShots = 0
      for (let epIdx = 0; epIdx < epCount; epIdx += 1) {
        const epNo = epIdx + 1
        const epOutline = outlineEps[epIdx]
        const epBudget = plan.episodeBudgets[epIdx] ?? Math.round(plan.perEpisodeTarget)
        const epOutlineTitle = String(epOutline.title ?? '').trim() || `第 ${epNo} 集`

        // 每集内按最多 6 镜一批生成（避免单次输出过长被截断）；整集镜头数/秒数仍严格满足预算
        const batches: Array<{ start: number; count: number; target: number }> = []
        let used = 0
        for (let start = 0; start < epShotCount; start += 6) {
          const count = Math.min(6, epShotCount - start)
          let target = start + count >= epShotCount ? epBudget - used : Math.floor((epBudget * count) / epShotCount)
          target = Math.max(count, Math.min(count * 15, target))
          if (start + count >= epShotCount) target = epBudget - used
          batches.push({ start, count, target })
          used += target
        }
        if (used !== epBudget) throw new Error(`内部时长分配异常：第 ${epNo} 集预算 ${epBudget}s，分配为 ${used}s`)

        const epShots: DramaShots['episodes'][number]['shots'] = []
        let prevHint = ''
        let epTitle = epOutlineTitle
        for (const batch of batches) {
          setProgress(`正在生成第 ${epNo}/${epCount} 集 · 第 ${batch.start + 1}${batch.count > 1 ? `–${batch.start + batch.count}` : ''} 镜（本集 ${epShotCount} 镜 / ${epBudget} 秒）…`)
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
                  epIndex: epIdx,
                  epTargetSec: epBudget,
                  totalEpShots: epShotCount,
                  shotStart: batch.start + 1,
                  batchCount: batch.count,
                  batchTargetSec: batch.target,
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
                id: `e${epNo}s${String(batch.start + j + 1).padStart(2, '0')}`
              }))
              if (fixedShots.length !== batch.count) {
                problems.push(`本批 shots 必须恰好 ${batch.count} 个镜头，实际 ${fixedShots.length} 个`)
              }
              let secSum = 0
              fixedShots.forEach((sh, j) => {
                const sec = sh.seconds ?? 0
                const refs = sh.asset_refs ?? []
                secSum += sec
                if (!Number.isInteger(sec) || sec < 1 || sec > 15) {
                  problems.push(`第 ${j + 1} 镜 seconds=${sec} 不是 1–15 的整数`)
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
              })
              if (secSum !== batch.target) {
                problems.push(`本批 ${batch.count} 镜的 seconds 合计必须恰好 ${batch.target} 秒，当前是 ${secSum} 秒（每镜 1–15 整数，请重新分配使总和精确等于 ${batch.target}）`)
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
          prevHint = `标题《${last?.title ?? ''}》；${summaryLine.slice(0, 160)}`
        }

        const epSecSum = epShots.reduce((a, sh) => a + (sh.seconds ?? 0), 0)
        if (epShots.length !== epShotCount) {
          throw new Error(`第 ${epNo} 集镜头数应为 ${epShotCount}，实际 ${epShots.length}`)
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
    } catch (e) {
      setError(`分镜提示词生成失败：${errorText(e)}`)
    } finally {
      setBusy(false)
      setProgress('')
    }
  }

  /* ------------------------------ Stage 4：确认并铺到画布 ------------------------------ */
  const deploy = async (): Promise<void> => {
    try {
      const outline = parseOutline(state.outlineJson)
      const assets = parseAssets(state.assetsJson)
      const shots = parseShots(state.shotsJson)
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
      const errs = [...g.errors, ...res.errors]
      setState((s) => ({ ...s, stage: 'done', report: report + (errs.length ? `\n${errs.join('\n')}` : '') }))
      toast('已把资产图 + 分镜节点铺到画布，请先跑资产图再跑分镜视频', 'ok')
    } catch (e) {
      setError(`铺到画布失败：${errorText(e)}`)
    } finally {
      setBusy(false)
    }
  }

  /* ------------------------------ 编辑中的摘要 ------------------------------ */
  const previewOutline = useMemo(() => safeOutline(state.outlineJson), [state.outlineJson])
  const previewAssets = useMemo(() => safeAssets(state.assetsJson), [state.assetsJson])
  const previewShots = useMemo(() => safeShots(state.shotsJson), [state.shotsJson])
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
        warns = [...g.errors, ...allWarns]
      } catch (e) {
        warns = [errorText(e), ...allWarns]
      }
    } else {
      warns = allWarns
    }
    return { eps: previewShots.episodes.length, shots, secs, edges, warns }
  }, [previewShots, previewOutline, previewAssets, state.brief])

  const close = (): void => {
    if (!busy) onClose()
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
          <span className="text-[10.5px] text-white/35">0→1 · 故事/剧本 → 大纲 → 资产提示词 → 分镜提示词 → 铺画布</span>
          <button className="ml-auto rounded-md px-2 py-1 text-[11px] text-white/45 hover:bg-white/8 hover:text-white" onClick={close} disabled={busy}>
            关闭
          </button>
        </div>
        <div className="flex shrink-0 items-center gap-1 border-b border-white/[0.06] px-3 py-1.5 text-[10px]">
          {STEPS.map(([k, label], i) => (
            <React.Fragment key={k}>
              <span
                className={`rounded px-1.5 py-0.5 ${
                  i === stageIdx ? 'bg-[#4df2c8]/15 text-[#4df2c8]' : i < stageIdx || state.stage === 'done' ? 'text-white/45' : 'text-white/20'
                }`}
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
              {progress || '模型生成中……长剧本 / 多集分镜可能要 1–3 分钟，请稍候（不要关闭面板）。'}
            </div>
          ) : null}

          {state.stage === 'brief' && !busy ? (
            <>
              <div className="text-white/50">
                填一份简报，短剧工厂流水线会分阶段产出：<span className="text-white/75">大纲</span> → <span className="text-white/75">角色 / 场景 / 道具的出图提示词</span> →{' '}
                <span className="text-white/75">每集分镜与 H3 视频提示词</span> → <span className="text-white/75">铺成资产图节点 + 分镜视频节点 + 引用连线</span>。每阶段都会停下让你审阅和修改 JSON。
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
                <label className="text-[11px] text-white/45">
                  题材赛道（可空）
                  <input className={`${FIELD} mt-1`} placeholder="自动判断" value={state.brief.genre} onChange={(e) => upBrief({ genre: e.target.value })} />
                </label>
                <label className="text-[11px] text-white/45">
                  集数（1–20，可直接输入数字）
                  <BriefNumberInput
                    value={state.brief.episodes}
                    min={1}
                    max={20}
                    onCommit={(n) => upBrief({ episodes: n })}
                  />
                </label>
                <label className="text-[11px] text-white/45">
                  每集分镜数上限（3–24，可直接输入数字）
                  <BriefNumberInput
                    value={state.brief.shotsPerEpisode}
                    min={3}
                    max={24}
                    onCommit={(n) => upBrief({ shotsPerEpisode: n })}
                  />
                </label>
                <label className="text-[11px] text-white/45">
                  单集时长档（按每集计）
                  <select className={`${FIELD} mt-1`} value={state.brief.durationMode} onChange={(e) => upBrief({ durationMode: e.target.value as DramaBrief['durationMode'] })}>
                    <option value="standard">{DRAMA_TIER_RANGES.standard.label}</option>
                    <option value="long">{DRAMA_TIER_RANGES.long.label}</option>
                    <option value="manju">{DRAMA_TIER_RANGES.manju.label}</option>
                  </select>
                </label>
                <label className="text-[11px] text-white/45">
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
                <label className="text-[11px] text-white/45">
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
                        共 ${p.episodes} 集 × ${p.shotsPerEpisode} 镜 = <b>{p.episodes * p.shotsPerEpisode} 镜</b>，每镜平均约 <b>{(p.totalTarget / (p.episodes * p.shotsPerEpisode)).toFixed(1)} 秒</b>，成片总长 <b>{totalSlot}</b>。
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
                  onClick={() => void runAssets(parseOutline(state.outlineJson))}
                >
                  确认大纲 → 生成资产提示词
                </button>
                <button className={BTN_GHOST} disabled={busy} onClick={() => void runOutline()}>
                  重新生成本阶段
                </button>
                <button className={BTN_GHOST} disabled={busy} onClick={() => setState((s) => ({ ...s, stage: 'brief' }))}>
                  ← 改简报
                </button>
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
                ) : (
                  <span className="text-amber-300/80">JSON 格式有误，修正后再确认</span>
                )}
              </div>
              <textarea className={`${TA} h-[360px]`} spellCheck={false} value={state.assetsJson} onChange={(e) => setState((s) => ({ ...s, assetsJson: e.target.value }))} />
              <div className="flex flex-wrap gap-2">
                <button
                  className={BTN_PRIMARY}
                  disabled={busy || !previewAssets || !previewOutline}
                  onClick={() => void runShots(parseOutline(state.outlineJson), parseAssets(state.assetsJson))}
                >
                  确认资产 → 生成分镜提示词
                </button>
                <button className={BTN_GHOST} disabled={busy || !previewOutline} onClick={() => void runAssets(parseOutline(state.outlineJson))}>
                  重新生成本阶段
                </button>
                <button className={BTN_GHOST} disabled={busy} onClick={() => setState((s) => ({ ...s, stage: 'outline' }))}>
                  ← 返回大纲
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
                ) : (
                  <span className="text-amber-300/80">JSON 格式有误，修正后再确认</span>
                )}
              </div>
              {shotStats && shotStats.warns.length > 0 ? (
                <div className="space-y-0.5 rounded-lg border border-amber-400/25 bg-amber-400/[0.06] px-2.5 py-1.5 text-[10.5px] leading-relaxed text-amber-200/85">
                  {shotStats.warns.map((w, i) => (
                    <div key={i}>⚠ {w}</div>
                  ))}
                </div>
              ) : null}
              <textarea className={`${TA} h-[380px]`} spellCheck={false} value={state.shotsJson} onChange={(e) => setState((s) => ({ ...s, shotsJson: e.target.value }))} />
              <div className="flex flex-wrap gap-2">
                <button className={BTN_PRIMARY} disabled={busy || !shotStats || !previewAssets || !previewOutline} onClick={() => void deploy()}>
                  确认分镜 → 铺到画布
                </button>
                <button
                  className={BTN_GHOST}
                  disabled={busy || !previewOutline || !previewAssets}
                  onClick={() => void runShots(parseOutline(state.outlineJson), parseAssets(state.assetsJson))}
                >
                  重新生成本阶段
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

          {state.stage === 'done' ? (
            <>
              <div className="whitespace-pre-wrap rounded-lg border border-emerald-400/25 bg-emerald-400/[0.06] px-2.5 py-2 text-[11.5px] leading-relaxed text-emerald-200/90">
                {state.report || '已铺到画布。'}
              </div>
              <div className="text-[11px] leading-relaxed text-white/40">
                下一步：在画布上先运行 <span className="text-white/70">资产·角色 / 场景 / 道具</span> 的图片节点；生成完成后，再逐镜运行 <span className="text-white/70">EP 分镜视频</span> 节点（它们的上游参考图此时才有产物）。提示词里 <span className="text-white/60">&lt;Picture 1..N&gt;</span> 的顺序 = 连入该分镜的资产连线顺序。
              </div>
              <div className="flex flex-wrap gap-2">
                <button className={BTN_GHOST} disabled={busy} onClick={() => setState((s) => ({ ...s, stage: 'shots' }))}>
                  ← 回到分镜（修改后再铺一次）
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
