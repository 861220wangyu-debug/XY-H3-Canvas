/**
 * 剧本切分：把 .md / .txt 剧本拆成可上画布的「镜头列表」。
 *
 * 纯本地规则，不调模型 —— 目的是先给出一份稳定、可预期的结构（每镜标题/正文/台词/估时长），
 * 再由 Agent（LLM）逐镜补 H3 提示词与参数。切分不准时用户改剧本或直接让 Agent 重切。
 */

export interface ScriptShot {
  /** 从 1 开始的镜头序号 */
  index: number
  /** 镜头标题：原文标题行里的有效信息（"第3场 客栈夜雨" / "S03" / 首句摘要） */
  title: string
  /** 正文（不含标题行） */
  body: string
  /** 台词行，形如 "阿虎：你终于来了" */
  dialogue: string[]
  /** 按字数估的镜头时长（秒，夹在 5..15） */
  seconds: number
  /** 正文字数（中文按字符算） */
  chars: number
}

export type ScriptRule = 'numbered' | 'heading' | 'scene' | 'bracket' | 'blocks'

export interface ScriptParse {
  /** 剧本大标题（首个一级标题，或文件名） */
  title: string
  shots: ScriptShot[]
  rule: ScriptRule
  /** 原文总字数 */
  chars: number
  /** 切分告警（镜头太多被截断等） */
  notes: string[]
}

const MAX_SHOTS = 24
/** 中文播读约 4.2 字/秒，再加 1.5 秒起手/收尾 */
const CHARS_PER_SEC = 4.2
const MIN_SEC = 5
const MAX_SEC = 15

function estSeconds(chars: number): number {
  const s = Math.round(chars / CHARS_PER_SEC) + 1.5
  return Math.min(MAX_SEC, Math.max(MIN_SEC, Math.ceil(s)))
}

