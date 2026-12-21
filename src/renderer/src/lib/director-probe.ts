/**
 * 导演台几何体检（P1）
 *
 * 纯数学、无 three 依赖：按固定步长采样导演方案，把角色投影到相机画面，
 * 检查文字正则发现不了的空间问题。阈值参考 seedance-skill 实测经验：
 * - 主体画高 < 10% 且位移很小 → 视频模型可能直接丢掉该主体；
 * - 相机与主体几乎重叠 / 穿墙 → 画面穿帮；
 * - 移动方向与朝向相反持续一段时间 → 白模倒走（无脸人偶尤其难肉眼发现）；
 * - 长时间人、机、动作全静止 → 死时间；
 * - 单帧速度异常 → 关键帧瞬移。
 *
 * 只报告，不改写数据；点击问题可把播放头跳到 t。
 */
import type { DirectorPlan, DirectorActorKey, DirectorCameraKey } from './director'

export type IssueLevel = 'error' | 'warn' | 'info'

export interface DirectorIssue {
  id: string
  level: IssueLevel
  kind:
    | 'out_of_frame'
    | 'too_small'
    | 'camera_collision'
    | 'prop_collision'
    | 'early_entrance'
    | 'interaction_facing'
    | 'interaction_distance'
    | 'teleport'
    | 'reverse_facing'
    | 'dead_time'
    | 'target_jump'
  /** 问题起始秒 */
  t: number
  /** 持续区间结束秒（区间型问题） */
  endT?: number
  actorId?: string
  name?: string
  message: string
}

const STEP = 0.1
const ACTOR_HEIGHT = 1.7
const CHEST_Y = 1.05
const DEG2RAD = Math.PI / 180

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v))
const lerp = (a: number, b: number, u: number): number => a + (b - a) * u

function smooth(u: number): number {
  return u * u * (3 - 2 * u)
}

function sampleActor(keys: DirectorActorKey[], t: number): { x: number; z: number; y: number; yaw: number; pose: string } {
  const ks = [...keys].sort((a, b) => a.t - b.t)
  if (!ks.length) return { x: 0, z: 0, y: 0, yaw: 0, pose: 'stand' }
  if (t <= ks[0].t) return { ...ks[0], y: ks[0].y ?? 0 }
  const last = ks[ks.length - 1]
  if (t >= last.t) return { ...last, y: last.y ?? 0 }
  for (let i = 0; i < ks.length - 1; i += 1) {
    const a = ks[i]
    const b = ks[i + 1]
    if (t >= a.t && t <= b.t) {
      const u = smooth((t - a.t) / Math.max(0.0001, b.t - a.t))
      // 角度走最短弧（yaw 为角度制）
      let dy = b.yaw - a.yaw
      while (dy > 180) dy -= 360
      while (dy < -180) dy += 360
      return {
        x: lerp(a.x, b.x, u),
        z: lerp(a.z, b.z, u),
        y: lerp(a.y ?? 0, b.y ?? 0, u),
        yaw: a.yaw + dy * u,
        pose: u < 0.5 ? a.pose : b.pose
      }
    }
  }
  return { ...last, y: last.y ?? 0 }
}

function sampleCamera(keys: DirectorCameraKey[], t: number): DirectorCameraKey {
  const ks = [...keys].sort((a, b) => a.t - b.t)
  if (!ks.length) return { t, pos: [0, 1.5, 4.5], target: [0, 1, 0], fov: 38 }
  if (t <= ks[0].t) return ks[0]
  const last = ks[ks.length - 1]
  if (t >= last.t) return last
  for (let i = 0; i < ks.length - 1; i += 1) {
    const a = ks[i]
    const b = ks[i + 1]
    if (t >= a.t && t <= b.t) {
      const u = smooth((t - a.t) / Math.max(0.0001, b.t - a.t))
      return {
        t,
        pos: [lerp(a.pos[0], b.pos[0], u), lerp(a.pos[1], b.pos[1], u), lerp(a.pos[2], b.pos[2], u)],
        target: [lerp(a.target[0], b.target[0], u), lerp(a.target[1], b.target[1], u), lerp(a.target[2], b.target[2], u)],
        fov: lerp(a.fov, b.fov, u)
      }
    }
  }
  return last
}

interface Projection {
  depth: number
  ndcX: number
  ndcY: number
  heightFrac: number
}

