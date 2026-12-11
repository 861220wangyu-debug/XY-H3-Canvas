/**
 * MiniMax-H3 提示词规则库（与 Tela 工作台 studio/app.py 逐字对齐）
 *
 * 来源：`_build_h3_video_prompt_rules()` 与 `/api/ai-write-prompt`、`/api/polish-prompt`
 * 的 system prompt。画布不调用 Tela 的 LLM，但规则一字不改地沿用同一套，
 * 保证「同一段草稿，画布优化 / 工作台扩写」产出的结构一致。
 *
 * 时长与节拍：
 *  - H3 只吃 17k+5 帧（24fps），秒数先吸附再算窗口
 *  - 单次生成安全上限 22s；超过按 8.7s 窗口切 `||` 节拍
 */

export type H3VideoMode = 'video_t2va' | 'video_standard' | 'video_multiref' | 'video_fl2va'
export type H3Mode = H3VideoMode | 'image'

/** 24fps 下把任意秒数吸附到最近的 17k+5 帧 */
export function secondsToH3Frames(sec: number): number {
  const s = Math.max(0.5, Number(sec) || 5)
  const k = Math.max(1, Math.round((s * 24 - 5) / 17))
  return 17 * k + 5
}

export function snapH3WindowFrames(raw: number): number {
  const k = Math.max(4, Math.round(((Number(raw) || 141) - 5) / 17))
  return 17 * k + 5
}

export function snapH3WindowOverlap(raw: number, windowFrames: number): number {
  const maxJ = Math.max(1, Math.floor((windowFrames - 5) / 17) - 1)
  const j = Math.max(1, Math.min(maxJ, Math.round(((Number(raw) || 39) - 5) / 17)))
  return 17 * j + 5
}

export function countH3Windows(frames: number, windowFrames: number, windowOverlap: number): number {
  if (frames <= windowFrames) return 1
  const stride = Math.max(17, windowFrames - windowOverlap)
  return 1 + Math.ceil((frames - windowFrames) / stride)
}

export const MAX_SAFE_SINGLE_PASS_SECONDS = 22
export const MAX_RECOMMENDED_WINDOW_FRAMES = 209

export function recommendBeats(seconds: number, windowFrames = MAX_RECOMMENDED_WINDOW_FRAMES, windowOverlap = 39): number {
  const sec = Number(seconds) || 5
  if (sec <= MAX_SAFE_SINGLE_PASS_SECONDS) return 1
  const frames = secondsToH3Frames(sec)
  const wf = snapH3WindowFrames(Math.min(MAX_RECOMMENDED_WINDOW_FRAMES, Math.max(141, windowFrames)))
  const wo = snapH3WindowOverlap(windowOverlap, wf)
  return Math.max(2, countH3Windows(frames, wf, wo))
}

const WIN_LABEL_RE = /(?:第\s*[一二三四五六七八九十\d]+\s*窗|窗口\s*[一二三四五六七八九十\d]+|window\s*\d+)/gi
const SHOT_LABEL_RE = /(?:第\s*[一二三四五六七八九十\d]+\s*[镜幕段]|镜头\s*[一二三四五六七八九十\d]+|shot\s*\d+)/gi

export function countPromptWindowBeats(prompt: string): number {
  if (!prompt || !prompt.includes('||')) return 1
  return Math.max(1, prompt.split('||').filter((p) => p.trim()).length)
}

/** 与 Tela `_detect_requested_window_beats` 同逻辑：显式 || / 窗口标签 / 多镜头 / 超 22s */
export function detectBeats(text: string, seconds: number, explicitBeats = 1): number {
  if ((Number(explicitBeats) || 1) >= 2) return Number(explicitBeats)
  const s = (text ?? '').trim()
  if (s.includes('||')) return countPromptWindowBeats(s)
  const winHits = new Set(Array.from(s.matchAll(WIN_LABEL_RE)).map((m) => m[0].toLowerCase().replace(/\s+/g, '')))
  if (winHits.size >= 2) return winHits.size
  const sec = Number(seconds) || 5
  if (sec > 15) {
    const shotHits = new Set(Array.from(s.matchAll(SHOT_LABEL_RE)).map((m) => m[0].toLowerCase().replace(/\s+/g, '')))
    if (shotHits.size >= 2) return shotHits.size
  }
  if (sec > MAX_SAFE_SINGLE_PASS_SECONDS) return recommendBeats(sec)
  return 1
}

