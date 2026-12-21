/** H3-Canvas 内置 3D 导演台：AI 解析 / 白模预演的数据契约（存于分镜的 shot.director） */

/**
 * 白模只做「大幅度、容易读懂」的体态展示，不做挥手/指向/思考等小幅表演；
 * 小动作与表情交给分镜提示词约束联想，避免简化人偶做出僵硬奇怪的小动作。
 */
export const DIRECTOR_POSES = [
  { id: 'stand', label: '站立' },
  { id: 'walk', label: '行走' },
  { id: 'run', label: '奔跑' },
  { id: 'turn', label: '转身' },
  { id: 'sit', label: '坐下' },
  { id: 'crouch', label: '下蹲' },
  { id: 'jump', label: '跳跃' }
] as const
export type DirectorPoseId = (typeof DIRECTOR_POSES)[number]['id']
const POSE_IDS = new Set<string>(DIRECTOR_POSES.map((p) => p.id))
const POSE_ALIASES: Record<string, DirectorPoseId> = { wave: 'stand', point: 'stand', think: 'stand', kneel: 'crouch', squat: 'crouch', stand_up: 'stand', walking: 'walk', running: 'run', jumping: 'jump', sitting: 'sit' }

export interface DirectorActorKey {
  t: number
  x: number
  z: number
  /** 离地高度（米）：仅跳跃/跃起时大于 0，落地为 0 */
  y?: number
  /** 朝向角度，0 = 面向 +Z（默认面向镜头方向），90 = 面向 +X */
  yaw: number
  pose: DirectorPoseId
}
export interface DirectorActor {
  id: string
  name: string
  color?: string
  /** 主体大致形态（多形态几何体拼凑示意）：humanoid / fish / whale / bird / vehicle / boat / capsule */
  model?: string
  keys: DirectorActorKey[]
}
export interface DirectorCameraKey {
  t: number
  pos: [number, number, number]
  target: [number, number, number]
  fov: number
}
export interface DirectorProp {
  id: string
  name: string
  shape: 'box' | 'cylinder' | 'sphere'
  pos: [number, number, number]
  size: [number, number, number]
  color?: string
  /** 多形态几何模型类型：table / sofa / chair / bed / cabinet / wall / window / tree / rock / coral / plant / fish / bird / vehicle / boat / building / sphere / cylinder / box 等 */
  model?: string
  /** 是否参与物理碰撞：实心道具 true；水面、雾、烟、光、阴影等非实体 false */
  collision?: boolean
}
export interface DirectorSound {
  dialogue?: string
  ambience?: string
}
export interface DirectorEnvironment {
  skyColor: string
  showLabels: boolean
  groundOpacity: number
  groundHeight: number
}
export interface DirectorChatMessage {
  role: 'user' | 'assistant'
  content: string
}
export interface DirectorPlan {
  version: 1
  duration: number
  fps: number
  aspect: string
  summary: string
  actors: DirectorActor[]
  camera: DirectorCameraKey[]
  props: DirectorProp[]
  sound?: DirectorSound
  environment: DirectorEnvironment
  chatHistory?: DirectorChatMessage[]
  updatedAt?: number
}

const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v))
const vec3 = (v: unknown, fallback: [number, number, number]): [number, number, number] => {
  if (!Array.isArray(v)) return fallback
  return [num(v[0], fallback[0]), num(v[1], fallback[1]), num(v[2], fallback[2])]
}
const cleanId = (raw: unknown, fallback: string): string => {
  const s = String(raw ?? '').trim()
  return s || fallback
}

export function createDefaultDirectorPlan(duration: number, aspect: string): DirectorPlan {
  const d = clamp(num(duration, 5), 1, 15)
  return {
    version: 1,
    duration: d,
    fps: 24,
    aspect: aspect || '9:16',
    summary: '白模预演初始方案',
    actors: [
      {
        id: 'actor_a',
        name: '角色A',
        keys: [
          { t: 0, x: 0, z: 0, yaw: 0, pose: 'stand' },
          { t: d, x: 0, z: 0, yaw: 0, pose: 'stand' }
        ]
      }
    ],
    camera: [
      { t: 0, pos: [0.0, 1.55, 4.6], target: [0, 1.0, 0], fov: 38 },
      { t: d, pos: [0.0, 1.5, 4.1], target: [0, 1.0, 0], fov: 38 }
    ],
    props: [],
    sound: {},
    environment: { skyColor: '#060608', showLabels: true, groundOpacity: 0.4, groundHeight: 0 },
    chatHistory: []
  }
}

