/**
 * 术术画布 director-desk 场景格式 → TWY 导演台 DirectorState 适配层
 *
 * 术术格式关键字段（V1.4.7 逆向自 dist/assets/director-desk-*.js）：
 * - objects: 几何体/角色/组，属性 x,y,z(位置) w,h,d(尺寸) rx,yaw,rz(旋转) color + holes(墙体孔洞)
 * - actor.pose 枚举：stand/sit/crouch/kneel/supine/prone/crawl
 * - cameras: { id, name, position:[x,y,z], target:[x,y,z], fov, anim }
 * - keys / switchKeys：时间轴关键帧（60fps，range 0..1800）
 *
 * TWY 导演台：character(骨骼人形)/camera/prop + position/rotation/scale + 机位注视
 */
import type { DirectorObject, DirectorState } from './DirectorScene'

export interface ShushuObject {
  id: string
  type: string
  name: string
  x?: number
  y?: number
  z?: number
  w?: number
  h?: number
  d?: number
  rx?: number
  yaw?: number
  rz?: number
  color?: string
  pose?: string
  holes?: Array<{ x: number; y: number; w: number; h: number; side?: string }>
  children?: ShushuObject[]
}

export interface ShushuCamera {
  id: string
  name: string
  position: [number, number, number]
  target: [number, number, number]
  fov?: number
  anim?: boolean
}

export interface ShushuScene {
  format?: string
  version?: number
  title?: string
  aspect?: string
  objects?: ShushuObject[]
  cameras?: ShushuCamera[]
  keys?: Record<string, Record<string, Array<{ f: number; v: number }>>>
  switchKeys?: Array<{ f: number; camId: string }>
  range?: { from: number; to: number }
}

/** 术术 actor pose → TWY 骨骼姿势（弧度欧拉） */
export const SHUSHU_POSES: Record<string, Record<string, [number, number, number]>> = {
  stand: {},
  sit: { hipL: [-1.5, 0, 0], hipR: [-1.5, 0, 0], kneeL: [1.4, 0, 0], kneeR: [1.4, 0, 0], spine: [0.08, 0, 0] },
  crouch: { hipL: [-1.9, 0, 0], hipR: [-1.9, 0, 0], kneeL: [2.2, 0, 0], kneeR: [2.2, 0, 0], spine: [0.35, 0, 0] },
  kneel: { hipL: [-1.6, 0, 0], kneeL: [2.0, 0, 0], hipR: [-0.6, 0, 0], kneeR: [1.2, 0, 0] },
  supine: { hipL: [-0.1, 0, 0], hipR: [-0.1, 0, 0], kneeL: [0.1, 0, 0], kneeR: [0.1, 0, 0], spine: [0, 0, 0] },
  prone: { spine: [0, 0, 0], shoulderL: [1.2, 0, 0], shoulderR: [1.2, 0, 0] },
  crawl: { hipL: [-1.2, 0, 0], hipR: [-1.2, 0, 0], kneeL: [1.8, 0, 0], kneeR: [1.8, 0, 0], shoulderL: [1.4, 0, 0], shoulderR: [1.4, 0, 0], spine: [0.6, 0, 0] }
}

export const SHUSHU_TYPE_LABELS: Record<string, string> = {
  box: '方块',
  wall: '墙面',
  floor: '地面',
  ceiling: '顶面',
  cylinder: '圆柱',
  sphere: '球体',
  cone: '圆锥',
  torus: '环面',
  plane: '平面',
  circle: '圆面',
  capsule: '胶囊',
  ring: '圆环',
  torusKnot: '环面结',
  dodecahedron: '十二面体',
  icosahedron: '二十面体',
  octahedron: '八面体',
  tetrahedron: '四面体',
  actor: '角色',
  mesh: '模型',
  group: '组'
}

const deg = (d: number): number => (d * Math.PI) / 180

/**
 * 术术场景 → TWY DirectorState
 * - actor → character（pose 映射到骨骼）
 * - cameras → camera 对象（position 直接用，target → lookAtPoint）
 * - 其余几何体 → prop（TWY 场景渲染 prop 为对应几何体）
 */
