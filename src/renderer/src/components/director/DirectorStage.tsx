import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../Icon'
import { useApp } from '../../lib/store'
import { DirectorScene, DEFAULT_DIRECTOR_STATE, type DirectorKeyframe, type DirectorObject, type DirectorShot, type DirectorState, type DirectorTimeline } from './DirectorScene'
import { shushuToDirector, parseShushuPasted, SHUSHU_POSES, SHUSHU_TYPE_LABELS } from './DirectorAdapter'
import { buildSceneFromSemantic, type SemanticScene } from './layout'
import { JOINT_LABELS } from './CharacterRig'
import { extractJson } from '../../lib/ai'
import {
  EMPTY_AI_CONFIG,
  callDirectorAi,
  directorAiMissingHint,
  directorAiReady,
  fetchDirectorAiModels,
  loadDirectorAiConfig,
  saveDirectorAiConfig,
  type DirectorAiConfig
} from '../../lib/directorAi'
import { secondsToH3Frames } from '@shared/h3'

const TOOLS: Array<{ id: 'translate' | 'rotate' | 'scale'; icon: string; label: string }> = [
  { id: 'translate', icon: 'plus', label: '移动' },
  { id: 'rotate', icon: 'refresh', label: '旋转' },
  { id: 'scale', icon: 'maximize', label: '缩放' }
]

const AXIS_INDEX: Record<'x' | 'y' | 'z', number> = { x: 0, y: 1, z: 2 }

/** 道具库预设：shape 必须对应 DirectorScene.build 的几何分支，scale 单位是米 */
type PropPreset = { group: string; label: string; shape: string; color: string; scale: [number, number, number] }

const PROP_PRESETS: PropPreset[] = [
  { group: '家具', label: '桌子', shape: 'box', color: '#8a6a4a', scale: [1.4, 0.74, 0.8] },
  { group: '家具', label: '椅子', shape: 'box', color: '#7b5c3e', scale: [0.5, 0.9, 0.5] },
  { group: '家具', label: '沙发', shape: 'box', color: '#5c6b7a', scale: [2, 0.8, 0.9] },
  { group: '家具', label: '床', shape: 'box', color: '#6f7b86', scale: [2, 0.52, 1.5] },
  { group: '家具', label: '柜子', shape: 'box', color: '#7a6a55', scale: [1.2, 1.8, 0.5] },
  { group: '家具', label: '书架', shape: 'box', color: '#6b5540', scale: [1, 2, 0.35] },
  { group: '家具', label: '课桌', shape: 'box', color: '#8d7048', scale: [1.2, 0.75, 0.55] },
  { group: '家具', label: '黑板', shape: 'box', color: '#2b3a34', scale: [2.2, 1.2, 0.06] },
  { group: '建筑', label: '墙', shape: 'wall', color: '#c9c6bd', scale: [2, 2, 1] },
  { group: '建筑', label: '地板', shape: 'floor', color: '#9d9a92', scale: [4, 1, 4] },
  { group: '建筑', label: '门', shape: 'box', color: '#7d6247', scale: [0.9, 2, 0.06] },
  { group: '建筑', label: '窗', shape: 'box', color: '#9fd6e8', scale: [1.2, 1, 0.06] },
  { group: '建筑', label: '柱子', shape: 'cylinder', color: '#c2beb4', scale: [0.4, 2.6, 0.4] },
  { group: '几何', label: '方块', shape: 'box', color: '#8899aa', scale: [1, 1, 1] },
  { group: '几何', label: '圆柱', shape: 'cylinder', color: '#8899aa', scale: [0.8, 1.2, 0.8] },
  { group: '几何', label: '球', shape: 'sphere', color: '#8899aa', scale: [0.9, 0.9, 0.9] },
  { group: '几何', label: '圆锥', shape: 'cone', color: '#8899aa', scale: [0.9, 1.4, 0.9] },
  { group: '几何', label: '圆环', shape: 'torus', color: '#8899aa', scale: [1, 1, 1] },
  { group: '几何', label: '薄板', shape: 'plane', color: '#8899aa', scale: [1.4, 1.4, 1] }
]

const PLAN_SYSTEM = `你是三维场景搭建助手。只输出一个 JSON 对象，不要解释、不要 markdown 代码块。

你的任务是写"语义场景表"：只回答有什么东西、贴哪面墙、谁坐在哪把椅子上。
不要写坐标——坐标由程序按房间尺寸和锚点算，你给坐标一定错。

方位约定（供你判断朝向，不必输出）：north 是画面深处的墙，south 是靠近镜头的墙，east 是画面右侧，west 是画面左侧。

输出结构：
{"title":"场景名","room":{"kind":"indoor","width":5.2,"depth":4.6,"height":2.8,"walls":true,"floor":true},
 "items":[{"id":"desk-1","name":"课桌","shape":"box","size":[1.2,0.75,0.6],"color":"#a6815e","anchor":"north","offset":0.5,"role":"desk"}],
 "actors":[{"id":"char-1","name":"男学生","pose":"sit","at":"seat:chair-1","yaw":180}],
 "cameras":[{"id":"cam-1","name":"机位1","shot":"wide","angle":"eye","fov":42}],
 "shots":[{"id":"s1","title":"全景交代","seconds":4,"cameraId":"cam-1","action":"男生坐在课桌前抬头"}]}

硬性规则：
1. 每件家具一个对象，绝不拆零件（不要出现“桌腿”“椅背”“桌面”）。都用 box 表示整体外框。
2. anchor 只能是 north / south / east / west / corner-ne / corner-nw / corner-se / corner-sw / center。黑板、窗、门、柜一律贴 north / east / west，不要贴 south（south 在镜头背后，拍不到）。
3. 同类家具不要重复罗列：一排书柜写 1 件“书柜”，三张并排课桌写 1 件“长课桌”。总数 4~8 件，同一面墙最多 3 件，否则会挤在一起。
4. size 是真实外框 [宽, 高, 深]，米制，三项必写且 ≥0.1。常识：课桌 1.2×0.75×0.6、椅 0.45×0.85×0.45、床 2×0.5×1.2、沙发 1.9×0.8×0.85、柜 1.1×1.2×0.45、黑板 2.4×1.2×0.08、窗 1.2×1.2×0.08、门 0.9×2.05×0.1。
5. role 只能是 desk / seat / bed / cabinet / board / window / door / prop。椅、凳、沙发一律 seat；桌、台一律 desk；能坐人的床用 bed。
6. actors.at：坐在某把椅子上写 "seat:椅子id"；站在某物旁写 "beside:物体id"；站在场地中间写 "center"。pose 只能是 stand / sit / crouch / kneel / supine / prone，坐姿必须给 seat:。
7. 出现几个人就输出几个 actors，名字用描述里的称呼（男学生 / 女学生 / 老师），不要写“角色A”。
8. room.walls 只有明确是室内（教室、卧室、客厅、办公室、宿舍）才 true，纯外景写 false。房间尺寸按类型给：小卧室 4×3.6、客厅 5.5×4.5、办公室 6×5、教室 9×6、舞台 12×8；height 2.6~3.2。
9. 家具优先贴 north / east / west 墙；用 south 表示“靠镜头这一侧”，程序会把它排在最南但不进机位走廊。每件家具都要有一个明确 anchor，不要留空。
10. cameras 给 2~3 台：wide 全景、medium 中景、close 近景各一台。angle 只能是 eye / low / high / top。fov 取 25~50 的整数：wide 约 45、medium 约 35、close 约 25。
11. shots 给 2~4 条，seconds 取 3~10 的整数，cameraId 必须是 cameras 里存在的 id，action 只写中文（动作、视线、情绪）。
12. 人物不用给 yaw：坐着的人由座位朝向决定，站着的人自动面向房间中央。
13. 只输出 JSON。`

/** 分镜提示词批量写的规则：基于 H3 官方三段式，但导演台没有参考图，必须用文字锚定角色 */
function buildShotPromptSystem(): string {
  return (
    'You write MiniMax-H3 T2VA video prompts for each shot of a scene.\n' +
    'The scene you receive is a 3D BLOCKOUT used only as spatial reference: characters are coloured mannequins, ' +
    'props are plain geometry. Treat it as a floor plan, never as the look of the final video.\n\n' +
    'HARD RULES:\n' +
    '1) The output must be live-action cinematic footage. NEVER write 3D, previz, previs, blockout, clay render, ' +
    'low-poly, mannequin, model, viewport, preview, or "3D style" — these words make the video look like a render.\n' +
    '2) NEVER write hex colour codes (#3b82f6) or engine terms. Colours may only appear as plain language ' +
    '("he wears a navy shirt").\n' +
    '3) Characters must be described as real people: age range, gender, hair, clothing, expression — infer from the ' +
    'name and the user brief. Keep the same person identical across all shots.\n' +
    '4) Camera language must come from the camera data given to you (height in metres, distance, equLensMM): ' +
    'write e.g. "eye-level medium shot, 50mm lens, camera at 1.45m". Do not invent another lens or height.\n' +
    '5) Every prompt starts with "[Shot N]" where N is that shot\'s number, then style + framing, then action, ' +
    'then the three required fields in order:\n' +
    '   integrated_multimodal_description: / overall_soundscape: / non_diegetic_music:\n' +
    '6) Motion must be continuous and physically plausible; describe camera movement direction and magnitude. ' +
    'If a character is seated in the scene data, they start seated — do not stand them up for no reason.\n' +
    '7) Dialogue: (S1) says: <d>[Chinese] original line</d> — keep the original language, do not translate or repeat.\n' +
    '8) overall_soundscape: 1-3 English sentences of ambience and physical sounds; non_diegetic_music: N/A by default.\n' +
    '9) Under 22s do not use || beat splitting; over that, split into 8.7s windows with explicit continuity.\n' +
    '10) Output JSON only: {"prompts":[{"id":"s1","prompt":"..."}]} — no markdown fences, no explanation.'
  )
}

function normalizeShots(raw: unknown, scene: DirectorState): DirectorShot[] {
  const list = Array.isArray(raw) ? raw : []
  const camIds = new Set(scene.objects.filter((o) => o.type === 'camera').map((o) => o.id))
  return list.slice(0, 6).map((item, i) => {
    const o = item as Record<string, unknown>
    const sec = Math.min(10, Math.max(3, Math.round(Number(o.seconds) || 5)))
    return {
      id: typeof o.id === 'string' && o.id ? o.id : `s${i + 1}`,
      title: typeof o.title === 'string' && o.title.trim() ? o.title.trim() : `镜头${i + 1}`,
      seconds: sec,
      cameraId: typeof o.cameraId === 'string' && camIds.has(o.cameraId) ? o.cameraId : scene.activeCameraId,
      action: typeof o.action === 'string' ? o.action.trim() : '',
      prompt: typeof o.prompt === 'string' ? o.prompt.trim() : ''
    }
  })
}

function NumField({
  label,
  value,
  step = 0.01,
  onChange
}: {
  label: string
  value: number
  step?: number
  onChange: (v: number) => void
}): JSX.Element {
  return (
    <div className="flex items-center gap-1.5">
      <span className="w-3 text-[11px] text-white/35">{label}</span>
      <input
        type="number"
        step={step}
        value={Number(value.toFixed(3))}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-7 min-w-0 flex-1 rounded-md bg-white/[0.06] px-2 text-[12px] text-white/85 outline-none focus:bg-white/[0.1]"
      />
    </div>
  )
}

function GrayRow({ label, hint }: { label: string; hint?: string }): JSX.Element {
  return (
    <div title={hint ?? '未接入'} className="flex h-7 cursor-not-allowed items-center rounded-md bg-white/[0.03] px-2 text-[11.5px] text-white/20">
      {label}
    </div>
  )
}

/** 各 shape 的基础几何尺寸（必须和 DirectorScene.build 里造的几何体一致）：AI 给的米制 size 除以它才是 scale */
const SHAPE_BASE: Record<string, [number, number, number]> = {
  box: [1, 1, 1],
  wall: [2, 2, 0.08],
  plane: [2, 0.08, 2],
  floor: [2, 0.08, 2],
  ceiling: [2, 0.08, 2],
  circle: [2, 0.08, 2],
  ring: [2, 0.08, 2],
  cylinder: [1, 1, 1],
  sphere: [1, 1, 1],
  cone: [1, 1, 1],
  torus: [1.08, 1.08, 0.28],
  capsule: [0.6, 1.2, 0.6]
}

/** scale × 基础几何 = 米制尺寸，写进 brief 让模型知道“这是一张 1.2×0.75 的课桌” */
function sizeOf(o: DirectorObject): [number, number, number] {
  const base = SHAPE_BASE[o.shushuShape ?? 'box'] ?? [1, 1, 1]
  return [
    Number((o.scale[0] * base[0]).toFixed(2)),
    Number((o.scale[1] * base[1]).toFixed(2)),
    Number((o.scale[2] * base[2]).toFixed(2))
  ]
}

/** hex → 色名：模型看不懂 #3b82f6，但看得懂 “navy shirt”；写进提示词也只会变成噪音 */
function colorName(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex ?? '').trim())
  if (!m) return ''
  const n = parseInt(m[1], 16)
  const r = ((n >> 16) & 255) / 255
  const g = ((n >> 8) & 255) / 255
  const b = (n & 255) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  if (max - min < 0.12) return l > 0.85 ? 'white' : l < 0.2 ? 'black' : l < 0.45 ? 'dark grey' : 'grey'
  const d = max - min
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  h = (h * 60 + 360) % 360
  const hue =
    h < 15 || h >= 345 ? 'red' : h < 45 ? 'orange' : h < 70 ? 'yellow' : h < 160 ? 'green' : h < 200 ? 'cyan' : h < 250 ? 'blue' : h < 290 ? 'purple' : 'pink'
  return l < 0.3 ? `dark ${hue}` : l > 0.75 ? `light ${hue}` : hue
}

