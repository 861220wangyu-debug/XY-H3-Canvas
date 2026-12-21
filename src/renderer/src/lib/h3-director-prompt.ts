/**
 * 3D 导演台 → H3 六段提示词融合
 *
 * 不另造 Seedance/白模提示词：保留原 H3 prompt 的 subject_definitions / summary /
 * retention_analysis / 台词 / 光线 / 声音段，只把导演台最终关键帧量出来的景别、
 * 运镜、站位、走位和镜尾，按 H3 的 MM:SS.mmm 时间码句式插入 detailed_description。
 *
 * 插入句使用 H3 已支持的 <Subject N>、[Shot k] 时间区间和走位动词，
 * director-fix.parseDirectorBeats 可直接识别。
 */
import { cameraFactsAt, actorScreenFactsAt, probeDirectorPlan } from './director-probe'
import { extractShotSection, replaceShotSection } from './drama-graph'
import type { DirectorActor, DirectorPlan, DirectorPoseId } from './director'

interface SubjectDef {
  n: number
  type: '角色' | '场景' | '道具'
  name: string
}

const POSE_WORD: Record<DirectorPoseId, string> = {
  stand: '站立',
  walk: '行走',
  run: '奔跑',
  turn: '转身',
  sit: '坐下',
  crouch: '下蹲',
  jump: '跳跃'
}

function formatTime(t: number): string {
  const v = Math.max(0, t)
  const mm = Math.floor(v / 60)
  const ss = v - mm * 60
  return `${String(mm).padStart(2, '0')}:${ss.toFixed(3).padStart(6, '0')}`
}

function extractSubjects(prompt: string): SubjectDef[] {
  const out: SubjectDef[] = []
  const refRe = /<Subject\s*(\d+)>\s*是\s*<Picture\s*\d+>\s*中的(角色|场景|道具)([^。\n]+?)。/g
  const textRe = /<Subject\s*(\d+)>\s*是(角色|场景|道具)([^，。\n]+?)[，,]\s*文字约束/g
  const enRe = /<Subject\s*(\d+)>\s+is\s+(?:the\s+)?(character|scene|prop)\b(?:\s+of)?\s+([\s\S]+?)\s+in\s+<Picture\s*\d+>/gi
  let m: RegExpExecArray | null
  while ((m = refRe.exec(prompt))) out.push({ n: Number(m[1]), type: m[2] as SubjectDef['type'], name: m[3].trim() })
  while ((m = textRe.exec(prompt))) out.push({ n: Number(m[1]), type: m[2] as SubjectDef['type'], name: m[3].trim() })
  while ((m = enRe.exec(prompt))) {
    const type = m[2].toLowerCase() === 'character' ? '角色' : m[2].toLowerCase() === 'scene' ? '场景' : '道具'
    out.push({ n: Number(m[1]), type, name: m[3].replace(/^the\s+/i, '').trim() })
  }
  return out.sort((a, b) => a.n - b.n)
}

function subjectRef(actor: DirectorActor, subjects: SubjectDef[], actorIndex = 0): string {
  const name = actor.name?.trim()
  const characterSubjects = subjects.filter((s) => s.type === '角色')
  const hit = name
    ? subjects.find((s) => s.type === '角色' && (s.name.includes(name) || name.includes(s.name)))
    : undefined
  if (hit) return `<Subject ${hit.n}>`
  // 英文名（Lin Wan）与中文舞台名（林晚）无法直接匹配时，按角色顺序兜底；单角色最稳。
  const fallback = characterSubjects[actorIndex] ?? (characterSubjects.length === 1 ? characterSubjects[0] : undefined)
  if (fallback) return `<Subject ${fallback.n}>`
  return name || '<Subject 1>'
}

function sideWord(label: string): string {
  if (label.includes('左')) return '左侧'
  if (label.includes('右')) return '右侧'
  return '中央'
}

