/**
 * 导演方案的轻量语义时序校验。
 *
 * 只处理几何采样无法判断、但 H3 提示词里有明确时间约束的问题，例如“第 2 秒才入画”。
 * 不做大段正则改写，只把可定位的问题反馈给 AI 修正轮。
 */
import type { DirectorPlan } from './director'
import type { DirectorIssue } from './director-probe'

interface TimedEntrance {
  time: number
  text: string
}

const CN_NUM: Record<string, number> = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 }

function parseClock(token: string): number | null {
  const m = /^(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?$/.exec(token.trim())
  if (!m) return null
  const min = Number(m[1])
  const sec = Number(m[2])
  const frac = m[3] ? Number(m[3].padEnd(3, '0').slice(0, 3)) / 1000 : 0
  return min * 60 + sec + frac
}

function parseChineseSeconds(text: string): number | null {
  const m = /(?:第\s*)?([零一二两三四五六七八九十\d]+(?:\.\d+)?)\s*秒/.exec(text)
  if (!m) return null
  const raw = m[1]
  if (/^\d+(?:\.\d+)?$/.test(raw)) return Number(raw)
  if (raw === '十') return 10
  if (raw.includes('十')) {
    const [a, b] = raw.split('十')
    const tens = a ? CN_NUM[a] ?? 1 : 1
    const ones = b ? CN_NUM[b] ?? 0 : 0
    return tens * 10 + ones
  }
  return CN_NUM[raw] ?? null
}

function sampleActorState(actor: DirectorPlan['actors'][number], t: number): { x: number; z: number; yaw: number } {
  const keys = [...actor.keys].sort((a, b) => a.t - b.t)
  if (!keys.length) return { x: 0, z: 0, yaw: 0 }
  if (t <= keys[0].t) return { x: keys[0].x, z: keys[0].z, yaw: keys[0].yaw }
  const last = keys[keys.length - 1]
  if (t >= last.t) return { x: last.x, z: last.z, yaw: last.yaw }
  for (let i = 0; i < keys.length - 1; i += 1) {
    const a = keys[i]
    const b = keys[i + 1]
    if (t >= a.t && t <= b.t) {
      const raw = (t - a.t) / Math.max(0.0001, b.t - a.t)
      const u = raw * raw * (3 - 2 * raw)
      let dyaw = b.yaw - a.yaw
      while (dyaw > 180) dyaw -= 360
      while (dyaw < -180) dyaw += 360
      return {
        x: a.x + (b.x - a.x) * u,
        z: a.z + (b.z - a.z) * u,
        yaw: a.yaw + dyaw * u
      }
    }
  }
  return { x: last.x, z: last.z, yaw: last.yaw }
}

function sampleXY(actor: DirectorPlan['actors'][number], t: number): { x: number; z: number } {
  const s = sampleActorState(actor, t)
  return { x: s.x, z: s.z }
}

function angleDelta(a: number, b: number): number {
  return Math.abs((((a - b) % 360) + 540) % 360 - 180)
}

function findEntrances(prompt: string): TimedEntrance[] {
  const out: TimedEntrance[] = []
  const verbRe = /(?:从画面[^\n。；;]{0,30}?)?(?:入画|走入画面|走进画面|进入画面|步入画面|走进来|走入|走进|enter(?:s|ing)?(?:\s+the)?\s+(?:frame|shot|picture)|walks?\s+in)/gi
  for (const verb of prompt.matchAll(verbRe)) {
    const index = verb.index ?? 0
    const before = prompt.slice(Math.max(0, index - 180), index)
    const after = prompt.slice(index, Math.min(prompt.length, index + 100))

    let time: number | null = null
    const clocks = [...before.matchAll(/\d{1,2}:\d{2}(?:[.:]\d{1,3})?/g)]
    if (clocks.length) {
      const last = clocks[clocks.length - 1][0]
      time = parseClock(last)
    }
    if (time == null) time = parseChineseSeconds(before.slice(-80))
    if (time == null) {
      const afterAt = /(?:at|after)\s+(\d+(?:\.\d+)?)\s*s(?:ec(?:ond)?s?)?/i.exec(after)
      if (afterAt) time = Number(afterAt[1])
    }
    if (time == null || !Number.isFinite(time)) continue

    // 角色归属只看当前时间码/句子内的局部文本，避免上一镜头的角色名被一起带入。
    const clockMarks = [...before.matchAll(/\d{1,2}:\d{2}(?:[.:]\d{1,3})?/g)]
    const lastClockEnd = clockMarks.length ? (clockMarks[clockMarks.length - 1].index ?? 0) + clockMarks[clockMarks.length - 1][0].length : 0
    const sentenceBreak = Math.max(
      ...['\n', '。', '；', ';', '！', '？'].map((token) => before.lastIndexOf(token) + 1),
      lastClockEnd
    )
    const localStart = Math.max(sentenceBreak, before.length - 80)
    const localText = `${before.slice(localStart)}${prompt.slice(index, Math.min(prompt.length, index + 50))}`
    out.push({ time, text: localText })
  }
  return out
}

export interface EntranceWindow {
  actorId: string
  name: string
  time: number
}

/** 识别“某角色约在第 N 秒入画”的时间窗，供体检抑制入画前的正常画外提示。 */
export function detectEntranceWindows(prompt: string, plan: DirectorPlan): EntranceWindow[] {
  if (!prompt || !plan.actors.length) return []
  const out: EntranceWindow[] = []
  for (const entrance of findEntrances(prompt)) {
    if (entrance.time <= 0.25 || entrance.time >= plan.duration - 0.2) continue
    for (const actor of plan.actors) {
      const name = actor.name?.trim()
      if (!name || name.startsWith('角色') || !entrance.text.includes(name)) continue
      if (!out.some((w) => w.actorId === actor.id && Math.abs(w.time - entrance.time) < 0.5)) {
        out.push({ actorId: actor.id, name, time: entrance.time })
      }
    }
  }
  return out
}

/** 检查“第 N 秒才入画”的角色是否在 N 秒前已经发生真实位移。 */
export function detectEarlyEntranceIssues(prompt: string, plan: DirectorPlan): DirectorIssue[] {
  if (!prompt || !plan.actors.length) return []
  const windows = detectEntranceWindows(prompt, plan)
  if (!windows.length) return []

  const issues: DirectorIssue[] = []
  let seq = 0
  for (const entrance of windows) {
    const actor = plan.actors.find((a) => a.id === entrance.actorId)
    if (!actor) continue
    const checkT = Math.max(0, entrance.time - 0.25)
    const p0 = sampleXY(actor, 0)
    const p1 = sampleXY(actor, checkT)
    const moved = Math.hypot(p1.x - p0.x, p1.z - p0.z)
    if (moved < 0.35) continue

    issues.push({
      id: `early_entrance_${Date.now().toString(36)}_${seq++}`,
      level: 'error',
      kind: 'early_entrance',
      t: 0,
      endT: checkT,
      actorId: actor.id,
      name: entrance.name,
      message: `${entrance.name} 被要求约 ${entrance.time.toFixed(1)}s 才入画，但方案在 ${checkT.toFixed(1)}s 前已移动约 ${moved.toFixed(2)}m；入画前应停在画外/原地，walk/run 位移关键帧从 ${entrance.time.toFixed(1)}s 后开始。`
    })
  }
  return issues
}

/** 提示词明确“面对面”时，检查对话静止段的 yaw 是否朝向对方。 */
export function detectInteractionFacingIssues(prompt: string, plan: DirectorPlan): DirectorIssue[] {
  if (!/面对面|面对彼此|face[- ]to[- ]face|facing each other/i.test(prompt)) return []
  if (plan.actors.length < 2) return []

  const t = Math.min(plan.duration - 0.4, Math.max(2.5, plan.duration * 0.5))
  const beforeT = Math.max(0, t - 0.5)
  const states = plan.actors.map((actor) => ({ actor, s: sampleActorState(actor, t), p0: sampleXY(actor, beforeT) }))
  const issues: DirectorIssue[] = []
  let seq = 0

  for (let i = 0; i < states.length; i += 1) {
    for (let j = i + 1; j < states.length; j += 1) {
      const a = states[i]
      const b = states[j]
      const dx = b.s.x - a.s.x
      const dz = b.s.z - a.s.z
      const distance = Math.hypot(dx, dz)
      const aMove = Math.hypot(a.s.x - a.p0.x, a.s.z - a.p0.z)
      const bMove = Math.hypot(b.s.x - b.p0.x, b.s.z - b.p0.z)
      if (aMove > 0.22 || bMove > 0.22) continue

      if (distance > 2.7) {
        issues.push({
          id: `distance_${Date.now().toString(36)}_${seq++}`,
          level: 'warn',
          kind: 'interaction_distance',
          t,
          actorId: a.actor.id,
          name: a.actor.name,
          message: `${a.actor.name} 与 ${b.actor.name} 的面对面交谈距离约 ${distance.toFixed(1)}m，超过通常对话距离；若提示词要求约 1.5–2m，应让走动角色在该距离停步。`
        })
      } else if (distance < 0.65) {
        issues.push({
          id: `distance_${Date.now().toString(36)}_${seq++}`,
          level: 'warn',
          kind: 'interaction_distance',
          t,
          actorId: a.actor.id,
          name: a.actor.name,
          message: `${a.actor.name} 与 ${b.actor.name} 的交谈距离仅 ${distance.toFixed(1)}m，容易穿模或贴脸；建议保留 0.8m 以上间距。`
        })
      }

      if (distance < 0.65 || distance > 3.2) continue

      const expectedA = (Math.atan2(dx, dz) * 180) / Math.PI
      const expectedB = (Math.atan2(-dx, -dz) * 180) / Math.PI
      const diffA = angleDelta(a.s.yaw, expectedA)
      const diffB = angleDelta(b.s.yaw, expectedB)

      if (diffA > 38) {
        issues.push({
          id: `facing_${Date.now().toString(36)}_${seq++}`,
          level: 'warn',
          kind: 'interaction_facing',
          t,
          actorId: a.actor.id,
          name: a.actor.name,
          message: `${a.actor.name} 在面对面交谈段未朝向 ${b.actor.name}（当前 yaw=${a.s.yaw.toFixed(0)}°，应约 ${expectedA.toFixed(0)}°）；需修正停步对话关键帧朝向。`
        })
      }
      if (diffB > 38) {
        issues.push({
          id: `facing_${Date.now().toString(36)}_${seq++}`,
          level: 'warn',
          kind: 'interaction_facing',
          t,
          actorId: b.actor.id,
          name: b.actor.name,
          message: `${b.actor.name} 在面对面交谈段未朝向 ${a.actor.name}（当前 yaw=${b.s.yaw.toFixed(0)}°，应约 ${expectedB.toFixed(0)}°）；需修正停步对话关键帧朝向。`
        })
      }
    }
  }
  return issues
}