const POSE_ALIAS: Record<string, string> = {
  sitting: 'sit',
  seated: 'sit',
  squat: 'crouch',
  crouching: 'crouch',
  kneeling: 'kneel',
  standing: 'stand',
  lie: 'supine',
  lying: 'supine'
}

const num = (v: unknown, d: number): number => {
  const n = Number(v)
  return Number.isFinite(n) ? n : d
}
const vec3 = (v: unknown, d: [number, number, number]): [number, number, number] =>
  Array.isArray(v) && v.length >= 3 ? [num(v[0], d[0]), num(v[1], d[1]), num(v[2], d[2])] : [...d]

const isWallProp = (o: DirectorObject): boolean => (o.shushuShape ?? '') === 'wall' || /墙|wall/i.test(o.name)
const isBoundaryProp = (o: DirectorObject): boolean => ['floor', 'ceiling', 'plane'].includes(o.shushuShape ?? '')

/** 水平半尺寸，考虑 yaw≈90° 时横竖互换 */
function halfExtent(o: DirectorObject): [number, number] {
  const base = SHAPE_BASE[o.shushuShape ?? 'box'] ?? [1, 1, 1]
  const w = Math.abs(o.scale[0] * base[0])
  const d = Math.abs(o.scale[2] * base[2])
  const yaw = Math.abs((((o.rotation[1] * 180) / Math.PI) % 180 + 180) % 180)
  const swapped = yaw > 45 && yaw < 135
  return swapped ? [d / 2, w / 2] : [w / 2, d / 2]
}

/** 家具之间至少不叠在一起：AABB 重叠就沿较小的那条轴推开 */
function separateProps(objects: DirectorObject[]): void {
  const items = objects
    .filter((o) => o.type === 'prop' && !isBoundaryProp(o) && !isWallProp(o))
    .filter((o) => {
      const base = SHAPE_BASE[o.shushuShape ?? 'box'] ?? [1, 1, 1]
      return Math.max(Math.abs(o.scale[0] * base[0]), Math.abs(o.scale[2] * base[2])) >= 0.45
    })
  for (let iter = 0; iter < 5; iter++) {
    let moved = false
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i]
        const b = items[j]
        // 支撑关系里的两个物体本来就该贴在一起（台灯在桌上），不算重叠
        if (a.supportId === b.id || b.supportId === a.id) continue
        const [ax, az] = halfExtent(a)
        const [bx, bz] = halfExtent(b)
        const dx = b.position[0] - a.position[0]
        const dz = b.position[2] - a.position[2]
        const ox = ax + bx - Math.abs(dx)
        const oz = az + bz - Math.abs(dz)
        if (ox <= 0.02 || oz <= 0.02) continue
        if (ox * oz < 0.12) continue
        moved = true
        if (ox < oz) {
          const push = (ox / 2 + 0.04) * (dx >= 0 ? 1 : -1)
          a.position[0] -= push / 2
          b.position[0] += push / 2
        } else {
          const push = (oz / 2 + 0.04) * (dz >= 0 ? 1 : -1)
          a.position[2] -= push / 2
          b.position[2] += push / 2
        }
      }
    }
    if (!moved) break
  }
}

/** 竖直尺寸与顶/底面高度：position 是几何中心，scale × base 是米制尺寸 */
function heightOf(o: DirectorObject): number {
  const base = SHAPE_BASE[o.shushuShape ?? 'box'] ?? [1, 1, 1]
  return Math.abs(o.scale[1] * base[1])
}
function topOf(o: DirectorObject): number {
  return o.position[1] + heightOf(o) / 2
}
function bottomOf(o: DirectorObject): number {
  return o.position[1] - heightOf(o) / 2
}

/**
 * 支撑关系落地：模型只说“台灯放在桌上”，高度由这里算。
 * 让模型自己算桌面高度它就是算不对——这是摆件悬空/陷进去的根因。
 */
function resolveSupport(objects: DirectorObject[]): void {
  const byId = new Map(objects.filter((o) => o.type !== 'camera').map((o) => [o.id, o]))
  const done = new Set<string>()
  const visiting = new Set<string>()
  const visit = (o: DirectorObject): number => {
    if (done.has(o.id)) return topOf(o)
    if (visiting.has(o.id)) return topOf(o)
    visiting.add(o.id)
    const sup = o.supportId ? byId.get(o.supportId) : null
    const hangs = !!sup && (isWallProp(sup) || (sup.shushuShape ?? '') === 'ceiling')
    const selfCeiling = (o.shushuShape ?? '') === 'ceiling'
    if (selfCeiling || hangs) {
      // 吊顶 / 挂墙：高度由模型给的来（吊灯 2.6m、挂画 1.5m），只保证不穿地
      o.position[1] = Math.max(o.position[1], heightOf(o) / 2)
    } else if (sup && sup.type === 'prop' && sup.id !== o.id) {
      o.position[1] = visit(sup) + heightOf(o) / 2
    } else {
      o.position[1] = heightOf(o) / 2
    }
    visiting.delete(o.id)
    done.add(o.id)
    return topOf(o)
  }
  for (const o of byId.values()) if (o.type === 'prop') visit(o)
}

/**
 * 模型爱把家具拆件：一张桌子会输出「桌面（薄板）+ 桌腿（整体外框）」。
 * 支撑链算出来是对的，但视觉上就是一块悬空的板。这里把薄板零件并回本体，
 * 并把挂在薄板上的小物件（书、杯子）改挂到本体。
 */
function mergeSplitParts(objects: DirectorObject[]): DirectorObject[] {
  const props = objects.filter((o) => o.type === 'prop' && !isBoundaryProp(o) && !isWallProp(o))
  const byId = new Map(props.map((o) => [o.id, o]))
  const merged = new Map<string, DirectorObject>()
  for (const a of props) {
    const sup = a.supportId ? byId.get(a.supportId) : null
    if (!sup) continue
    if (heightOf(a) > 0.16 || heightOf(sup) < 0.35) continue
    if (Math.hypot(a.position[0] - sup.position[0], a.position[2] - sup.position[2]) > 0.25) continue
    merged.set(a.id, sup)
  }
  if (!merged.size) return objects
  for (const o of objects) {
    const host = o.supportId ? merged.get(o.supportId) : null
    if (host) o.supportId = host.id
  }
  return objects.filter((o) => !merged.has(o.id))
}

/**
 * 内容包围盒：只用来给机位取景和分镜提示算场景尺寸。
 * 不造墙、不改地面尺寸——围墙是上一版“墙和地面重叠”的来源，
 * 术术画布的做法也是：描述里没有墙就不加墙。
 */
export interface SceneBounds {
  w: number
  d: number
  cx: number
  cz: number
}

function contentBounds(objects: DirectorObject[]): SceneBounds {
  const contents = objects.filter((o) => o.type === 'prop' && !isBoundaryProp(o) && !isWallProp(o))
  let minX = Infinity
  let maxX = -Infinity
  let minZ = Infinity
  let maxZ = -Infinity
  for (const o of contents) {
    const [hx, hz] = halfExtent(o)
    minX = Math.min(minX, o.position[0] - hx)
    maxX = Math.max(maxX, o.position[0] + hx)
    minZ = Math.min(minZ, o.position[2] - hz)
    maxZ = Math.max(maxZ, o.position[2] + hz)
  }
  if (!Number.isFinite(minX)) return { w: 4, d: 4, cx: 0, cz: 0 }
  return {
    w: Math.max(2, maxX - minX),
    d: Math.max(2, maxZ - minZ),
    cx: (minX + maxX) / 2,
    cz: (minZ + maxZ) / 2
  }
}

/**
 * 场景落地前的确定性问题：模型给的坐标经常“人叠人、坐在空处、机位跑偏”。
 * 这些用规则兜住，比指望模型算准可靠。
 */
function settleScene(objects: DirectorObject[]): void {
  const chars = objects.filter((o) => o.type === 'character')
  const props = objects.filter((o) => o.type === 'prop')
  const cams = objects.filter((o) => o.type === 'camera')
  if (!chars.length) return

  // 1) 坐姿必须先坐实：优先用它自己声明的支撑物，没声明才找最近的可坐道具
  const seats = props.filter((p) => {
    const base = SHAPE_BASE[p.shushuShape ?? 'box'] ?? [1, 1, 1]
    const h = p.scale[1] * base[1]
    return h >= 0.28 && h <= 0.8 && /椅|凳|沙发|床|座|chair|seat|sofa|stool|bench|bed/i.test(p.name)
  })
  const seatedChars = chars.filter((c) => c.shushuPoseName === 'sit')
  if (seats.length) {
    for (const c of seatedChars) {
      const declared = c.supportId ? seats.find((s) => s.id === c.supportId) : null
      let best = declared ?? seats[0]
      if (!declared) {
        let bd = Infinity
        for (const s of seats) {
          const d = Math.hypot(s.position[0] - c.position[0], s.position[2] - c.position[2])
          if (d < bd) {
            bd = d
            best = s
          }
        }
      }
      c.position = [best.position[0], 0, best.position[2]]
      // 床/沙发这类大座面要坐边沿，坐中心会把人嵌进床垫里；朝机位那一侧坐
      const base = SHAPE_BASE[best.shushuShape ?? 'box'] ?? [1, 1, 1]
      const w = best.scale[0] * base[0]
      const d = best.scale[2] * base[2]
      if (Math.max(w, d) > 1.0) {
        const cam = cams[0]
        const ox = cam ? cam.position[0] - best.position[0] : 0
        const oz = cam ? cam.position[2] - best.position[2] : 1
        const ol = Math.hypot(ox, oz) || 1
        const off = Math.max(w, d) / 2 - 0.18
        c.position[0] = best.position[0] + (ox / ol) * off
        c.position[2] = best.position[2] + (oz / ol) * off
      }
    }
    // 多个人抢同一张座面时按座位宽度均分，别叠在一起
    if (seatedChars.length > 1) {
      const groups = new Map<string, DirectorObject[]>()
      for (const c of seatedChars) {
        const key = `${c.position[0].toFixed(2)}|${c.position[2].toFixed(2)}`
        groups.set(key, [...(groups.get(key) ?? []), c])
      }
      for (const [key, group] of groups) {
        if (group.length < 2) continue
        const [px, pz] = key.split('|').map(Number)
        const seat = seats.find((s) => Math.hypot(s.position[0] - px, s.position[2] - pz) < 0.01)
        const base = seat ? SHAPE_BASE[seat.shushuShape ?? 'box'] ?? [1, 1, 1] : [1, 1, 1]
        const width = seat ? Math.max(0.6, seat.scale[0] * base[0]) : 1.2
        const step = Math.min(0.75, width / (group.length + 0.2))
        group.forEach((c, k) => {
          c.position[0] = px + (k - (group.length - 1) / 2) * step
        })
      }
    }
  }

  // 2) 人和人之间至少留 0.7m，否则两个人形糊成一坨
  for (let i = 0; i < chars.length; i++) {
    for (let j = i + 1; j < chars.length; j++) {
      const a = chars[i]
      const b = chars[j]
      const dx = b.position[0] - a.position[0]
      const dz = b.position[2] - a.position[2]
      const d = Math.hypot(dx, dz)
      if (d >= 0.7) continue
      const ux = d > 0.02 ? dx / d : 1
      const uz = d > 0.02 ? dz / d : 0
      b.position[0] = a.position[0] + ux * 0.7
      b.position[2] = a.position[2] + uz * 0.7
    }
  }

  // 3) 人不能站进家具里（坐在上面的那张椅子除外）
  for (const c of chars) {
    for (let iter = 0; iter < 6; iter++) {
      let moved = false
      for (const p of props) {
        if (isBoundaryProp(p) || isWallProp(p)) continue
        if (heightOf(p) < 0.15) continue
        if (c.supportId === p.id) continue
        const [hx, hz] = halfExtent(p)
        const dx = c.position[0] - p.position[0]
        const dz = c.position[2] - p.position[2]
        const ox = hx + 0.28 - Math.abs(dx)
        const oz = hz + 0.28 - Math.abs(dz)
        if (ox <= 0 || oz <= 0) continue
        moved = true
        if (ox < oz) c.position[0] += (dx >= 0 ? 1 : -1) * (ox + 0.05)
        else c.position[2] += (dz >= 0 ? 1 : -1) * (oz + 0.05)
      }
      if (!moved) break
    }
  }

  // 4) 机位：保留模型给的方向和高度意图，但距离与视点必须落在主体上
  const n = chars.length
  const cx = chars.reduce((s, c) => s + c.position[0], 0) / n
  const cz = chars.reduce((s, c) => s + c.position[2], 0) / n
  const seated = chars.some((c) => c.shushuPoseName === 'sit')
  const cy = seated ? 0.85 : 1.0
  const spread = Math.max(0.9, ...chars.map((c) => Math.hypot(c.position[0] - cx, c.position[2] - cz)))
  const want = Math.min(6, Math.max(2.4, spread * 2 + 1.8))

  for (const cam of cams) {
    let dx = cam.position[0] - cx
    let dz = cam.position[2] - cz
    let len = Math.hypot(dx, dz)
    if (len < 0.25) {
      dx = 0
      dz = 1
      len = 1
    }
    cam.position = [
      cx + (dx / len) * want,
      Math.min(3.2, Math.max(0.6, cam.position[1])),
      cz + (dz / len) * want
    ]
    cam.lookAtPoint = [cx, cy, cz]
    cam.lookAtMode = 'manual'
  }
}