function project(p: [number, number, number], cam: DirectorCameraKey, aspect: number): Projection {
  const [px, py, pz] = p
  const [cx, cy, cz] = cam.pos
  const [tx, ty, tz] = cam.target
  let fx = tx - cx
  let fy = ty - cy
  let fz = tz - cz
  const fl = Math.hypot(fx, fy, fz) || 1
  fx /= fl; fy /= fl; fz /= fl
  // right = normalize(cross(f, worldUp))，up = cross(right, f)
  let rx = -fz
  let rz = fx
  const rl = Math.hypot(rx, rz) || 1
  rx /= rl; rz /= rl
  const upx = -rz * fy
  const upy = rz * fx - rx * fz
  const upz = rx * fy

  const vx = px - cx
  const vy = py - cy
  const vz = pz - cz
  const depth = vx * fx + vy * fy + vz * fz
  const xCam = vx * rx + vz * rz
  const yCam = vx * upx + vy * upy + vz * upz
  const tanV = Math.tan(((cam.fov || 38) * Math.PI) / 360)
  return {
    depth,
    ndcX: xCam / Math.max(0.01, depth * tanV * aspect),
    ndcY: yCam / Math.max(0.01, depth * tanV),
    heightFrac: ACTOR_HEIGHT / Math.max(0.2, 2 * depth * tanV)
  }
}

interface IntervalAcc {
  start: number
  last: number
  active: boolean
}

const ACTOR_RADIUS = 0.3

function hitsSolidProp(x: number, z: number, prop: DirectorPlan['props'][number]): boolean {
  if (prop.collision === false || prop.pos[1] >= 1.8) return false
  if (prop.shape === 'box') {
    return Math.abs(x - prop.pos[0]) < prop.size[0] / 2 + ACTOR_RADIUS
      && Math.abs(z - prop.pos[2]) < prop.size[2] / 2 + ACTOR_RADIUS
  }
  return Math.hypot(x - prop.pos[0], z - prop.pos[2]) < prop.size[0] / 2 + ACTOR_RADIUS
}

/** 把连续采样命中合并成区间，避免同一问题每 0.1s 报一条 */
class IntervalMerger {
  private map = new Map<string, IntervalAcc>()
  constructor(private readonly minDuration = 0.3) {}

  hit(key: string, t: number): { emit: boolean; start: number; end: number } | null {
    const cur = this.map.get(key)
    if (!cur || !cur.active || t - cur.last > STEP * 2.5) {
      this.map.set(key, { start: t, last: t, active: true })
      return null
    }
    cur.last = t
    return null
  }

  /** 采样结束后取出达到时长的区间；调用方在每帧命中时无法立即知道结束，统一在 finalize 处理 */
  end(key: string, t: number): { start: number; end: number } | null {
    const cur = this.map.get(key)
    if (!cur || !cur.active) return null
    cur.active = false
    if (cur.last - cur.start >= this.minDuration) return { start: cur.start, end: cur.last }
    return null
  }

  finalize(): Array<{ key: string; start: number; end: number }> {
    const out: Array<{ key: string; start: number; end: number }> = []
    for (const [key, v] of this.map) {
      if (v.last - v.start >= this.minDuration) out.push({ key, start: v.start, end: v.last })
    }
    return out
  }
}

export function sampleCameraAt(keys: DirectorCameraKey[], t: number): DirectorCameraKey {
  return sampleCamera(keys, t)
}

export interface ActorScreenFacts {
  /** 画面左右位置 */
  side: '画面左侧' | '画面中央' | '画面右侧'
  /** 相对相机目标点的纵深 */
  depthZone: '前景' | '中景' | '后景'
  /** 相对相机的水平朝向 */
  facing: '面朝镜头' | '面朝画面深处' | '面朝画面左侧' | '面朝画面右侧'
  visible: boolean
  ndcX: number
  depth: number
}

function planAspect(plan: DirectorPlan): number {
  const m = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(plan.aspect || '')
  return m ? Number(m[1]) / Number(m[2]) : 9 / 16
}

