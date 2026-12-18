/**
 * 短剧工厂 0→1 流水线的数据契约 + 画布铺图纯函数。
 * 大纲 / 资产 / 分镜 都是可编辑的 JSON 文本（由 DramaStudio 读给 LLM、再解析回这里）；
 * buildDramaGraphOp 只负责把确认过的数据翻译成 create_graph 指令（资产图节点 + 分镜视频节点 + 引用连线 + 编组），
 * 不调用任何模型，方便单测。
 */
import { GRAPH_MAX_NODES, type AgentOp, type GraphEdgeSpec, type GraphNodeSpec } from './agent-ops'

export interface DramaBrief {
  /** 故事想法 / 梗概 / 剧本片段 */
  idea: string
  genre: string
  episodes: number
  durationMode: 'standard' | 'long' | 'manju'
  aspect: string
  shotsPerEpisode: number
  style: string
}

export interface DramaCharacter {
  id: string
  name: string
  role?: string
  identity?: string
  appearance?: string
  personality?: string
  goal?: string
}

export interface DramaOutline {
  title: string
  genre?: string
  logline?: string
  world?: string
  characters: DramaCharacter[]
  scenes: Array<{ id: string; name?: string; description?: string }>
  props?: Array<{ id: string; name?: string; description?: string }>
  episodes: Array<{ no: number; title?: string; summary?: string; hook?: string }>
}

export interface DramaAsset {
  id: string
  type: 'character' | 'scene' | 'prop'
  name?: string
  aspect?: string
  prompt: string
}

export interface DramaShot {
  id: string
  title?: string
  seconds?: number
  asset_refs?: string[]
  prompt: string
}