/**
 * 模型把每件家具的 x/z 都写成 0 是常态（它照抄示例）。
 * 这种情况下包围盒去重叠推不开，直接按网格重排落地家具，并把桌面上的小物件跟着搬。
 */
function arrangeGrid(objects: DirectorObject[]): void {
  const props = objects.filter((o) => o.type === 'prop' && !isBoundaryProp(o) && !isWallProp(o))
  const big = props.filter((o) => {
    const [hx, hz] = halfExtent(o)
    return Math.max(hx, hz) * 2 >= 0.5 && !o.supportId && heightOf(o) >= 0.15
  })
  if (big.length < 2) return
  let bad = 0
  for (let i = 0; i < big.length; i++) {
    for (let j = i + 1; j < big.length; j++) {
      const a = big[i]
      const b = big[j]
      const [ax, az] = halfExtent(a)
      const [bx, bz] = halfExtent(b)
      const d = Math.hypot(a.position[0] - b.position[0], a.position[2] - b.position[2])
      if (d < Math.max(ax + bx, az + bz) * 0.75) bad++
    }
  }
  if (bad < big.length - 1) return // 只是个别贴边，交给 separateProps

  const cols = big.length <= 4 ? 2 : 3
  const gap = 2.0
  const rows = Math.ceil(big.length / cols)
  const ordered = [...big].sort(
    (a, b) => halfExtent(b)[0] * halfExtent(b)[1] - halfExtent(a)[0] * halfExtent(a)[1]
  )
  const shift = new Map<string, [number, number]>()
  ordered.forEach((o, i) => {
    const c = i % cols
    const r = Math.floor(i / cols)
    const tx = (c - (cols - 1) / 2) * gap
    const tz = (r - (rows - 1) / 2) * gap
    shift.set(o.id, [tx - o.position[0], tz - o.position[2]])
    o.position[0] = tx
    o.position[2] = tz
  })
  const moveChildren = (parentId: string, dx: number, dz: number): void => {
    for (const o of objects) {
      if (o.supportId !== parentId) continue
      o.position[0] += dx
      o.position[2] += dz
      moveChildren(o.id, dx, dz)
    }
  }
  for (const [id, [dx, dz]] of shift) moveChildren(id, dx, dz)
}

function normalizePlan(raw: unknown): DirectorState {
  const obj = raw as { objects?: Array<Record<string, unknown>>; fov?: number }
  const list = Array.isArray(obj.objects) ? obj.objects : []
  const chars: DirectorObject[] = []
  const props: DirectorObject[] = []
  const cams: DirectorObject[] = []

  list.forEach((o, i) => {
    const type = o.type === 'camera' ? 'camera' : o.type === 'prop' ? 'prop' : 'character'
    const id = typeof o.id === 'string' && o.id ? o.id : `${type}-${i + 1}`

    if (type === 'character') {
      if (chars.length >= 4) return
      const poseRaw = String(o.pose ?? 'stand').toLowerCase()
      const poseName = POSE_ALIAS[poseRaw] ?? (SHUSHU_POSES[poseRaw] ? poseRaw : 'stand')
      const cYaw = Number.isFinite(Number(o.yaw)) ? (num(o.yaw, 0) * Math.PI) / 180 : null
      const cRot = vec3(o.rotation, [0, 0, 0])
      if (cYaw !== null) cRot[1] = cYaw
      const cSup = o.support as { relation?: string; target?: string | null } | undefined
      chars.push({
        id,
        type: 'character',
        name: typeof o.name === 'string' ? o.name : `角色${String.fromCharCode(65 + chars.length)}`,
        color: typeof o.color === 'string' ? o.color : ['#4f8ef7', '#e2725b', '#61c9a8', '#c9a1e0'][chars.length % 4],
        position: vec3(o.position, [chars.length * 0.7 - 0.35, 0, 0]),
        rotation: cRot,
        scale: [1, 1, 1],
        pose: JSON.parse(JSON.stringify(SHUSHU_POSES[poseName] ?? {})),
        shushuPoseName: poseName,
        supportId: cSup?.relation === 'part' && typeof cSup.target === 'string' ? cSup.target : null
      })
      return
    }

    if (type === 'camera') {
      if (cams.length >= 3) return
      cams.push({
        id,
        type: 'camera',
        name: typeof o.name === 'string' ? o.name : `机位${cams.length + 1}`,
        color: '#13d5ff',
        position: vec3(o.position, [0, 1.5, 3.6]),
        rotation: [0, 0, 0],
        scale: [1, 1, 1],
        lookAtMode: 'manual',
        lookAtPoint: vec3(o.lookAt ?? o.target, [0, 1, 0]),
        shushuFov: Number.isFinite(Number(o.fov)) ? num(o.fov, 40) : undefined
      })
      return
    }

    if (props.length >= 14) return
    const shape = String(o.shape ?? (o as { shushuShape?: string }).shushuShape ?? 'box')
    const base = SHAPE_BASE[shape] ?? [1, 1, 1]
    const pos = vec3(o.position, [0, 0, 0])
    let scale: [number, number, number]
    if (Array.isArray(o.size)) {
      const s = vec3(o.size, [1, 1, 1]).map((v) => Math.max(0.02, Math.abs(v))) as [number, number, number]
      scale = [s[0] / base[0], s[1] / base[1], s[2] / base[2]]
      pos[1] += s[1] / 2 // 底面中心 → 几何中心
    } else {
      scale = vec3(o.scale, [1, 1, 1]).map((v) => Math.max(0.02, Math.abs(v))) as [number, number, number]
    }
    // yaw 用度更稳（模型给弧度经常瞎写），同时兼容 rotation 数组
    const yawDeg = Number.isFinite(Number(o.yaw)) ? num(o.yaw, 0) : null
    const rotation = vec3(o.rotation, [0, 0, 0])
    if (yawDeg !== null) rotation[1] = (yawDeg * Math.PI) / 180
    const sup = o.support as { relation?: string; target?: string | null } | undefined
    props.push({
      id,
      type: 'prop',
      name: typeof o.name === 'string' ? o.name : SHUSHU_TYPE_LABELS[shape] ?? '道具',
      color: typeof o.color === 'string' ? o.color : '#b4b8b6',
      position: pos,
      rotation,
      scale,
      shushuShape: shape,
      supportId: sup?.relation === 'part' && typeof sup.target === 'string' ? sup.target : null
    })
  })

  if (!chars.length) {
    chars.push({
      id: 'char-1',
      type: 'character',
      name: '角色A',
      color: '#4f8ef7',
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
      pose: {},
      shushuPoseName: 'stand'
    })
  }
  if (!cams.length) {
    cams.push({
      id: 'cam-1',
      type: 'camera',
      name: '机位1',
      color: '#13d5ff',
      position: [0, 1.5, 3.6],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
      lookAtMode: 'manual',
      lookAtPoint: [0, 1, 0]
    })
  }

  const objects = mergeSplitParts([...props, ...chars, ...cams])
  resolveSupport(objects) // 支撑关系 → 真实高度（台灯落桌、椅子落地）
  arrangeGrid(objects) // 家具全叠在原点时按网格重排（小物件跟着搬）
  separateProps(objects) // 剩下的水平重叠推开
  resolveSupport(objects) // 推开之后重新贴回支撑面
  settleScene(objects) // 坐实座位、人别挤一起别站进家具、机位框住主体
  return {
    objects,
    activeCameraId: cams[0].id,
    fov: Number.isFinite(Number(obj.fov)) ? num(obj.fov, 40) : 40
  }
}