/** 量取某时刻角色在画面中的左右、前后与朝向，用于生成 H3 站位句 */
export function actorScreenFactsAt(plan: DirectorPlan, actorId: string, t: number): ActorScreenFacts | null {
  const actor = plan.actors.find((a) => a.id === actorId)
  if (!actor) return null
  const s = sampleActor(actor.keys, clamp(t, 0, plan.duration))
  const cam = sampleCamera(plan.camera, clamp(t, 0, plan.duration))
  const pr = project([s.x, (s.y ?? 0) + CHEST_Y, s.z], cam, planAspect(plan))

  const side: ActorScreenFacts['side'] = pr.ndcX < -0.32 ? '画面左侧' : pr.ndcX > 0.32 ? '画面右侧' : '画面中央'
  const aimDist = Math.hypot(cam.target[0] - cam.pos[0], cam.target[2] - cam.pos[2]) || 1
  const depthZone: ActorScreenFacts['depthZone'] = pr.depth < aimDist * 0.72 ? '前景' : pr.depth > aimDist * 1.28 ? '后景' : '中景'

  let cfx = cam.target[0] - cam.pos[0]
  let cfz = cam.target[2] - cam.pos[2]
  const cl = Math.hypot(cfx, cfz) || 1
  cfx /= cl; cfz /= cl
  const rx = -cfz
  const rz = cfx
  const afx = Math.sin(s.yaw * DEG2RAD)
  const afz = Math.cos(s.yaw * DEG2RAD)
  const frontDot = afx * cfx + afz * cfz
  const rightDot = afx * rx + afz * rz
  const facing: ActorScreenFacts['facing'] = frontDot < -0.45
    ? '面朝镜头'
    : frontDot > 0.45
      ? '面朝画面深处'
      : rightDot > 0
        ? '面朝画面右侧'
        : '面朝画面左侧'

  return {
    side,
    depthZone,
    facing,
    visible: pr.depth > 0 && Math.abs(pr.ndcX) <= 1.05 && Math.abs(pr.ndcY) <= 1.1,
    ndcX: pr.ndcX,
    depth: pr.depth
  }
}

export type FramingSize = '大特写' | '特写' | '中近景' | '近景' | '中景' | '全景' | '远景'

/** 按画面可见高度（米）反推景别标签，阈值与 director-fix 景别表对齐 */
export function sizeLabelForHeight(h: number): FramingSize {
  if (h <= 0.45) return '大特写'
  if (h <= 0.85) return '特写'
  if (h <= 1.35) return '近景'
  if (h <= 1.75) return '中近景'
  if (h <= 2.7) return '中景'
  if (h <= 4.6) return '全景'
  return '远景'
}

export interface CameraFacts {
  distance: number
  visibleHeight: number
  size: FramingSize
  pitchDeg: number
  /** 段内实测运镜类型 */
  move: 'static' | 'push' | 'pull' | 'pan' | 'truck' | 'crane'
  /** 水平朝向变化（度） */
  yawSweepDeg: number
  /** 距离变化比例（末/初） */
  distanceRatio: number
}

/** 量取某一时刻（或一段时间）的相机几何事实；提示词必须与这些数字一致 */
export function cameraFactsAt(plan: DirectorPlan, t0: number, t1?: number): CameraFacts {
  const a = sampleCamera(plan.camera, clamp(t0, 0, plan.duration))
  const b = sampleCamera(plan.camera, clamp(t1 ?? t0, 0, plan.duration))
  const target = a.target
  const distance = Math.hypot(target[0] - a.pos[0], target[1] - a.pos[1], target[2] - a.pos[2])
  const tanV = Math.tan(((a.fov || 38) * Math.PI) / 360)
  const visibleHeight = 2 * Math.max(0.2, distance) * tanV
  const pitchDeg = (Math.asin(clamp((target[1] - a.pos[1]) / Math.max(0.01, distance), -1, 1)) * 180) / Math.PI

  const distB = Math.hypot(b.target[0] - b.pos[0], b.target[1] - b.pos[1], b.target[2] - b.pos[2])
  const distanceRatio = distB / Math.max(0.01, distance)
  const yawA = Math.atan2(a.target[0] - a.pos[0], a.target[2] - a.pos[2])
  const yawB = Math.atan2(b.target[0] - b.pos[0], b.target[2] - b.pos[2])
  let yawSweep = Math.abs(((yawB - yawA + Math.PI * 3) % (Math.PI * 2)) - Math.PI)
  yawSweep = (yawSweep * 180) / Math.PI
  const dy = b.pos[1] - a.pos[1]
  // 相对视线的横向位移
  const fx = Math.sin(yawA)
  const fz = Math.cos(yawA)
  const dx = b.pos[0] - a.pos[0]
  const dz = b.pos[2] - a.pos[2]
  const lateral = Math.abs(dx * fz - dz * fx)

  let move: CameraFacts['move'] = 'static'
  if (t1 != null && t1 - t0 > 0.05) {
    if (distanceRatio < 0.82) move = 'push'
    else if (distanceRatio > 1.22) move = 'pull'
    else if (yawSweep > 12) move = 'pan'
    else if (Math.abs(dy) > 0.35) move = 'crane'
    else if (lateral > 0.45) move = 'truck'
  }
  return {
    distance,
    visibleHeight,
    size: sizeLabelForHeight(visibleHeight),
    pitchDeg,
    move,
    yawSweepDeg: yawSweep,
    distanceRatio
  }
}

