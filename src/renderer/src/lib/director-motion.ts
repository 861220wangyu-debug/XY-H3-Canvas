/**
 * 导演台轻量碰撞运动求解。
 *
 * AI 负责语义时间码；本模块只把角色朝插值目标小步推进，并沿实心家具滑动，
 * 供 AI 取景/体检使用与播放层一致的可达位置。不做 A* 绕障和复杂运镜修补。
 */
import type { DirectorActor, DirectorPlan } from './director'
import { resolveActorPositions } from './director'

export interface TrajSample {
  t: number
  x: number
  z: number
  y: number
}

const lerp = (a: number, b: number, u: number): number => a + (b - a) * u
const smooth = (u: number): number => u * u * (3 - 2 * u)

function actorPositionAt(actor: DirectorActor, t: number): { x: number; z: number; y: number } {
  const keys = [...actor.keys].sort((a, b) => a.t - b.t)
  if (!keys.length) return { x: 0, z: 0, y: 0 }
  if (t <= keys[0].t) return { x: keys[0].x, z: keys[0].z, y: keys[0].y ?? 0 }
  const last = keys[keys.length - 1]
  if (t >= last.t) return { x: last.x, z: last.z, y: last.y ?? 0 }
  for (let i = 0; i < keys.length - 1; i += 1) {
    const a = keys[i]
    const b = keys[i + 1]
    if (t >= a.t && t <= b.t) {
      const u = smooth((t - a.t) / Math.max(0.0001, b.t - a.t))
      return {
        x: lerp(a.x, b.x, u),
        z: lerp(a.z, b.z, u),
        y: Math.max(0, lerp(a.y ?? 0, b.y ?? 0, u))
      }
    }
  }
  return { x: last.x, z: last.z, y: last.y ?? 0 }
}

export function simulateTrajectories(plan: DirectorPlan): Map<string, TrajSample[]> {
  const actorR = 0.3
  const solids = plan.props.filter((p) => p.collision !== false && p.pos[1] < 1.8)
  const blockedAt = (x: number, z: number): boolean => {
    for (const p of solids) {
      if (p.shape === 'box') {
        if (Math.abs(x - p.pos[0]) < p.size[0] / 2 + actorR && Math.abs(z - p.pos[2]) < p.size[2] / 2 + actorR) return true
      } else if (Math.hypot(x - p.pos[0], z - p.pos[2]) < p.size[0] / 2 + actorR) {
        return true
      }
    }
    return false
  }

  const dt = 1 / 48
  const duration = Math.max(0.1, plan.duration)
  const steps = Math.max(1, Math.ceil(duration / dt))
  const initial = plan.actors.map((a) => {
    const p = actorPositionAt(a, 0)
    return { id: a.id, x: p.x, z: p.z }
  })
  resolveActorPositions(plan, initial)

  const states = plan.actors.map((actor, i) => ({
    actor,
    x: initial[i]?.x ?? 0,
    z: initial[i]?.z ?? 0,
    samples: [{ t: 0, x: initial[i]?.x ?? 0, z: initial[i]?.z ?? 0, y: actorPositionAt(actor, 0).y }] as TrajSample[]
  }))

  for (let step = 1; step <= steps; step += 1) {
    const t = Math.min(duration, step * dt)
    for (const s of states) {
      const target = actorPositionAt(s.actor, t)
      const dx = target.x - s.x
      const dz = target.z - s.z
      const dist = Math.hypot(dx, dz)
      const sub = Math.max(1, Math.min(500, Math.ceil(dist / 0.03)))
      const sx = dx / sub
      const sz = dz / sub
      for (let k = 0; k < sub; k += 1) {
        let nx = s.x
        let nz = s.z
        if (!blockedAt(nx + sx, nz)) nx += sx
        if (!blockedAt(nx, nz + sz)) nz += sz
        s.x = nx
        s.z = nz
      }
    }

    for (let iter = 0; iter < 2; iter += 1) {
      for (let i = 0; i < states.length; i += 1) {
        for (let j = i + 1; j < states.length; j += 1) {
          let dx = states[j].x - states[i].x
          let dz = states[j].z - states[i].z
          let d = Math.hypot(dx, dz)
          const minD = actorR * 2 + 0.03
          if (d >= minD) continue
          if (d < 0.0001) { dx = 0.01; dz = 0; d = 0.01 }
          const push = (minD - d) / 2
          const nx = (dx / d) * push
          const nz = (dz / d) * push
          const canI = !blockedAt(states[i].x - nx, states[i].z - nz)
          const canJ = !blockedAt(states[j].x + nx, states[j].z + nz)
          if (canI) { states[i].x -= nx; states[i].z -= nz }
          if (canJ) { states[j].x += nx; states[j].z += nz }
        }
      }
    }

    for (const s of states) {
      s.x = Math.max(-30, Math.min(30, s.x))
      s.z = Math.max(-30, Math.min(30, s.z))
      s.samples.push({ t, x: s.x, z: s.z, y: actorPositionAt(s.actor, t).y })
    }
  }

  return new Map(states.map((s) => [s.actor.id, s.samples]))
}