/** 把 AI 返回或旧版本数据规范化成可用方案；保证时间轴、相机关键帧、姿势名都合法 */
export function normalizeDirectorPlan(raw: unknown, duration: number, aspect: string): DirectorPlan {
  const base = createDefaultDirectorPlan(duration, aspect)
  if (!raw || typeof raw !== 'object') return base
  const r = raw as Record<string, unknown>
  const d = clamp(num(r.duration, base.duration), 1, 15)
  const rawActors = Array.isArray(r.actors) ? (r.actors as unknown[]) : []
  const actors: DirectorActor[] = []
  rawActors.forEach((a, ai) => {
    if (!a || typeof a !== 'object') return
    const ar = a as Record<string, unknown>
    const rawKeys = Array.isArray(ar.keys) ? (ar.keys as unknown[]) : []
    const keys: DirectorActorKey[] = []
    rawKeys.forEach((k) => {
      if (!k || typeof k !== 'object') return
      const kr = k as Record<string, unknown>
      const poseRaw = String(kr.pose ?? 'stand').toLowerCase()
      const pose = POSE_IDS.has(poseRaw) ? (poseRaw as DirectorPoseId) : (POSE_ALIASES[poseRaw] ?? 'stand')
      keys.push({
        t: clamp(num(kr.t, 0), 0, d),
        x: clamp(num(kr.x, 0), -30, 30),
        z: clamp(num(kr.z, 0), -30, 30),
        // 只有跳跃 pose 才允许离地高度；AI 把下蹲/小动作配上 y>0 会造成莫名悬浮，统一归零
        y: pose === 'jump' ? clamp(num(kr.y, 0), 0, 4) : 0,
        yaw: num(kr.yaw, 0),
        pose
      })
    })
    keys.sort((x, y) => x.t - y.t)
    // 合并同一时刻的重复关键帧（取后者），并补齐 0 / duration 端点，避免人物在时间轴边界瞬间跳位
    const cleanKeys: DirectorActorKey[] = []
    for (const k of keys) {
      const prev = cleanKeys[cleanKeys.length - 1]
      if (prev && Math.abs(prev.t - k.t) < 0.03) cleanKeys[cleanKeys.length - 1] = k
      else cleanKeys.push(k)
    }
    if (!cleanKeys.length) cleanKeys.push({ t: 0, x: 0, y: 0, z: 0, yaw: 0, pose: 'stand' })
    if (cleanKeys[0].t > 0) cleanKeys.unshift({ ...cleanKeys[0], t: 0 })
    const tail = cleanKeys[cleanKeys.length - 1]
    if (tail.t < d) cleanKeys.push({ ...tail, t: d })
    keys.length = 0
    keys.push(...cleanKeys)
    const actorId = cleanId(ar.id, `actor_${String.fromCharCode(97 + (ai % 26))}`)
    const rawName = String(ar.name ?? '').trim()
    const fallbackName = `角色${String.fromCharCode(65 + (ai % 26))}`
    const genericName = !rawName
      || /^(角色\s*[A-Za-z0-9]+|actor[_\s-]*[a-z0-9]+|character[_\s-]*[a-z0-9]+)$/i.test(rawName)
    const meaningfulId = /[\u4e00-\u9fa5]/.test(actorId)
      || !/^(actor|character|subject)[_\s-]*[a-z0-9]+$/i.test(actorId)
    const actorName = genericName && meaningfulId ? actorId : (rawName || fallbackName)
    actors.push({
      id: actorId,
      name: actorName,
      ...(typeof ar.color === 'string' ? { color: ar.color } : {}),
      model: typeof ar.model === 'string' && ar.model ? ar.model : 'humanoid',
      keys
    })
  })
  if (!actors.length) actors.push(...base.actors)

  const rawCam = Array.isArray(r.camera) ? (r.camera as unknown[]) : []
  const camera: DirectorCameraKey[] = []
  rawCam.forEach((c) => {
    if (!c || typeof c !== 'object') return
    const cr = c as Record<string, unknown>
    camera.push({
      t: clamp(num(cr.t, 0), 0, d),
      pos: vec3(cr.pos, [0, 1.5, 4.5]).map((v, i) => clamp(v, -40, 40)) as [number, number, number],
      target: vec3(cr.target, [0, 1, 0]).map((v, i) => clamp(v, -40, 40)) as [number, number, number],
      fov: clamp(num(cr.fov, 38), 15, 110)
    })
  })
  camera.sort((x, y) => x.t - y.t)
  // 合并同一时刻重复相机关键帧（取后者），并补齐首尾，避免插值时间差为 0 导致镜头瞬间跳动
  const cleanCam: DirectorCameraKey[] = []
  for (const c of camera) {
    const prev = cleanCam[cleanCam.length - 1]
    if (prev && Math.abs(prev.t - c.t) < 0.03) cleanCam[cleanCam.length - 1] = c
    else cleanCam.push(c)
  }
  camera.length = 0
  camera.push(...cleanCam)
  if (!camera.length) camera.push(...base.camera)
  if (camera[0].t > 0) camera.unshift({ ...camera[0], t: 0 })
  if (camera[camera.length - 1].t < d) camera.push({ ...camera[camera.length - 1], t: d })

  const rawProps = Array.isArray(r.props) ? (r.props as unknown[]) : []
  const props: DirectorProp[] = []
  rawProps.forEach((p, i) => {
    if (!p || typeof p !== 'object') return
    const pr = p as Record<string, unknown>
    const shape = pr.shape === 'cylinder' || pr.shape === 'sphere' ? pr.shape : 'box'
    const name = String(pr.name ?? `道具${i + 1}`)
    // 非实体（水面/雾/烟/光/影/雨雪等）默认不参与碰撞；AI 显式 collision=false 也跳过
    const nonSolid = /水面|水域|河|湖|海|泳池|水洼|水波|雨|雾|烟|光|影|云|雪|火|空气|wind|water|river|lake|sea|pool|fog|smoke|rain|light|shadow|cloud|fire|beam|glow/i.test(name)
    const textForModel = `${name} ${String(pr.model ?? '')}`.toLowerCase()
    const inferModel = (): string => {
      const explicit = String(pr.model ?? '').trim().toLowerCase()
      if (explicit) return explicit
      if (/沙发|sofa/.test(textForModel)) return 'sofa'
      if (/茶几|咖啡桌|coffee/.test(textForModel)) return 'coffee_table'
      if (/桌|table/.test(textForModel)) return 'table'
      if (/椅|chair/.test(textForModel)) return 'chair'
      if (/床|bed/.test(textForModel)) return 'bed'
      if (/柜|书架|cabinet|shelf/.test(textForModel)) return 'cabinet'
      if (/墙|wall/.test(textForModel)) return 'wall'
      if (/窗|window/.test(textForModel)) return 'window'
      if (/圣诞树|树|tree/.test(textForModel)) return 'tree'
      if (/鱼|fish/.test(textForModel)) return 'fish'
      if (/鲸|whale/.test(textForModel)) return 'whale'
      if (/鸟|bird/.test(textForModel)) return 'bird'
      if (/珊瑚|coral/.test(textForModel)) return 'coral'
      if (/海草|水草|草|plant|kelp/.test(textForModel)) return 'plant'
      if (/石头|礁石|rock|stone/.test(textForModel)) return 'rock'
      if (/车|vehicle|car/.test(textForModel)) return 'vehicle'
      if (/船|boat|ship/.test(textForModel)) return 'boat'
      if (/房|楼|building|house/.test(textForModel)) return 'building'
      return shape
    }
    props.push({
      id: cleanId(pr.id, `prop_${i + 1}`),
      name,
      shape,
      model: inferModel(),
      pos: vec3(pr.pos, [0, 0, 0]).map((v) => clamp(v, -40, 40)) as [number, number, number],
      size: vec3(pr.size, [0.5, 0.5, 0.5]).map((v) => clamp(Math.abs(v) || 0.3, 0.05, 10)) as [number, number, number],
      ...(typeof pr.color === 'string' ? { color: pr.color } : {}),
      collision: pr.collision === false || nonSolid ? false : true
    })
  })
  const rs = r.sound && typeof r.sound === 'object' ? (r.sound as Record<string, unknown>) : null
  const re = r.environment && typeof r.environment === 'object' ? (r.environment as Record<string, unknown>) : null
  const rawChat = Array.isArray(r.chatHistory) ? (r.chatHistory as unknown[]) : []
  const chatHistory: DirectorChatMessage[] = rawChat
    .filter((m): m is Record<string, unknown> => !!m && typeof m === 'object')
    .map((m) => ({ role: m.role === 'assistant' ? 'assistant' as const : 'user' as const, content: String(m.content ?? '') }))
    .filter((m) => m.content.trim())
  return {
    version: 1,
    duration: d,
    fps: 24,
    aspect: aspect || (typeof r.aspect === 'string' ? r.aspect : '9:16'),
    summary: String(r.summary ?? base.summary),
    actors,
    camera,
    props,
    sound: { dialogue: String(rs?.dialogue ?? ''), ambience: String(rs?.ambience ?? '') },
    environment: {
      skyColor: typeof re?.skyColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(re.skyColor) ? re.skyColor : base.environment.skyColor,
      showLabels: re?.showLabels !== false,
      groundOpacity: clamp(num(re?.groundOpacity, base.environment.groundOpacity), 0, 1),
      groundHeight: clamp(num(re?.groundHeight, base.environment.groundHeight), -5, 5)
    },
    chatHistory,
    updatedAt: Date.now()
  }
}