export function probeDirectorPlan(plan: DirectorPlan): DirectorIssue[] {
  const issues: DirectorIssue[] = []
  if (!plan?.actors?.length || plan.duration <= 0) return issues
  const aspectM = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(plan.aspect || '')
  const aspect = aspectM ? Number(aspectM[1]) / Number(aspectM[2]) : 9 / 16
  const times: number[] = []
  for (let t = 0; t <= plan.duration + 1e-6; t += STEP) times.push(clamp(t, 0, plan.duration))

  const outMerger = new IntervalMerger(0.3)
  const smallMerger = new IntervalMerger(0.8)
  const reverseMerger = new IntervalMerger(0.4)
  const collisionMerger = new IntervalMerger(0.2)
  const propCollisionMerger = new IntervalMerger(0.2)
  const propCollisionMeta = new Map<string, { actorId: string; propId: string }>()
  let seq = 0
  const push = (i: Omit<DirectorIssue, 'id'>): void => {
    issues.push({ id: `probe_${Date.now().toString(36)}_${seq++}`, ...i })
  }

  // 死时间检测：以 2.5s 滑窗比较首尾
  const deadWindow = 2.5
  let deadReportedAt = -10

  for (let ti = 0; ti < times.length; ti += 1) {
    const t = times[ti]
    const cam = sampleCamera(plan.camera, t)

    for (const actor of plan.actors) {
      const s = sampleActor(actor.keys, t)
      const prev = t - STEP >= 0 ? sampleActor(actor.keys, t - STEP) : null
      const speed = prev ? Math.hypot(s.x - prev.x, s.z - prev.z) / STEP : 0
      const chest: [number, number, number] = [s.x, s.y + CHEST_Y, s.z]
      const pr = project(chest, cam, aspect)
      const distCam = Math.hypot(s.x - cam.pos[0], s.z - cam.pos[2])

      for (const prop of plan.props) {
        if (hitsSolidProp(s.x, s.z, prop)) {
          const key = `prop_${actor.id}_${prop.id}`
          propCollisionMeta.set(key, { actorId: actor.id, propId: prop.id })
          propCollisionMerger.hit(key, t)
        }
      }

      // 瞬移（点问题，0.4s 冷却）
      if (speed > 6) {
        const lastTp = issues.find((i) => i.kind === 'teleport' && i.actorId === actor.id && Math.abs(i.t - t) < 0.5)
        if (!lastTp) {
          push({ level: 'error', kind: 'teleport', t, actorId: actor.id, name: actor.name, message: `${actor.name} 在 ${t.toFixed(1)}s 附近瞬时速度 ${speed.toFixed(1)}m/s，疑似关键帧跳变` })
        }
      }

      // 相机贴到角色身上（区间）
      if (pr.depth > 0 && distCam < 0.45) {
        collisionMerger.hit(`cam_${actor.id}`, t)
      }

      if (pr.depth > 0) {
        // 出画（允许少量越界，避免边缘构图误报）
        if (Math.abs(pr.ndcX) > 1.08 || Math.abs(pr.ndcY) > 1.12) {
          outMerger.hit(`out_${actor.id}`, t)
        }
        // 主体过小且低动态：需要窗口位移，用当前与 1s 前位置近似
        const back = t - 1 >= 0 ? sampleActor(actor.keys, t - 1) : null
        const move1s = back ? Math.hypot(s.x - back.x, s.z - back.z) : 0
        if (pr.heightFrac < 0.1 && move1s < 0.5) {
          smallMerger.hit(`small_${actor.id}`, t)
        }
      }

      // 倒走：水平速度方向与 yaw 朝向夹角 >120°
      if (speed > 0.45 && prev) {
        const vx = s.x - prev.x
        const vz = s.z - prev.z
        const fl = Math.hypot(vx, vz) || 1
        const fx = Math.sin(s.yaw * DEG2RAD)
        const fz = Math.cos(s.yaw * DEG2RAD)
        const dot = (vx / fl) * fx + (vz / fl) * fz
        if (dot < -0.5) reverseMerger.hit(`rev_${actor.id}`, t)
      }
    }

    // 相机 target 瞬间甩动（>2.2m/s）
    if (t - STEP >= 0) {
      const pc = sampleCamera(plan.camera, t - STEP)
      const targetSpeed = Math.hypot(cam.target[0] - pc.target[0], cam.target[2] - pc.target[2]) / STEP
      if (targetSpeed > 2.2) {
        const lastJump = issues.find((i) => i.kind === 'target_jump' && Math.abs(i.t - t) < 0.5)
        if (!lastJump) push({ level: 'warn', kind: 'target_jump', t, message: `相机注视点在 ${t.toFixed(1)}s 附近快速甩动（${targetSpeed.toFixed(1)}m/s），固定/缓推段可能出现无依据摇移` })
      }
    }

    // 死时间：窗口内人几乎不动、姿势不变、相机几乎不动
    if (t >= deadWindow && t - deadReportedAt > deadWindow) {
      const t0 = t - deadWindow
      let actorMotion = 0
      let poseChanged = false
      for (const actor of plan.actors) {
        const a = sampleActor(actor.keys, t0)
        const b = sampleActor(actor.keys, t)
        actorMotion += Math.hypot(b.x - a.x, b.z - a.z)
        if (a.pose !== b.pose) poseChanged = true
      }
      const c0 = sampleCamera(plan.camera, t0)
      const camMove = Math.hypot(cam.pos[0] - c0.pos[0], cam.pos[2] - c0.pos[2])
        + Math.hypot(cam.target[0] - c0.target[0], cam.target[1] - c0.target[1], cam.target[2] - c0.target[2])
      if (actorMotion < 0.12 && !poseChanged && camMove < 0.12) {
        deadReportedAt = t
        push({ level: 'info', kind: 'dead_time', t: t0, endT: t, message: `${t0.toFixed(1)}-${t.toFixed(1)}s 人物、动作与机位均无明显变化，确认是否为刻意停顿` })
      }
    }
  }

  for (const r of outMerger.finalize()) {
    const actorId = r.key.replace(/^out_/, '')
    const name = plan.actors.find((a) => a.id === actorId)?.name ?? '角色'
    push({ level: 'warn', kind: 'out_of_frame', t: r.start, endT: r.end, actorId, name, message: `${name} 在 ${r.start.toFixed(1)}-${r.end.toFixed(1)}s 超出画面，检查机位或走位终点` })
  }
  for (const r of smallMerger.finalize()) {
    const actorId = r.key.replace(/^small_/, '')
    const name = plan.actors.find((a) => a.id === actorId)?.name ?? '角色'
    push({ level: 'warn', kind: 'too_small', t: r.start, endT: r.end, actorId, name, message: `${name} 在 ${r.start.toFixed(1)}-${r.end.toFixed(1)}s 画高占比过小且几乎不动，视频模型可能丢失该主体，建议推近或加大走位` })
  }
  for (const r of reverseMerger.finalize()) {
    const actorId = r.key.replace(/^rev_/, '')
    const name = plan.actors.find((a) => a.id === actorId)?.name ?? '角色'
    push({ level: 'warn', kind: 'reverse_facing', t: r.start, endT: r.end, actorId, name, message: `${name} 在 ${r.start.toFixed(1)}-${r.end.toFixed(1)}s 移动方向与面朝方向相反（疑似倒走），朝向应由走位路径自动计算` })
  }
  for (const r of collisionMerger.finalize()) {
    const actorId = r.key.replace(/^cam_/, '')
    const name = plan.actors.find((a) => a.id === actorId)?.name ?? '角色'
    push({ level: 'error', kind: 'camera_collision', t: r.start, endT: r.end, actorId, name, message: `相机在 ${r.start.toFixed(1)}-${r.end.toFixed(1)}s 贴到 ${name} 身上，会出现穿模/遮挡` })
  }
  for (const r of propCollisionMerger.finalize()) {
    const meta = propCollisionMeta.get(r.key)
    const actorId = meta?.actorId ?? ''
    const propId = meta?.propId ?? ''
    const actor = plan.actors.find((a) => a.id === actorId)
    const prop = plan.props.find((p) => p.id === propId)
    if (!actor || !prop) continue
    push({
      level: 'error',
      kind: 'prop_collision',
      t: r.start,
      endT: r.end,
      actorId,
      name: actor.name,
      message: `${actor.name} 在 ${r.start.toFixed(1)}-${r.end.toFixed(1)}s 与「${prop.name}」碰撞盒重叠；终点或途经点不能放在家具内部，走位路径需绕开它`
    })
  }

  return issues.sort((a, b) => a.t - b.t)
}
