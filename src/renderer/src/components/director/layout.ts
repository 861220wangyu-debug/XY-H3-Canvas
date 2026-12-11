import type { DirectorObject, DirectorState, DirectorShot } from './DirectorScene'
import { SHUSHU_POSES } from './DirectorAdapter'

/**
 * 语义场景 → 米制坐标的确定性布局引擎。
 *
 * 为什么不让模型直接给坐标：它算不准。让模型只回答"有什么、贴哪面墙、谁坐在哪把椅子上"，
 * 坐标由这里算。
 *
 * 摆放分两个区，这是不重叠的关键：
 *  - 墙带（wall zone）：黑板/窗/门/柜子/书架这类靠墙的东西，只占贴墙一条带。
 *  - 场地（floor zone）：桌/椅/床/沙发/道具，按"组行"从北往南铺，桌椅配对对齐。
 *  - 南侧永远留一条机位走廊（lane），机位站在走廊里往北拍；
 *    场地最南端到走廊之间不允许有家具，所以人和机器不会叠在一起。
 */

export interface SemanticRoom {
  kind?: 'indoor' | 'outdoor'
  width?: number
  depth?: number
  height?: number
  walls?: boolean
  floor?: boolean
}

export interface SemanticItem {
  id?: string
  name?: string
  shape?: string
  size?: [number, number, number]
  color?: string
  /** north 远墙 / south 近墙 / east / west / corner-ne 等 / center */
  anchor?: string
  /** 沿墙偏移 0~1（保留字段，实际按组均分，不信模型给的偏移） */
  offset?: number
  role?: string
}

export interface SemanticActor {
  id?: string
  name?: string
  pose?: string
  /** seat:chair-1 / beside:desk-1 / center */
  at?: string
  yaw?: number
  color?: string
}

export interface SemanticCamera {
  id?: string
  name?: string
  shot?: string
  angle?: string
  fov?: number
}

export interface SemanticShot {
  id?: string
  title?: string
  seconds?: number
  cameraId?: string
  action?: string
}

export interface SemanticScene {
  title?: string
  room?: SemanticRoom
  items?: SemanticItem[]
  actors?: SemanticActor[]
  cameras?: SemanticCamera[]
  shots?: SemanticShot[]
}

/**
 * 常见家具真实外框（米）[宽(沿墙), 高, 深]。
 * 命中就用这里的数据——模型爱把书柜写成 0.45 深 1.1 厚，直接照抄会变成柱子。
 */
const SIZE_LIB: Array<[RegExp, [number, number, number]]> = [
  [/双人床/, [2.1, 0.55, 1.8]],
  [/单人床|小床|床/, [2, 0.5, 1.2]],
  [/课桌|书桌|写字台|办公桌/, [1.2, 0.75, 0.6]],
  [/餐桌|会议桌|大桌|长桌/, [1.6, 0.75, 0.9]],
  [/讲台|讲桌/, [1, 0.9, 0.5]],
  [/桌|台子|操作台|吧台/, [1.2, 0.75, 0.7]],
  [/沙发/, [1.9, 0.8, 0.85]],
  [/椅|凳/, [0.45, 0.85, 0.45]],
  [/衣柜/, [1.8, 2.2, 0.6]],
  [/书架|书柜|置物架|货架/, [1.2, 1.9, 0.35]],
  [/柜子|柜|抽屉|床头柜/, [1.1, 1.2, 0.45]],
  [/黑板|白板/, [2.4, 1.2, 0.08]],
  [/窗|窗台/, [1.2, 1.2, 0.08]],
  [/门/, [0.9, 2.05, 0.1]],
  [/台灯/, [0.3, 0.42, 0.3]],
  [/电视|显示器|屏幕/, [1.2, 0.7, 0.08]],
  [/地毯/, [2.2, 0.02, 1.6]],
  [/植物|盆栽|绿植|花/, [0.5, 1.1, 0.5]],
  [/冰箱/, [0.7, 1.8, 0.7]],
  [/灶台|炉灶|橱柜/, [0.8, 0.9, 0.6]],
  [/钢琴/, [1.5, 1.1, 0.6]],
  [/柱子/, [0.4, 2.8, 0.4]]
]