export function shushuToDirector(scene: ShushuScene): DirectorState {
  const objects: DirectorObject[] = []
  const list = Array.isArray(scene.objects) ? scene.objects : []

  for (const o of list) {
    if (o.type === 'actor') {
      const rot: [number, number, number] = [deg(o.rx ?? 0), deg(o.yaw ?? 0), deg(o.rz ?? 0)]
      const pose = SHUSHU_POSES[o.pose ?? 'stand'] ?? {}
      objects.push({
        id: o.id,
        type: 'character',
        name: o.name || '角色',
        color: o.color || '#4f8ef7',
        position: [o.x ?? 0, o.y ?? 0, o.z ?? 0],
        rotation: rot,
        scale: [1, 1, 1],
        pose: JSON.parse(JSON.stringify(pose)),
        shushuShape: 'actor',
        shushuPoseName: o.pose ?? 'stand'
      })
    } else if (o.type === 'group' && Array.isArray(o.children)) {
      // 组：拆散为独立成员（TWY 无层级组）
      for (const [i, c] of o.children.entries()) {
        if (c.type === 'actor') continue
        objects.push(shushuProp(c, `${o.id}-g${i}`))
      }
    } else {
      objects.push(shushuProp(o, o.id))
    }
  }

  const cams = Array.isArray(scene.cameras) ? scene.cameras : []
  cams.forEach((c, i) => {
    objects.push({
      id: c.id || `cam-${i + 1}`,
      type: 'camera',
      name: c.name || `机位${i + 1}`,
      color: '#13d5ff',
      position: [...c.position] as [number, number, number],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
      lookAtMode: 'manual',
      lookAtPoint: [...c.target] as [number, number, number],
      shushuShape: undefined,
      shushuFov: typeof c.fov === 'number' ? c.fov : undefined
    })
  })

  if (!objects.some((o) => o.type === 'camera')) {
    objects.push({
      id: 'cam-1',
      type: 'camera',
      name: '机位1',
      color: '#13d5ff',
      position: [0, 1.62, 4.4],
      rotation: [0, 0, 0],
      scale: [1, 1, 1]
    })
  }
  if (!objects.some((o) => o.type === 'character')) {
    objects.push({
      id: 'char-1',
      type: 'character',
      name: '角色A',
      color: '#4f8ef7',
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1]
    })
  }

  const cam = objects.find((o) => o.type === 'camera')!
  return {
    objects,
    activeCameraId: cam.id,
    fov: cams[0]?.fov ?? 45
  }
}

function shushuProp(o: ShushuObject, id: string): DirectorObject {
  return {
    id,
    type: 'prop',
    name: o.name || SHUSHU_TYPE_LABELS[o.type] || o.type,
    color: o.color || '#b4b8b6',
    position: [o.x ?? 0, o.y ?? 0, o.z ?? 0],
    rotation: [deg(o.rx ?? 0), deg(o.yaw ?? 0), deg(o.rz ?? 0)],
    scale: [Math.max(0.05, (o.w ?? 2) / 2), Math.max(0.05, (o.h ?? 2) / 2), Math.max(0.05, (o.d ?? 2) / 2)],
    shushuShape: o.type,
    shushuHoles: o.holes
  }
}

/** TWY DirectorState → 术术场景（双向同步用） */
export function directorToShushu(state: DirectorState): ShushuScene {
  const objects: ShushuObject[] = []
  const cameras: ShushuCamera[] = []
  for (const o of state.objects) {
    if (o.type === 'character') {
      objects.push({
        id: o.id,
        type: 'actor',
        name: o.name,
        x: o.position[0],
        y: o.position[1],
        z: o.position[2],
        w: 0.55,
        h: 1.8,
        d: 0.4,
        rx: Math.round((o.rotation[0] * 180) / Math.PI),
        yaw: Math.round((o.rotation[1] * 180) / Math.PI),
        rz: Math.round((o.rotation[2] * 180) / Math.PI),
        color: o.color,
        pose: o.shushuPoseName ?? 'stand'
      })
    } else if (o.type === 'camera') {
      cameras.push({
        id: o.id,
        name: o.name,
        position: [...o.position] as [number, number, number],
        target: (o.lookAtPoint ?? [0, 1, 0]) as [number, number, number],
        fov: o.shushuFov ?? Math.round(state.fov)
      })
    } else {
      const inv = (v: number): number => Math.round(v * 2 * 1000) / 1000
      objects.push({
        id: o.id,
        type: o.shushuShape && o.shushuShape !== 'actor' ? o.shushuShape : 'box',
        name: o.name,
        x: o.position[0],
        y: o.position[1],
        z: o.position[2],
        w: inv(o.scale[0]),
        h: inv(o.scale[1]),
        d: inv(o.scale[2]),
        rx: Math.round((o.rotation[0] * 180) / Math.PI),
        yaw: Math.round((o.rotation[1] * 180) / Math.PI),
        rz: Math.round((o.rotation[2] * 180) / Math.PI),
        color: o.color
      })
    }
  }
  return {
    format: 'director-desk',
    version: 1,
    title: 'TWY 画布场景',
    aspect: '16:9',
    objects,
    cameras,
    keys: {},
    switchKeys: [],
    range: { from: 0, to: 1800 }
  }
}

/** 兼容：粘贴的机位代码 / 场景 JSON 抽取（对应术术「代码导入场景」「机位导入」） */
export function parseShushuPasted(text: string): ShushuScene | null {
  const fenced = text.match(/\`\`\`(?:json)?\s*([\s\S]*?)\`\`\`/)
  const candidate = fenced ? fenced[1] : text
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start < 0 || end < 0) return null
  try {
    const raw = JSON.parse(candidate.slice(start, end + 1)) as ShushuScene & { cameras?: ShushuCamera[] }
    if (Array.isArray(raw.cameras) || Array.isArray(raw.objects)) return raw
    return null
  } catch {
    return null
  }
}