/**
 * 白模物理碰撞约束（水平 XZ 平面）：
 * - 人物按半径 0.30m 的竖直胶囊处理，始终保持在地面上/跳跃高度；
 * - 实心道具按碰撞体积阻挡：box 用占地矩形（宽×深），cylinder/sphere 用圆形占地半径；
 * - 水面、雾、烟、光、影子等非实体（prop.collision === false）直接跳过；
 * - 多个角色互相保持最小间距，迭代数次得到不穿模的稳定位置。
 * 注意：只修正水平位置，不改写关键帧数据；每个关键帧之间的插值由渲染循环逐帧求解，所以运动过程中也不会穿过道具。
 */
export function resolveActorPositions(plan: DirectorPlan, states: Array<{ id: string; x: number; z: number }>): void {
  const actorR = 0.3
  const solids = plan.props.filter((p) => p.collision !== false && p.pos[1] < 1.8)
  for (let iter = 0; iter < 4; iter += 1) {
    for (const s of states) {
      for (const p of solids) {
        if (p.shape === 'box') {
          const hx = p.size[0] / 2 + actorR
          const hz = p.size[2] / 2 + actorR
          const dx = s.x - p.pos[0]
          const dz = s.z - p.pos[2]
          if (Math.abs(dx) < hx && Math.abs(dz) < hz) {
            const px = hx - Math.abs(dx)
            const pz = hz - Math.abs(dz)
            if (px < pz) s.x += (dx >= 0 ? 1 : -1) * px
            else s.z += (dz >= 0 ? 1 : -1) * pz
          }
        } else {
          const pr = (p.shape === 'sphere' ? p.size[0] : p.size[0]) / 2
          const minD = pr + actorR
          let dx = s.x - p.pos[0]
          let dz = s.z - p.pos[2]
          let d = Math.hypot(dx, dz)
          if (d < minD) {
            if (d < 0.0001) { dx = 1; dz = 0; d = 1 }
            s.x += (dx / d) * (minD - d)
            s.z += (dz / d) * (minD - d)
          }
        }
      }
      s.x = clamp(s.x, -30, 30)
      s.z = clamp(s.z, -30, 30)
    }
    for (let i = 0; i < states.length; i += 1) {
      for (let j = i + 1; j < states.length; j += 1) {
        const a = states[i]
        const b = states[j]
        let dx = b.x - a.x
        let dz = b.z - a.z
        let d = Math.hypot(dx, dz)
        const minD = actorR * 2
        if (d < minD) {
          if (d < 0.0001) { dx = 0.01; dz = 0; d = 0.01 }
          const push = (minD - d) / 2
          const nx = dx / d
          const nz = dz / d
          a.x -= nx * push
          a.z -= nz * push
          b.x += nx * push
          b.z += nz * push
        }
      }
    }
  }
}

/** 画幅字符串 → 预览像素尺寸（导出用 720 高竖屏 / 720 高横屏；舞台实时跟随容器） */
export function directorOutputSize(aspect: string): { w: number; h: number } {
  const m = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(aspect || '')
  const aw = m ? Number(m[1]) : 9
  const ah = m ? Number(m[2]) : 16
  const ratio = aw > 0 && ah > 0 ? aw / ah : 9 / 16
  if (ratio >= 1) return { w: 1280, h: 720 }
  return { w: 720, h: Math.round(clamp(720 / ratio, 480, 1280)) }
}