const COLOR_LIB: Array<[RegExp, string]> = [
  [/黑板/, '#23303a'],
  [/地板|地面/, '#8a6a4a'],
  [/课桌|书桌|办公桌/, '#a6815e'],
  [/墙/, '#e8e2d8'],
  [/床/, '#cfc6bb'],
  [/窗帘/, '#d8cdc0'],
  [/沙发/, '#8b8577'],
  [/柜|架/, '#b6a894'],
  [/椅|凳/, '#8d7f6d'],
  [/窗/, '#c9d8e2'],
  [/门/, '#9c7a55'],
  [/植物|花/, '#5d7f52'],
  [/地毯/, '#7c6a5e'],
  [/钢琴/, '#2b2b2b']
]

/** 命中返回库尺寸，未命中返回 null（此时才用模型给的 size） */
function sizeOfName(name: string): [number, number, number] | null {
  for (const [re, size] of SIZE_LIB) if (re.test(name)) return size
  return null
}

function colorOfName(name: string, given?: string): string {
  if (given && /^#[0-9a-f]{6}$/i.test(given)) return given
  for (const [re, c] of COLOR_LIB) if (re.test(name)) return c
  return '#8d8d9e'
}

type Role = 'board' | 'window' | 'door' | 'cabinet' | 'shelf' | 'sofa' | 'desk' | 'seat' | 'bed' | 'prop' | 'wall' | 'floor'

/** 角色用途：决定贴在墙上还是落在地面 */
function roleOf(item: SemanticItem): Role {
  const n = String(item.name ?? '')
  const r = String(item.role ?? '').toLowerCase()
  if (r === 'board' || /黑板|白板|屏幕|电视/.test(n)) return 'board'
  if (r === 'window' || /窗/.test(n)) return 'window'
  if (r === 'door' || /门/.test(n)) return 'door'
  if (/沙发|长椅|罗汉床/.test(n)) return 'sofa'
  if (r === 'seat' || /椅|凳/.test(n)) return 'seat'
  if (r === 'bed' || /床/.test(n)) return 'bed'
  if (r === 'desk' || /桌|讲台|台子/.test(n)) return 'desk'
  if (/书架|置物架|货架/.test(n)) return 'shelf'
  if (r === 'cabinet' || /柜|架/.test(n)) return 'cabinet'
  return 'prop'
}

/** 是否只该贴墙 */
const WALL_ROLES: Role[] = ['board', 'window', 'door', 'cabinet', 'shelf', 'sofa']

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, Number.isFinite(v) ? v : lo))

let seq = 0
const nid = (prefix: string): string => `${prefix}-${Date.now().toString(36)}-${(seq++).toString(36)}`

/** 世界朝向：yaw=0 面向 -Z（北） */
function faceYaw(from: [number, number], to: [number, number]): number {
  return Math.atan2(to[0] - from[0], -(to[1] - from[1]))
}

interface Placed {
  id: string
  name: string
  role: Role
  shape: string
  size: [number, number, number]
  position: [number, number, number]
  yaw: number
  color: string
}