export function sampleTrajectory(
  samples: TrajSample[] | undefined,
  t: number,
  fallback: { x: number; z: number; y: number }
): { x: number; z: number; y: number } {
  if (!samples?.length) return fallback
  if (t <= samples[0].t) return { ...samples[0] }
  const last = samples[samples.length - 1]
  if (t >= last.t) return { ...last }
  for (let i = 0; i < samples.length - 1; i += 1) {
    const a = samples[i]
    const b = samples[i + 1]
    if (t >= a.t && t <= b.t) {
      const u = (t - a.t) / Math.max(0.0001, b.t - a.t)
      return { x: lerp(a.x, b.x, u), z: lerp(a.z, b.z, u), y: lerp(a.y, b.y, u) }
    }
  }
  return { ...last }
}

/**
 * 生成只用于相机求解/体检的密集运动代理：保留原关键帧时间，并按固定步长补入
 * 碰撞求解后的实际位置。不替换用户可编辑的稀疏关键帧。
 */
export function withMotionSamples(plan: DirectorPlan, trajectories: Map<string, TrajSample[]>, step = 0.2): DirectorPlan {
  return {
    ...plan,
    actors: plan.actors.map((actor) => {
      const times = new Set<number>([0, plan.duration])
      for (let t = 0; t <= plan.duration + 1e-6; t += step) times.add(Number(t.toFixed(3)))
      for (const key of actor.keys) times.add(key.t)
      const sortedTimes = [...times].sort((a, b) => a - b)
      return {
        ...actor,
        keys: sortedTimes.map((t) => {
          const original = actor.keys.find((k) => Math.abs(k.t - t) < 0.035)
          const fallback = actorPositionAt(actor, t)
          const p = sampleTrajectory(trajectories.get(actor.id), t, fallback)
          const reference = original ?? actor.keys.reduce((best, k) => (
            Math.abs(k.t - t) < Math.abs(best.t - t) ? k : best
          ), actor.keys[0])
          return {
            t,
            x: p.x,
            y: p.y,
            z: p.z,
            yaw: reference?.yaw ?? 0,
            pose: reference?.pose ?? 'stand'
          }
        })
      }
    })
  }
}

/** 把已经落在家具/角色碰撞体内的稀疏关键帧推到最近可达位置；不补路径、不做寻路。 */
export function repairBlockedKeyPositions(plan: DirectorPlan): DirectorPlan {
  const next: DirectorPlan = structuredClone(plan)
  for (const actor of next.actors) {
    for (const key of actor.keys) {
      const state = [{ id: actor.id, x: key.x, z: key.z }]
      resolveActorPositions(next, state)
      key.x = state[0].x
      key.z = state[0].z
    }
  }
  return next
}