/** 标题行判定：戏剧结构的常见写法（中英混排都认） */
const HEAD_PATTERNS: Array<{ rule: ScriptRule; re: RegExp }> = [
  // 第N场 / 第N幕 / 第N集 / 第N镜
  { rule: 'scene', re: /^第\s*[0-9一二三四五六七八九十百零]+\s*[场幕集镜节]\s*(?:[：:、.\-—\s]|$)/ },
  // S01 / Shot 3 / Scene 2 / 镜头 4（后面必须跟分隔符/空白/中文，避免误吃正文里的 S1 人物代号）
  {
    rule: 'numbered',
    re: /^(?:S|s)\s*[0-9]{1,3}\s*(?:[：:、.\-—\s]|$)|^(?:Shot|SHOT|Scene|SCENE|镜头|分镜)\s*[0-9]{1,3}\s*(?:[：:、.\-—\s]|$)|^[0-9]{1,3}\s*[.、．]\s*\S/
  },
  // 【开场】【雨夜·巷口】
  { rule: 'bracket', re: /^【[^】]{1,40}】/ },
  // markdown 标题
  { rule: 'heading', re: /^#{1,6}\s+\S/ }
]

function isHeader(line: string, re: RegExp): boolean {
  return re.test(line.trim())
}

/** 去掉标题行里的装饰，留下可读名字 */
function cleanTitle(raw: string): string {
  return raw
    .replace(/^#{1,6}\s*/, '')
    .replace(/^【|】$/g, '')
    .replace(/^[-—–·*]+\s*/, '')
    .replace(/[：:、.\-—]\s*$/, '')
    .trim()
    .slice(0, 40)
}

/** 台词行：角色：内容 / 角色（情绪）：内容 / 角色(OS)：内容 */
const DIALOGUE_RE = /^(\S{1,14})\s*(?:（[^）]{0,20}）|\([^)]{0,20}\))?\s*[：:]\s*(\S.*)$/

function splitBlocks(lines: string[], headRe?: RegExp, rule?: ScriptRule): Array<{ title: string; body: string[] }> {
  const blocks: Array<{ title: string; body: string[] }> = []
  let cur: { title: string; body: string[] } | null = null
  for (const raw of lines) {
    const line = raw.replace(/\r/g, '')
    if (headRe && isHeader(line, headRe)) {
      // markdown 的 `# 书名` 只是标题，不是镜头：直接跳过，别让它把后面所有内容吞进第一块
      if (rule === 'heading' && /^#\s/.test(line.trim())) continue
      if (cur) blocks.push(cur)
      cur = { title: cleanTitle(line), body: [] }
      continue
    }
    if (!cur) {
      if (!line.trim()) continue
      cur = { title: '', body: [] }
    }
    cur.body.push(line)
  }
  if (cur) blocks.push(cur)
  return blocks.filter((b) => b.body.join('').trim().length >= 6)
}

/** 空行分块：连续两个及以上空行或单空行 + 明显的段落切换 */
function splitByBlank(lines: string[]): Array<{ title: string; body: string[] }> {
  const text = lines.join('\n')
  let chunks = text.split(/\n\s*\n\s*\n+/) // 两个空行以上先切
  if (chunks.length < 2) chunks = text.split(/\n\s*\n/) // 退化到单空行
  return chunks
    .map((c) => c.trim())
    .filter(Boolean)
    .map((c) => {
      const rows = c.split('\n')
      return { title: '', body: rows }
    })
}

function pickRule(lines: string[]): { rule: ScriptRule; blocks: Array<{ title: string; body: string[] }> } {
  for (const p of HEAD_PATTERNS) {
    const hits = lines.filter((l) => isHeader(l, p.re)).length
    if (hits < 2) continue
    const blocks = splitBlocks(lines, p.re, p.rule)
    if (blocks.length >= 2) return { rule: p.rule, blocks }
  }
  return { rule: 'blocks', blocks: splitByBlank(lines) }
}

export function parseScript(raw: string, fallbackTitle = '未命名剧本'): ScriptParse {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  const lines = text.split('\n')
  const chars = text.replace(/\s/g, '').length
  const { rule, blocks } = pickRule(lines)
  const notes: string[] = []

  let body = blocks
  if (body.length > MAX_SHOTS) {
    notes.push(`镜头数 ${body.length} 超过单次上限 ${MAX_SHOTS}，只取前 ${MAX_SHOTS} 镜（其余可再跑一次）`)
    body = body.slice(0, MAX_SHOTS)
  }
  if (!body.length) {
    body = [{ title: cleanTitle(fallbackTitle), body: [text.trim()] }]
    notes.push('没识别到分镜结构，整段按 1 个镜头处理')
  }

  const shots: ScriptShot[] = body.map((b, i) => {
    const text_ = b.body.join('\n').trim()
    const dialogue: string[] = []
    for (const l of b.body) {
      const m = l.trim().match(DIALOGUE_RE)
      if (m) dialogue.push(`${m[1]}：${m[2]}`)
    }
    const firstLine = b.body.find((l) => l.trim())?.trim() ?? ''
    const title = b.title || cleanTitle(firstLine).slice(0, 24) || `镜头 ${i + 1}`
    const c = text_.replace(/\s/g, '').length
    return {
      index: i + 1,
      title,
      body: text_,
      dialogue,
      chars: c,
      seconds: estSeconds(c)
    }
  })

  // 剧本名：首个一级标题，没有就用文件名
  const headMatch = text.match(/^#\s+(.+)$/m)
  const title = headMatch ? cleanTitle(headMatch[1]) : cleanTitle(fallbackTitle)
  return { title, shots, rule, chars, notes }
}

/** 给 LLM 的紧凑剧本稿：标题 + 每镜字数/台词 + 正文截断，避免整本原文塞爆上下文 */
export function scriptDigest(parse: ScriptParse, maxCharsPerShot = 320): string {
  const head = `剧本《${parse.title}》共 ${parse.shots.length} 镜（切分规则 ${parse.rule}，总 ${parse.chars} 字）`
  const rows = parse.shots.map((s) => {
    const body = s.body.replace(/\s+/g, ' ').slice(0, maxCharsPerShot)
    const dlg = s.dialogue.length ? `\n  台词：${s.dialogue.join(' / ').slice(0, 200)}` : ''
    return `[${s.index}] ${s.title}（${s.chars} 字 · 建议 ${s.seconds}s）\n  ${body}${dlg}`
  })
  return `${head}\n${rows.join('\n')}${parse.notes.length ? `\n注意：${parse.notes.join('；')}` : ''}`
}

/** 从文件路径取文件名（不带扩展名），做剧本名的兜底 */
export function fileTitle(filePath: string): string {
  const name = filePath.split(/[\\/]/).pop() ?? '剧本'
  return name.replace(/\.(md|markdown|txt)$/i, '')
}