export interface DramaShots {
  episodes: Array<{ no: number; title?: string; shots: DramaShot[] }>
}

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function parseJsonObject(text: string, label: string): Record<string, unknown> {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (e) {
    throw new Error(`${label} 的 JSON 解析失败：${errorText(e)}`)
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${label} 必须是一个 JSON 对象`)
  return raw as Record<string, unknown>
}

export function parseOutline(text: string): DramaOutline {
  const o = parseJsonObject(text, '大纲')
  if (!Array.isArray(o.characters) || o.characters.length === 0) throw new Error('大纲缺少 characters（角色表）')
  if (!Array.isArray(o.episodes) || o.episodes.length === 0) throw new Error('大纲缺少 episodes（分集）')
  const characters = o.characters
    .filter((c): c is Record<string, unknown> => !!c && typeof c === 'object')
    .map((c) => ({ ...c, id: String(c.id ?? '').trim(), name: String(c.name ?? '').trim() }))
    .filter((c) => c.id && c.name) as unknown as DramaCharacter[]
  if (!characters.length) throw new Error('大纲的角色缺少 id 或 name')
  const scenes = (Array.isArray(o.scenes) ? o.scenes : [])
    .filter((c): c is Record<string, unknown> => !!c && typeof c === 'object')
    .map((c) => ({ ...c, id: String(c.id ?? '').trim(), name: String(c.name ?? '').trim() }))
    .filter((c) => c.id) as unknown as DramaOutline['scenes']
  const props = (Array.isArray(o.props) ? o.props : [])
    .filter((c): c is Record<string, unknown> => !!c && typeof c === 'object')
    .map((c) => ({ ...c, id: String(c.id ?? '').trim(), name: String(c.name ?? '').trim() }))
    .filter((c) => c.id) as unknown as NonNullable<DramaOutline['props']>
  const episodes = o.episodes
    .filter((c): c is Record<string, unknown> => !!c && typeof c === 'object')
    .map((c, i) => ({ ...c, no: Number.isFinite(Number(c.no)) ? Number(c.no) : i + 1 })) as unknown as DramaOutline['episodes']
  return { ...(o as object), title: String(o.title ?? '未命名短剧'), characters, scenes, props, episodes } as DramaOutline
}

/** 角色提示词的三个固定段首标记（严格按此顺序、各占一行） */
export const CHAR_MARKS = ['左侧【三视图】', '右侧【面部特写】', '【画风】'] as const

/** 拆出角色 prompt 的三段正文；三个标记必须齐全且顺序正确，否则返回 null */
export function splitCharacterPrompt(prompt: string): [string, string, string] | null {
  const s = String(prompt ?? '').replace(/\r\n/g, '\n').trim()
  const i1 = s.indexOf(CHAR_MARKS[0])
  const i2 = s.indexOf(CHAR_MARKS[1])
  const i3 = s.indexOf(CHAR_MARKS[2])
  if (i1 < 0 || i2 < 0 || i3 < 0 || !(i1 < i2 && i2 < i3)) return null
  const p1 = s.slice(i1 + CHAR_MARKS[0].length, i2).trim()
  const p2 = s.slice(i2 + CHAR_MARKS[1].length, i3).trim()
  const p3 = s.slice(i3 + CHAR_MARKS[2].length).trim()
  if (!p1 || !p2 || !p3) return null
  return [p1, p2, p3]
}

/** 规整为严格三行：`左侧【三视图】…\n右侧【面部特写】…\n【画风】…`；缺段/乱序原样返回（交给校验报错） */
export function normalizeCharacterPrompt(prompt: string): string {
  const parts = splitCharacterPrompt(prompt)
  if (!parts) return String(prompt ?? '').trim()
  return `${CHAR_MARKS[0]}${parts[0]}\n${CHAR_MARKS[1]}${parts[1]}\n${CHAR_MARKS[2]}${parts[2]}`
}

/** 严格校验角色段落格式：返回不合格项说明（空数组＝全部合格） */
export function characterPromptProblems(assets: DramaAsset[]): string[] {
  const bad: string[] = []
  for (const a of assets) {
    if (a.type !== 'character') continue
    const parts = splitCharacterPrompt(a.prompt)
    const label = `${a.id}「${a.name || ''}」`
    if (!parts) {
      bad.push(`${label} 缺少或打乱了固定三段（左侧【三视图】→右侧【面部特写】→【画风】）`)
      continue
    }
    if (parts[0].includes('特写')) bad.push(`${label} 第一段出现“特写”，面部特写只能写在第二段「右侧【面部特写】」`)
    if (/\.html|<[a-z]/i.test(a.prompt)) bad.push(`${label} 含有 HTML/代码样文本`)
  }
  return bad
}

export function parseAssets(text: string): DramaAsset[] {
  const o = parseJsonObject(text, '资产')
  const list = Array.isArray(o.assets) ? o.assets : []
  const out: DramaAsset[] = []
  const seen = new Set<string>()
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue
    const a = raw as Record<string, unknown>
    const id = String(a.id ?? '').trim()
    const type = String(a.type ?? '').trim() as DramaAsset['type']
    const prompt = String(a.prompt ?? '').trim()
    if (!id || !prompt || seen.has(id)) continue
    if (type !== 'character' && type !== 'scene' && type !== 'prop') continue
    seen.add(id)
    out.push({
      id,
      type,
      name: String(a.name ?? '').trim() || id,
      aspect: String(a.aspect ?? '').trim() || undefined,
      prompt: type === 'character' ? normalizeCharacterPrompt(prompt) : prompt
    })
  }
  if (!out.length) throw new Error('资产清单为空或格式不对（需要 assets: [{id,type,aspect,prompt}]）')
  return out
}

export function parseShots(text: string): DramaShots {
  const o = parseJsonObject(text, '分镜')
  const eps = Array.isArray(o.episodes) ? o.episodes : []
  const out: DramaShots['episodes'] = []
  for (const [i, raw] of eps.entries()) {
    if (!raw || typeof raw !== 'object') continue
    const ep = raw as Record<string, unknown>
    const no = Number.isFinite(Number(ep.no)) ? Number(ep.no) : i + 1
    const shotsRaw = Array.isArray(ep.shots) ? ep.shots : []
    const shots: DramaShot[] = []
    for (const [j, sraw] of shotsRaw.entries()) {
      if (!sraw || typeof sraw !== 'object') continue
      const s = sraw as Record<string, unknown>
      const prompt = String(s.prompt ?? '').trim()
      if (!prompt) continue
      const sec = Number(s.seconds)
      shots.push({
        id: String(s.id ?? '').trim() || `e${no}s${String(j + 1).padStart(2, '0')}`,
        title: String(s.title ?? '').trim() || `镜头 ${j + 1}`,
        seconds: Number.isFinite(sec) ? Math.max(1, Math.min(15, Math.round(sec))) : 5,
        asset_refs: Array.isArray(s.asset_refs) ? s.asset_refs.map((x) => String(x)).filter(Boolean) : [],
        prompt
      })
    }
    if (!shots.length) throw new Error(`第 ${no} 集没有可用的分镜（每镜需要 prompt）`)
    out.push({ no, title: String(ep.title ?? '').trim() || undefined, shots })
  }
  if (!out.length) throw new Error('分镜缺少 episodes[].shots')
  return { episodes: out }
}

const clampTitle = (s: string, n: number): string => [...String(s ?? '').trim()].slice(0, n).join('')
const safeKey = (s: string): string => String(s ?? '').replace(/[^a-zA-Z0-9_]/g, '_').replace(/^_+|_+$/g, '') || 'x'

const ASSET_ASPECTS = ['16:9', '9:16', '4:3', '3:4', '1:1']
const TYPE_LABEL: Record<string, string> = { character: '角色', scene: '场景', prop: '道具' }

export interface DramaGraphResult {
  op: AgentOp
  nodeCount: number
  edgeCount: number
  errors: string[]
}

/**
 * 把「已确认的大纲 / 资产 / 分镜」铺成一张画布图：
 *   - 资产 → image 节点（角色三视图 / 场景概念图 / 道具设定图），带出图 prompt 与画幅
 *   - 分镜 → video 节点（带毫秒级 H3 提示词、秒数、画幅；有参考资产时走 multiref，否则 standard）
 *   - 连线 → 按每个分镜的 asset_refs 顺序连「资产图 → 分镜视频」；顺序 = prompt 里 <Picture 1..N> 的顺序
 *   - 编组 → 资产按类型分组，分镜按集分组
 */
export function buildDramaGraphOp(brief: DramaBrief, outline: DramaOutline, assets: DramaAsset[], shots: DramaShots): DramaGraphResult {
  const nodes: GraphNodeSpec[] = []
  const edges: GraphEdgeSpec[] = []
  const errors: string[] = []
  const usedKeys = new Set<string>()
  const uniq = (base: string): string => {
    let k = base.slice(0, 24)
    let i = 1
    while (usedKeys.has(k)) {
      const suffix = `_${++i}`
      k = base.slice(0, 24 - suffix.length) + suffix
    }
    usedKeys.add(k)
    return k
  }
  const keyByAsset = new Map<string, string>()
  for (const a of assets) {
    const id = String(a.id)
    if (keyByAsset.has(id)) continue
    const key = uniq(`as_${safeKey(id)}`)
    keyByAsset.set(id, key)
    const aspect = a.aspect && ASSET_ASPECTS.includes(a.aspect) ? a.aspect : a.type === 'character' || a.type === 'prop' ? '16:9' : brief.aspect
    nodes.push({
      key,
      kind: 'image',
      title: clampTitle(`资产·${TYPE_LABEL[a.type]} ${a.name || id}`, 32),
      prompt: a.prompt.slice(0, 7900),
      tela: { aspect, mp: '4mp' },
      group: clampTitle(`资产·${TYPE_LABEL[a.type]}`, 24)
    })
  }
  const assetIds = new Set(assets.map((a) => String(a.id)))
  const seenEdge = new Set<string>()
  const usedAssets = new Set<string>()
  let shotCount = 0
  for (const ep of shots.episodes) {
    const label = `EP${ep.no} · 第${ep.no}集`
    for (const shot of ep.shots) {
      const key = uniq(`sh_${safeKey(String(ep.no))}_${safeKey(shot.id)}`)
      const refs: string[] = []
      for (const r of shot.asset_refs ?? []) {
        if (assetIds.has(r) && !refs.includes(r)) refs.push(r)
        if (refs.length >= 8) break
      }
      for (const r of shot.asset_refs ?? []) if (!assetIds.has(r)) errors.push(`分镜 ${shot.id} 引用了不存在的资产 ${r}，已忽略该参考`)
      if (!refs.length && assets.length > 0) {
        // 该镜 prompt 没有参考图（多半是 T2VA 三段式）：不要偷偷塞参考图造成图文不对应，只明确告警
        const msg = `分镜 ${ep.no}-${shot.id}「${shot.title || ''}」的 asset_refs 为空 → 没有入线（孤立节点）；请给它补一个相关资产 id（通常 出镜角色 c* + 场景 s*）后重新铺画布，或重新生成分镜`
        errors.push(msg)
      }
      const seconds = Math.max(1, Math.min(15, Math.round(Number(shot.seconds) || 5)))
      nodes.push({
        key,
        kind: 'video',
        title: clampTitle(`${ep.no}集 · ${shot.title || shot.id}`, 32),
        prompt: shot.prompt.slice(0, 7900),
        tela: { submode: refs.length ? 'multiref' : 'standard', seconds, aspect: brief.aspect, mp: '0.98' },
        group: clampTitle(label, 24)
      })
      shotCount++
      for (const r of refs) {
        const from = keyByAsset.get(r)
        if (!from) continue
        const ek = `${from}>${key}`
        if (seenEdge.has(ek)) continue
        seenEdge.add(ek)
        edges.push({ from, to: key })
        usedAssets.add(r)
      }
    }
  }
  for (const a of assets) {
    if (usedAssets.has(String(a.id))) continue
    errors.push(`资产 ${a.id}「${a.name || ''}」(${TYPE_LABEL[a.type] || a.type}) 没有被任何分镜的 asset_refs 引用 → 图片节点没有连线（孤立节点）；请在某个分镜的 asset_refs 里引用它，或从资产清单里删掉它`)
  }
  return {
    op: { op: 'create_graph', nodes, edges, layout: 'flow' },
    nodeCount: nodes.length,
    edgeCount: edges.length,
    errors: [...new Set(errors)]
  }
}

export function checkGraphSize(r: DramaGraphResult): void {
  if (r.nodeCount > GRAPH_MAX_NODES) {
    throw new Error(`这次会建 ${r.nodeCount} 个节点，超过单次上限 ${GRAPH_MAX_NODES}：请减少集数 / 每集镜头数 / 资产数后重新生成分镜`)
  }
}