function cameraLine(plan: DirectorPlan, start: number, end: number): string {
  const a = cameraFactsAt(plan, start, Math.max(start + 0.05, end))
  const endSize = cameraFactsAt(plan, end).size
  let move = '固定机位'
  if (a.move === 'push') move = `缓推${endSize !== a.size ? `至${endSize}` : ''}`
  else if (a.move === 'pull') move = `缓拉${endSize !== a.size ? `至${endSize}` : ''}`
  else if (a.move === 'pan') move = '缓慢横摇'
  else if (a.move === 'truck') move = '横向平移'
  else if (a.move === 'crane') move = '升降运动'
  return `${formatTime(start)} 镜头为${a.size}${move}，机位距主体约${a.distance.toFixed(1)}米。`
}

function actorLines(plan: DirectorPlan, actor: DirectorActor, start: number, end: number, isLastRange: boolean, ref: string): string[] {
  const keys = [...actor.keys].sort((a, b) => a.t - b.t)
  if (!keys.length) return []
  const lines: string[] = []
  const firstT = Math.max(start, keys[0].t)
  const first = actorScreenFactsAt(plan, actor.id, firstT)
  if (first) {
    lines.push(`${formatTime(start)} ${ref}位于画面${sideWord(first.side)}${first.depthZone}，${POSE_WORD[keys[0].pose] ?? '站立'}，${first.facing}。`)
  }

  for (let i = 1; i < keys.length; i += 1) {
    const a = keys[i - 1]
    const b = keys[i]
    const mid = (a.t + b.t) / 2
    if (mid < start - 0.05 || mid > end + 0.05 || b.t - a.t <= 0.04) continue
    const dx = b.x - a.x
    const dz = b.z - a.z
    const dist = Math.hypot(dx, dz)
    const poseChanged = a.pose !== b.pose && ['sit', 'crouch', 'jump', 'turn'].includes(b.pose)
    if (dist < 0.22 && !poseChanged) continue

    const fa = actorScreenFactsAt(plan, actor.id, a.t)
    const fb = actorScreenFactsAt(plan, actor.id, b.t)
    const endPlace = fb
      ? `画面${sideWord(fb.side)}${fb.depthZone}，${fb.facing}`
      : ''

    if (fa && fb && !fa.visible && fb.visible) {
      lines.push(`${formatTime(a.t)} ${ref}从画面${sideWord(fb.side)}入画，${formatTime(b.t)} 停在${endPlace}。`)
      continue
    }
    if (fa && fb && fa.visible && !fb.visible) {
      lines.push(`${formatTime(b.t)} ${ref}从画面${sideWord(fa.side)}出画。`)
      continue
    }

    if (poseChanged && dist < 0.22) {
      lines.push(`${formatTime(b.t)} ${ref}${POSE_WORD[b.pose]}，位于${endPlace}。`)
      continue
    }

    const dirs: string[] = []
    if (fa && fb && Math.abs(fb.ndcX - fa.ndcX) > 0.12) {
      dirs.push(fb.ndcX > fa.ndcX ? '向画面右侧移动' : '向画面左侧移动')
    }
    if (fa && fb && fb.depth - fa.depth < -0.35) dirs.push('向镜头方向靠近')
    else if (fa && fb && fb.depth - fa.depth > 0.35) dirs.push('向画面深处退去')
    if (!dirs.length) dirs.push('调整站位')
    const gait = b.pose === 'run' ? '奔跑' : b.pose === 'walk' ? '行走' : '移动'
    lines.push(`${formatTime(a.t)} ${ref}${dirs.join('并')}，${gait}至${formatTime(b.t)} 停在${endPlace}。`)
  }

  if (isLastRange && end - start > 0.8) {
    const last = actorScreenFactsAt(plan, actor.id, end)
    const lastKey = keys[keys.length - 1]
    if (last && lastKey.t >= start - 0.2) {
      lines.push(`${formatTime(end)} 镜尾${ref}位于画面${sideWord(last.side)}${last.depthZone}，${POSE_WORD[lastKey.pose] ?? '站立'}，${last.facing}。`)
    }
  }
  return lines
}

