import type { NodeGen } from '@shared/types'

/**
 * 换人节点里「每张图是干什么用的」的唯一判定处。
 *
 * 为什么单独放一份：面板（选用途）和提交（排 refs 顺序）必须用同一套规则，
 * 否则就会出现「面板显示是背景、发出去却当成通用补充」这种看起来没反应的 bug。
 * 取值与引擎 extra_ref_roles 的枚举完全一致（outfit / prop / bg / symbol / face / other），
 * 'role' 是画布自己的主角色标记（对应 role_image），'none' 表示这张不参与换人。
 */
export const SWAP_IMG_ROLE_OPTIONS: Array<{ id: string; label: string; hint: string }> = [
  { id: 'role', label: '主角色', hint: '这张是要换成的人（role_image），只能有一张' },
  { id: 'outfit', label: '服装配饰', hint: '给主角色提供衣服、配饰细节（outfit）' },
  { id: 'prop', label: '手持道具', hint: '手里的道具/物件细节（prop）' },
  { id: 'bg', label: '背景环境', hint: '场景、布景与光线参考（bg）' },
  { id: 'symbol', label: '符号元素', hint: '纹样、徽记、标志元素（symbol）' },
  { id: 'face', label: '角色补充', hint: '同一角色的正脸/侧脸补充角度（face）' },
  { id: 'other', label: '通用补充', hint: '说不清但有用的补充参考（other）' },
  { id: 'none', label: '不使用', hint: '这张不参与换人，只留在画布上' }
]

export const SWAP_ROLE_LABEL = (id: string): string => SWAP_IMG_ROLE_OPTIONS.find((r) => r.id === id)?.label ?? '通用补充'

/**
 * 旧版面板用的是 scene / clothing / style 这几个引擎并不认识的词（引擎只认 outfit/prop/bg/…，
 * 认不出的会被写成 "supplementary reference(scene)"，语义直接丢掉）。这里按语义折回新枚举。
 */
const LEGACY_ROLE: Record<string, string> = {
  scene: 'bg',
  clothing: 'outfit',
  style: 'other',
  outfit: 'outfit',
  prop: 'prop',
  bg: 'bg',
  symbol: 'symbol',
  face: 'face',
  other: 'other',
  none: 'none',
  role: 'role'
}

function legacyExtraRole(gen: NodeGen | undefined, extraIndex: number): string {
  const raw = String((gen?.swapExtraRoles ?? [])[extraIndex] ?? '').trim()
  if (!raw) return 'other'
  return LEGACY_ROLE[raw] ?? 'other'
}

/** 某张图当前的用途：先读按 id 存的新表，再退回老节点（swapRoleId + 按下标的 swapExtraRoles） */
export function swapRoleOf(gen: NodeGen | undefined, nodeId: string, imgIndex: number): string {
  const saved = gen?.swapImgRoles?.[nodeId]
  if (saved) return saved
  if (gen?.swapRoleId) return nodeId === gen.swapRoleId ? 'role' : legacyExtraRole(gen, Math.max(0, imgIndex - 1))
  return imgIndex === 0 ? 'role' : legacyExtraRole(gen, Math.max(0, imgIndex - 1))
}

export interface SwapRolePlan {
  /** 当 role_image 的节点 id（没有图就是空串） */
  roleId: string
  /** 额外参考，按面板顺序；用途是 none 的不进这里 */
  extraIds: string[]
  /** 与 extraIds 等长的语义，保证能逐张对上 extra_ref_roles */
  extraRoles: string[]
}

/** 提交前把「哪张当角色、哪些当额外参考、各自什么用途」一次算清楚 */
export function swapRolePlan(gen: NodeGen | undefined, imgs: Array<{ id: string }>): SwapRolePlan {
  const roles: string[] = []
  for (let i = 0; i < imgs.length; i += 1) roles.push(swapRoleOf(gen, imgs[i].id, i))

  let roleIdx = roles.indexOf('role')
  if (roleIdx < 0) roleIdx = 0

  const extraIds: string[] = []
  const extraRoles: string[] = []
  for (let i = 0; i < imgs.length; i += 1) {
    if (i === roleIdx) continue
    const role = roles[i]
    if (role === 'none') continue
    extraIds.push(imgs[i].id)
    extraRoles.push(role === 'role' ? 'other' : role || 'other')
  }
  return { roleId: imgs[roleIdx]?.id ?? '', extraIds, extraRoles }
}

/** 改写某张图的用途：主角唯一、至少留一张主角、其余 role 自动降级 */
export function applySwapRole(
  gen: NodeGen | undefined,
  imgs: Array<{ id: string }>,
  nodeId: string,
  role: string
): { swapImgRoles: Record<string, string>; swapRoleId?: string } {
  const map: Record<string, string> = { ...(gen?.swapImgRoles ?? {}) }
  for (let i = 0; i < imgs.length; i += 1) {
    if (!map[imgs[i].id]) map[imgs[i].id] = swapRoleOf(gen, imgs[i].id, i)
  }
  map[nodeId] = role

  let roleId: string | undefined = gen?.swapRoleId
  if (role === 'role') {
    for (const n of imgs) if (n.id !== nodeId && map[n.id] === 'role') map[n.id] = 'other'
    roleId = nodeId
  } else if (roleId === nodeId) {
    roleId = undefined
  }
  // 主角色必须一直有一个，否则引擎拿不到 role_image：没有就退回第一张
  if (!imgs.some((n) => map[n.id] === 'role')) {
    const first = imgs.find((n) => map[n.id] !== 'none') ?? imgs[0]
    if (first) {
      map[first.id] = 'role'
      roleId = first.id
    }
  }
  return { swapImgRoles: map, swapRoleId: roleId }
}