/** H3 视频通用规则（时长节奏 / [Shot N] / 台词逐字 / 音效 / N/A 音乐 / || 节拍） */
export function buildH3VideoRules(seconds: number, beats: number, isMultiref = false): string {
  const secVal = Math.max(1, Number(seconds) || 5)
  const effSec = secondsToH3Frames(secVal) / 24
  const bodyField = isMultiref ? 'detailed_description' : 'integrated_multimodal_description'
  const windowRule =
    beats >= 2
      ? `Multi-window rule: output EXACTLY ${beats} sequential window prompts separated by ' || ' ` +
        `(~${(secVal / beats).toFixed(1)}s each). Each beat must be a complete self-contained prompt block continuing seamlessly ` +
        'from where the previous beat ended—NEVER repeat events or scenes from earlier beats.'
      : `Single-pass rule: output ONE continuous prompt for the entire ${secVal}s video. ` +
        "Do NOT insert '||' separators and do NOT split the prompt into separate windows."
  return (
    `Target duration: ${secVal}s (actual ${effSec.toFixed(2)}s at 24fps). Pace camera motion, physical actions, and dialogue naturally for this exact duration without repeating scenes. ` +
    `Start ${bodyField} with '[Shot 1]' stating the visual style and opening framing (no timestamp on Shot 1). ` +
    `If an intra-clip scene cut happens, write '[Shot 2] At 00:xx.xxx, the camera cuts to ...' with a strictly increasing timestamp within ${effSec.toFixed(2)}s. ` +
    'Dialogue rule: assign stable speaker IDs like (S1), (S2) and format spoken lines as: (S1) says: <d>[Language] verbatim line</d> ' +
    '(e.g., <d>[Chinese] 报警！</d> or <d>[English] Wait!</d>). Keep spoken dialogue ONLY in its original language verbatim—' +
    'NEVER translate it, NEVER append parenthetical English translations like ("Call the police!"), and NEVER repeat the line. ' +
    'overall_soundscape: 1–3 concise English sentences for ambient sound and physical foley only (do not repeat dialogue). ' +
    "non_diegetic_music: write 'N/A' UNLESS the user explicitly requests background music / BGM / score. " +
    windowRule
  )
}

const HEADERS_3 = 'integrated_multimodal_description:\noverall_soundscape:\nnon_diegetic_music:\n'
const HEADERS_6 =
  'subject_definitions:\nsummary:\nretention_analysis:\ndetailed_description:\noverall_soundscape:\nnon_diegetic_music:\n'

export interface H3PromptOptions {
  mode: H3Mode
  seconds?: number
  bites?: number
  /** 参考图数量（决定 <Picture N> 上限与首尾帧写法） */
  imageCount?: number
  /** fl2va：'first' 只给首帧 / 'last' 只给尾帧 / 'both' 首+尾 */
  frameRole?: 'first' | 'last' | 'both'
  /** 用户草稿（扩写用） */
  notes?: string
  /** 是否有视频/音频参考 */
  otherRefs?: string[]
}

/**
 * 生成 system prompt。mode 由调用方自动识别：
 *  - 无参考图 → video_t2va
 *  - 1 张参考图 → video_standard（I2VA）
 *  - 首尾帧子模式 → video_fl2va
 *  - ≥2 张 / 参考生子模式 → video_multiref（Ref2VA 六段式）
 *  - 图片节点 → image
 */
