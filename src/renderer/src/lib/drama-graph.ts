/**
 * 短剧工厂 0→1 流水线的数据契约 + 画布铺图纯函数。
 * 大纲 / 资产 / 分镜 都是可编辑的 JSON 文本（由 DramaStudio 读给 LLM、再解析回这里）；
 * buildDramaGraphOp 只负责把确认过的数据翻译成 create_graph 指令（资产图节点 + 分镜视频节点 + 引用连线 + 编组），
 * 不调用任何模型，方便单测。
 */
import { GRAPH_MAX_NODES, type AgentOp, type GraphEdgeSpec, type GraphNodeSpec } from './agent-ops'

export interface DramaBrief {
  /** 故事想法 / 梗概 / 剧本片段 */
  idea: string
  genre: string
  episodes: number
  durationMode: 'standard' | 'long' | 'manju'
  aspect: string
  shotsPerEpisode: number
  style: string
  /** 成片总时长目标（秒）；留空/0 = 按时长档 × 集数自动计算 */
  targetSeconds?: number
}

/** 短剧工厂三档篇幅（与内置 short-drama-factory 技能一致：均为「每集」秒数） */
export const DRAMA_TIER_RANGES: Record<DramaBrief['durationMode'], { min: number; preferred: number; max: number; label: string }> = {
  standard: { min: 90, preferred: 105, max: 120, label: '标准档 90–120 秒/集' },
  long: { min: 150, preferred: 172, max: 195, label: '长档 150–195 秒/集' },
  manju: { min: 60, preferred: 75, max: 90, label: '漫剧档 60–90 秒/集' }
}

export interface DramaDurationPlan {
  episodes: number
  /** 每集分镜数量上限（用户输入） */
  shotsMax: number
  /** 这次生成实际采用的每集镜头数（在 3..shotsMax 内按目标时长计算） */
  shotsPerEpisode: number
  /** 平均每集目标秒数（explicitTotal 时可能带小数） */
  perEpisodeTarget: number
  /** 每一集精确的秒数预算（总和 = totalTarget） */
  episodeBudgets: number[]
  totalTarget: number
  tierMin: number
  tierMax: number
  tierPreferred: number
  explicitTotal: boolean
  /** 自动档位因每集镜头数上限导致取不到 preferred，按上限/下限钳制 */
  autoClamped: boolean
  /** 用户填的总目标使每集平均时长落在所选档位之外（仍按用户目标执行） */
  outsideTier: boolean
  feasible: boolean
  problem: string
  /** 至少需要多少镜才能容纳最大一集的秒数（每镜最多 15 秒） */
  minShotsNeeded: number
}

/**
 * 成片时长与镜头预算的唯一口径：
 * - 不填 targetSeconds：按所选档位的「每集」目标 × 集数；若镜头数上限容不下 preferred，就压到上限（仍需 ≥ 档位下限）；
 * - 填了 targetSeconds：以成片总时长为先，平均分到各集（余数给前几集），不受档位区间硬限制但 UI 会提示偏离档位。
 * 每镜 1–15 秒；如果 每集镜头上限 × 15 秒仍达不到目标，视为不可行并给出可操作原因。
 */