/** 语义场景 → 可直接渲染的场景状态 */
export function buildSceneFromSemantic(raw: SemanticScene): { state: DirectorState; title: string } {
  const room: SemanticRoom = raw.room ?? {}
  const W = clamp(room.width ?? 5.2, 3, 14)
  const D = clamp(room.depth ?? 4.6, 3, 14)
  const H = clamp(room.height ?? 2.8, 2.2, 4.5)
  const halfW = W / 2
  const halfD = D / 2
  const T = 0.12

  const objects: DirectorObject[] = []
  const placed: Placed[] = []
  const usedIds = new Set<string>()
  const uid = (want?: string, prefix = 'prop'): string => {
    let id = String(want ?? '').trim() || nid(prefix)
    while (usedIds.has(id)) id = nid(prefix)
    usedIds.add(id)
    return id
  }

  const baseOf = (shape: string): [number, number, number] => {
    if (shape === 'wall') return [2, 2, 0.08]
    if (shape === 'plane' || shape === 'floor' || shape === 'ceiling') return [2, 0.08, 2]
    return [1, 1, 1]
  }

  const push = (opts: {
    id?: string
    name: string
    role: Role
    shape: string
    size: [number, number, number]
    position: [number, number, number]
    yaw: number
    color: string
  }): Placed => {
    const id = uid(opts.id, opts.role === 'prop' ? 'prop' : opts.role)
    const base = baseOf(opts.shape)
    objects.push({
      id,
      type: 'prop',
      name: opts.name,
      color: opts.color,
      position: [Number(opts.position[0].toFixed(3)), Number(opts.position[1].toFixed(3)), Number(opts.position[2].toFixed(3))],
      rotation: [0, Number(opts.yaw.toFixed(4)), 0],
      scale: [opts.size[0] / base[0], opts.size[1] / base[1], opts.size[2] / base[2]],
      shushuShape: opts.shape
    })
    const rec: Placed = { ...opts, id }
    placed.push(rec)
    return rec
  }

  // ① 房间框架
  if (room.walls !== false) {
    const walls: Array<[string, [number, number, number], [number, number, number], number]> = [
      ['墙·北', [W, H, T], [0, H / 2, -halfD], 0],
      ['墙·南', [W, H, T], [0, H / 2, halfD], 0],
      ['墙·西', [D, H, T], [-halfW, H / 2, 0], Math.PI / 2],
      ['墙·东', [D, H, T], [halfW, H / 2, 0], Math.PI / 2]
    ]
    walls.forEach((w) => push({ name: w[0], role: 'wall', shape: 'wall', size: w[1], position: w[2], yaw: w[3], color: '#e8e2d8' }))
  }
  if (room.floor !== false) {
    push({ name: '地面', role: 'floor', shape: 'floor', size: [W, 0.04, D], position: [0, 0.02, 0], yaw: 0, color: '#8a6a4a' })
  }

  // ② 预处理：尺寸、用途、分组
  interface Slot {
    idx: number
    name: string
    role: Role
    shape: string
    size: [number, number, number]
    color: string
    anchor: string
    group: 'n' | 's' | 'e' | 'w' | 'c'
  }

  const items = (raw.items ?? []).slice(0, 18)
  const slots: Slot[] = items.map((it, i) => {
    const name = String(it.name ?? `道具${i + 1}`).slice(0, 24)
    const role = roleOf(it)
    const lib = sizeOfName(name)
    const given = it.size && it.size.length === 3 ? it.size : null
    let size: [number, number, number]
    if (lib) {
      // 库尺寸优先：AI 给的尺寸只在库里没有这种家具时才用
      size = [...lib] as [number, number, number]
    } else if (given) {
      size = [clamp(given[0], 0.1, 8), clamp(given[1], 0.08, 3.4), clamp(given[2], 0.1, 8)]
    } else {
      size = [1, 1, 1]
    }
    const a = String(it.anchor ?? 'center').toLowerCase()
    // 角落归到对应的侧墙（角落本质就是贴墙，不能落到场地中央）
    const group: Slot['group'] = a.startsWith('corner')
      ? a.includes('e')
        ? 'e'
        : 'w'
      : a.startsWith('north') || a.startsWith('back')
        ? 'n'
        : a.startsWith('south') || a.startsWith('front')
          ? 's'
          : a.startsWith('east') || a.startsWith('right')
            ? 'e'
            : a.startsWith('west') || a.startsWith('left')
              ? 'w'
              : 'c'
    return {
      idx: i,
      name,
      role,
      shape: String(it.shape ?? 'box').toLowerCase(),
      size,
      color: colorOfName(name, it.color),
      anchor: a,
      group
    }
  })

  const wallSlots = slots.filter((s) => WALL_ROLES.includes(s.role))
  const floorSlots = slots.filter((s) => !WALL_ROLES.includes(s.role))

  // ③ 墙带：同类东西按段均分，绝不叠；窗不要放在机位背后（南墙）
  const wallBuckets = new Map<string, Slot[]>()
  wallSlots.forEach((s) => {
    let g = s.group
    // 窗户挂南墙等于挂在机位背后，画面里永远看不到 —— 挪到侧面
    if (s.role === 'window' && g === 's') {
      const eastBusy = wallSlots.some((o) => o.role === 'window' && o.group === 'e')
      g = eastBusy ? 'w' : 'e'
    }
    wallBuckets.set(g, [...(wallBuckets.get(g) ?? []), s])
  })

  wallBuckets.forEach((list, g) => {
    const along = (g === 'n' || g === 's' ? W : D) - 0.5
    list.forEach((s, k) => {
      const n = list.length
      const span = s.size[0]
      // 相邻中心距必须 ≥ 自身宽度，否则同一面墙上的东西会互相插入
      const usable = Math.max(0, along - span)
      const at = n <= 1 ? 0 : -usable / 2 + (usable / (n - 1)) * k
      let x = 0
      let z = 0
      let yaw = 0
      if (g === 'n') {
        x = at
        z = -halfD + T / 2 + s.size[2] / 2
        yaw = 0
      } else if (g === 's') {
        x = at
        z = halfD - T / 2 - s.size[2] / 2
        yaw = Math.PI
      } else if (g === 'e') {
        x = halfW - T / 2 - s.size[2] / 2
        z = at
        yaw = -Math.PI / 2
      } else {
        x = -halfW + T / 2 + s.size[2] / 2
        z = at
        yaw = Math.PI / 2
      }
      // 挂件要挂到人眼高度，不能像桌腿一样贴地
      const y =
        s.role === 'board'
          ? Math.min(H - s.size[1] / 2 - 0.15, 1.55)
          : s.role === 'window'
            ? Math.min(H - s.size[1] / 2 - 0.15, 1.45)
            : s.role === 'door'
              ? s.size[1] / 2
              : s.size[1] / 2
      push({ id: String(items[s.idx]?.id ?? ''), name: s.name, role: s.role, shape: s.shape, size: s.size, position: [x, y, z], yaw, color: s.color })
    })
  })

  // ④ 场地：南侧留机位走廊，其余从北往南铺行
  const lane = clamp(D * 0.3, 0.95, 1.7)
  // 北侧留出讲台/黑板前的过道，否则老师会被夹在课桌北沿、和黑板贴死
  const zoneMinZ = -halfD + 0.85
  const zoneMaxZ = halfD - lane

  const deskSlots = floorSlots.filter((s) => s.role === 'desk' || s.role === 'bed' || s.role === 'prop')
  const seatSlots = floorSlots.filter((s) => s.role === 'seat')
  /** 椅子 → 它所挨桌面的高度与中心（人趴/躺时要落到桌面上，不能悬在椅子上） */
  const seatTop = new Map<string, { x: number; y: number; z: number }>()

  // 行顺序：北组 → 侧组 → 中组 → 南组
  const rowOrder: Array<Slot['group']> = ['n', 'e', 'w', 'c', 's']
  const rows: Slot[][] = []
  rowOrder.forEach((g) => {
    const list = deskSlots.filter((s) => s.group === g)
    if (list.length) rows.push(list)
  })

  const rowDepth = rows.map((row) =>
    Math.max(...row.map((s) => (s.role === 'desk' ? s.size[2] + 0.65 : s.role === 'bed' ? s.size[2] + 0.2 : s.size[2])))
  )
  const avail = Math.max(0.8, zoneMaxZ - zoneMinZ)
  const gapWanted = 0.34
  const needAll = rowDepth.reduce((a, b) => a + b, 0) + gapWanted * Math.max(0, rows.length - 1)
  const gap = needAll > avail ? Math.max(0.05, (avail - rowDepth.reduce((a, b) => a + b, 0)) / Math.max(1, rows.length - 1)) : gapWanted

  const deskPlaced: Placed[] = []
  let cursor = zoneMinZ
  rows.forEach((row, ri) => {
    const usableW = Math.max(1, W - 0.7)
    const cell = usableW / row.length
    row.forEach((s, k) => {
      const cx = -usableW / 2 + cell * (k + 0.5)
      const cz = cursor + rowDepth[ri] / 2
      const yaw = s.role === 'desk' ? 0 : s.group === 'e' ? -Math.PI / 2 : s.group === 'w' ? Math.PI / 2 : 0
      const p = push({
        id: String(items[s.idx]?.id ?? ''),
        name: s.name,
        role: s.role,
        shape: s.shape,
        size: s.size,
        position: [cx, s.size[1] / 2, cz],
        yaw,
        color: s.color
      })
      deskPlaced.push(p)
    })
    cursor += rowDepth[ri] + gap
  })

  // ⑤ 椅子：先找同名桌子配对（"学生椅"→"学生课桌"），对齐 x、放在桌子内侧；配不上的单独排一行
  const keyOf = (n: string): string =>
    n
      .replace(/[0-9０-９一二三四五六七八九十]/g, '')
      .replace(/课桌|书桌|餐桌|办公桌|讲台|讲桌|桌|椅|凳|座椅|沙发|床/g, '')
      .trim()
  const usedDesk = new Set<string>()
  const pairFor = (seat: Slot): Placed | null => {
    const k = keyOf(seat.name)
    const free = deskPlaced.filter((d) => (d.role === 'desk' || d.role === 'bed') && !usedDesk.has(d.id))
    if (!free.length) return null
    if (k) {
      const hit = free.find((d) => keyOf(d.name) === k)
      if (hit) return hit
    }
    return free[0]
  }

  seatSlots.forEach((s, si) => {
    const desk = pairFor(s)
    if (desk) {
      usedDesk.add(desk.id)
      const towardRoom = desk.position[2] > 0 ? -1 : 1 // 椅子放桌子靠房间中央的一侧
      const z = desk.position[2] + towardRoom * (desk.size[2] / 2 + s.size[2] / 2 + 0.1)
      const seatObj = push({
        id: String(items[s.idx]?.id ?? ''),
        name: s.name,
        role: 'seat',
        shape: s.shape,
        size: s.size,
        position: [desk.position[0], s.size[1] / 2, z],
        yaw: towardRoom < 0 ? 0 : Math.PI,
        color: s.color
      })
      // 记下这把椅子挨着的桌子高度：人趴下/躺下时要抬到桌面，不能趴在地板上
      seatTop.set(seatObj.id, { x: desk.position[0], y: desk.size[1], z: desk.position[2] })
    } else {
      // 配不上桌子的椅子排在场地最后一行，横向错开，绝不推进机位走廊
      const spread = Math.min(0.9, (W - 1.2) / Math.max(1, seatSlots.length))
      push({
        id: String(items[s.idx]?.id ?? ''),
        name: s.name,
        role: 'seat',
        shape: s.shape,
        size: s.size,
        position: [
          (si - (seatSlots.length - 1) / 2) * spread,
          s.size[1] / 2,
          clamp(cursor + s.size[2] / 2, zoneMinZ, zoneMaxZ - s.size[2] / 2)
        ],
        yaw: 0,
        color: s.color
      })
    }
  })

  // ⑥ 角色
  const seats = placed.filter((p) => p.role === 'seat' || p.role === 'sofa')
  const usedSeat = new Set<string>()
  const actors = (raw.actors ?? []).slice(0, 5)
  const charPositions: Array<[number, number]> = []

  /** 旋转后的世界占地（贴侧墙的柜子宽深会互换） */
  const worldSize = (p: Placed): [number, number] => (Math.abs(Math.sin(p.yaw)) > 0.7 ? [p.size[2], p.size[0]] : [p.size[0], p.size[2]])
  /** 这个位置会不会踩进家具里（留 0.22m 身位） */
  const occupied = (x: number, z: number): boolean =>
    placed.some((p) => {
      const [w, d] = worldSize(p)
      return Math.abs(p.position[0] - x) < w / 2 + 0.22 && Math.abs(p.position[2] - z) < d / 2 + 0.22
    })

  actors.forEach((a, i) => {
    const name = String(a.name ?? `角色${String.fromCharCode(65 + i)}`).slice(0, 20)
    const at = String(a.at ?? '').toLowerCase()
    let poseName = String(a.pose ?? 'stand').toLowerCase()
    if (!(poseName in SHUSHU_POSES)) poseName = 'stand'
    let x = 0
    let z = 0
    let yaw = 0

    const wantSeatId = at.includes(':') ? at.split(':')[1].trim() : ''
    let seat = wantSeatId ? seats.find((s) => s.id.toLowerCase() === wantSeatId && !usedSeat.has(s.id)) : undefined
    if (!seat && /^seat|^sit|坐/.test(at)) seat = seats.find((s) => !usedSeat.has(s.id))
    // 说"坐着"但没指名椅子：优先坐到场上现成的沙发/椅子上（模型常漏 id）
    if (!seat && poseName !== 'stand') seat = seats.find((s) => !usedSeat.has(s.id))

    let nearTarget: Placed | undefined
    if (seat) {
      usedSeat.add(seat.id)
      x = seat.position[0]
      z = seat.position[2]
      yaw = seat.yaw
      if (poseName === 'stand') poseName = 'sit'
    } else if (/beside|near|旁|旁侧/.test(at)) {
      const targetId = at.includes(':') ? at.split(':')[1].trim() : ''
      const near = placed.find((p) => p.id.toLowerCase() === targetId) ?? deskPlaced[0]
      nearTarget = near
      if (near) {
        // 讲台/靠北的桌子：人站到它北侧（贴黑板一边），否则站到东侧
        if (near.position[2] < 0 || near.role === 'bed') {
          x = near.position[0]
          z = Math.max(zoneMinZ, near.position[2] - near.size[2] / 2 - 0.42)
        } else {
          x = Math.min(halfW - 0.5, near.position[0] + near.size[0] / 2 + 0.45)
          z = near.position[2]
        }
        yaw = faceYaw([x, z], [0, -halfD * 0.5])
      }
    } else {
      // 场地中部，多人横向错开，面向北；踩到家具就往南挪
      const spread = actors.length > 1 ? Math.min(1.1, (W - 1.4) / actors.length) : 0
      x = (i - (actors.length - 1) / 2) * spread
      let cz = clamp((zoneMinZ + zoneMaxZ) / 2 + 0.2, zoneMinZ, zoneMaxZ)
      for (let k = 0; k < 10 && occupied(x, cz); k++) cz = Math.min(zoneMaxZ, cz + 0.28)
      z = cz
      yaw = 0
      // 说了坐着却没给椅子：就地补一把，否则人悬在半空
      if (poseName !== 'stand') {
        const lying = poseName === 'prone' || poseName === 'supine'
        // 趴/躺要有台面可趴：补一张矮桌（补椅子没用，人还是埋在地板上）
        const bed = push({
          name: lying ? `${name}的桌` : `${name}的椅子`,
          role: lying ? 'desk' : 'seat',
          shape: 'box',
          size: lying ? [1.2, 0.75, 0.6] : [0.45, 0.85, 0.45],
          position: [x, lying ? 0.38 : 0.425, z],
          yaw: 0,
          color: '#8d7f6d'
        })
        if (lying) {
          seatTop.set(`bed:${bed.id}`, { x: bed.position[0], y: bed.size[1], z: bed.position[2] })
          nearTarget = bed
        } else {
          seats.push(bed)
          usedSeat.add(bed.id)
        }
      }
    }

    if (a.yaw !== undefined && Number.isFinite(Number(a.yaw)) && !seat) yaw = (Number(a.yaw) * Math.PI) / 180
    charPositions.push([x, z])

    // 趴/躺：身体必须落在桌面或床面上，不能埋在 y=0 的地板里
    let baseY = 0
    if (poseName === 'prone' || poseName === 'supine') {
      let top = seat ? seatTop.get(seat.id) : undefined
      if (!top && nearTarget) {
        const bedTop = seatTop.get(`bed:${nearTarget.id}`)
        top = bedTop ?? { x: nearTarget.position[0], y: nearTarget.size[1], z: nearTarget.position[2] }
      }
      if (top) {
        // 趴/躺的人要明显高过台面，否则会被桌子自己挡住
        baseY = top.y + 0.05
        x = top.x
        z = top.z
      }
    }

    objects.push({
      id: uid(String(a.id ?? ''), 'char'),
      type: 'character',
      name,
      color: a.color && /^#[0-9a-f]{6}$/i.test(a.color) ? a.color : '#4f8ef7',
      position: [Number(x.toFixed(2)), Number(baseY.toFixed(2)), Number(z.toFixed(2))],
      rotation: [0, Number(yaw.toFixed(3)), 0],
      scale: [1, 1, 1],
      shushuPoseName: poseName,
      pose: JSON.parse(JSON.stringify(SHUSHU_POSES[poseName] ?? {})) as Record<string, [number, number, number]>
    })
  })

  // ⑦ 机位：站进南侧走廊，往北看主体；fov 尊重模型给的景别，只做下限保护
  const fx = charPositions.length ? charPositions.reduce((s, p) => s + p[0], 0) / charPositions.length : 0
  const fz = charPositions.length ? charPositions.reduce((s, p) => s + p[1], 0) / charPositions.length : (zoneMinZ + zoneMaxZ) / 2
  const anySit = objects.some((o) => o.type === 'character' && o.shushuPoseName && o.shushuPoseName !== 'stand')

  const southMost = placed.reduce((m, p) => Math.max(m, p.position[2] + p.size[2] / 2), -halfD)
  // 允许机位退到南墙外（破墙机位）：南墙在镜头背后，且自由视角下会自动剔透，不会挡取景
  const camZ = Math.min(Math.max(southMost + 2.2, halfD + 0.3), halfD + 1.2)
  const focusY = anySit ? 1.05 : 1.28

  const cams: SemanticCamera[] = (raw.cameras ?? []).slice(0, 4)
  const camList = cams.length
    ? cams
    : [
        { id: 'cam-1', name: '机位1', shot: 'wide', angle: 'eye', fov: 46 },
        { id: 'cam-2', name: '机位2', shot: 'medium', angle: 'eye', fov: 38 },
        { id: 'cam-3', name: '机位3', shot: 'close', angle: 'low', fov: 30 }
      ]

  const camObjects: DirectorObject[] = []
  const camXs: number[] = []
  camList.forEach((c, i) => {
    const shot = String(c.shot ?? 'medium').toLowerCase()
    const angle = String(c.angle ?? 'eye').toLowerCase()
    const camY = angle === 'low' ? 0.62 : angle === 'high' ? 2.3 : angle === 'top' ? 2.7 : 1.45
    // 机位不跟着人物跑（人贴墙时跟着跑会全挤在墙角），按房间宽度分三档：半侧、左、右
    // 第一档不放在正中：主体常在 x=0，机位正对就会把几个人压成一条线
    const slots = [W * 0.18, -W * 0.3, W * 0.3]
    let camX = clamp((slots[i] ?? 0) + (i === 0 ? fx * 0.3 : 0), -halfW + 0.5, halfW - 0.5)
    if (camXs.some((u) => Math.abs(u - camX) < 0.6)) {
      camX = clamp(camX + (camX >= 0 ? -W * 0.28 : W * 0.28), -halfW + 0.5, halfW - 0.5)
    }
    camXs.push(camX)
    const dist = Math.max(0.8, Math.hypot(camX - fx, camZ - fz))
    const minFov = (2 * Math.atan(0.62 / (2 * dist)) * 180) / Math.PI
    const givenFov = Number(c.fov ?? (shot === 'close' ? 32 : shot === 'wide' ? 46 : 38))
    const fov = clamp(Math.max(givenFov, minFov), 18, 82)
    const lookY = angle === 'high' ? focusY * 0.75 : angle === 'low' ? focusY * 1.25 : focusY
    camObjects.push({
      id: uid(String(c.id ?? ''), 'cam'),
      type: 'camera',
      name: String(c.name ?? `机位${i + 1}`),
      color: '#13d5ff',
      position: [Number(camX.toFixed(2)), camY, Number(camZ.toFixed(2))],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
      lookAtMode: 'manual',
      lookAtPoint: [Number(fx.toFixed(2)), Number(lookY.toFixed(2)), Number(fz.toFixed(2))],
      shushuFov: Number(fov.toFixed(1))
    })
  })

  const camIds = new Set(camObjects.map((c) => c.id))
  const shots: DirectorShot[] = (raw.shots ?? []).slice(0, 6).map((s, i) => ({
    id: String(s.id ?? `s${i + 1}`),
    title: String(s.title ?? `镜头${i + 1}`).slice(0, 20),
    seconds: clamp(Number(s.seconds ?? 5), 3, 10),
    cameraId: s.cameraId && camIds.has(String(s.cameraId)) ? String(s.cameraId) : camObjects[Math.min(i, camObjects.length - 1)].id,
    action: String(s.action ?? '').slice(0, 80),
    prompt: ''
  }))

  return {
    title: String(raw.title ?? '未命名场景').slice(0, 30),
    state: {
      objects: [...camObjects, ...objects],
      activeCameraId: camObjects[0].id,
      fov: camObjects[0].shushuFov ?? 42,
      lighting: { ambient: 1.05, key: 1.55, shadow: 0.55, azimuth: 40, elevation: 50 },
      timeline: undefined,
      shots
    }
  }
}