export function DirectorStage({
  initial,
  onClose,
  onSave,
  onSendShot
}: {
  initial?: DirectorState | null
  onClose: () => void
  onSave: (state: DirectorState, thumb: string) => void
  /** 「发到画布」：由 Workspace 新建视频节点并接上导演台节点 */
  onSendShot?: (shot: { title: string; prompt: string; seconds: number }) => void
}): JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null)
  const sceneRef = useRef<DirectorScene | null>(null)
  const toast = useApp((s) => s.toast)

  // 深拷贝：DEFAULT_DIRECTOR_STATE 是模块常量，settleScene 会就地改对象坐标，不能共享引用
  const [state, setState] = useState<DirectorState>(() =>
    JSON.parse(JSON.stringify(initial ?? DEFAULT_DIRECTOR_STATE))
  )
  const [selectedId, setSelectedId] = useState<string>('char-1')
  const [tab, setTab] = useState<'attr' | 'pose'>('attr')
  const [gizmo, setGizmo] = useState<'translate' | 'rotate' | 'scale'>('translate')
  const [cameraView, setCameraView] = useState(false)
  const [query, setQuery] = useState('')
  const [prompt, setPrompt] = useState('')
  const [ready, setReady] = useState(false)
  const [preview, setPreview] = useState('')
  const [planning, setPlanning] = useState(false)
  const [stage, setStage] = useState('')
  const [shots, setShots] = useState<DirectorShot[]>(initial?.shots ?? [])
  const [shotsOpen, setShotsOpen] = useState(true)
  const [importText, setImportText] = useState('')
  const [importOpen, setImportOpen] = useState(false)
  /** 道具库面板 */
  const [libOpen, setLibOpen] = useState(false)
  /** 导演台自己的模型接口（独立于画布 LLM，存本地、密钥加密） */
  const [aiCfg, setAiCfg] = useState<DirectorAiConfig>(EMPTY_AI_CONFIG)
  const [aiOpen, setAiOpen] = useState(false)
  const [aiModels, setAiModels] = useState<string[]>([])
  const [aiBusy, setAiBusy] = useState(false)
  const [aiSaved, setAiSaved] = useState(false)

  // ── 视口 / 面板 ─────────────────────────────────────────
  const [viewMode, setViewMode] = useState<'perspective' | 'top' | 'preview'>('perspective')
  const [gridOn, setGridOn] = useState(true)
  const [snapOn, setSnapOn] = useState(true)
  const [shadowOn, setShadowOn] = useState(true)
  const [labelOn, setLabelOn] = useState(true)
  const [proxyOn, setProxyOn] = useState(true)
  const [watermarkOn, setWatermarkOn] = useState(false)
  const [aspect, setAspect] = useState('16:9')
  const [longEdge, setLongEdge] = useState(1920)
  const [bottomTab, setBottomTab] = useState<'shots' | 'timeline'>('shots')
  const [projectName, setProjectName] = useState('窗边 · 对话场景')
  const [light, setLight] = useState({
    ambient: initial?.lighting?.ambient ?? 1.1,
    key: initial?.lighting?.key ?? 1.5,
    shadow: initial?.lighting?.shadow ?? 0.6,
    azimuth: initial?.lighting?.azimuth ?? 40,
    elevation: initial?.lighting?.elevation ?? 45
  })
  const [tl, setTl] = useState<DirectorTimeline>(() => ({
    duration: initial?.timeline?.duration ?? 60,
    fps: 30,
    in: initial?.timeline?.in ?? 0,
    out: initial?.timeline?.out ?? 60,
    keys: initial?.timeline?.keys ? JSON.parse(JSON.stringify(initial.timeline.keys)) : [],
    animIds: initial?.timeline?.animIds ?? [],
    camCues: initial?.timeline?.camCues ? JSON.parse(JSON.stringify(initial.timeline.camCues)) : []
  }))
  const [playhead, setPlayhead] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [recording, setRecording] = useState(false)
  const undoRef = useRef<DirectorState[]>([])
  const redoRef = useRef<DirectorState[]>([])
  const [hist, setHist] = useState(0)

  const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T

  // 打开就把上次存的接口配置读回来（存在 userData/director-desk/director-desk-ai.json）
  useEffect(() => {
    let alive = true
    void loadDirectorAiConfig()
      .then((cfg) => {
        if (!alive) return
        setAiCfg(cfg)
        setAiSaved(Boolean(cfg.url && cfg.model))
      })
      .catch(() => void 0)
    return () => {
      alive = false
    }
  }, [])

  /** 存接口配置：密钥为空时主进程沿用旧值，不会抹掉 */
  const persistAiCfg = async (next: DirectorAiConfig): Promise<void> => {
    setAiCfg(next)
    try {
      await saveDirectorAiConfig(next)
      setAiSaved(Boolean(next.url.trim() && next.model.trim()))
      toast('接口已保存到本地', 'ok')
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    }
  }

  const pullAiModels = async (): Promise<void> => {
    setAiBusy(true)
    try {
      const list = await fetchDirectorAiModels(aiCfg.url, aiCfg.key)
      setAiModels(list)
      toast(`拉到 ${list.length} 个模型`, 'ok')
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    } finally {
      setAiBusy(false)
    }
  }

  const pushHistory = (): void => {
    undoRef.current = [...undoRef.current.slice(-59), clone(state)]
    redoRef.current = []
    setHist((n) => n + 1)
  }

  const undo = (): void => {
    const prev = undoRef.current.pop()
    if (!prev) return
    redoRef.current = [...redoRef.current, clone(state)]
    setState(prev)
    sceneRef.current?.replaceScene(prev)
    setHist((n) => n + 1)
  }

  const redo = (): void => {
    const next = redoRef.current.pop()
    if (!next) return
    undoRef.current = [...undoRef.current, clone(state)]
    setState(next)
    sceneRef.current?.replaceScene(next)
    setHist((n) => n + 1)
  }

  /** 时间轴：某对象在 t 时刻的插值变换 */
  const sampleAt = (targetId: string, t: number): DirectorKeyframe | null => {
    const ks = tl.keys.filter((k) => k.targetId === targetId).sort((a, b) => a.t - b.t)
    if (!ks.length) return null
    if (t <= ks[0].t) return ks[0]
    const last = ks[ks.length - 1]
    if (t >= last.t) return last
    for (let i = 0; i < ks.length - 1; i++) {
      const a = ks[i]
      const b = ks[i + 1]
      if (t >= a.t && t <= b.t) {
        const f = (t - a.t) / Math.max(1e-6, b.t - a.t)
        const mix = (x: number[], y: number[]): [number, number, number] =>
          x.map((v, i2) => v + (y[i2] - v) * f) as [number, number, number]
        return { t, targetId, position: mix(a.position, b.position), rotation: mix(a.rotation, b.rotation), scale: mix(a.scale, b.scale) }
      }
    }
    return last
  }

  const applyTime = (t: number): void => {
    const scene = sceneRef.current
    if (!scene) return
    for (const id of tl.animIds) {
      const s = sampleAt(id, t)
      const obj = scene.objects.get(id)
      if (!s || !obj) continue
      obj.position.fromArray(s.position)
      obj.rotation.fromArray(s.rotation)
      obj.scale.fromArray(s.scale)
      if (state.objects.find((o) => o.id === id)?.type === 'camera') scene.refreshCamera(id)
    }
    const cues = tl.camCues.filter((c) => c.t <= t).sort((a, b) => b.t - a.t)
    if (cues.length && cues[0].cameraId !== state.activeCameraId) {
      const camId = cues[0].cameraId
      setState((p) => ({ ...p, activeCameraId: camId }))
      scene.viewThrough(camId)
    }
  }

  useEffect(() => {
    if (!playing) return
    let raf = 0
    const t0 = performance.now() - playhead * 1000
    const loop = (now: number): void => {
      const raw = (now - t0) / 1000
      const span = Math.max(0.2, tl.out - tl.in)
      const t = raw > tl.out ? tl.in + ((raw - tl.in) % span) : raw
      setPlayhead(t)
      applyTime(t)
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, tl.out, tl.in, tl.keys, tl.animIds, tl.camCues])

  const recordKey = (id?: string): void => {
    const target = state.objects.find((o) => o.id === (id ?? selectedId))
    if (!target) return
    const t = Number(playhead.toFixed(2))
    const k: DirectorKeyframe = {
      t,
      targetId: target.id,
      position: [...target.position],
      rotation: [...target.rotation],
      scale: [...target.scale]
    }
    setTl((prev) => ({
      ...prev,
      animIds: prev.animIds.includes(target.id) ? prev.animIds : [...prev.animIds, target.id],
      keys: [...prev.keys.filter((x) => !(x.targetId === target.id && Math.abs(x.t - t) < 0.05)), k].sort((a, b) => a.t - b.t)
    }))
    toast(`已在 ${t.toFixed(1)}s 记录关键帧`, 'ok')
  }

  const downloadUrl = (url: string, name: string): void => {
    const a = document.createElement('a')
    a.href = url
    a.download = name
    a.click()
  }

  const exportPng = (): void => {
    const scene = sceneRef.current
    if (!scene) return
    const camName = state.objects.find((o) => o.id === state.activeCameraId)?.name ?? ''
    const url = scene.snapshotAs({
      aspect,
      longEdge,
      watermark: watermarkOn ? camName : '',
      cameraId: viewMode === 'preview' ? state.activeCameraId : null
    })
    downloadUrl(url, `${projectName || '导演台'}-${camName || 'view'}.png`)
    toast('已导出 PNG', 'ok')
  }

  const exportObj = (): void => {
    const scene = sceneRef.current
    if (!scene) return
    const text = scene.exportObjText()
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
    downloadUrl(url, `${projectName || '导演台'}.obj`)
    window.setTimeout(() => URL.revokeObjectURL(url), 4000)
    toast('已导出 OBJ（材质色写在顶点注释里）', 'ok')
  }

  const exportVideo = async (): Promise<void> => {
    const scene = sceneRef.current
    if (!scene) return
    setRecording(true)
    toast(`开始实时录制 ${(tl.out - tl.in).toFixed(1)} 秒…`, 'info')
    try {
      const { blob, ext } = await scene.recordVideo(tl.out - tl.in, viewMode === 'preview' ? state.activeCameraId : null)
      const url = URL.createObjectURL(blob)
      downloadUrl(url, `${projectName || '导演台'}.${ext}`)
      window.setTimeout(() => URL.revokeObjectURL(url), 8000)
      toast(`已导出视频（${ext.toUpperCase()}）`, 'ok')
    } catch {
      toast('录制失败，浏览器不支持 MediaRecorder', 'warn')
    } finally {
      setRecording(false)
    }
  }

  useEffect(() => {
    const scene = sceneRef.current
    if (!scene) return
    scene.gridVisible = gridOn
    scene.shadowEnabled = shadowOn
    scene.labelsVisible = labelOn
    scene.proxiesVisible = proxyOn
    scene.applyVisibility()
  }, [gridOn, shadowOn, labelOn, proxyOn, ready])

  useEffect(() => {
    sceneRef.current?.setSnap(snapOn)
  }, [snapOn, ready])

  useEffect(() => {
    sceneRef.current?.setViewMode(viewMode, state.activeCameraId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewMode, ready])

  useEffect(() => {
    sceneRef.current?.setLighting(light)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [light, ready])

  const selected = state.objects.find((o) => o.id === selectedId)
  const cameras = useMemo(() => state.objects.filter((o) => o.type === 'camera'), [state.objects])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const scene = new DirectorScene(host, initial ?? DEFAULT_DIRECTOR_STATE, (s) => {
      setState((prev) => ({
        ...prev,
        objects: prev.objects.map((o) => {
          const n = s.objects.find((x) => x.id === o.id)
          return n ? { ...o, position: n.position, rotation: n.rotation, scale: n.scale } : o
        })
      }))
    })
    sceneRef.current = scene
    scene.select('char-1')
    setReady(true)
    const ro = new ResizeObserver(() => scene.resize())
    ro.observe(host)
    return () => {
      ro.disconnect()
      scene.dispose()
      sceneRef.current = null
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    sceneRef.current?.select(selectedId)
  }, [selectedId, ready])

  useEffect(() => {
    sceneRef.current?.setMode(gizmo)
  }, [gizmo])

  useEffect(() => {
    sceneRef.current?.viewThrough(cameraView ? state.activeCameraId : null)
  }, [cameraView, state.activeCameraId])

  // 机位预览：150ms 刷新，拖动时也能跟手
  useEffect(() => {
    if (!ready) return
    const tick = (): void => {
      const url = sceneRef.current?.captureView(state.activeCameraId)
      if (url) setPreview(url)
    }
    tick()
    const t = setInterval(tick, 150)
    return () => clearInterval(t)
  }, [ready, state.activeCameraId])

  const patchObject = (id: string, patch: Partial<DirectorObject>): void => {
    const scene = sceneRef.current
    const obj = scene?.objects.get(id)
    if (obj) {
      if (patch.position) obj.position.fromArray(patch.position)
      if (patch.rotation) obj.rotation.fromArray(patch.rotation as [number, number, number])
      if (patch.scale) obj.scale.fromArray(patch.scale)
      if (patch.color && scene) scene.setColor(id, patch.color)
      if (obj.userData.type === 'camera' && scene) scene.refreshCamera(id)
    }
    if (patch.pose) scene?.applyPose(id, patch.pose, patch.shushuPoseName)
    setState((prev) => ({
      ...prev,
      objects: prev.objects.map((o) => (o.id === id ? { ...o, ...patch } : o))
    }))
  }

  const setJoint = (jointKey: string, axis: 'x' | 'y' | 'z', deg: number): void => {
    if (!selected) return
    const pose = { ...(selected.pose ?? {}) }
    const cur = pose[jointKey] ?? [0, 0, 0]
    const next: [number, number, number] = [...cur] as [number, number, number]
    next[AXIS_INDEX[axis]] = (deg * Math.PI) / 180
    pose[jointKey] = next
    patchObject(selected.id, { pose })
  }

  const save = (): void => {
    const scene = sceneRef.current
    const thumb = scene ? scene.snapshot() : ''
    onSave(state, thumb)
    onClose()
  }

  /** 往场景里塞一个道具：落在取景方向前方，自动落地并与已有物体避让 */
  const addProp = (p: PropPreset): void => {
    const scene = sceneRef.current
    const cam = state.objects.find((o) => o.type === 'camera' && o.id === state.activeCameraId)
    const id = `prop-${Date.now().toString(36)}`
    const obj: DirectorObject = {
      id,
      type: 'prop',
      name: p.label,
      color: p.color,
      // 机位前方 2.5m 处；y 先给一半高度，settleScene 会按实际包围盒贴地
      position: cam ? [cam.position[0] + 0.6, p.scale[1] / 2, cam.position[2] - 2.5] : [0, p.scale[1] / 2, 0],
      rotation: [0, 0, 0],
      scale: p.scale,
      shushuShape: p.shape
    }
    const next: DirectorState = { ...state, objects: JSON.parse(JSON.stringify([...state.objects, obj])) as DirectorObject[] }
    settleScene(next.objects)
    setState(next)
    scene?.replaceScene(next)
    setSelectedId(id)
    toast(`已添加${p.label}`, 'ok')
  }

  /** 删除任意对象（机位走 removeCamera，其余走 removeObject） */
  const deleteObject = (o: DirectorObject): void => {
    const scene = sceneRef.current
    const rest = state.objects.filter((x) => x.id !== o.id)
    if (o.type === 'camera') {
      scene?.removeCamera(o.id)
      const nextCam = rest.find((x) => x.type === 'camera')
      const next: DirectorState = { ...state, objects: rest, activeCameraId: nextCam?.id ?? '' }
      setState(next)
      scene?.replaceScene(next)
    } else {
      scene?.removeObject(o.id)
      const next: DirectorState = { ...state, objects: rest }
      setState(next)
    }
    if (selectedId === o.id) setSelectedId(rest.find((x) => x.type === 'character')?.id ?? rest[0]?.id ?? '')
  }

  /** 原地复制一份（沿 X 轴错开 0.35m，跟着自动避让） */
  const duplicateObject = (o: DirectorObject): void => {
    const id = `${o.type}-${Date.now().toString(36)}`
    const copy: DirectorObject = {
      ...o,
      id,
      name: `${o.name}副本`,
      position: [o.position[0] + 0.35, o.position[1], o.position[2]]
    }
    const next: DirectorState = { ...state, objects: JSON.parse(JSON.stringify([...state.objects, copy])) as DirectorObject[] }
    settleScene(next.objects)
    setState(next)
    sceneRef.current?.replaceScene(next)
    setSelectedId(id)
  }

  const planWithAI = async (): Promise<void> => {
    const text = prompt.trim()
    if (!text) return
    if (!directorAiReady(aiCfg)) {
      setAiOpen(true)
      return toast(directorAiMissingHint(), 'warn')
    }

    setPlanning(true)
    setStage('规划场景与分镜…')
    try {
      // 第一步：语义场景表（有什么、贴哪面墙、谁坐哪），坐标由布局引擎算
      const planRes = await callDirectorAi({ system: PLAN_SYSTEM, user: text, json: true, temperature: 0.35, maxTokens: 3000 }, aiCfg)
      const built = buildSceneFromSemantic(extractJson(planRes.text) as SemanticScene)
      const next = built.state
      const plannedShots = next.shots ?? []
      pushHistory()
      sceneRef.current?.replaceScene(next)
      setState(next)
      setShots(plannedShots)
      setSelectedId(next.objects.find((o) => o.type === 'character')?.id ?? next.activeCameraId)
      setPrompt('')
      toast(`场景已搭好：${built.title}`, 'ok')

      // 第二步：按 H3 规则批量写每镜提示词
      if (plannedShots.length) {
        setStage('写 H3 分镜提示词…')
        const charsInScene = next.objects.filter((o) => o.type === 'character')
        const focus: [number, number, number] = charsInScene.length
          ? [
              charsInScene.reduce((s, c) => s + c.position[0], 0) / charsInScene.length,
              1,
              charsInScene.reduce((s, c) => s + c.position[2], 0) / charsInScene.length
            ]
          : [0, 1, 0]
        const sceneBrief = {
          fov: next.fov,
          // 场景实际占地（米）——让分镜知道这是 6×4 的小房间还是 12×10 的教室
          footprintM: (() => {
            const b = contentBounds(next.objects)
            return { w: Number(b.w.toFixed(1)), d: Number(b.d.toFixed(1)) }
          })(),
          characters: charsInScene.map((o) => ({
            id: o.id,
            name: o.name,
            color: colorName(o.color),
            pose: o.shushuPoseName ?? 'stand',
            position: o.position.map((v) => Number(v.toFixed(2))),
            // 与其它主体的相对位置，便于模型写“坐在课桌左侧”
            near: next.objects
              .filter((p) => p.type === 'prop')
              .map((p) => ({ name: p.name, dist: Number(Math.hypot(p.position[0] - o.position[0], p.position[2] - o.position[2]).toFixed(2)) }))
              .filter((p) => p.dist < 2.2)
          })),
          props: next.objects
            .filter((o) => o.type === 'prop')
            .map((o) => ({
              name: o.name,
              shape: o.shushuShape ?? 'box',
              position: o.position.map((v) => Number(v.toFixed(2))),
              size: sizeOf(o)
            })),
          cameras: next.objects
            .filter((o) => o.type === 'camera')
            .map((o) => {
              const la = o.lookAtPoint ?? focus
              const dist = Math.hypot(o.position[0] - la[0], o.position[1] - la[1], o.position[2] - la[2])
              const vfov = o.shushuFov ?? next.fov
              const hfov = 2 * Math.atan(Math.tan(((vfov * Math.PI) / 180) / 2) * (16 / 9))
              return {
                id: o.id,
                name: o.name,
                heightM: Number(o.position[1].toFixed(2)),
                distanceM: Number(dist.toFixed(2)),
                equivLensMM: Math.round(18 / Math.tan(hfov / 2)),
                looksAt: la.map((v) => Number(v.toFixed(2)))
              }
            })
        }
        const shotBrief = plannedShots.map((s) => ({
          id: s.id,
          title: s.title,
          seconds: s.seconds,
          actualSeconds: Number((secondsToH3Frames(s.seconds) / 24).toFixed(2)),
          cameraId: s.cameraId,
          action: s.action
        }))
        const promptRes = await callDirectorAi({
          system: buildShotPromptSystem(),
          user: JSON.stringify({ scene: sceneBrief, shots: shotBrief, brief: text }),
          json: true,
          temperature: 0.45,
          maxTokens: 8000
        }, aiCfg)
        const parsed = extractJson(promptRes.text) as { prompts?: Array<{ id?: string; prompt?: string }> }
        const byId = new Map((parsed.prompts ?? []).map((p) => [String(p.id ?? ''), String(p.prompt ?? '').trim()]))
        const withPrompts = plannedShots.map((s) => ({ ...s, prompt: byId.get(s.id) ?? s.prompt }))
        setShots(withPrompts)
        setState((prev) => ({ ...prev, shots: withPrompts }))
        const missing = withPrompts.filter((s) => !s.prompt).length
        toast(missing ? `已出 ${withPrompts.length} 镜，其中 ${missing} 镜缺提示词` : `已出 ${withPrompts.length} 镜分镜提示词`, missing ? 'warn' : 'ok')
      } else {
        setShots([])
        toast('场景已生成（模型没有给分镜）', 'ok')
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    } finally {
      setPlanning(false)
      setStage('')
    }
  }

  /** 导入图片 → 多模态识别 → 语义场景 → 直接搭出来 */
  const importImageScene = async (): Promise<void> => {
    if (!directorAiReady(aiCfg)) {
      setAiOpen(true)
      return toast(directorAiMissingHint(), 'warn')
    }
    let files: string[] = []
    try {
      files = await window.api.system.openFile({
        filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }],
        multi: false
      })
    } catch {
      return toast('打开文件失败', 'error')
    }
    if (!files.length) return
    setPlanning(true)
    setStage('识别图片内容…')
    try {
      const res = await callDirectorAi({
        system:
          PLAN_SYSTEM +
          '\n\n这次输入是一张参考图。先看懂图：房间类型、墙在哪几面、每件家具靠哪面墙、人物站在或坐在哪里、机位高度与景别。然后按同一格式输出场景 JSON，颜色取图中大致色调。',
        user: '识别这张图里的场景，输出场景 JSON。',
        images: [files[0]],
        json: true,
        temperature: 0.3,
        maxTokens: 3000
      }, aiCfg)
      const built = buildSceneFromSemantic(extractJson(res.text) as SemanticScene)
      pushHistory()
      sceneRef.current?.replaceScene(built.state)
      setState(built.state)
      setShots(built.state.shots ?? [])
      setSelectedId(built.state.objects.find((o) => o.type === 'character')?.id ?? built.state.activeCameraId)
      toast(`已按图片建场景：${built.title}`, 'ok')
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    } finally {
      setPlanning(false)
      setStage('')
    }
  }

  /** 导入术术画布场景/机位 JSON：识别 director-desk objects / cameras */
  const importShushu = (): void => {
    const text = importText.trim()
    if (!text) return
    const scene = parseShushuPasted(text)
    if (!scene) return toast('不是合法的场景 JSON', 'error')
    const next = shushuToDirector(scene)
    sceneRef.current?.replaceScene(next)
    setState(next)
    const cam = next.objects.find((o) => o.id === next.activeCameraId)
    if (cam) setSelectedId(cam.id)
    setImportText('')
    setImportOpen(false)
    toast(`已导入：${scene.objects?.length ?? 0} 个对象 / ${scene.cameras?.length ?? 0} 个机位`, 'ok')
  }

  const importCamerasOnly = (): void => {
    const text = importText.trim()
    if (!text) return
    const scene = parseShushuPasted(text)
    if (!scene?.cameras?.length) return toast('未找到机位数组（cameras）', 'error')
    const next = shushuToDirector({ cameras: scene.cameras })
    sceneRef.current?.replaceScene(next)
    setState(next)
    setImportText('')
    setImportOpen(false)
    toast(`已导入 ${scene.cameras.length} 个机位`, 'ok')
  }

  const filtered = state.objects.filter((o) => !query || o.name.includes(query))

const BTN =
    'rounded-md border border-[#313143] bg-[#22222a] px-2.5 py-[7px] text-[12px] text-[#e9e9f0] transition-colors hover:bg-[#2e2e3a] disabled:cursor-default disabled:opacity-35'
  const BTN_ON =
    'rounded-md border border-[#6c5ce7] bg-[#6c5ce7] px-2.5 py-[7px] text-[12px] text-white transition-colors hover:bg-[#5d51c2]'
  const INPUT =
    'w-full min-w-0 rounded-md border border-[#313143] bg-[#16161a] px-2 py-[7px] text-[12.5px] text-[#e9e9f0] outline-none focus:border-[#6c5ce7]'
  const LBL = 'text-[11px] font-semibold tracking-[1px] text-[#9a9aae]'

  const SHAPES: Array<{ shape: string; label: string }> = [
    { shape: 'box', label: '方块 / 台子' },
    { shape: 'cylinder', label: '圆柱' },
    { shape: 'sphere', label: '球体' },
    { shape: 'cone', label: '圆锥' },
    { shape: 'plane', label: '平面' },
    { shape: 'floor', label: '地面' }
  ]

  /** 形状默认尺寸（米），与 DirectorScene 的几何基准一致；scale 是"米 ÷ 基础几何"的倍率 */
  const addShape = (shape: string, label: string): void => {
    pushHistory()
    const obj: DirectorObject = {
      id: `prop-${Date.now().toString(36)}`,
      type: 'prop',
      name: label,
      color: '#8d8d9e',
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
      shushuShape: shape
    }
    const next: DirectorState = { ...state, objects: clone([...state.objects, obj]) as DirectorObject[] }
    settleScene(next.objects)
    setState(next)
    sceneRef.current?.replaceScene(next)
    setSelectedId(obj.id)
  }

  const addCharacter = (): void => {
    pushHistory()
    const n = state.objects.filter((o) => o.type === 'character').length + 1
    const obj: DirectorObject = {
      id: `char-${Date.now().toString(36)}`,
      type: 'character',
      name: `角色${String.fromCharCode(64 + Math.min(26, n))}`,
      color: '#4f8ef7',
      position: [Math.min(2.4, n * 0.7 - 1), 0, 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
      shushuPoseName: 'stand',
      pose: clone(SHUSHU_POSES.stand ?? {})
    }
    const next: DirectorState = { ...state, objects: clone([...state.objects, obj]) as DirectorObject[] }
    settleScene(next.objects)
    setState(next)
    sceneRef.current?.replaceScene(next)
    setSelectedId(obj.id)
    toast('已添加角色占位', 'ok')
  }

  /** 平面绘制：墙 / 矩形房间 / 圆柱。生成后自动切俯视，方便直接拖动定位 */
  const drawPlane = (kind: 'wall' | 'room' | 'cylinder'): void => {
    pushHistory()
    const stamp = Date.now().toString(36)
    const objs: DirectorObject[] = []
    const mk = (
      n: number,
      name: string,
      shape: string,
      pos: [number, number, number],
      scale: [number, number, number],
      rotY = 0
    ): DirectorObject => ({
      id: `prop-${stamp}-${n}`,
      type: 'prop',
      name,
      color: '#8d8d9e',
      position: pos,
      rotation: [0, rotY, 0],
      scale,
      shushuShape: shape
    })
    const H = 2.6
    if (kind === 'wall') {
      // 墙基础 2m 宽 2m 高：scale 2 → 4m 宽，1.2 → 2.4m 高
      objs.push(mk(1, '墙', 'wall', [0, 1.2, 0], [2, 1.2, 1]))
    } else if (kind === 'room') {
      objs.push(mk(1, '墙·北', 'wall', [0, H / 2, -2], [2, H / 2, 1]))
      objs.push(mk(2, '墙·南', 'wall', [0, H / 2, 2], [2, H / 2, 1]))
      objs.push(mk(3, '墙·西', 'wall', [-2, H / 2, 0], [2, H / 2, 1], Math.PI / 2))
      objs.push(mk(4, '墙·东', 'wall', [2, H / 2, 0], [2, H / 2, 1], Math.PI / 2))
    } else {
      objs.push(mk(1, '圆柱', 'cylinder', [0, 1, 0], [1, 2, 1]))
    }
    const next: DirectorState = { ...state, objects: clone([...state.objects, ...objs]) as DirectorObject[] }
    setState(next)
    sceneRef.current?.replaceScene(next)
    setSelectedId(objs[0].id)
    setViewMode('top')
    toast(kind === 'room' ? '已生成 4×4m 房间（4 面墙）' : kind === 'wall' ? '已生成 4m 长墙' : '已生成 1m 直径圆柱', 'ok')
  }

  const clearScene = (): void => {
    pushHistory()
    const keep = state.objects.filter((o) => o.type === 'camera')
    const next: DirectorState = { ...state, objects: keep, activeCameraId: keep[0]?.id ?? state.activeCameraId }
    setState(next)
    sceneRef.current?.replaceScene(next)
    setSelectedId(keep[0]?.id ?? '')
    toast('已清空场景物品', 'ok')
  }

  const addShot = (): void => {
    pushHistory()
    const id = `cam-${Date.now().toString(36)}`
    const next = sceneRef.current?.addCamera(state.activeCameraId, id, `机位${cameras.length + 1}`)
    if (!next) return
    const nx: DirectorState = { ...state, objects: [...state.objects, next], activeCameraId: id }
    setState(nx)
    setSelectedId(id)
    void setPreview('')
    toast(`已添加机位${cameras.length + 1}`, 'ok')
  }

  const focusSelected = (): void => {
    const scene = sceneRef.current
    const obj = scene?.objects.get(selectedId)
    if (!scene || !obj) return
    scene.orbit.target.copy(obj.position)
    scene.camera.lookAt(obj.position)
    scene.orbit.update()
  }

  const numField = (label: string, value: number, step: number, onChange: (v: number) => void): React.ReactElement => (
    <label className="block">
      <span className="font-mono text-[11px] text-[#9a9aae]">{label}</span>
      <input
        type="number"
        step={step}
        value={Number.isFinite(value) ? Number(value.toFixed(2)) : 0}
        onChange={(e) => onChange(Number(e.target.value))}
        className="mt-1 w-full rounded-md border border-[#313143] bg-[#16161a] px-1 py-[6px] text-center font-mono text-[11.5px] outline-none focus:border-[#6c5ce7]"
      />
    </label>
  )

  const timecode = (t: number): string => {
    const mm = Math.floor(t / 60)
    const ss = Math.floor(t % 60)
    const ff = Math.floor((t - Math.floor(t)) * tl.fps)
    return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}:${String(ff).padStart(2, '0')}`
  }
  const pct = (t: number): string => `${Math.max(0, Math.min(100, (t / Math.max(0.1, tl.duration)) * 100))}%`

  const curCam = state.objects.find((o) => o.id === state.activeCameraId)

  const viewLabel =
    viewMode === 'top' ? '平面布局 · 俯视' : viewMode === 'preview' ? `机位取景 · ${curCam?.name ?? '—'}` : '自由编辑视角'
  const animRows = tl.animIds.map((id) => ({
    id,
    label: state.objects.find((o) => o.id === id)?.name ?? id
  }))

  const seek = (t: number): void => {
    const clamped = Math.max(0, Math.min(tl.duration, t))
    setPlayhead(clamped)
    applyTime(clamped)
  }

  const onLaneDown = (e: React.MouseEvent<HTMLDivElement>): void => {
    const r = e.currentTarget.getBoundingClientRect()
    seek(((e.clientX - r.left) / Math.max(1, r.width)) * tl.duration)
  }

  const dragRange = (which: 'in' | 'out') => (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation()
    const lane = (e.currentTarget.parentElement as HTMLDivElement).getBoundingClientRect()
    const move = (ev: PointerEvent): void => {
      const t = Math.max(0, Math.min(tl.duration, ((ev.clientX - lane.left) / Math.max(1, lane.width)) * tl.duration))
      setTl((prev) => {
        const inT = which === 'in' ? Math.min(t, prev.out - 0.2) : prev.in
        const outT = which === 'out' ? Math.max(t, prev.in + 0.2) : prev.out
        return { ...prev, in: Number(inT.toFixed(2)), out: Number(outT.toFixed(2)) }
      })
    }
    const up = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  return (
    <div className="fixed inset-0 z-[70] flex flex-col bg-[#121215] text-[13px] text-[#e9e9f0]">
      {/* ── 顶栏 ─────────────────────────────────────────── */}
      <header className="flex h-16 shrink-0 items-center gap-6 border-b border-[#313143] px-5">
        <div className="shrink-0">
          <div className="text-[21px] font-bold leading-none tracking-[2px]">H3 导演台</div>
          <div className="mt-1 font-mono text-[10px] tracking-[1px] text-[#6c5ce7]">DIRECTOR DESK / 01</div>
        </div>
        <input
          value={projectName}
          onChange={(e) => setProjectName(e.target.value)}
          maxLength={40}
          aria-label="项目名称"
          className="h-8 w-[240px] rounded-md border border-transparent bg-transparent px-2 text-[13px] outline-none hover:border-[#313143] focus:border-[#6c5ce7]"
        />
        <div className="ml-auto flex items-center gap-2">
          <button onClick={undo} disabled={!undoRef.current.length} title="Ctrl+Z" className={BTN}>
            撤销
          </button>
          <button onClick={redo} disabled={!redoRef.current.length} title="Ctrl+Shift+Z" className={BTN}>
            重做
          </button>
          <button onClick={exportPng} className={BTN} title="用当前取景机位出图，自动隐藏网格与轴柄">
            导出画面 PNG
          </button>
          <button onClick={exportObj} className={BTN} title="导出 .obj 几何（物体颜色写在文件内）">
            导出场景 OBJ
          </button>
          <button
            onClick={() => void exportVideo()}
            disabled={recording}
            className={BTN}
            title="按导出范围实时录制画布，优先 MP4(H.264)，不支持时退回 WebM"
          >
            {recording ? '录制中…' : '导出 MP4'}
          </button>
          <span className="mx-1 h-6 w-px bg-[#313143]" />
          <button onClick={() => setImportOpen(true)} className={BTN}>
            导入场景
          </button>
          <button onClick={save} className={BTN_ON}>
            保存到画布
          </button>
          <button onClick={onClose} className={BTN} title="关闭导演台">
            关闭
          </button>
        </div>
      </header>

      <main className="grid min-h-0 flex-1 grid-cols-[220px_minmax(280px,1fr)_264px]">
        {/* ── 左栏 ─────────────────────────────────────── */}
        <aside className="scroll-area flex flex-col overflow-y-auto border-r border-[#313143] bg-[#1a1a20] px-4 py-5">
          <div className={LBL}>00 / 子项管理</div>
          <div className="mt-2 grid grid-cols-3 gap-1.5">
            {shots.map((s, i) => (
              <button
                key={s.id}
                onClick={() => {
                  if (s.cameraId) {
                    setState((p) => ({ ...p, activeCameraId: s.cameraId as string }))
                    setViewMode('preview')
                  }
                  toast(`已切到 ${s.title} 的机位`, 'info')
                }}
                title={`${s.title} · ${s.seconds}s`}
                className="truncate rounded-md border border-[#313143] bg-[#22222a] px-1 py-2 text-[12px] hover:bg-[#2e2e3a]"
              >
                {i + 1}. {s.title}
              </button>
            ))}
            <button
              onClick={() => setBottomTab('shots')}
              className="rounded-md border border-[#313143] bg-transparent px-1 py-2 text-[12px] font-semibold text-[#9a9aae] hover:text-[#e9e9f0]"
            >
              + 分镜
            </button>
          </div>

          <div className={`${LBL} mt-5`}>01 / 场景搭建</div>
          <h2 className="mb-3 mt-2 text-[16px] font-semibold">把想法放进空间</h2>
          <div className="grid grid-cols-2 gap-2">
            {SHAPES.map((s) => (
              <button key={s.shape} onClick={() => addShape(s.shape, s.label)} className="rounded-md border border-[#313143] bg-[#22222a] py-3 text-[12px] hover:bg-[#2e2e3a]">
                {s.label}
              </button>
            ))}
            <button
              onClick={() => setLibOpen((v) => !v)}
              className={`col-span-2 rounded-md border py-2.5 text-[12px] ${libOpen ? BTN_ON : 'border-[#313143] bg-[#22222a] hover:bg-[#2e2e3a]'}`}
            >
              其他模型 · 道具库
            </button>
            <button onClick={addCharacter} className="col-span-2 rounded-md border border-[#313143] bg-[#22222a] py-2.5 text-[12px] hover:bg-[#2e2e3a]">
              ＋ 角色占位
            </button>
          </div>

          <div className={`${LBL} mt-5`}>平面绘制</div>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <button onClick={() => drawPlane('wall')} className="rounded-md border border-[#313143] bg-[#22222a] px-1 py-2.5 text-[12px] hover:bg-[#2e2e3a]">
              画一段墙
            </button>
            <button onClick={() => drawPlane('room')} className="rounded-md border border-[#313143] bg-[#22222a] px-1 py-2.5 text-[12px] hover:bg-[#2e2e3a]">
              画矩形房间
            </button>
            <button onClick={() => drawPlane('cylinder')} className="col-span-2 rounded-md border border-[#313143] bg-[#22222a] py-2.5 text-[12px] hover:bg-[#2e2e3a]">
              画圆柱
            </button>
          </div>
          <p className="mt-2 text-[11px] leading-[1.7] text-[#9a9aae]">
            画墙 / 房间会在原点按默认尺寸生成（墙 4×2.4m，房间 4×4m），切到「平面布局」可在俯视里拖动定位。
          </p>

          <div className={`${LBL} mt-5 flex items-center justify-between`}>
            <span>AI 生成场景</span>
            <button
              onClick={() => setAiOpen((v) => !v)}
              className={`rounded border px-1.5 py-[2px] text-[10.5px] ${
                aiSaved ? 'border-[#3a5a48] text-[#7fd6a1]' : 'border-[#5a4a2a] text-[#e0b070]'
              } hover:brightness-125`}
              title="导演台自己的模型接口（存在本地，不用每次重填）"
            >
              {aiSaved ? '接口已存' : '接口未配'}
            </button>
          </div>
          {aiOpen && (
            <div className="mt-2 grid gap-1.5 rounded-md border border-[#313143] bg-[#16161a] p-2">
              <input
                value={aiCfg.url}
                onChange={(e) => setAiCfg((p) => ({ ...p, url: e.target.value }))}
                placeholder="接口网址 https://域名/v1"
                className="w-full rounded border border-[#313143] bg-[#0f0f13] px-1.5 py-1 text-[11.5px] outline-none placeholder:text-[#5f5f72] focus:border-[#6c5ce7]"
              />
              <input
                value={aiCfg.key}
                type="password"
                onChange={(e) => setAiCfg((p) => ({ ...p, key: e.target.value }))}
                placeholder={aiSaved ? '密钥已保存，留空不修改' : 'API 密钥 sk-...'}
                className="w-full rounded border border-[#313143] bg-[#0f0f13] px-1.5 py-1 text-[11.5px] outline-none placeholder:text-[#5f5f72] focus:border-[#6c5ce7]"
              />
              <div className="flex gap-1.5">
                <input
                  value={aiCfg.model}
                  onChange={(e) => setAiCfg((p) => ({ ...p, model: e.target.value }))}
                  placeholder="模型名"
                  list="h3-director-ai-models"
                  className="min-w-0 flex-1 rounded border border-[#313143] bg-[#0f0f13] px-1.5 py-1 text-[11.5px] outline-none placeholder:text-[#5f5f72] focus:border-[#6c5ce7]"
                />
                <datalist id="h3-director-ai-models">
                  {aiModels.map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
                <button
                  disabled={aiBusy}
                  onClick={() => void pullAiModels()}
                  className="shrink-0 rounded border border-[#313143] bg-[#22222a] px-2 text-[11px] hover:bg-[#2e2e3a] disabled:opacity-40"
                >
                  {aiBusy ? '拉取…' : '拉取模型'}
                </button>
              </div>
              <select
                value={aiCfg.protocol}
                onChange={(e) => setAiCfg((p) => ({ ...p, protocol: e.target.value as DirectorAiConfig['protocol'] }))}
                className="w-full rounded border border-[#313143] bg-[#0f0f13] px-1.5 py-1 text-[11.5px] outline-none focus:border-[#6c5ce7]"
              >
                <option value="auto">协议：自动判断</option>
                <option value="responses">协议：Responses</option>
                <option value="chat">协议：Chat Completions</option>
              </select>
              <div className="flex gap-1.5">
                <button
                  onClick={() => void persistAiCfg(aiCfg)}
                  className="flex-1 rounded border border-[#4a3f7a] bg-[#2a2547] py-1 text-[11.5px] text-[#c9c2ff] hover:bg-[#332d55]"
                >
                  保存接口
                </button>
                {aiModels.length > 0 && (
                  <span className="self-center text-[10.5px] text-[#7fd6a1]">{aiModels.length} 个候选</span>
                )}
              </div>
              <p className="text-[10.5px] leading-[1.6] text-[#7a7a90]">
                网址填到 /v1 即可，路径由程序自动补；密钥用系统凭据加密存本地，换机器要重填。
              </p>
            </div>
          )}
          <div className="mt-2 grid gap-2">
            <button disabled={planning} onClick={() => void importImageScene()} className={planning ? BTN : BTN_ON}>
              图片生成场景
            </button>
            <button
              disabled={!prompt.trim() || planning}
              onClick={() => void planWithAI()}
              className={prompt.trim() && !planning ? BTN_ON : BTN}
            >
              {planning ? stage || '生成中…' : '文字生成场景'}
            </button>
            <button onClick={() => setImportOpen(true)} className={BTN}>
              代码导入场景
            </button>
            <button
              onClick={() => {
                setTl((prev) => ({ ...prev, camCues: [...prev.camCues, { t: playhead, cameraId: state.activeCameraId }] }))
                toast(`已在 ${playhead.toFixed(1)}s 插入机位切换点`, 'ok')
              }}
              className={BTN}
            >
              记录机位切换点
            </button>
            <button
              onClick={() => {
                try {
                  window.localStorage.setItem('h3-director-preset', JSON.stringify(state.objects.filter((o) => o.type === 'prop')))
                  toast('当前场景物品已存为预设', 'ok')
                } catch {
                  toast('预设保存失败', 'warn')
                }
              }}
              className={BTN}
            >
              预设场景 · 存
            </button>
            <button
              onClick={() => {
                try {
                  const raw = window.localStorage.getItem('h3-director-preset')
                  if (!raw) return toast('还没有存过预设', 'warn')
                  const props = JSON.parse(raw) as DirectorObject[]
                  pushHistory()
                  const keep = state.objects.filter((o) => o.type !== 'prop')
                  const next: DirectorState = { ...state, objects: [...keep, ...props] }
                  settleScene(next.objects)
                  setState(next)
                  sceneRef.current?.replaceScene(next)
                  toast('已应用预设场景', 'ok')
                } catch {
                  toast('预设应用失败', 'warn')
                }
              }}
              className={BTN}
            >
              预设场景 · 用
            </button>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {[
              { k: '教室', v: '教室后排一个女生趴在课桌上睡着，老师站在黑板前讲课，左侧靠墙一排书柜，窗外下雨；要一个全景，再要一个她抬头的近景' },
              { k: '雨夜街道', v: '雨夜便利店门口，一个人撑着伞站在灯下看向街对面，冷青色调，低角度仰拍' },
              { k: '卧室', v: '卧室里女孩坐在床边看向窗外下雪，柔和侧光，中景缓慢推近' }
            ].map((s) => (
              <button
                key={s.k}
                onClick={() => setPrompt(s.v)}
                className="rounded-full border border-[#313143] bg-[#1a1a20] px-2 py-[3px] text-[11px] text-[#9a9aae] hover:border-[#6c5ce7] hover:text-[#e9e9f0]"
              >
                {s.k}
              </button>
            ))}
          </div>
          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            rows={3}
            placeholder="写清四件事：谁 / 在哪 / 在做什么 / 要什么镜头。例如：卧室里女孩坐在床边看书，窗外下雨，中景偏侧光"
            className="mt-2 w-full resize-none rounded-md border border-[#313143] bg-[#16161a] px-2 py-2 text-[12px] leading-[1.6] outline-none placeholder:text-[#6a6a7d] focus:border-[#6c5ce7]"
          />

          <div className="mt-5 flex items-center justify-between">
            <div className={LBL}>
              场景对象 <span className="text-[#6c5ce7]">{state.objects.length}</span>
            </div>
            <button onClick={clearScene} className="px-1 py-1 text-[11px] text-[#9a9aae] hover:text-[#e9e9f0]">
              清空
            </button>
          </div>
          <div className="mt-2 grid gap-1">
            {filtered.map((o) => (
              <div key={o.id} className="group/row flex min-w-0 items-center gap-0.5">
                <button
                  onClick={() => {
                    setSelectedId(o.id)
                    if (o.type === 'camera') setState((p) => ({ ...p, activeCameraId: o.id }))
                    sceneRef.current?.select(o.id)
                  }}
                  className={`flex min-w-0 flex-1 items-center gap-2 rounded-md border px-2 py-[7px] text-left text-[12.5px] ${
                    selectedId === o.id ? 'border-[#6c5ce7] bg-[#2a2941]' : 'border-transparent hover:bg-[#22222a]'
                  }`}
                >
                  <span className="h-[9px] w-[9px] shrink-0 rounded-[2px]" style={{ background: o.color }} />
                  <span className="truncate">{o.name}</span>
                  {o.type === 'camera' && <span className="ml-auto shrink-0 rounded-[3px] border border-[#313143] px-1 text-[9px] text-[#a29bfe]">机位</span>}
                </button>
                {o.type !== 'camera' && (
                  <>
                    <button
                      onClick={() => duplicateObject(o)}
                      className="hidden h-6 w-6 shrink-0 items-center justify-center rounded text-[#9a9aae] hover:text-[#e9e9f0] group-hover/row:flex"
                      title="复制一份"
                    >
                      <Icon name="copy" size={11} />
                    </button>
                    <button
                      onClick={() => deleteObject(o)}
                      className="hidden h-6 w-6 shrink-0 items-center justify-center rounded text-[#9a9aae] hover:text-[#efa398] group-hover/row:flex"
                      title="删除"
                    >
                      <Icon name="trash" size={11} />
                    </button>
                  </>
                )}
              </div>
            ))}
          </div>
          <div className="mt-auto border-t border-[#313143] pt-4 text-[11px] leading-[1.8] text-[#9a9aae]">
            本地运行 · 无需登录
            <br />
            AI 走导演台自定义接口（存本地）
          </div>
        </aside>

        {/* ── 中栏 ─────────────────────────────────────── */}
        <section className="flex min-h-0 min-w-0 flex-col">
          <div className="flex shrink-0 flex-wrap items-center gap-2.5 border-b border-[#313143] bg-[#1a1a20] px-3 py-2">
            <div className="flex gap-1">
              {(
                [
                  ['perspective', '三维编辑'],
                  ['top', '平面布局'],
                  ['preview', '摄像机预览']
                ] as Array<[typeof viewMode, string]>
              ).map(([m, label]) => (
                <button
                  key={m}
                  onClick={() => {
                    setViewMode(m)
                    if (m === 'preview') setPreview(sceneRef.current?.captureView(state.activeCameraId) ?? '')
                  }}
                  className={`rounded-md px-2.5 py-[6px] text-[12px] transition-colors ${
                    viewMode === m ? 'bg-[#6c5ce7] text-white' : 'text-[#9a9aae] hover:bg-[#22222a] hover:text-[#e9e9f0]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <label className="flex items-center gap-1 text-[11px] text-[#9a9aae]">
              机位
              <select
                value={state.activeCameraId}
                onChange={(e) => {
                  setState((p) => ({ ...p, activeCameraId: e.target.value }))
                  if (viewMode === 'preview') sceneRef.current?.setViewMode('preview', e.target.value)
                }}
                className="rounded-md border border-[#313143] bg-[#16161a] px-1.5 py-[5px] text-[11px] text-[#e9e9f0]"
              >
                {cameras.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-1 text-[11px] text-[#9a9aae]">
              <input type="checkbox" checked={gridOn} onChange={(e) => setGridOn(e.target.checked)} /> 网格
            </label>
            <label className="flex items-center gap-1 text-[11px] text-[#9a9aae]">
              <input type="checkbox" checked={snapOn} onChange={(e) => setSnapOn(e.target.checked)} /> 吸附
            </label>
            <div className="ml-auto flex flex-wrap items-center gap-1.5">
              <button onClick={() => setShadowOn((v) => !v)} className={shadowOn ? BTN_ON : BTN} title="切换物体投射阴影">
                投影：{shadowOn ? '开' : '关'}
              </button>
              <button onClick={() => setLabelOn((v) => !v)} className={labelOn ? BTN_ON : BTN} title="角色头顶名称标签">
                标签：{labelOn ? '开' : '关'}
              </button>
              <button onClick={() => setProxyOn((v) => !v)} className={proxyOn ? BTN_ON : BTN} title="三维视口里的机位代理与视锥">
                机位：{proxyOn ? '开' : '关'}
              </button>
              <button onClick={() => setWatermarkOn((v) => !v)} className={watermarkOn ? BTN_ON : BTN} title="导出 PNG 时左上角打上机位名">
                水印：{watermarkOn ? '开' : '关'}
              </button>
              <button onClick={focusSelected} className={BTN} title="把编辑视角对准选中对象">
                聚焦对象
              </button>
            </div>
            <div className="flex gap-1">
              {TOOLS.map((t) => (
                <button
                  key={t.id}
                  onClick={() => {
                    setGizmo(t.id)
                    sceneRef.current?.setMode(t.id)
                  }}
                  className={`rounded-md px-2.5 py-[6px] text-[12px] ${gizmo === t.id ? 'bg-[#6c5ce7] text-white' : 'text-[#9a9aae] hover:bg-[#22222a] hover:text-[#e9e9f0]'}`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div
            className="relative min-h-0 flex-1 overflow-hidden"
            style={{ background: 'radial-gradient(ellipse at 50% 40%,#2a2941,#121215)' }}
          >
            <div ref={hostRef} className="absolute inset-0" />
            <div className="pointer-events-none absolute left-5 top-4 rounded-md border border-[#313143]/40 bg-[#1a1a20]/75 px-3 py-2 font-mono text-[11px] tracking-[1px]">
              {viewLabel}
            </div>
            {!ready && (
              <div className="absolute inset-0 z-10 grid place-items-center bg-[#1a1a20] text-[12.5px] text-[#9a9aae]">正在初始化三维工作台…</div>
            )}

            {/* 道具库浮层 */}
            {libOpen && (
              <div className="absolute left-3 top-3 z-20 w-[268px] rounded-lg border border-[#313143] bg-[#1a1a20]/97 p-2 shadow-2xl">
                <div className="mb-1.5 flex items-center justify-between px-1">
                  <span className="text-[11px] text-[#9a9aae]">道具库 · 点一下落到机位前方</span>
                  <button onClick={() => setLibOpen(false)} className="text-[#9a9aae] hover:text-[#e9e9f0]" title="关闭">
                    <Icon name="x" size={12} />
                  </button>
                </div>
                {['家具', '建筑', '几何'].map((g) => (
                  <div key={g} className="mb-1.5">
                    <div className="px-1 text-[10px] text-[#6a6a7d]">{g}</div>
                    <div className="mt-1 grid grid-cols-3 gap-1">
                      {PROP_PRESETS.filter((p) => p.group === g).map((p) => (
                        <button
                          key={p.label}
                          onClick={() => addProp(p)}
                          title={`${p.label} ${p.scale.map((n) => n.toFixed(2)).join(' × ')} m`}
                          className="rounded-md bg-[#22222a] py-1.5 text-[11px] text-[#c9c9d8] hover:bg-[#2e2e3a] hover:text-white"
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
                <div className="px-1 pt-0.5 text-[10px] text-[#6a6a7d]">生成后自动落地，并沿最小推力避开已有物体</div>
              </div>
            )}

            <div className="pointer-events-none absolute bottom-3 left-4 right-4 text-center text-[11px] text-[#9a9aae]">
              双击选中物体 / 机位 · 拖动已选对象 · 空白处拖动旋转 · 右键平移 · 滚轮缩放
            </div>
          </div>

          {/* 底部面板 */}
          <div className="flex shrink-0 flex-col overflow-hidden border-t border-[#313143] bg-[#1a1a20] px-4 pb-3 pt-1.5" style={{ height: 176 }}>
            <div className="flex shrink-0 items-center justify-between gap-3">
              <div className="flex gap-1">
                {(
                  [
                    ['shots', '镜头机位'],
                    ['timeline', '时间轴']
                  ] as Array<['shots' | 'timeline', string]>
                ).map(([k, label]) => (
                  <button
                    key={k}
                    onClick={() => setBottomTab(k)}
                    className={`rounded-md px-2.5 py-[6px] text-[12px] ${bottomTab === k ? 'bg-[#6c5ce7] text-white' : 'text-[#9a9aae] hover:bg-[#22222a] hover:text-[#e9e9f0]'}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {bottomTab === 'shots' ? (
                <div className="flex items-center gap-2">
                  <button onClick={addShot} className={BTN} title="先在本视角调好构图再新建">
                    ＋ 从当前视角新建机位
                  </button>
                  <button
                    onClick={() => {
                      setPreview(sceneRef.current?.captureView(state.activeCameraId) ?? '')
                      toast('已刷新机位预览', 'ok')
                    }}
                    className={BTN}
                  >
                    刷新取景
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <span className="flex items-baseline gap-1.5">
                    <span className="font-mono text-[12px]">{timecode(playhead)}</span>
                    <span className="text-[11px] text-[#9a9aae]">
                      {tl.fps} fps · {tl.duration} s
                    </span>
                    <span className="text-[11px] text-[#9a9aae]">
                      导出 {timecode(tl.in)}–{timecode(tl.out)}
                    </span>
                  </span>
                  <button onClick={() => seek(tl.in)} className={BTN} title="回到导出范围起点">
                    ⏮
                  </button>
                  <button onClick={() => setPlaying((v) => !v)} className={playing ? BTN_ON : BTN}>
                    {playing ? '⏸ 暂停' : '▶ 播放'}
                  </button>
                  <button onClick={() => recordKey()} className={BTN} title="在当前帧记录所选目标的完整变换">
                    ◆ 记录
                  </button>
                </div>
              )}
            </div>

            <div className="mt-1.5 min-h-0 flex-1 overflow-auto">
              {bottomTab === 'shots' ? (
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {cameras.map((c) => (
                    <button
                      key={c.id}
                      onClick={() => {
                        setState((p) => ({ ...p, activeCameraId: c.id }))
                        setViewMode('preview')
                        setPreview(sceneRef.current?.captureView(c.id) ?? '')
                      }}
                      className={`min-w-[148px] shrink-0 rounded-md border px-3 py-2 text-left ${
                        state.activeCameraId === c.id ? 'border-[#6c5ce7] bg-[#2a2941]' : 'border-[#313143] bg-[#22222a] hover:bg-[#2e2e3a]'
                      }`}
                    >
                      <strong className="block text-[12px]">{c.name}</strong>
                      <small className="font-mono text-[10px] text-[#9a9aae]">
                        {c.position.map((v) => v.toFixed(2)).join(' / ')}
                      </small>
                    </button>
                  ))}
                  {shots.map((s, i) => (
                    <div key={s.id} className="min-w-[196px] shrink-0 rounded-md border border-[#313143] bg-[#22222a] px-3 py-2">
                      <div className="flex items-center gap-1.5">
                        <strong className="truncate text-[12px]">
                          {i + 1}. {s.title}
                        </strong>
                        <span className="ml-auto shrink-0 font-mono text-[10px] text-[#9a9aae]">{s.seconds}s</span>
                      </div>
                      <div className="mt-1 line-clamp-2 text-[10.5px] leading-[1.5] text-[#9a9aae]">{s.prompt || s.action}</div>
                      <div className="mt-1.5 flex gap-1">
                        <button
                          disabled={!s.prompt}
                          onClick={() => {
                            void navigator.clipboard.writeText(s.prompt)
                            toast('已复制这一镜提示词', 'ok')
                          }}
                          className="rounded bg-[#2e2e3a] px-2 py-[3px] text-[10.5px] text-[#c9c9d8] hover:bg-[#3a3a4a] disabled:opacity-40"
                        >
                          复制
                        </button>
                        {onSendShot && (
                          <button
                            disabled={!s.prompt}
                            onClick={() => onSendShot({ title: s.title, prompt: s.prompt, seconds: s.seconds })}
                            className="rounded bg-[#6c5ce7]/30 px-2 py-[3px] text-[10.5px] text-[#d6c9ff] hover:bg-[#6c5ce7]/45 disabled:opacity-40"
                          >
                            发到画布
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                  {!cameras.length && !shots.length && (
                    <div className="px-2 py-6 text-[11px] text-[#9a9aae]">还没有机位，用右上角「＋ 从当前视角新建机位」</div>
                  )}
                </div>
              ) : (
                <div className="flex min-h-full overflow-hidden rounded-md border border-[#313143] bg-[#22222a]">
                  <div className="w-[104px] shrink-0 border-r border-[#313143]">
                    <div className="flex h-[34px] items-center px-2 text-[11px] text-[#9a9aae]">轨道</div>
                    {animRows.map((r) => (
                      <div key={r.id} className="flex h-8 items-center gap-1 border-b border-[#313143] px-2 text-[11px] text-[#9a9aae]">
                        <span className="truncate">{r.label}</span>
                      </div>
                    ))}
                    <div className="flex h-8 items-center border-b border-[#313143] bg-[#241f3a] px-2 text-[11px] text-[#a29bfe]">机位切换</div>
                  </div>
                  <div className="relative min-w-0 flex-1 cursor-ew-resize overflow-hidden">
                    <div className="relative h-[34px] border-b border-[#313143]" onMouseDown={onLaneDown}>
                      {Array.from({ length: 13 }).map((_, i) => (
                        <div key={i} className="absolute top-1 text-[10px] text-[#9a9aae]" style={{ left: `calc(${(i / 12) * 100}% + 2px)` }}>
                          {Math.round((i / 12) * tl.duration)}s
                        </div>
                      ))}
                      <div
                        className="absolute top-0 h-[34px] w-[11px] -translate-x-1/2 cursor-ew-resize"
                        style={{ left: pct(tl.in) }}
                        onPointerDown={dragRange('in')}
                        title="导出范围起点"
                      >
                        <span className="mx-auto mt-1 block h-4 w-[5px] rounded-[2px] bg-[#6c5ce7] ring-1 ring-[#1a1a20]" />
                      </div>
                      <div
                        className="absolute top-0 h-[34px] w-[11px] -translate-x-1/2 cursor-ew-resize"
                        style={{ left: pct(tl.out) }}
                        onPointerDown={dragRange('out')}
                        title="导出范围终点"
                      >
                        <span className="mx-auto mt-1 block h-4 w-[5px] rounded-[2px] bg-[#6c5ce7] ring-1 ring-[#1a1a20]" />
                      </div>
                    </div>
                    {animRows.map((r) => (
                      <div
                        key={r.id}
                        className="relative h-8 border-b border-[#313143] bg-[#1d1d25]"
                        onMouseDown={onLaneDown}
                        onDoubleClick={(e) => {
                          const box = e.currentTarget.getBoundingClientRect()
                          seek(((e.clientX - box.left) / Math.max(1, box.width)) * tl.duration)
                          recordKey(r.id)
                        }}
                        title="双击在这条轨上记录关键帧"
                      >
                        {tl.keys
                          .filter((k) => k.targetId === r.id)
                          .map((k, i) => (
                            <span
                              key={`${r.id}-${i}`}
                              className="absolute top-1/2 h-[9px] w-[9px] -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-[1px] bg-[#6c5ce7] ring-1 ring-[#1a1a20]"
                              style={{ left: pct(k.t) }}
                            />
                          ))}
                      </div>
                    ))}
                    <div className="relative h-8 border-b border-[#313143] bg-[#241f3a]" onMouseDown={onLaneDown}>
                      {tl.camCues.map((c, i) => (
                        <span
                          key={`cue-${i}`}
                          className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-sm bg-[#a29bfe] px-1 text-[9px] text-[#12121a]"
                          style={{ left: pct(c.t) }}
                          title={`${c.t.toFixed(1)}s 切到 ${state.objects.find((o) => o.id === c.cameraId)?.name ?? c.cameraId}`}
                        >
                          ●
                        </span>
                      ))}
                    </div>
                    <div className="pointer-events-none absolute inset-y-0 w-[2px] -translate-x-px bg-[#6c5ce7]" style={{ left: pct(playhead) }}>
                      <span className="absolute left-[-4px] top-0 h-0 w-0 border-x-[5px] border-t-[8px] border-x-transparent border-t-[#6c5ce7]" />
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* ── 右栏 ─────────────────────────────────────── */}
        <aside className="scroll-area flex flex-col overflow-y-auto border-l border-[#313143] bg-[#1a1a20] px-4 py-5">
          <div className={LBL}>对象属性</div>
          {!selected && (
            <div className="py-6 leading-[2] text-[#9a9aae]">
              选择一个物体，
              <br />
              调整它的位置和尺寸。
            </div>
          )}
          {selected && (
            <>
              <div className="mb-1.5 mt-3 text-[11px] text-[#9a9aae]">名称 / 角色标签</div>
              <input
                value={selected.name}
                maxLength={48}
                onChange={(e) => patchObject(selected.id, { name: e.target.value })}
                className={INPUT}
              />
              {selected.type === 'character' && (
                <label className="mt-3 block">
                  <span className="text-[11px] text-[#9a9aae]">姿态</span>
                  <select
                    value={selected.shushuPoseName ?? 'stand'}
                    onChange={(e) => {
                      const key = e.target.value
                      patchObject(selected.id, { shushuPoseName: key, pose: clone(SHUSHU_POSES[key] ?? {}) })
                    }}
                    className={`${INPUT} mt-1`}
                  >
                    {[
                      ['stand', '站立'],
                      ['sit', '坐下'],
                      ['crouch', '蹲下'],
                      ['kneel', '跪下'],
                      ['supine', '躺下'],
                      ['prone', '趴下'],
                      ['crawl', '爬行']
                    ].map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <div className="mb-1.5 mt-4 text-[11px] text-[#9a9aae]">位置 / 米（Y 为高度）</div>
              <div className="grid grid-cols-3 gap-2">
                {numField('X', selected.position[0], 0.1, (v) => patchObject(selected.id, { position: [v, selected.position[1], selected.position[2]] }))}
                {numField('Y', selected.position[1], 0.1, (v) => patchObject(selected.id, { position: [selected.position[0], v, selected.position[2]] }))}
                {numField('Z', selected.position[2], 0.1, (v) => patchObject(selected.id, { position: [selected.position[0], selected.position[1], v] }))}
              </div>

              <div className="mb-1.5 mt-4 text-[11px] text-[#9a9aae]">尺寸 / 米</div>
              <div className="grid grid-cols-3 gap-2">
                {(() => {
                  const b = SHAPE_BASE[selected.shushuShape ?? 'box'] ?? [1, 1, 1]
                  return (
                    <>
                      {numField('宽', selected.scale[0] * b[0], 0.1, (v) =>
                        patchObject(selected.id, { scale: [v / b[0], selected.scale[1], selected.scale[2]] })
                      )}
                      {numField('高', selected.scale[1] * b[1], 0.1, (v) =>
                        patchObject(selected.id, { scale: [selected.scale[0], v / b[1], selected.scale[2]] })
                      )}
                      {numField('深', selected.scale[2] * b[2], 0.1, (v) =>
                        patchObject(selected.id, { scale: [selected.scale[0], selected.scale[1], v / b[2]] })
                      )}
                    </>
                  )
                })()}
              </div>

              <div className="mb-1.5 mt-4 text-[11px] text-[#9a9aae]">XYZ 旋转 / 度</div>
              <div className="grid grid-cols-3 gap-2">
                {numField('X', (selected.rotation[0] * 180) / Math.PI, 1, (v) => patchObject(selected.id, { rotation: [(v * Math.PI) / 180, selected.rotation[1], selected.rotation[2]] }))}
                {numField('Y', (selected.rotation[1] * 180) / Math.PI, 1, (v) => patchObject(selected.id, { rotation: [selected.rotation[0], (v * Math.PI) / 180, selected.rotation[2]] }))}
                {numField('Z', (selected.rotation[2] * 180) / Math.PI, 1, (v) => patchObject(selected.id, { rotation: [selected.rotation[0], selected.rotation[1], (v * Math.PI) / 180] }))}
              </div>

              <div className="mt-3 flex items-center justify-between">
                <label className="flex items-center gap-2 text-[11px] text-[#9a9aae]">
                  颜色
                  <input
                    type="color"
                    value={selected.color}
                    onChange={(e) => patchObject(selected.id, { color: e.target.value })}
                    className="h-7 w-10 border-0 bg-transparent"
                  />
                </label>
                <output className="font-mono text-[11px] text-[#9a9aae]">{selected.color}</output>
              </div>

              <div className="mt-4 flex gap-2">
                {selected.type !== 'camera' && (
                  <button onClick={() => duplicateObject(selected)} className={`${BTN} flex-1`}>
                    复制对象
                  </button>
                )}
                <button
                  onClick={() => deleteObject(selected)}
                  disabled={selected.type === 'camera' && cameras.length <= 1}
                  className={`${BTN} flex-1 text-[#efa398]`}
                >
                  删除
                </button>
              </div>
              {selected.type === 'camera' && preview && (
                <img src={preview} alt="取景预览" className="mt-3 w-full rounded-md border border-[#313143] object-cover" />
              )}
            </>
          )}

          <div className="mt-6 border-t border-[#313143] pt-5">
            <div className={LBL}>全局光照 / 所有机位共用</div>
            {(
              [
                ['方位角', 'azimuth', 0, 360, 1, '°'],
                ['仰角', 'elevation', 0, 90, 1, '°'],
                ['主光亮度', 'key', 0, 10, 0.1, ''],
                ['环境亮度', 'ambient', 0, 10, 0.1, ''],
                ['阴影强度', 'shadow', 0, 1, 0.01, '']
              ] as Array<[string, 'azimuth' | 'elevation' | 'key' | 'ambient' | 'shadow', number, number, number, string]>
            ).map(([label, key, min, max, step, unit]) => (
              <label key={key} className="mt-3 block text-[11px] text-[#9a9aae]">
                <span className="flex items-center justify-between">
                  {label}
                  <output className="font-mono">
                    {Number(light[key]).toFixed(step < 1 ? 2 : 0)}
                    {unit}
                  </output>
                </span>
                <input
                  type="range"
                  min={min}
                  max={max}
                  step={step}
                  value={light[key]}
                  onChange={(e) => setLight((prev) => ({ ...prev, [key]: Number(e.target.value) }))}
                  className="mt-1.5 w-full accent-[#6c5ce7]"
                />
              </label>
            ))}
            <p className="mt-2 text-[11px] leading-[1.7] text-[#9a9aae]">方位 0° 朝 +Z、90° 朝 +X；仰角 0° 水平、90° 顶光。拖动即时生效。</p>
          </div>

          <div className="mt-6 border-t border-[#313143] pt-5">
            <div className={LBL}>03 / 拍摄参数</div>
            <label className="mt-3 block text-[11px] text-[#9a9aae]">
              画幅
              <select value={aspect} onChange={(e) => setAspect(e.target.value)} className={`${INPUT} mt-1.5`}>
                <option value="16:9">16:9 · 横屏</option>
                <option value="9:16">9:16 · 竖屏</option>
                <option value="1:1">1:1 · 方形</option>
                <option value="2.35:1">2.35:1 · 宽银幕</option>
              </select>
            </label>
            <label className="mt-3 block text-[11px] text-[#9a9aae]">
              <span className="flex items-center justify-between">
                视野角度 FOV
                <output className="font-mono">{Math.round(state.fov)}°</output>
              </span>
              <input
                type="range"
                min={20}
                max={90}
                value={state.fov}
                onChange={(e) => {
                  const fov = Number(e.target.value)
                  setState((p) => ({ ...p, fov }))
                  sceneRef.current?.setFov(fov)
                }}
                className="mt-1.5 w-full accent-[#6c5ce7]"
              />
            </label>
            <button
              onClick={() => {
                const scene = sceneRef.current
                if (!scene) return
                const cam = state.activeCameraId
                const obj = scene.objects.get(cam)
                if (obj) {
                  obj.position.copy(scene.camera.position)
                  obj.quaternion.copy(scene.camera.quaternion)
                  scene.refreshCamera(cam)
                  patchObject(cam, {
                    position: [scene.camera.position.x, scene.camera.position.y, scene.camera.position.z],
                    rotation: [scene.camera.rotation.x, scene.camera.rotation.y, scene.camera.rotation.z]
                  })
                  toast('已用编辑视角更新当前机位', 'ok')
                }
              }}
              className={`${BTN} mt-3 w-full`}
            >
              用编辑视角更新当前机位
            </button>
            <label className="mt-3 block text-[11px] text-[#9a9aae]">
              截图尺寸
              <select value={longEdge} onChange={(e) => setLongEdge(Number(e.target.value))} className={`${INPUT} mt-1.5`}>
                <option value={1920}>长边 1920 px</option>
                <option value={2560}>长边 2560 px</option>
                <option value={1280}>长边 1280 px</option>
              </select>
            </label>
            <p className="mt-2 text-[11px] leading-[1.7] text-[#9a9aae]">截图使用当前机位，自动隐藏网格与轴柄，不含界面。</p>
            <button
              onClick={() => {
                const target = state.objects.find((o) => o.id === state.activeCameraId) ?? cameras[0]
                if (target) deleteObject(target)
              }}
              disabled={cameras.length <= 1}
              className="mt-2 px-1 py-1 text-[11px] text-[#efa398] hover:underline disabled:opacity-40"
            >
              删除当前机位
            </button>
          </div>
        </aside>
      </main>

      <footer className="flex h-7 shrink-0 items-center justify-between border-t border-[#313143] px-4 text-[10px] text-[#9a9aae]">
        <span>{stage || (ready ? '就绪' : '初始化中…')}</span>
        <span>场景白模 / 角色站位 / 镜头构图</span>
        <span>Ctrl+Z 撤销 · Delete 删除</span>
      </footer>

      {/* 导入场景 */}
      {importOpen && (
        <div className="absolute inset-0 z-[80] grid place-items-center bg-black/60 backdrop-blur-sm" onClick={() => setImportOpen(false)}>
          <div className="w-[520px] rounded-xl border border-[#313143] bg-[#1a1a20] p-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <span className="text-[13px] font-medium">导入场景代码</span>
              <button onClick={() => setImportOpen(false)} className="text-[#9a9aae] hover:text-[#e9e9f0]">
                <Icon name="x" size={14} />
              </button>
            </div>
            <textarea
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              rows={12}
              placeholder="粘贴场景 JSON（objects / fov），或带机位的分镜代码"
              className="mt-3 w-full resize-none rounded-md border border-[#313143] bg-[#16161a] px-2 py-2 font-mono text-[11.5px] leading-[1.6] outline-none placeholder:text-[#6a6a7d] focus:border-[#6c5ce7]"
            />
            <div className="mt-3 flex justify-end gap-2">
              <button onClick={importCamerasOnly} className={BTN}>
                仅导入机位
              </button>
              <button onClick={importShushu} className={BTN_ON}>
                导入完整场景
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
