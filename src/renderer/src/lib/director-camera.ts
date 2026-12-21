/**
 * 导演台确定性取景求解。
 *
 * AI 常把中景/跟拍/双人镜头的相机距离压到 1m 内，竖屏又进一步收窄水平视野，
 * 导致角色出画或道具标签挡脸。这里在指定相机关键帧时刻，按被摄角色的高度和
 * 水平跨度反推安全距离；只改 pos/target，不改时间、FOV 和关键帧数量。
 */
import type { DirectorActor, DirectorCameraKey, DirectorPlan } from './director'
import { sampleCameraAt } from './director-probe'

export interface FrameOptions {
  /** 只处理这些时间附近的相机关键帧；不传=全部 */
  times?: number[]
  /** 只处理这些时间区间内的相机关键帧 */
  ranges?: Array<[number, number]>
  /** 区间内关键帧过稀时，补入这些采样时间 */
  ensureTimes?: number[]
  /** 强制只取景某个角色 */
  actorId?: string
  /** 全身预留高度（米），默认 2.05 */
  fitHeight?: number
}

const DEG = Math.PI / 180
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v))
const lerp = (a: number, b: number, u: number): number => a + (b - a) * u

function sampleActor(actor: DirectorActor, t: number) {
  const keys = [...actor.keys].sort((a, b) => a.t - b.t)
  if (!keys.length) return { x: 0, z: 0, y: 0 }
  if (t <= keys[0].t) return keys[0]
  const last = keys[keys.length - 1]
  if (t >= last.t) return last
  for (let i = 1; i < keys.length; i += 1) {
    if (t <= keys[i].t) {
      const a = keys[i - 1]
      const b = keys[i]
      const u = (t - a.t) / Math.max(0.0001, b.t - a.t)
      return { x: lerp(a.x, b.x, u), z: lerp(a.z, b.z, u), y: lerp(a.y ?? 0, b.y ?? 0, u) }
    }
  }
  return last
}

function yawPitchFromCamera(cam: DirectorCameraKey): { yaw: number; pitch: number } {
  let fx = cam.target[0] - cam.pos[0]
  let fy = cam.target[1] - cam.pos[1]
  let fz = cam.target[2] - cam.pos[2]
  const len = Math.hypot(fx, fy, fz)
  if (len < 0.001) return { yaw: 0, pitch: -0.08 }
  fx /= len; fy /= len; fz /= len
  return {
    yaw: Math.atan2(fx, fz),
    pitch: clamp(Math.asin(clamp(fy, -1, 1)), -0.42, 0.28)
  }
}

function selectActors(plan: DirectorPlan, cam: DirectorCameraKey, t: number, actorId?: string) {
  if (actorId) {
    const a = plan.actors.find((x) => x.id === actorId)
    return a ? [{ actor: a, p: sampleActor(a, t) }] : []
  }
  const sampled = plan.actors.map((a) => ({ actor: a, p: sampleActor(a, t) }))
  if (sampled.length <= 1) return sampled
  // 短剧导演台通常是 2–3 人对话/走位；默认全员构图，避免静止角色因离旧 target 较远被裁掉。
  if (sampled.length <= 4) return sampled
  const near = sampled.filter(({ p }) => Math.hypot(p.x - cam.target[0], p.z - cam.target[2]) <= 2.35)
  if (near.length) return near
  const nearest = sampled.reduce((best, cur) => {
    const d = Math.hypot(cur.p.x - cam.target[0], cur.p.z - cam.target[2])
    return d < best.d ? { d, item: cur } : best
  }, { d: Number.POSITIVE_INFINITY, item: sampled[0] })
  return [nearest.item]
}

/** 重算一组相机关键帧；返回新数组，不修改入参。 */
export function frameCameraKeys(plan: DirectorPlan, options: FrameOptions = {}): DirectorCameraKey[] {
  const aspectM = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(plan.aspect || '')
  const aspect = aspectM ? Number(aspectM[1]) / Number(aspectM[2]) : 9 / 16
  const fitHeight = options.fitHeight ?? 2.05
  const times = options.times
  const ranges = options.ranges

  const base = [...plan.camera].sort((a, b) => a.t - b.t)
  for (const t of options.ensureTimes ?? []) {
    const time = clamp(t, 0, plan.duration)
    if (!base.some((k) => Math.abs(k.t - time) < 0.04)) base.push(sampleCameraAt(plan.camera, time))
  }
  base.sort((a, b) => a.t - b.t)

  const inScope = (t: number): boolean => {
    if (!times?.length && !ranges?.length) return true
    if (times?.some((x) => Math.abs(x - t) < 0.45)) return true
    return Boolean(ranges?.some(([a, b]) => t >= a - 0.25 && t <= b + 0.25))
  }

  return base.map((cam) => {
      if (!inScope(cam.t)) return cam
      const subjects = selectActors(plan, cam, cam.t, options.actorId)
      if (!subjects.length) return cam

      const points = subjects.map(({ p }) => ({ x: p.x, z: p.z, y: p.y }))
      const cx = points.reduce((s, p) => s + p.x, 0) / points.length
      const cz = points.reduce((s, p) => s + p.z, 0) / points.length
      const targetY = 1.05

      const { yaw, pitch } = yawPitchFromCamera(cam)
      const rx = Math.cos(yaw)
      const rz = -Math.sin(yaw)
      let minR = Number.POSITIVE_INFINITY
      let maxR = Number.NEGATIVE_INFINITY
      for (const p of points) {
        const proj = (p.x - cx) * rx + (p.z - cz) * rz
        minR = Math.min(minR, proj)
        maxR = Math.max(maxR, proj)
      }
      const groupWidth = points.length > 1 ? (maxR - minR) + 0.85 : 0.72
      const tanV = Math.tan(((cam.fov || 38) * DEG) / 2)
      const heightDist = fitHeight / Math.max(0.08, 2 * tanV)
      const widthDist = groupWidth / Math.max(0.08, 2 * tanV * aspect)
      const distance = clamp(Math.max(heightDist, widthDist), 1.15, 7.5)

      const cp = Math.cos(pitch)
      const fx = Math.sin(yaw) * cp
      const fz = Math.cos(yaw) * cp
      const fy = Math.sin(pitch)
      const next: DirectorCameraKey = {
        ...cam,
        target: [cx, targetY, cz],
        pos: [
          cx - fx * distance,
          targetY - fy * distance,
          cz - fz * distance
        ]
      }
      // 竖屏预演机位保持在合理人眼高度，避免俯仰求解把相机压到地面或抬到天花板。
      next.pos[1] = clamp(next.pos[1], 0.85, 2.15)
      return next
    })
}
