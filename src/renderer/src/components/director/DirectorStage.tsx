import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../Icon'
import { useApp } from '../../lib/store'
import { DirectorScene, DEFAULT_DIRECTOR_STATE, type DirectorObject, type DirectorShot, type DirectorState } from './DirectorScene'
import { shushuToDirector, parseShushuPasted, SHUSHU_POSES, SHUSHU_TYPE_LABELS } from './DirectorAdapter'
import { JOINT_LABELS } from './CharacterRig'
import { callLlm, extractJson, llmMissingHint, llmReady } from '../../lib/ai'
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

const PLAN_SYSTEM = `你是三维场景搭建 + 分镜助手。只输出一个 JSON 对象，不要解释、不要代码块。

坐标约定（必须严格遵守）：
单位米。X 向右，Y 向上（地面 y=0），Z 朝机位方向（+Z 靠镜头，-Z 是画面深处）。
每个物体的 position 是【底面中心】：落地物体 y 一律写 0；放在桌面/床面上的物体 y 写那个面的高度。

输出结构：
{"title":"场景名","objects":[...],"shots":[...]}

物体（道具）：
{"id":"p1","type":"prop","name":"课桌","shape":"box","size":[1.2,0.75,0.6],"position":[-1.3,0,0.9],"yaw":0,"color":"#a6815e","support":{"relation":"ground","target":null}}
角色：
{"id":"c1","type":"character","name":"男学生","color":"#3b82f6","position":[-1.3,0,0.1],"yaw":180,"pose":"sit","support":{"relation":"part","target":"p2"}}
机位：
{"id":"cam-1","type":"camera","name":"机位1","position":[0,1.55,4],"lookAt":[0,1.05,0],"fov":40}

硬性规则：
1. size=[宽,高,深] 是真实尺寸，三项全部必写、都是数字。实体最小 0.1、绝不能写 0。floor/plane/ceiling/circle/ring 的高写 0.02，宽深仍 ≥0.1。
2. shape 只能是 box / wall / floor / plane / ceiling / cylinder / sphere / cone / torus / circle / ring / capsule。
3. wall 是竖着的墙：size=[长, 高, 厚]，厚 0.1~0.2，y=0，用 yaw 定朝向（yaw=0 时墙沿 X 轴延伸、面朝 ±Z）。
4. support 必须写：落地的 {"relation":"ground","target":null}；放在别的物体上的 {"relation":"part","target":"支撑物 id"}。桌面上的台灯、床上的枕头必须挂 support，不要靠一个悬空的 y 蒙。支撑物必须是同一份 objects 里存在的 id，不能互相支撑成环。
5. depth 前后层次必须写：{"relation":"front"|"behind"|"overlap"|"unknown","target":"id 或 null"}，front 表示自己更靠镜头（z 更大）。
6. 绝不重叠：除刻意堆叠（一摞书）外，任意两个物体的水平投影不能相交，相邻物体包围盒之间至少留 0.05 米空隙。写完逐个物体对一遍。
7. 不要凭空补墙和地面：只有描述明确提到「墙/背墙/门/窗/地板/地面」时才生成 wall 或 floor。教室、卧室、出租屋这类室内默认没有墙，不要补围墙，也不要补地板——视图自带网格地面。
8. 尺寸按常识：房间宽 4~6 米、层高 2.8~3 米；桌高 0.75、椅座 0.45、床高 0.5、沙发座 0.42、柜高 1.8、门高 2、窗台 0.9、台灯 0.4。描述没给就按常识估，不许用 0.1 这种极端值占位。
9. 先立框架再塞细节，并且必须铺开占满场地：场地按 6 米宽(X) × 4 米深(Z) 算，x 取 -3~3、z 取 -2~2。人物站在中间区（x 在 -1~1、z 在 -1~1），大件家具贴边或留出通道，任意两件大件家具中心距至少 1.2 米。每件物体的 x/z 都必须各不相同——把所有东西都写在 (0,0) 附近是最常见也最严重的错误。
9b. 描述里出现的每个人物都要单独输出一个 character：两个人就是两个对象，不许合并成一个、不许省略。名字要和描述一致（男学生/女学生），不要写成「角色A」。
10. 一件家具就是一个物体：不要把桌子拆成「桌面 + 桌腿」，不要把椅子拆成「座面 + 靠背」，不要出现"桌腿""椅背""桌面"这种零件。都用单个 box 表示，size 填这件家具的整体外框（课桌 1.2×0.75×0.6、椅子 0.45×0.85×0.45、床 2×0.5×1.2）。零件拆开后模型会变成悬空的板。
11. 角色：position 是脚底，身高固定 1.75，y=0；pose 只能 stand / sit / crouch / kneel / supine / prone。坐姿必须 support 到具体的椅/凳/床/沙发，水平位置落在座面范围内；大床和长沙发坐边沿（不要坐正中把人陷进靠背）。yaw 是朝向，0=面朝 +Z（对着镜头），180=背对镜头。
12. 角色之间至少 0.6 米；角色不要站进家具里，不要站到桌面上，不要悬空。
13. 机位：距主体 2.5~6 米，高度 1.2~1.8 米（明确俯拍/仰拍才例外），lookAt 指向人物胸口（坐姿 y≈0.9、站姿 y≈1.2）。至少 2 个机位，其中一个能把全部角色完整框住。
14. 数量：角色 ≤4，道具 3~14 件（太少场景是空的，太多互相挤），机位 ≤3。
15. shots 至少 2 条（推荐 3 条：全景交代、主体中景、情绪特写）、最多 6 条，按叙事顺序；seconds 取 3~10 的整数；cameraId 必须是上面机位里存在的 id；action 只写中文（动作、视线、情绪、画面变化），不要写英文提示词。
16. 颜色用真实的低饱和色，别全给 #f8f8f8：黑板 #23303a、木地板 #8a6a4a、课桌 #a6815e、白墙 #e8e2d8、床 #cfc6bb、窗帘 #d8cdc0。
17. 输出前自检每一条：size 三项齐全且 ≥0.1、没有零件拆件、support 合法且不悬空、没有两个物体水平相交、落地物 y=0、家具是否铺开到 ±3 米范围。
只输出 JSON。`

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
  const config = useApp((s) => s.config)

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
    if (!llmReady(config)) return toast(llmMissingHint(), 'warn')

    setPlanning(true)
    setStage('规划场景与分镜…')
    try {
      // 第一步：场景 + 分镜结构（只写中文 action，不写提示词）
      const planRes = await callLlm({ system: PLAN_SYSTEM, user: text, json: true, temperature: 0.4, maxTokens: 4000 })
      const raw = extractJson(planRes.text) as { shots?: unknown }
      const next = normalizePlan(raw)
      const plannedShots = normalizeShots(raw.shots, next)
      sceneRef.current?.replaceScene(next)
      setState({ ...next, shots: plannedShots })
      setSelectedId(next.objects.find((o) => o.type === 'character')?.id ?? next.activeCameraId)
      setPrompt('')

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
        const promptRes = await callLlm({
          system: buildShotPromptSystem(),
          user: JSON.stringify({ scene: sceneBrief, shots: shotBrief, brief: text }),
          json: true,
          temperature: 0.45,
          maxTokens: 8000
        })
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

  return (
    <div className="fixed inset-0 z-[70] flex flex-col bg-[#0d0f14] text-white">
      {/* 顶部条 */}
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-white/6 px-3">
        <div className="flex items-center gap-2">
          <button
            className="flex h-7 w-7 items-center justify-center rounded-lg text-white/50 hover:bg-white/8 hover:text-white"
            onClick={onClose}
          >
            <Icon name="x" size={14} />
          </button>
          <span className="text-[13.5px] font-medium">3D 导演台</span>
        </div>

        <div className="flex items-center gap-1 rounded-xl bg-white/[0.06] p-1">
          <button
            onClick={() => setCameraView(false)}
            className={`h-7 rounded-lg px-3 text-[12.5px] transition-colors ${!cameraView ? 'bg-white text-black' : 'text-white/60 hover:text-white'}`}
          >
            导演视角
          </button>
          <button
            onClick={() => setCameraView(true)}
            className={`h-7 rounded-lg px-3 text-[12.5px] transition-colors ${cameraView ? 'bg-white text-black' : 'text-white/60 hover:text-white'}`}
          >
            机位视角
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => sceneRef.current?.resetView()}
            className="h-7 rounded-lg bg-white/[0.06] px-2.5 text-[12px] text-white/70 hover:bg-white/10 hover:text-white"
          >
            重置视角
          </button>
          <button
            onClick={() => setImportOpen(true)}
            className="h-7 rounded-lg bg-white/[0.06] px-2.5 text-[12px] text-white/70 hover:bg-white/10 hover:text-white"
          >
            导入术术场景
          </button>
          <button className="h-7 rounded-lg bg-white px-3 text-[12.5px] font-medium text-black hover:bg-white/90" onClick={save}>
            保存到画布
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        {/* 工具竖栏 */}
        <div className="flex w-14 shrink-0 flex-col items-center gap-1 border-r border-white/6 py-2">
          {TOOLS.map((t) => (
            <button
              key={t.id}
              onClick={() => setGizmo(t.id)}
              title={t.label}
              className={`flex h-9 w-9 items-center justify-center rounded-lg transition-colors ${
                gizmo === t.id ? 'bg-white/12 text-white' : 'text-white/40 hover:bg-white/6 hover:text-white/80'
              }`}
            >
              <Icon name={t.icon} size={16} />
            </button>
          ))}
          <div className="my-1 h-px w-6 bg-white/8" />
          <button
            onClick={() => setCameraView((v) => !v)}
            title="机位视角"
            className={`flex h-9 w-9 items-center justify-center rounded-lg transition-colors ${
              cameraView ? 'bg-white/12 text-white' : 'text-white/40 hover:bg-white/6 hover:text-white/80'
            }`}
          >
            <Icon name="video" size={16} />
          </button>
          <button
            onClick={save}
            title="当前视角拍成缩略图"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-white/40 hover:bg-white/6 hover:text-white/80"
          >
            <Icon name="download" size={16} />
          </button>
          <div className="mt-auto flex flex-col items-center gap-1">
            <button
              onClick={() => setLibOpen((v) => !v)}
              title="道具库"
              className={`flex h-9 w-9 items-center justify-center rounded-lg transition-colors ${
                libOpen ? 'bg-white/12 text-white' : 'text-white/40 hover:bg-white/6 hover:text-white/80'
              }`}
            >
              <Icon name="folder" size={16} />
            </button>
            {[
              { icon: 'image', label: '贴图' },
              { icon: 'wand', label: '特效' }
            ].map((t) => (
              <button
                key={t.label}
                disabled
                title={`${t.label}：未接入`}
                className="flex h-9 w-9 cursor-not-allowed items-center justify-center rounded-lg text-white/15"
              >
                <Icon name={t.icon} size={16} />
              </button>
            ))}
          </div>
        </div>

        {/* 场景树 */}
        <div className="flex w-[210px] shrink-0 flex-col border-r border-white/6 bg-[#111318]">
          <div className="flex items-center justify-between px-3 pb-2 pt-3">
            <span className="text-[12px] text-white/50">场景</span>
            <button
              onClick={() => {
                const id = `cam-${Date.now().toString(36)}`
                const src = state.activeCameraId
                const next = sceneRef.current?.addCamera(src, id, `机位${cameras.length + 1}`)
                if (next) {
                  setState((prev) => ({ ...prev, objects: [...prev.objects, next], activeCameraId: id }))
                  setSelectedId(id)
                  toast(`已添加机位${cameras.length + 1}`, 'ok')
                }
              }}
              className="flex h-6 items-center gap-1 rounded-md bg-white/[0.06] px-1.5 text-[11px] text-white/60 hover:bg-white/10 hover:text-white"
              title="添加机位"
            >
              <Icon name="plus" size={11} />
              机位
            </button>
          </div>
          <div className="px-2 pb-2">
            <div className="flex h-8 items-center gap-2 rounded-lg bg-white/[0.05] px-2">
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="请输入搜索内容"
                className="w-full bg-transparent text-[12px] outline-none placeholder:text-white/25"
              />
              <Icon name="list" size={12} className="text-white/30" />
            </div>
          </div>
          <div className="scroll-area flex-1 px-1.5">
            {filtered.map((o) => (
              <div key={o.id} className="group/n flex items-center">
                <button
                  onClick={() => {
                    setSelectedId(o.id)
                    if (o.type === 'camera') setState((prev) => ({ ...prev, activeCameraId: o.id }))
                  }}
                  className={`mb-0.5 flex h-8 flex-1 items-center gap-2 rounded-lg px-2 text-left text-[12.5px] transition-colors ${
                    selectedId === o.id ? 'bg-white/[0.1] text-white' : 'text-white/55 hover:bg-white/5'
                  }`}
                >
                  <Icon name={o.type === 'camera' ? 'video' : o.type === 'prop' ? 'grid' : 'compass'} size={13} />
                  <span className="truncate">{o.name}</span>
                  {o.type === 'camera' && state.activeCameraId === o.id && (
                    <span className="ml-auto text-[10px] text-[#13d5ff]">取景</span>
                  )}
                </button>
                {o.type !== 'camera' && (
                  <button
                    onClick={() => duplicateObject(o)}
                    className="ml-0.5 hidden h-6 w-6 items-center justify-center rounded text-white/30 hover:text-white group-hover/n:flex"
                    title="复制一份"
                  >
                    <Icon name="copy" size={11} />
                  </button>
                )}
                {o.type === 'camera' && cameras.length <= 1 ? null : (
                  <button
                    onClick={() => deleteObject(o)}
                    className="hidden h-6 w-6 items-center justify-center rounded text-white/30 hover:text-rose-300 group-hover/n:flex"
                    title={o.type === 'camera' ? '删除机位' : '删除'}
                  >
                    <Icon name="trash" size={11} />
                  </button>
                )}
              </div>
            ))}
            <button
              onClick={() => setLibOpen((v) => !v)}
              className={`flex h-8 items-center justify-between rounded-lg px-2 text-[12px] transition-colors ${
                libOpen ? 'bg-white/[0.1] text-white' : 'text-white/55 hover:bg-white/6 hover:text-white/85'
              }`}
            >
              <span className="flex items-center gap-2">
                <Icon name="layers" size={13} />
                道具库
              </span>
              <Icon name={libOpen ? 'chevron' : 'plus'} size={11} />
            </button>
          </div>
        </div>

        {/* 视口 */}
        <div className="relative min-w-0 flex-1">
          <div ref={hostRef} className="absolute inset-0" />
          {!ready && (
            <div className="absolute inset-0 flex items-center justify-center text-[12.5px] text-white/40">正在初始化 3D…</div>
          )}

          {/* 道具库：点一下落到机位前方，自动落地并避让 */}
          {libOpen && (
            <div className="absolute left-3 top-3 z-20 w-[272px] rounded-xl border border-white/10 bg-[#15171d]/97 p-2 shadow-2xl backdrop-blur">
              <div className="mb-1.5 flex items-center justify-between px-1">
                <span className="text-[11.5px] text-white/60">道具库 · 点击添加</span>
                <button onClick={() => setLibOpen(false)} className="text-white/35 hover:text-white" title="关闭">
                  <Icon name="x" size={12} />
                </button>
              </div>
              {['家具', '建筑', '几何'].map((g) => (
                <div key={g} className="mb-1.5">
                  <div className="px-1 text-[10px] text-white/25">{g}</div>
                  <div className="mt-1 grid grid-cols-3 gap-1">
                    {PROP_PRESETS.filter((p) => p.group === g).map((p) => (
                      <button
                        key={p.label}
                        onClick={() => addProp(p)}
                        title={`${p.label} ${p.scale.map((n) => n.toFixed(2)).join(' × ')} m`}
                        className="flex h-7 items-center justify-center rounded-md bg-white/[0.05] text-[11px] text-white/70 transition-colors hover:bg-white/12 hover:text-white"
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
              <div className="px-1 pt-0.5 text-[10px] text-white/25">添加后自动落地，并沿最小推力避开已有物体</div>
            </div>
          )}

          <div className="absolute inset-x-0 bottom-4 flex justify-center">
            <div className="flex w-[560px] items-center gap-2 rounded-2xl border border-white/8 bg-[#15171d]/95 px-2 py-2 backdrop-blur">
              <button
                disabled
                title="参考图：未接入"
                className="flex h-8 w-8 cursor-not-allowed items-center justify-center rounded-lg text-white/20"
              >
                <Icon name="image" size={15} />
              </button>
              <input
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    void planWithAI()
                  }
                }}
                placeholder="描述想搭建的场景，例如：一个女生站在窗边，机位偏低仰拍"
                className="min-w-0 flex-1 bg-transparent px-1 text-[13px] outline-none placeholder:text-white/25"
              />
              <button
                onClick={() => void planWithAI()}
                disabled={!prompt.trim() || planning}
                className="flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-white px-3 text-[12px] font-medium text-black disabled:bg-white/15 disabled:text-white/40"
              >
                {planning ? stage || '生成中…' : shots.length ? 'AI 重新编排' : 'AI 编排'}
              </button>
            </div>
          </div>

          {/* 分镜表：场景 + 每镜 H3 提示词，可复制 / 发到画布 */}
          {shots.length > 0 && (
            <div className="absolute left-3 top-3 z-10 w-[320px] overflow-hidden rounded-xl border border-white/10 bg-[#12141a]/95 shadow-2xl backdrop-blur">
              <div className="flex h-9 items-center gap-2 px-2.5">
                <Icon name="film" size={12} className="text-[#4DF2C8]" />
                <span className="text-[11.5px] text-white/70">分镜 {shots.length}</span>
                <button
                  className="ml-auto text-[10.5px] text-white/35 hover:text-white/75"
                  onClick={() => setShotsOpen((v) => !v)}
                >
                  {shotsOpen ? '收起' : '展开'}
                </button>
              </div>
              {shotsOpen && (
                <div className="scroll-area max-h-[46vh] space-y-1.5 px-2 pb-2">
                  {shots.map((s, i) => {
                    const camName = state.objects.find((o) => o.id === s.cameraId)?.name ?? s.cameraId ?? '—'
                    return (
                      <div key={s.id} className="rounded-lg bg-white/[0.04] p-2">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-[11.5px] text-white/85">
                            {i + 1}. {s.title}
                          </span>
                          <span className="ml-auto shrink-0 text-[10px] text-white/35">
                            {s.seconds}s · {camName}
                          </span>
                        </div>
                        {s.action && <div className="mt-0.5 text-[10.5px] leading-[1.5] text-white/45">{s.action}</div>}
                        {s.prompt ? (
                          <div className="mt-1 max-h-[56px] overflow-hidden text-[10px] leading-[1.45] text-white/30">{s.prompt}</div>
                        ) : (
                          <div className="mt-1 text-[10px] text-amber-300/70">这一镜没拿到提示词</div>
                        )}
                        <div className="mt-1.5 flex gap-1">
                          <button
                            disabled={!s.prompt}
                            onClick={() => {
                              void navigator.clipboard.writeText(s.prompt)
                              toast('已复制这一镜提示词', 'ok')
                            }}
                            className="h-6 rounded-md bg-white/[0.07] px-2 text-[10.5px] text-white/65 hover:bg-white/12 disabled:opacity-40"
                          >
                            复制
                          </button>
                          {onSendShot && (
                            <button
                              disabled={!s.prompt}
                              onClick={() => onSendShot({ title: s.title, prompt: s.prompt, seconds: s.seconds })}
                              className="h-6 rounded-md bg-[#7C5CFF]/25 px-2 text-[10.5px] text-[#d6c9ff] hover:bg-[#7C5CFF]/35 disabled:opacity-40"
                            >
                              发到画布
                            </button>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* 属性面板 */}
        <div className="flex w-[266px] shrink-0 flex-col border-l border-white/6 bg-[#111318]">
          <div className="px-3 pb-2 pt-3 text-[12px] text-white/50">{selected?.type === 'camera' ? '摄像机' : '角色'}</div>
          <div className="flex gap-1 px-3 pb-3">
            <button
              onClick={() => setTab('attr')}
              className={`rounded-md px-2 py-1 text-[11.5px] ${tab === 'attr' ? 'bg-white/10 text-white' : 'text-white/40 hover:text-white/70'}`}
            >
              属性
            </button>
            <button
              onClick={() => selected?.type === 'character' && setTab('pose')}
              disabled={selected?.type !== 'character'}
              className={`rounded-md px-2 py-1 text-[11.5px] ${
                selected?.type !== 'character'
                  ? 'cursor-not-allowed text-white/20'
                  : tab === 'pose'
                    ? 'bg-white/10 text-white'
                    : 'text-white/40 hover:text-white/70'
              }`}
            >
              姿势
            </button>
          </div>

          <div className="scroll-area flex-1 px-3 pb-4">
            {selected?.type === 'camera' && (
              <div className="mb-3">
                <div className="relative overflow-hidden rounded-lg border border-white/10 bg-black">
                  {preview ? (
                    <img src={preview} className="aspect-video w-full object-cover" />
                  ) : (
                    <div className="flex aspect-video items-center justify-center text-[11px] text-white/25">渲染中…</div>
                  )}
                  <span className="absolute left-1.5 top-1.5 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white/70">
                    FOV {state.fov.toFixed(0)}°
                  </span>
                </div>
              </div>
            )}

            {selected && tab === 'attr' && (
              <div className="space-y-3">
                <div>
                  <div className="mb-1.5 text-[11.5px] text-white/40">名称</div>
                  <input
                    value={selected.name}
                    onChange={(e) => patchObject(selected.id, { name: e.target.value })}
                    className="h-8 w-full rounded-lg bg-white/[0.06] px-2.5 text-[12.5px] text-white/85 outline-none focus:bg-white/[0.1]"
                  />
                </div>

                {selected.type === 'camera' && (
                  <div>
                    <div className="mb-1.5 text-[11.5px] text-white/40">切换机位</div>
                    <div className="flex flex-wrap gap-1">
                      {cameras.map((c) => (
                        <button
                          key={c.id}
                          onClick={() => {
                            setState((prev) => ({ ...prev, activeCameraId: c.id }))
                            setSelectedId(c.id)
                          }}
                          className={`h-7 flex-1 truncate rounded-md px-1.5 text-[11.5px] ${
                            state.activeCameraId === c.id ? 'bg-white/12 text-white' : 'bg-white/[0.05] text-white/50 hover:text-white/80'
                          }`}
                        >
                          {c.name}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div>
                  <div className="mb-1.5 text-[11.5px] text-white/40">位置</div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(['X', 'Y', 'Z'] as const).map((axis, i) => (
                      <NumField
                        key={axis}
                        label={axis}
                        value={selected.position[i]}
                        onChange={(v) => {
                          const p = [...selected.position] as [number, number, number]
                          p[i] = v
                          patchObject(selected.id, { position: p })
                        }}
                      />
                    ))}
                  </div>
                </div>

                {selected.type === 'camera' && (
                  <div>
                    <div className="mb-1.5 text-[11.5px] text-white/40">跟随目标</div>
                    <div className="flex gap-1">
                      <button
                        onClick={() => patchObject(selected.id, { followId: undefined })}
                        className={`h-7 flex-1 rounded-md text-[11.5px] transition-colors ${
                          !selected.followId ? 'bg-white/12 text-white' : 'bg-white/[0.05] text-white/50 hover:text-white/80'
                        }`}
                      >
                        不跟随
                      </button>
                      {state.objects
                        .filter((o) => o.type === 'character')
                        .map((o) => (
                          <button
                            key={o.id}
                            onClick={() => patchObject(selected.id, { followId: o.id })}
                            className={`h-7 flex-1 truncate rounded-md px-1 text-[11.5px] transition-colors ${
                              selected.followId === o.id
                                ? 'bg-white/12 text-white'
                                : 'bg-white/[0.05] text-white/50 hover:text-white/80'
                            }`}
                          >
                            {o.name}
                          </button>
                        ))}
                    </div>
                  </div>
                )}

                <div>
                  <div className="mb-1.5 text-[11.5px] text-white/40">旋转</div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(['X', 'Y', 'Z'] as const).map((axis, i) => (
                      <NumField
                        key={axis}
                        label={axis}
                        value={(selected.rotation[i] * 180) / Math.PI}
                        step={1}
                        onChange={(v) => {
                          const r = [...selected.rotation] as [number, number, number]
                          r[i] = (v * Math.PI) / 180
                          patchObject(selected.id, { rotation: r, lookAtMode: undefined })
                        }}
                      />
                    ))}
                  </div>
                </div>

                {selected.type === 'camera' && (
                  <>
                    <div>
                      <div className="mb-1.5 text-[11.5px] text-white/40">注视目标</div>
                      <div className="flex gap-1">
                        {[
                          { v: undefined, label: '自由' },
                          { v: 'manual' as const, label: '手动坐标' },
                          { v: 'follow' as const, label: '跟随目标' }
                        ].map((m) => (
                          <button
                            key={m.label}
                            onClick={() => patchObject(selected.id, { lookAtMode: m.v })}
                            className={`h-7 flex-1 rounded-md text-[11.5px] transition-colors ${
                              selected.lookAtMode === m.v
                                ? 'bg-white/12 text-white'
                                : 'bg-white/[0.05] text-white/50 hover:text-white/80'
                            }`}
                          >
                            {m.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {selected.lookAtMode === 'manual' && (
                      <div>
                        <div className="mb-1.5 text-[11.5px] text-white/40">注视坐标</div>
                        <div className="grid grid-cols-3 gap-1.5">
                          {(['X', 'Y', 'Z'] as const).map((axis, i) => (
                            <NumField
                              key={axis}
                              label={axis}
                              value={(selected.lookAtPoint ?? [0, 1, 0])[i]}
                              onChange={(v) => {
                                const p = [...(selected.lookAtPoint ?? [0, 1, 0])] as [number, number, number]
                                p[i] = v
                                patchObject(selected.id, { lookAtPoint: p })
                              }}
                            />
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                )}

                {selected.type === 'prop' && (
                  <div>
                    <div className="mb-1.5 text-[11.5px] text-white/40">几何体（术术类目）</div>
                    <select
                      value={selected.shushuShape ?? 'box'}
                      onChange={(e) => {
                        const shape = e.target.value
                        const obj = sceneRef.current?.objects.get(selected.id)
                        if (obj) {
                          sceneRef.current?.removeObject(selected.id)
                        }
                        patchObject(selected.id, { shushuShape: shape })
                        // 触发场景重建
                        sceneRef.current?.rebuildProp(selected.id, shape)
                      }}
                      className="h-8 w-full rounded-lg bg-white/[0.06] px-2 text-[12px] text-white/85 outline-none"
                    >
                      {Object.entries(SHUSHU_TYPE_LABELS).map(([k, label]) => (
                        <option key={k} value={k} className="bg-[#1a1c22]">
                          {label}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div>
                  <div className="mb-1.5 text-[11.5px] text-white/40">缩放</div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(['X', 'Y', 'Z'] as const).map((axis, i) => (
                      <NumField
                        key={axis}
                        label={axis}
                        value={selected.scale[i]}
                        onChange={(v) => {
                          const s = [...selected.scale] as [number, number, number]
                          s[i] = v
                          patchObject(selected.id, { scale: s })
                        }}
                      />
                    ))}
                  </div>
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between text-[11.5px] text-white/40">
                    <span>统一缩放</span>
                    <span className="mono text-white/70">{selected.scale[0].toFixed(2)}</span>
                  </div>
                  <input
                    type="range"
                    min={0.4}
                    max={2.5}
                    step={0.01}
                    value={selected.scale[0]}
                    onChange={(e) => {
                      const v = Number(e.target.value)
                      patchObject(selected.id, { scale: [v, v, v] })
                    }}
                    className="h-[3px] w-full cursor-pointer appearance-none rounded-full bg-white/15 [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white"
                  />
                </div>

                <div>
                  <div className="mb-1.5 text-[11.5px] text-white/40">颜色</div>
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      value={selected.color}
                      onChange={(e) => patchObject(selected.id, { color: e.target.value })}
                      className="h-8 w-8 cursor-pointer rounded-lg border border-white/10 bg-transparent"
                    />
                    <input
                      value={selected.color.toUpperCase()}
                      onChange={(e) => patchObject(selected.id, { color: e.target.value })}
                      className="h-8 flex-1 rounded-lg bg-white/[0.06] px-2.5 text-[12px] text-white/80 outline-none"
                    />
                  </div>
                </div>

                {selected.type === 'camera' && (
                  <>
                    <div>
                      <div className="mb-1.5 flex items-center justify-between text-[11.5px] text-white/40">
                        <span>视野角度 (FOV)</span>
                        <span className="mono text-white/70">{state.fov.toFixed(1)}°</span>
                      </div>
                      <input
                        type="range"
                        min={15}
                        max={120}
                        step={0.5}
                        value={state.fov}
                        onChange={(e) => {
                          const v = Number(e.target.value)
                          setState((prev) => ({ ...prev, fov: v }))
                          sceneRef.current?.setFov(v)
                        }}
                        className="h-[3px] w-full cursor-pointer appearance-none rounded-full bg-white/15 [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white"
                      />
                      <div className="mt-1 text-[10.5px] text-white/25">控制视锥远近：数值越大，机位看得越远</div>
                    </div>

                    <button
                      onClick={() => {
                        const scene = sceneRef.current
                        scene?.lookAtObject(selected.id, 'char-1')
                        const obj = scene?.objects.get(selected.id)
                        if (obj) {
                          patchObject(selected.id, {
                            rotation: [obj.rotation.x, obj.rotation.y, obj.rotation.z],
                            lookAtMode: undefined
                          })
                        }
                      }}
                      className="w-full rounded-lg bg-white/[0.06] py-2 text-[12px] text-white/70 hover:bg-white/10 hover:text-white"
                    >
                      一键对准角色
                    </button>
                  </>
                )}
              </div>
            )}

            {selected && tab === 'pose' && selected.type === 'character' && (
              <div className="space-y-2.5">
                {JOINT_LABELS.map((j) => {
                  const cur = selected.pose?.[j.key] ?? [0, 0, 0]
                  const deg = Math.round((cur[AXIS_INDEX[j.axis]] * 180) / Math.PI)
                  return (
                    <div key={j.key}>
                      <div className="mb-1 flex items-center justify-between text-[11.5px] text-white/40">
                        <span>{j.label}</span>
                        <span className="mono text-white/70">{deg}°</span>
                      </div>
                      <input
                        type="range"
                        min={j.min}
                        max={j.max}
                        step={1}
                        value={deg}
                        onChange={(e) => setJoint(j.key, j.axis, Number(e.target.value))}
                        className="h-[3px] w-full cursor-pointer appearance-none rounded-full bg-white/15 [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white"
                      />
                    </div>
                  )
                })}
                <div>
                  <div className="mb-1.5 text-[11.5px] text-white/40">术术姿势</div>
                  <div className="flex flex-wrap gap-1">
                    {Object.entries(SHUSHU_POSES).map(([key, pose]) => (
                      <button
                        key={key}
                        onClick={() => patchObject(selected.id, { pose: JSON.parse(JSON.stringify(pose)), shushuPoseName: key })}
                        className={`h-7 rounded-md px-2 text-[11.5px] transition-colors ${
                          selected.shushuPoseName === key ? 'bg-white/12 text-white' : 'bg-white/[0.05] text-white/50 hover:text-white/80'
                        }`}
                      >
                        {{ stand: '站立', sit: '坐下', crouch: '蹲下', kneel: '跪下', supine: '躺下', prone: '趴下', crawl: '爬行' }[key] ?? key}
                      </button>
                    ))}
                  </div>
                </div>
                <button
                  onClick={() => patchObject(selected.id, { pose: {}, shushuPoseName: 'stand' })}
                  className="w-full rounded-lg bg-white/[0.06] py-2 text-[12px] text-white/70 hover:bg-white/10 hover:text-white"
                >
                  重置姿势
                </button>
              </div>
            )}

            <div className="mt-3 space-y-2 border-t border-white/6 pt-3">
              <div className="flex items-center justify-between">
                <span className="text-[10.5px] text-white/40">环境光照</span>
                <button
                  onClick={() => {
                    const l = { ambient: 1.1, key: 1.5, shadow: 0.6 }
                    setState((s) => ({ ...s, lighting: l }))
                    sceneRef.current?.setLighting(l)
                  }}
                  className="text-[10.5px] text-white/30 hover:text-white/70"
                >
                  重置
                </button>
              </div>
              {(
                [
                  { k: 'ambient' as const, label: '环境亮度', max: 3 },
                  { k: 'key' as const, label: '主光强度', max: 4 },
                  { k: 'shadow' as const, label: '阴影浓度', max: 1 }
                ]
              ).map((it) => {
                const l = state.lighting ?? { ambient: 1.1, key: 1.5, shadow: 0.6 }
                return (
                  <div key={it.k}>
                    <div className="mb-1 flex items-center justify-between text-[11px] text-white/40">
                      <span>{it.label}</span>
                      <span className="mono text-white/70">{l[it.k].toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={it.max}
                      step={0.05}
                      value={l[it.k]}
                      onChange={(e) => {
                        const next = { ...l, [it.k]: Number(e.target.value) }
                        setState((s) => ({ ...s, lighting: next }))
                        sceneRef.current?.setLighting(next)
                      }}
                      className="h-[3px] w-full cursor-pointer appearance-none rounded-full bg-white/15 [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white"
                    />
                  </div>
                )
              })}
              <div className="pt-1 text-[10.5px] text-white/25">未接入（占位）</div>
              {['材质与贴图', '动作库', '骨骼 IK'].map((t) => (
                <GrayRow key={t} label={t} />
              ))}
            </div>
          </div>

          <div className="border-t border-white/6 p-3">
            <button
              className="w-full rounded-lg bg-white/[0.06] py-2 text-[12.5px] text-white/70 hover:bg-white/10 hover:text-white"
              onClick={save}
            >
              保存并返回画布
            </button>
          </div>
        </div>
      </div>

      {/* 导入术术画布场景弹层 */}
      {importOpen && (
        <div className="absolute inset-0 z-[80] flex items-center justify-center bg-black/60 backdrop-blur-sm" onClick={() => setImportOpen(false)}>
          <div className="flex h-[480px] w-[620px] flex-col rounded-2xl border border-white/10 bg-[#15171d] p-4 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[13.5px] font-medium">导入术术画布场景</span>
              <button onClick={() => setImportOpen(false)} className="flex h-7 w-7 items-center justify-center rounded-lg text-white/50 hover:bg-white/8 hover:text-white">
                <Icon name="x" size={13} />
              </button>
            </div>
            <div className="mb-2 text-[11.5px] leading-relaxed text-white/40">
              粘贴术术画布导出的场景 JSON（objects + cameras）或机位代码（cameras 数组）。支持 director-desk V1 格式：几何体（box/wall/cylinder/sphere…）、角色（actor + pose）、机位（position/target/fov）。
            </div>
            <textarea
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              placeholder={'{ "objects": [...], "cameras": [{ "id": "cam-1", "position": [0,2,8], "target": [0,1,0], "fov": 45 }] }'}
              className="scroll-area mb-3 min-h-0 flex-1 resize-none rounded-lg bg-white/[0.05] p-3 font-mono text-[11.5px] text-white/80 outline-none placeholder:text-white/20 focus:bg-white/[0.08]"
            />
            <div className="flex justify-end gap-2">
              <button onClick={importCamerasOnly} className="h-8 rounded-lg bg-white/[0.06] px-3 text-[12px] text-white/70 hover:bg-white/10 hover:text-white">
                仅导入机位
              </button>
              <button onClick={importShushu} className="h-8 rounded-lg bg-white px-4 text-[12px] font-medium text-black hover:bg-white/90">
                导入完整场景
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