export function dramaDurationPlan(brief: DramaBrief): DramaDurationPlan {
  const episodes = Math.max(1, Math.min(20, Math.round(Number(brief.episodes) || 1)))
  const shotsMax = Math.max(3, Math.min(24, Math.round(Number(brief.shotsPerEpisode) || 8)))
  const tierKey = brief.durationMode === 'long' || brief.durationMode === 'manju' ? brief.durationMode : 'standard'
  const tier = DRAMA_TIER_RANGES[tierKey]
  const capPerEp = shotsMax * 15
  const explicitTotal = Math.round(Number(brief.targetSeconds) || 0) > 0
  let totalTarget: number
  let perEpisodeTarget: number
  let episodeBudgets: number[]
  let outsideTier = false
  let autoClamped = false
  let feasible = true
  let problem = ''
  if (explicitTotal) {
    totalTarget = Math.max(1, Math.round(Number(brief.targetSeconds) || 0))
    const base = Math.floor(totalTarget / episodes)
    const rem = totalTarget - base * episodes
    episodeBudgets = Array.from({ length: episodes }, (_, i) => base + (i < rem ? 1 : 0))
    perEpisodeTarget = totalTarget / episodes
    outsideTier = perEpisodeTarget < tier.min || perEpisodeTarget > tier.max
    if (episodeBudgets.some((b) => b < 3 || b > capPerEp)) {
      feasible = false
      problem = `成片总时长 ${totalTarget} 秒分到 ${episodes} 集后，每集约 ${Math.round(perEpisodeTarget)} 秒；但每集最多 ${shotsMax} 镜 × 15 秒 = ${capPerEp} 秒、最少 3 秒，无法排下。请调整成片总时长、集数或每集分镜数上限。`
    }
  } else {
    perEpisodeTarget = Math.min(tier.preferred, capPerEp)
    if (perEpisodeTarget < tier.min) {
      feasible = false
      perEpisodeTarget = tier.min
      problem = `${tier.label}每集至少 ${tier.min} 秒，但当前每集上限 ${shotsMax} 镜 × 15 秒 = ${capPerEp} 秒，无法达到该档时长。请提高「每集分镜数上限」或改选更短的档位。`
    }
    autoClamped = feasible && perEpisodeTarget < tier.preferred
    totalTarget = perEpisodeTarget * episodes
    episodeBudgets = Array(episodes).fill(perEpisodeTarget)
  }
  const maxBudget = Math.max(...episodeBudgets)
  const minShotsNeeded = Math.ceil(maxBudget / 15)
  let shotsPerEpisode = Math.min(shotsMax, Math.max(3, Math.ceil(perEpisodeTarget / 15), Math.round(perEpisodeTarget / 8)))
  if (minShotsNeeded > shotsMax) {
    feasible = false
    if (!problem) {
      problem = `每集目标 ${Math.round(perEpisodeTarget)} 秒至少需要 ${minShotsNeeded} 个镜头（每镜最多 15 秒），但「每集分镜数上限」只有 ${shotsMax}。请把上限提高到至少 ${minShotsNeeded}，或降低目标时长/集数。`
    }
  }
  // 选出的镜头数必须能容纳最大一集（不能出现 n 镜 ×15 还不到预算）
  if (feasible && shotsPerEpisode * 15 < maxBudget) shotsPerEpisode = minShotsNeeded
  return {
    episodes,
    shotsMax,
    shotsPerEpisode: Math.min(shotsMax, Math.max(3, shotsPerEpisode)),
    perEpisodeTarget,
    episodeBudgets,
    totalTarget,
    tierMin: tier.min,
    tierMax: tier.max,
    tierPreferred: tier.preferred,
    explicitTotal,
    autoClamped,
    outsideTier,
    feasible,
    problem,
    minShotsNeeded
  }
}

/** 校验生成/编辑后的分镜是否严格满足简报的集数、每集镜头数、每集秒数预算与总时长 */
export function dramaShotsPlanProblems(shots: DramaShots, plan: DramaDurationPlan): string[] {
  const bad: string[] = []
  if (shots.episodes.length !== plan.episodes) bad.push(`集数应为 ${plan.episodes}，当前为 ${shots.episodes.length}`)
  let total = 0
  for (let i = 0; i < plan.episodes; i += 1) {
    const ep = shots.episodes[i]
    if (!ep) {
      bad.push(`缺少第 ${i + 1} 集`)
      continue
    }
    const count = ep.shots.length
    if (count !== plan.shotsPerEpisode) bad.push(`第 ${i + 1} 集镜头数应为 ${plan.shotsPerEpisode}，当前为 ${count}`)
    let sum = 0
    ep.shots.forEach((s, j) => {
      const sec = s.seconds ?? 0
      if (!Number.isInteger(sec) || sec < 1 || sec > 15) {
        bad.push(`第 ${i + 1} 集第 ${j + 1} 镜 seconds 必须是 1–15 的整数（当前 ${sec}）`)
      }
      sum += sec
    })
    total += sum
    const budget = plan.episodeBudgets[i] ?? 0
    if (sum !== budget) bad.push(`第 ${i + 1} 集时长合计应为 ${budget} 秒，当前为 ${sum} 秒`)
  }
  if (total !== plan.totalTarget) bad.push(`成片总时长应为 ${plan.totalTarget} 秒，当前为 ${total} 秒`)
  return bad
}

export interface DramaCharacter {
  id: string
  name: string
  role?: string
  identity?: string
  appearance?: string
  personality?: string
  goal?: string
}

export interface DramaOutline {
  title: string
  genre?: string
  logline?: string
  world?: string
  characters: DramaCharacter[]
  scenes: Array<{ id: string; name?: string; description?: string }>
  props?: Array<{ id: string; name?: string; description?: string }>
  episodes: Array<{ no: number; title?: string; summary?: string; hook?: string }>
}

export interface DramaAsset {
  id: string
  type: 'character' | 'scene' | 'prop'
  name?: string
  aspect?: string
  prompt: string
}

export interface DramaShot {
  id: string
  title?: string
  seconds?: number
  asset_refs?: string[]
  prompt: string
}