const RANGE_RE = /(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\s*[–—\-~～至到]\s*(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?/g

function toSec(m: RegExpExecArray, startGroup: number): number {
  const mm = Number(m[startGroup])
  const ss = Number(m[startGroup + 1])
  const ms = m[startGroup + 2] ? Number(m[startGroup + 2].padEnd(3, '0')) : 0
  return mm * 60 + ss + ms / 1000
}

export interface H3PromptResult {
  text: string
  warnings: string[]
}

export function buildH3DirectorPrompt(args: { plan: DirectorPlan; prompt: string }): H3PromptResult {
  const { plan } = args
  const original = String(args.prompt ?? '')
  const warnings: string[] = []
  const detailed = extractShotSection(original, 'detailed_description')
  if (!detailed) {
    return {
      text: original,
      warnings: ['原提示词缺少 detailed_description 段，未强行融合；请先在短剧工厂生成完整 H3 六段提示词。']
    }
  }
  if (!plan.actors.length) warnings.push('导演台没有角色关键帧，仅融合了机位时间码。')

  const subjects = extractSubjects(original)
  const issues = probeDirectorPlan(plan).filter((i) => i.level !== 'info').slice(0, 3)
  for (const issue of issues) warnings.push(issue.message)

  const ranges: Array<{ start: number; end: number; from: number; to: number }> = []
  RANGE_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = RANGE_RE.exec(detailed))) {
    ranges.push({ start: toSec(m, 1), end: toSec(m, 4), from: m.index, to: m.index + m[0].length })
  }

  const inserts = new Map<number, string[]>()
  const addAt = (offset: number, lines: string[]): void => {
    if (!lines.length) return
    inserts.set(offset, [...(inserts.get(offset) ?? []), ...lines])
  }

  if (!ranges.length) {
    const lines = [cameraLine(plan, 0, plan.duration)]
    for (const [actorIndex, actor] of plan.actors.entries()) {
      lines.push(...actorLines(plan, actor, 0, plan.duration, true, subjectRef(actor, subjects, actorIndex)))
    }
    addAt(detailed.length, lines)
  } else {
    ranges.forEach((r, i) => {
      const start = Math.max(0, Math.min(plan.duration, r.start))
      const end = Math.max(start + 0.5, Math.min(plan.duration, r.end || plan.duration))
      const lines = [cameraLine(plan, start, end)]
      for (const [actorIndex, actor] of plan.actors.entries()) {
        lines.push(...actorLines(plan, actor, start, end, i === ranges.length - 1, subjectRef(actor, subjects, actorIndex)))
      }
      let insertAt = detailed.length
      const nextRange = ranges[i + 1]
      if (nextRange) insertAt = Math.min(insertAt, nextRange.from)
      const nextShot = /^[ \t]*\[Shot\s+\d+\][ \t]*$/m
      const tail = detailed.slice(r.to)
      const shotMatch = nextShot.exec(tail)
      if (shotMatch && shotMatch.index >= 0) insertAt = Math.min(insertAt, r.to + shotMatch.index)
      addAt(insertAt, lines)
    })
  }

  let merged = detailed
  for (const [offset, lines] of [...inserts.entries()].sort((a, b) => b[0] - a[0])) {
    const prefix = merged.slice(0, offset)
    const suffix = merged.slice(offset)
    const sep = prefix && !prefix.endsWith('\n') ? '\n' : ''
    merged = `${prefix}${sep}${lines.join('\n')}\n${suffix}`
  }
  merged = merged.replace(/\n{3,}/g, '\n\n').trim()

  const text = replaceShotSection(original, 'detailed_description', merged)
  return { text, warnings }
}