export function buildH3System(opts: H3PromptOptions): string {
  const secVal = Math.max(1, Number(opts.seconds) || 5)
  const beats = detectBeats(opts.notes ?? '', secVal, opts.bites ?? 1)
  const effSec = secondsToH3Frames(secVal) / 24
  const pics = Array.from({ length: Math.max(0, opts.imageCount ?? 0) }, (_, i) => `<Picture ${i + 1}>`).join(', ')
  const refsLine = opts.otherRefs?.length ? ` Also reference unseen attachments: ${opts.otherRefs.join(', ')}.` : ''
  const notesLine = opts.notes?.trim()
    ? ` The user's notes: "${opts.notes.trim().slice(0, 2000)}". Use them for scene, action, mood and spoken lines.`
    : ' The user wrote no notes: choose a natural scene and action fitting the references.'
  const only = ' Output ONLY the prompt text: no explanations, no markdown fences.'

  if (opts.mode === 'image') {
    return (
      'You are the official prompt engineer for sfumato-ai/tela MiniMax-H3-Image photography. ' +
      (pics ? `Attached references: ${pics}. ` : '') +
      'Write ONE photographic English prompt (40-100 words) with framing, outfit fabric, lighting, lens and natural texture. ' +
      'Avoid tag spam like "masterpiece, 8k". Keep any <Picture N> tags intact.' +
      notesLine +
      only
    )
  }

  if (opts.mode === 'video_multiref') {
    return (
      'You write prompts for MiniMax-H3 Ref2VA video generation (sfumato-ai/tela). ' +
      (pics ? `The attached pictures are ${pics}. ` : '') +
      'Write the exact 6-section English H3 format:\n' +
      HEADERS_6 +
      'Keep all <Picture N> tags consistent.' +
      refsLine +
      ' ' +
      buildH3VideoRules(secVal, beats, true) +
      notesLine +
      only
    )
  }

  if (opts.mode === 'video_fl2va') {
    const role: 'first' | 'last' | 'both' = opts.frameRole ?? ((opts.imageCount ?? 0) >= 2 ? 'both' : 'first')
    const align =
      role === 'both' && (opts.imageCount ?? 0) >= 2
        ? `Start the output with this exact first line followed by one blank line (replace N with the final shot number):\n` +
          `How the reference pictures align with the target video — Picture 1 (from Shot 1) aligns with the 0.00-second mark of the target video; Picture 2 (from Shot N) aligns with the ${effSec.toFixed(2)}-second mark of the target video.\n` +
          'Describe a smooth continuous physical path from Picture 1 to Picture 2. '
        : role === 'last'
          ? `Start the output with this exact first line followed by one blank line (replace N with the final shot number):\n` +
            `How the reference pictures align with the target video — <Picture 1> (from [Shot N]) aligns with the ${effSec.toFixed(2)}-second mark of the target video.\n` +
            'Infer a plausible opening state and converge smoothly onto <Picture 1> at the end. '
          : `Start the output with this exact first line followed by one blank line:\n` +
            'For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.\n' +
            'Anchor on <Picture 1> and carry the action forward naturally. '
    return (
      'You write prompts for MiniMax-H3 FL2VA/I2VA/L2VA video generation (sfumato-ai/tela). ' +
      align +
      'Then write the exact 3-section English H3 format:\n' +
      HEADERS_3 +
      buildH3VideoRules(secVal, beats, false) +
      notesLine +
      only
    )
  }

  if (opts.mode === 'video_standard') {
    return (
      'You write prompts for MiniMax-H3 I2VA image-to-video generation (sfumato-ai/tela). <Picture 1> is the starting frame. ' +
      'Start the output with this exact first line followed by one blank line:\n' +
      'For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.\n' +
      'Then write the exact 3-section English H3 format:\n' +
      HEADERS_3 +
      `Anchor [Shot 1] on the subjects, clothing, composition, and scene in <Picture 1> before moving forward. ` +
      buildH3VideoRules(secVal, beats, false) +
      notesLine +
      only
    )
  }

  // T2VA：纯文本，绝不能凭空引用参考图
  return (
    'You write prompts for MiniMax-H3 T2VA text-to-video generation (sfumato-ai/tela). ' +
    'There are NO reference images in this generation: NEVER write <Picture N>, <Video N> or <Audio N> tags, ' +
    'and never imply that a reference exists. ' +
    'Write the exact 3-section English H3 format:\n' +
    HEADERS_3 +
    'Describe concrete subjects, camera lenses and continuous physical actions.' +
    buildH3VideoRules(secVal, beats, false) +
    notesLine +
    only
  )
}

/**
 * 把画布 @ chip 占位符 `{{Image 1}}` 归一成 H3 的 `<Picture 1>`（提交顺序一致），
 * 返回结果里再换回来，保证编辑器里的 chip 不丢。
 */
export function normalizeMentions(text: string): string {
  return text
    .replace(/\{\{Image\s+(\d+)\}\}/g, '<Picture $1>')
    .replace(/\{\{Video\s+(\d+)\}\}/g, '<Video $1>')
    .replace(/\{\{Audio\s+(\d+)\}\}/g, '<Audio $1>')
}

export function restoreMentions(text: string, maxPicture = 0): string {
  if (maxPicture <= 0) return text
  return text.replace(/<Picture\s+(\d+)>/g, (m, n) => (Number(n) <= maxPicture ? `{{Image ${n}}}` : m))
}

/** 节点当前的 H3 模式判定（画布侧自动识别，不依赖 Tela） */
export function resolveH3Mode(args: {
  nodeKind: 'image' | 'video' | 'config'
  genMode?: 'image' | 'video'
  submode?: string
  imageCount: number
}): H3Mode {
  const isImage = args.nodeKind === 'image' || (args.nodeKind === 'config' && args.genMode === 'image')
  if (isImage) return 'image'
  const n = args.imageCount
  const sub = args.submode ?? ''
  // 子模式决定生成器真实行为，优先跟它走：standard 只用首帧，multiref 才是参考生
  if (sub === 'fl2va' && n >= 1) return 'video_fl2va'
  if (sub === 'multiref' && n >= 1) return 'video_multiref'
  if (sub === 'standard') return n === 0 ? 'video_t2va' : 'video_standard'
  // 没设子模式：按参考图数量自动判定
  if (n === 0) return 'video_t2va'
  if (n === 1) return 'video_standard'
  return 'video_multiref'
}

export const H3_MODE_LABEL: Record<H3Mode, string> = {
  video_t2va: '文生视频 · T2VA',
  video_standard: '图生视频 · I2VA',
  video_multiref: '参考生视频 · Ref2VA',
  video_fl2va: '首尾帧 · FL2VA',
  image: '图片摄影'
}