export interface DramaShots {
  episodes: Array<{ no: number; title?: string; shots: DramaShot[] }>
}

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function parseJsonObject(text: string, label: string): Record<string, unknown> {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (e) {
    throw new Error(`${label} 的 JSON 解析失败：${errorText(e)}`)
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${label} 必须是一个 JSON 对象`)
  return raw as Record<string, unknown>
}

export function parseOutline(text: string): DramaOutline {
  const o = parseJsonObject(text, '大纲')
  if (!Array.isArray(o.characters) || o.characters.length === 0) throw new Error('大纲缺少 characters（角色表）')
  if (!Array.isArray(o.episodes) || o.episodes.length === 0) throw new Error('大纲缺少 episodes（分集）')
  const characters = o.characters
    .filter((c): c is Record<string, unknown> => !!c && typeof c === 'object')
    .map((c) => ({ ...c, id: String(c.id ?? '').trim(), name: String(c.name ?? '').trim() }))
    .filter((c) => c.id && c.name) as unknown as DramaCharacter[]
  if (!characters.length) throw new Error('大纲的角色缺少 id 或 name')
  const scenes = (Array.isArray(o.scenes) ? o.scenes : [])
    .filter((c): c is Record<string, unknown> => !!c && typeof c === 'object')
    .map((c) => ({ ...c, id: String(c.id ?? '').trim(), name: String(c.name ?? '').trim() }))
    .filter((c) => c.id) as unknown as DramaOutline['scenes']
  const props = (Array.isArray(o.props) ? o.props : [])
    .filter((c): c is Record<string, unknown> => !!c && typeof c === 'object')
    .map((c) => ({ ...c, id: String(c.id ?? '').trim(), name: String(c.name ?? '').trim() }))
    .filter((c) => c.id) as unknown as NonNullable<DramaOutline['props']>
  const episodes = o.episodes
    .filter((c): c is Record<string, unknown> => !!c && typeof c === 'object')
    .map((c, i) => ({ ...c, no: Number.isFinite(Number(c.no)) ? Number(c.no) : i + 1 })) as unknown as DramaOutline['episodes']
  return { ...(o as object), title: String(o.title ?? '未命名短剧'), characters, scenes, props, episodes } as DramaOutline
}

/** 角色提示词的三个固定段首标记（严格按此顺序、各占一行） */
export const CHAR_MARKS = ['左侧【三视图】', '右侧【面部特写】', '【画风】'] as const

/** 拆出角色 prompt 的三段正文；三个标记必须齐全且顺序正确，否则返回 null */
export function splitCharacterPrompt(prompt: string): [string, string, string] | null {
  const s = String(prompt ?? '').replace(/\r\n/g, '\n').trim()
  const i1 = s.indexOf(CHAR_MARKS[0])
  const i2 = s.indexOf(CHAR_MARKS[1])
  const i3 = s.indexOf(CHAR_MARKS[2])
  if (i1 < 0 || i2 < 0 || i3 < 0 || !(i1 < i2 && i2 < i3)) return null
  const p1 = s.slice(i1 + CHAR_MARKS[0].length, i2).trim()
  const p2 = s.slice(i2 + CHAR_MARKS[1].length, i3).trim()
  const p3 = s.slice(i3 + CHAR_MARKS[2].length).trim()
  if (!p1 || !p2 || !p3) return null
  return [p1, p2, p3]
}

/** 规整为严格三行：`左侧【三视图】…\n右侧【面部特写】…\n【画风】…`；缺段/乱序原样返回（交给校验报错） */
export function normalizeCharacterPrompt(prompt: string): string {
  const parts = splitCharacterPrompt(prompt)
  if (!parts) return String(prompt ?? '').trim()
  return `${CHAR_MARKS[0]}${parts[0]}\n${CHAR_MARKS[1]}${parts[1]}\n${CHAR_MARKS[2]}${parts[2]}`
}

/** 严格校验角色段落格式：返回不合格项说明（空数组＝全部合格） */
export function characterPromptProblems(assets: DramaAsset[]): string[] {
  const bad: string[] = []
  for (const a of assets) {
    if (a.type !== 'character') continue
    const parts = splitCharacterPrompt(a.prompt)
    const label = `${a.id}「${a.name || ''}」`
    if (!parts) {
      bad.push(`${label} 缺少或打乱了固定三段（左侧【三视图】→右侧【面部特写】→【画风】）`)
      continue
    }
    if (parts[0].includes('特写')) bad.push(`${label} 第一段出现“特写”，面部特写只能写在第二段「右侧【面部特写】」`)
    if (/\.html|<[a-z]/i.test(a.prompt)) bad.push(`${label} 含有 HTML/代码样文本`)
  }
  return bad
}

/** 场景 prompt 的固定标题与五个段首标记（严格顺序、各占一行） */
export const SCENE_TITLE = '场景主图'
export const SCENE_MARKS = ['【主场景】', '【光线】', '【地标】', '【材质】', '【画风】'] as const

/** 把场景 prompt 规整为固定 6 行（场景主图 + 五个段首标记各一行）；缺标记/乱序原样返回（交给校验报错） */
export function normalizeScenePrompt(prompt: string): string {
  const s = String(prompt ?? '').replace(/\r\n?/g, '\n').trim()
  const ti = s.indexOf(SCENE_TITLE)
  if (ti < 0) return s
  const pos = SCENE_MARKS.map((m) => s.indexOf(m, ti + SCENE_TITLE.length))
  if (pos.some((i) => i < 0)) return s
  for (let i = 1; i < pos.length; i += 1) if (pos[i] <= pos[i - 1]) return s
  const out: string[] = [SCENE_TITLE]
  for (let i = 0; i < SCENE_MARKS.length; i += 1) {
    const start = pos[i] + SCENE_MARKS[i].length
    const end = i + 1 < SCENE_MARKS.length ? pos[i + 1] : s.length
    const content = s.slice(start, end).replace(/\s+/g, ' ').trim()
    out.push(`${SCENE_MARKS[i]}${content}`)
  }
  return out.join('\n')
}

/** 严格校验场景提示词版式：返回不合格项说明（空数组＝全部合格） */
export function scenePromptProblems(assets: DramaAsset[]): string[] {
  const bad: string[] = []
  for (const a of assets) {
    if (a.type !== 'scene') continue
    const label = `${a.id}「${a.name || ''}」`
    const s = normalizeScenePrompt(String(a.prompt ?? ''))
    const lines = s.split('\n').map((l) => l.trim()).filter(Boolean)
    if (!lines.length || lines[0] !== SCENE_TITLE) {
      bad.push(`${label} 第一行必须是「${SCENE_TITLE}」`)
      continue
    }
    const positions: number[] = []
    for (const mark of SCENE_MARKS) {
      const idx = lines.findIndex((l) => l.startsWith(mark))
      if (idx < 0) {
        bad.push(`${label} 缺少段首 ${mark}`)
        positions.push(-1)
        continue
      }
      positions.push(idx)
      const content = lines
        .slice(idx)
        .join('')
        .slice(mark.length)
        .trim()
      // 只取当前段首行后面的正文；若正文换行写在下面一行，也要检查非空
      const after = lines[idx].slice(mark.length).trim() || (idx + 1 < lines.length ? lines[idx + 1] : '')
      if (!after.trim()) bad.push(`${label} 的 ${mark} 段没有内容`)
      else if (!content) bad.push(`${label} 的 ${mark} 段没有内容`)
    }
    const okPos = positions.filter((i) => i >= 0)
    for (let i = 1; i < okPos.length; i += 1) {
      if (okPos[i] <= okPos[i - 1]) {
        bad.push(`${label} 段序不对：必须依次为 ${SCENE_MARKS.join(' → ')}`)
        break
      }
    }
    if (lines.length !== 1 + SCENE_MARKS.length) bad.push(`${label} 必须恰好六行：场景主图 + 五个段首各一行（不要多余段落/空行）`)
    if (lines.some((l) => /<Picture|<Subject/i.test(l))) bad.push(`${label} 不得出现 <Picture>/<Subject> 参考图标记`)
    if (lines.length > 1 && lines.slice(1, 6).some((l) => l && !SCENE_MARKS.some((m) => l.startsWith(m)))) {
      bad.push(`${label} 含有不属于固定五段的额外行`)
    }
  }
  return [...new Set(bad)]
}

export function parseAssets(text: string): DramaAsset[] {
  const o = parseJsonObject(text, '资产')
  const list = Array.isArray(o.assets) ? o.assets : []
  const out: DramaAsset[] = []
  const seen = new Set<string>()
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue
    const a = raw as Record<string, unknown>
    const id = String(a.id ?? '').trim()
    const type = String(a.type ?? '').trim() as DramaAsset['type']
    const prompt = String(a.prompt ?? '').trim()
    if (!id || !prompt || seen.has(id)) continue
    if (type !== 'character' && type !== 'scene' && type !== 'prop') continue
    seen.add(id)
    out.push({
      id,
      type,
      name: String(a.name ?? '').trim() || id,
      aspect: String(a.aspect ?? '').trim() || undefined,
      prompt: type === 'character' ? normalizeCharacterPrompt(prompt) : type === 'scene' ? normalizeScenePrompt(prompt) : prompt
    })
  }
  if (!out.length) throw new Error('资产清单为空或格式不对（需要 assets: [{id,type,aspect,prompt}]）')
  return out
}

export const SHOT_SECTIONS = [
  'subject_definitions',
  'summary',
  'retention_analysis',
  'detailed_description',
  'overall_soundscape',
  'non_diegetic_music'
] as const

const SHOT_HEADER_RE = /^(subject_definitions|summary|retention_analysis|detailed_description|overall_soundscape|non_diegetic_music)\s*:\s*(.*)$/i

/**
 * 把分镜提示词规整为强绑定版式：六段段首逐字小写独占一行、段与段之间恰好一个空行、段内逐行且不插空行。
 * 若模型把 `summary: 内容` 写成一行，会拆成标题行 + 内容行；缺失的段不补，交给 shotPromptProblems 报错。
 */
export function normalizeShotPrompt(prompt: string): string {
  const raw = String(prompt ?? '').replace(/\r\n?/g, '\n')
  const out: string[] = []
  for (const line of raw.split('\n')) {
    const t = line.trim()
    if (!t) continue
    const m = SHOT_HEADER_RE.exec(t)
    if (m) {
      const key = m[1].toLowerCase()
      const rest = m[2].trim()
      if (out.length) out.push('')
      out.push(`${key}:`)
      if (rest) out.push(rest)
    } else {
      out.push(t)
    }
  }
  return out.join('\n').trim()
}

interface ShotSectionBlock {
  preamble: string[]
  blocks: Array<{ name: string; lines: string[] }>
  byName: Map<string, string[]>
}

function parseShotSections(normalized: string): ShotSectionBlock {
  const preamble: string[] = []
  const blocks: Array<{ name: string; lines: string[] }> = []
  const byName = new Map<string, string[]>()
  for (const line of normalized.split('\n')) {
    const t = line.trim()
    if (!t) continue
    const m = /^([a-z_]+):$/.exec(t)
    if (m && (SHOT_SECTIONS as readonly string[]).includes(m[1])) {
      const lines: string[] = []
      blocks.push({ name: m[1], lines })
      if (!byName.has(m[1])) byName.set(m[1], lines)
      continue
    }
    if (blocks.length) blocks[blocks.length - 1].lines.push(t)
    else preamble.push(t)
  }
  return { preamble, blocks, byName }
}

const SHOT_TIME_RE = /^\d{1,2}:\d{2}\.\d{3}\s*[–\-~—]\s*\d{1,2}:\d{2}\.\d{3}$/

/**
 * 强校验分镜提示词的「Ref2VA 六段格式 / T2VA 文字约束版」。返回问题清单；空数组=合格。
 * 对应内置规范：resources/skills/h3-canvas-pipeline/references/shot-prompt-format.md
 */
export function shotPromptProblems(prompt: string, hasRefs: boolean): string[] {
  const raw = String(prompt ?? '')
  if (!raw.trim()) return ['prompt 为空']
  const norm = normalizeShotPrompt(raw)
  const problems: string[] = []
  const { preamble, blocks, byName } = parseShotSections(norm)
  if (preamble.length) problems.push('六段之前出现多余文字/旧格式段首（提示词必须以 subject_definitions: 开头）')
  for (const name of SHOT_SECTIONS) {
    if (!byName.has(name)) problems.push(`缺少段首 ${name}:`)
  }
  const idxs = SHOT_SECTIONS.map((n) => blocks.findIndex((b) => b.name === n))
  if (idxs.some((i) => i < 0)) return problems
  for (let i = 1; i < idxs.length; i += 1) {
    if (idxs[i] < idxs[i - 1]) problems.push('六段顺序不对，必须是 subject_definitions → summary → retention_analysis → detailed_description → overall_soundscape → non_diegetic_music')
  }
  if (blocks.length !== SHOT_SECTIONS.length) problems.push('只允许六个段首行，不要重复或新增其他段')
  const sec = (name: string): string[] => byName.get(name) ?? []
  for (const name of SHOT_SECTIONS) {
    if (!byName.has(name)) continue
    const lines = sec(name).filter((l) => l.trim())
    if (!lines.length) problems.push(`${name}: 段内没有内容`)
  }

  const summary = sec('summary').join(' ')
  const retention = sec('retention_analysis')
  const detailed = sec('detailed_description')

  // --- detailed_description 版式：风格总述行 → [Shot k] → 时间码 → 正文 ---
  if (detailed.length) {
    if (detailed[0].startsWith('[Shot')) problems.push('detailed_description 第一行缺少风格总述（须先写一行中文风格描述，再写 [Shot 1]）')
    if (!detailed.some((l) => /^\[Shot\s+\d+\]$/.test(l))) problems.push('detailed_description 缺少独占一行的 [Shot 1] 标记')
    if (!detailed.some((l) => SHOT_TIME_RE.test(l))) problems.push('detailed_description 缺少独立一行的时间码（如 00:00.000–00:03.000）')
    const shotCount = detailed.filter((l) => /^\[Shot\s+\d+\]$/.test(l)).length
    const timeCount = detailed.filter((l) => SHOT_TIME_RE.test(l)).length
    if (shotCount && timeCount && timeCount < shotCount) problems.push('detailed_description 的每个 [Shot k] 后面都要跟一行时间码')
  }

  const all = norm
  const subjectDefs = sec('subject_definitions')
  const definedSubjects = new Map<number, { type: string; name: string }>()

  if (hasRefs) {
    // ---------- Ref2VA 六段式 ----------
    if (subjectDefs.length === 0) problems.push('subject_definitions 至少要有 1 行 <Subject k> 是 <Picture k> 中的…')
    const seen = new Set<number>()
    subjectDefs.forEach((line, i) => {
      const m = /^<Subject\s+(\d+)>\s*是\s*<Picture\s+(\d+)>\s*中的(角色|场景|道具)([^。]+)。(.*)$/.exec(line)
      if (!m) {
        problems.push(`subject_definitions 第 ${i + 1} 行不符合固定句式：<Subject k> 是 <Picture k> 中的角色/场景/道具<名称>。…`)
        return
      }
      const sn = Number(m[1])
      const pn = Number(m[2])
      const type = m[3]
      const name = m[4].trim()
      const tail = m[5].trim()
      if (sn !== pn) problems.push(`subject_definitions 第 ${i + 1} 行 <Subject ${sn}> 与 <Picture ${pn}> 编号不一致`)
      if (!Number.isFinite(sn) || sn < 1) return
      if (seen.has(sn)) problems.push(`subject_definitions 里 <Subject ${sn}> 重复`)
      seen.add(sn)
      definedSubjects.set(sn, { type, name })
      if (type === '角色') {
        if (!tail.includes('只锁这个角色的外貌和服装')) problems.push(`subject_definitions 第 ${i + 1} 行（角色）缺少固定句“只锁这个角色的外貌和服装。”`)
      } else if (type === '场景') {
        if (!tail.includes('这是这个分镜里用到的场景图') || !tail.includes('成片的空间和布景以这张图为准')) {
          problems.push(`subject_definitions 第 ${i + 1} 行（场景）缺少固定句“这是这个分镜里用到的场景图，成片的空间和布景以这张图为准。”`)
        }
      } else if (type === '道具') {
        if (!tail.includes('只锁这件道具的外形')) problems.push(`subject_definitions 第 ${i + 1} 行（道具）缺少固定句“只锁这件道具的外形。”`)
      }
    })
    const nums = [...seen].sort((a, b) => a - b)
    for (let i = 0; i < nums.length; i += 1) {
      if (nums[i] !== i + 1) {
        problems.push(`subject_definitions 的编号必须从 <Subject 1>/<Picture 1> 开始连续（当前：${nums.join(', ')}）`)
        break
      }
    }
    if (!/^\[reference generation\]\s*\S/.test(summary)) problems.push('summary 必须以 “[reference generation] ” 开头')
    // 引用编号必须都有定义
    for (const m of all.matchAll(/<Subject\s+(\d+)>/g)) {
      if (!seen.has(Number(m[1]))) problems.push(`引用了未在 subject_definitions 定义的 <Subject ${m[1]}>`)
    }
    for (const m of all.matchAll(/<Picture\s+(\d+)>/g)) {
      if (!seen.has(Number(m[1]))) problems.push(`引用了未在 subject_definitions 定义的 <Picture ${m[1]}>`)
    }
    // retention_analysis：每个 subject 一行，fully_preserved + 锁定为 <Picture k>
    for (const n of nums) {
      const lines = retention.filter((l) => new RegExp(`^<Subject\\s+${n}>`).test(l))
      if (!lines.length) {
        problems.push(`retention_analysis 缺少 <Subject ${n}> 的行`)
        continue
      }
      const line = lines[0]
      if (!/\(appears in \[Shot[^)]*\):\s*fully_preserved\s*-\s*.+锁定为\s*<Picture\s+\d+>。?$/.test(line)) {
        problems.push(`retention_analysis 的 <Subject ${n}> 行不符合：“<Subject ${n}> (appears in [Shot 1]): fully_preserved - …锁定为 <Picture ${n}>。”`)
      } else if (!new RegExp(`锁定为\\s*<Picture\\s+${n}>`).test(line)) {
        problems.push(`retention_analysis 的 <Subject ${n}> 应锁定为 <Picture ${n}>`)
      }
    }
  } else {
    // ---------- T2VA：六段文字约束版 ----------
    if (/<Picture/i.test(all)) problems.push('T2VA 文字约束版全文不得出现 <Picture（参考图片标记只属于 Ref2VA）')
    if (subjectDefs.length === 0) problems.push('subject_definitions 至少要有 1 行 <Subject k> 是角色/场景/道具…，文字约束：…')
    const seen = new Set<number>()
    subjectDefs.forEach((line, i) => {
      const m = /^<Subject\s+(\d+)>\s*是(角色|场景|道具)([^，,]+)[，,]\s*文字约束[：:]\s*(.+)$/.exec(line)
      if (!m) {
        problems.push(`subject_definitions 第 ${i + 1} 行不符合文字约束句式：<Subject k> 是角色/场景/道具<名称>，文字约束：<…>。`)
        return
      }
      const n = Number(m[1])
      if (!Number.isFinite(n) || n < 1) return
      if (seen.has(n)) problems.push(`subject_definitions 里 <Subject ${n}> 重复`)
      seen.add(n)
      definedSubjects.set(n, { type: m[2], name: m[3].trim() })
    })
    const nums = [...seen].sort((a, b) => a - b)
    for (let i = 0; i < nums.length; i += 1) {
      if (nums[i] !== i + 1) {
        problems.push(`subject_definitions 的编号必须从 <Subject 1> 开始连续（当前：${nums.join(', ')}）`)
        break
      }
    }
    if (!/^\[text generation\]\s*\S/.test(summary)) problems.push('T2VA 的 summary 必须以 “[text generation] ” 开头')
    for (const m of all.matchAll(/<Subject\s+(\d+)>/g)) {
      if (!seen.has(Number(m[1]))) problems.push(`引用了未在 subject_definitions 定义的 <Subject ${m[1]}>`)
    }
    for (const n of nums) {
      const lines = retention.filter((l) => new RegExp(`^<Subject\\s+${n}>`).test(l))
      if (!lines.length) {
        problems.push(`retention_analysis 缺少 <Subject ${n}> 的行`)
        continue
      }
      const line = lines[0]
      if (!/\(appears in \[Shot[^)]*\):\s*fully_preserved\s*-\s*.+。?$/.test(line) || !line.includes('按文字约束保持')) {
        problems.push(`retention_analysis 的 <Subject ${n}> 行应符合：“<Subject ${n}> (appears in [Shot 1]): fully_preserved - 按文字约束保持…。”`)
      }
    }
  }

  return [...new Set(problems)]
}

export function parseShots(text: string): DramaShots {
  const o = parseJsonObject(text, '分镜')
  const eps = Array.isArray(o.episodes) ? o.episodes : []
  const out: DramaShots['episodes'] = []
  for (const [i, raw] of eps.entries()) {
    if (!raw || typeof raw !== 'object') continue
    const ep = raw as Record<string, unknown>
    const no = Number.isFinite(Number(ep.no)) ? Number(ep.no) : i + 1
    const shotsRaw = Array.isArray(ep.shots) ? ep.shots : []
    const shots: DramaShot[] = []
    for (const [j, sraw] of shotsRaw.entries()) {
      if (!sraw || typeof sraw !== 'object') continue
      const s = sraw as Record<string, unknown>
      const prompt = String(s.prompt ?? '').trim()
      if (!prompt) continue
      const sec = Number(s.seconds)
      shots.push({
        id: String(s.id ?? '').trim() || `e${no}s${String(j + 1).padStart(2, '0')}`,
        title: String(s.title ?? '').trim() || `镜头 ${j + 1}`,
        seconds: Number.isFinite(sec) ? Math.max(1, Math.min(15, Math.round(sec))) : 5,
        asset_refs: Array.isArray(s.asset_refs) ? s.asset_refs.map((x) => String(x)).filter(Boolean) : [],
        prompt: normalizeShotPrompt(prompt)
      })
    }
    if (!shots.length) throw new Error(`第 ${no} 集没有可用的分镜（每镜需要 prompt）`)
    out.push({ no, title: String(ep.title ?? '').trim() || undefined, shots })
  }
  if (!out.length) throw new Error('分镜缺少 episodes[].shots')
  return { episodes: out }
}

const clampTitle = (s: string, n: number): string => [...String(s ?? '').trim()].slice(0, n).join('')
const safeKey = (s: string): string => String(s ?? '').replace(/[^a-zA-Z0-9_]/g, '_').replace(/^_+|_+$/g, '') || 'x'

const ASSET_ASPECTS = ['16:9', '9:16', '4:3', '3:4', '1:1']
const TYPE_LABEL: Record<string, string> = { character: '角色', scene: '场景', prop: '道具' }

export interface DramaGraphResult {
  op: AgentOp
  nodeCount: number
  edgeCount: number
  errors: string[]
}

/**
 * 把「已确认的大纲 / 资产 / 分镜」铺成一张画布图：
 *   - 资产 → image 节点（角色三视图 / 场景概念图 / 道具设定图），带出图 prompt 与画幅
 *   - 分镜 → video 节点（带毫秒级 H3 提示词、秒数、画幅；有参考资产时走 multiref，否则 standard）
 *   - 连线 → 按每个分镜的 asset_refs 顺序连「资产图 → 分镜视频」；顺序 = prompt 里 <Picture 1..N> 的顺序
 *   - 编组 → 资产按类型分组，分镜按集分组
 */
export function buildDramaGraphOp(brief: DramaBrief, outline: DramaOutline, assets: DramaAsset[], shots: DramaShots): DramaGraphResult {
  const nodes: GraphNodeSpec[] = []
  const edges: GraphEdgeSpec[] = []
  const errors: string[] = []
  const usedKeys = new Set<string>()
  const uniq = (base: string): string => {
    let k = base.slice(0, 24)
    let i = 1
    while (usedKeys.has(k)) {
      const suffix = `_${++i}`
      k = base.slice(0, 24 - suffix.length) + suffix
    }
    usedKeys.add(k)
    return k
  }
  const keyByAsset = new Map<string, string>()
  for (const a of assets) {
    const id = String(a.id)
    if (keyByAsset.has(id)) continue
    const key = uniq(`as_${safeKey(id)}`)
    keyByAsset.set(id, key)
    const aspect = a.aspect && ASSET_ASPECTS.includes(a.aspect) ? a.aspect : a.type === 'character' || a.type === 'prop' ? '16:9' : brief.aspect
    nodes.push({
      key,
      kind: 'image',
      title: clampTitle(`资产·${TYPE_LABEL[a.type]} ${a.name || id}`, 32),
      prompt: a.prompt.slice(0, 7900),
      tela: { aspect, mp: '4mp' },
      group: clampTitle(`资产·${TYPE_LABEL[a.type]}`, 24)
    })
  }
  const assetIds = new Set(assets.map((a) => String(a.id)))
  const seenEdge = new Set<string>()
  const usedAssets = new Set<string>()
  let shotCount = 0
  for (const ep of shots.episodes) {
    const label = `EP${ep.no} · 第${ep.no}集`
    for (const shot of ep.shots) {
      const key = uniq(`sh_${safeKey(String(ep.no))}_${safeKey(shot.id)}`)
      const refs: string[] = []
      for (const r of shot.asset_refs ?? []) {
        if (assetIds.has(r) && !refs.includes(r)) refs.push(r)
        if (refs.length >= 8) break
      }
      for (const r of shot.asset_refs ?? []) if (!assetIds.has(r)) errors.push(`分镜 ${shot.id} 引用了不存在的资产 ${r}，已忽略该参考`)
      if (!refs.length && assets.length > 0) {
        // 该镜 prompt 没有参考图（多半是 T2VA 三段式）：不要偷偷塞参考图造成图文不对应，只明确告警
        const msg = `分镜 ${ep.no}-${shot.id}「${shot.title || ''}」的 asset_refs 为空 → 没有入线（孤立节点）；请给它补一个相关资产 id（通常 出镜角色 c* + 场景 s*）后重新铺画布，或重新生成分镜`
        errors.push(msg)
      }
      const seconds = Math.max(1, Math.min(15, Math.round(Number(shot.seconds) || 5)))
      nodes.push({
        key,
        kind: 'video',
        title: clampTitle(`${ep.no}集 · ${shot.title || shot.id}`, 32),
        prompt: shot.prompt.slice(0, 7900),
        tela: { submode: refs.length ? 'multiref' : 'standard', seconds, aspect: brief.aspect, mp: '0.98' },
        group: clampTitle(label, 24)
      })
      shotCount++
      for (const r of refs) {
        const from = keyByAsset.get(r)
        if (!from) continue
        const ek = `${from}>${key}`
        if (seenEdge.has(ek)) continue
        seenEdge.add(ek)
        edges.push({ from, to: key })
        usedAssets.add(r)
      }
    }
  }
  for (const a of assets) {
    if (usedAssets.has(String(a.id))) continue
    errors.push(`资产 ${a.id}「${a.name || ''}」(${TYPE_LABEL[a.type] || a.type}) 没有被任何分镜的 asset_refs 引用 → 图片节点没有连线（孤立节点）；请在某个分镜的 asset_refs 里引用它，或从资产清单里删掉它`)
  }
  return {
    op: { op: 'create_graph', nodes, edges, layout: 'flow' },
    nodeCount: nodes.length,
    edgeCount: edges.length,
    errors: [...new Set(errors)]
  }
}

export function checkGraphSize(r: DramaGraphResult): void {
  if (r.nodeCount > GRAPH_MAX_NODES) {
    throw new Error(`这次会建 ${r.nodeCount} 个节点，超过单次上限 ${GRAPH_MAX_NODES}：请减少集数 / 每集镜头数 / 资产数后重新生成分镜`)
  }
}
