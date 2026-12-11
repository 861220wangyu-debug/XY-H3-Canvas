export interface FieldRef {
  node: string
  key: string
  classType?: string
}

export interface WorkflowMapping {
  kind: 'image' | 'video'
  primaryModel?: FieldRef
  lora?: FieldRef
  clip?: FieldRef
  vae?: FieldRef
  positive?: FieldRef
  negative?: FieldRef
  sampler?: FieldRef
  output?: FieldRef
  refImage?: FieldRef
  width?: FieldRef
  height?: FieldRef
  fps?: FieldRef
}

export interface ParseResult {
  ok: boolean
  mapping?: WorkflowMapping
  warnings: string[]
  errors: string[]
  nodeCount: number
  /** 智能识别到的槽位（slot 词 → 节点 id），来自 _meta 标记 + 启发式推断 */
  slots?: Array<{ slot: string; node: string; confidence: number }>
  /** 歧义/自动处理说明（如 UI 格式转换、多候选提示词节点） */
  notes?: string[]
}

/** ComfyUI UI 导出格式（nodes/links/widgets_values）→ API 格式。
 *  对齐 infinite-canvas normalizeUiGraphToApi：常见节点 widgets 索引固定，
 *  连线按 target 插槽映射；未识别的用 input_<序号> 兜底。 */
export function normalizeUiGraphToApi(graph: {
  nodes: Array<{ id: number | string; type: string; title?: string; widgets_values?: unknown[]; mode?: number }>
  links: Array<number[] | unknown[] | null>
}): Record<string, NodeLike> {
  const api: Record<string, NodeLike> = {}
  for (const n of graph.nodes ?? []) {
    if (n.mode === 2 || n.mode === 4) continue // bypass/旁路节点
    const inputs: Record<string, unknown> = {}
    const vals = Array.isArray(n.widgets_values) ? n.widgets_values : []
    const ct = n.type ?? ''
    if (ct === 'CLIPTextEncode') {
      if (typeof vals[0] === 'string') inputs.text = vals[0]
    } else if (ct === 'KSampler' || ct === 'KSamplerAdvanced') {
      if (typeof vals[0] === 'number') inputs.seed = vals[0]
      if (typeof vals[1] === 'string') inputs.control_after_generate = vals[1]
      if (typeof vals[2] === 'number') inputs.steps = vals[2]
      if (typeof vals[3] === 'number') inputs.cfg = vals[3]
      if (typeof vals[4] === 'string') inputs.sampler_name = vals[4]
      if (typeof vals[5] === 'string') inputs.scheduler = vals[5]
      if (typeof vals[6] === 'number') inputs.denoise = vals[6]
      if (ct === 'KSamplerAdvanced' && typeof vals[7] === 'number') inputs.noise_seed = vals[7]
    } else if (ct === 'EmptyLatentImage') {
      if (typeof vals[0] === 'number') inputs.width = vals[0]
      if (typeof vals[1] === 'number') inputs.height = vals[1]
      if (typeof vals[2] === 'number') inputs.batch_size = vals[2]
    } else if (ct === 'SaveImage' || ct === 'PreviewImage') {
      if (typeof vals[0] === 'string') inputs.filename_prefix = vals[0]
    } else if (ct === 'LoadImage') {
      if (typeof vals[0] === 'string') inputs.image = vals[0]
      if (typeof vals[1] === 'string') inputs.upload = vals[1]
    } else if (ct === 'VHS_VideoCombine') {
      if (typeof vals[0] === 'number') inputs.frame_rate = vals[0]
      if (typeof vals[1] === 'number') inputs.loop_count = vals[1]
      if (typeof vals[2] === 'boolean') inputs.interp = vals[2]
      if (typeof vals[3] === 'boolean') inputs.optimize = vals[3]
      if (typeof vals[4] === 'number') inputs.format = vals[4]
      if (typeof vals[5] === 'string') inputs.pix_fmt = vals[5]
      if (typeof vals[6] === 'number') inputs.crF = vals[6]
      if (typeof vals[7] === 'number') inputs.save_metadata = vals[7]
    } else if (ct.startsWith('Primitive')) {
      if (vals[0] !== undefined) inputs.value = vals[0]
    } else if (ct === 'PrimitiveString' || ct === 'PrimitiveStringMultiline') {
      if (typeof vals[0] === 'string') inputs.value = vals[0]
    } else if (ct === 'CheckpointLoaderSimple' || ct === 'CheckpointLoader' || ct === 'ImageOnlyCheckpointLoader') {
      if (typeof vals[0] === 'string') inputs.ckpt_name = vals[0]
    } else if (ct === 'UNETLoader' || ct === 'UnetLoaderGGUF') {
      if (typeof vals[0] === 'string') inputs.unet_name = vals[0]
      if (typeof vals[1] === 'string') inputs.weight_dtype = vals[1]
    } else if (ct === 'CLIPLoader' || ct === 'CLIPLoaderGGUF') {
      if (typeof vals[0] === 'string') inputs.clip_name = vals[0]
      if (typeof vals[1] === 'string') inputs.type = vals[1]
    } else if (ct === 'DualCLIPLoader') {
      if (typeof vals[0] === 'string') inputs.clip_name1 = vals[0]
      if (typeof vals[1] === 'string') inputs.clip_name2 = vals[1]
    } else if (ct === 'VAELoader') {
      if (typeof vals[0] === 'string') inputs.vae_name = vals[0]
    } else if (ct === 'LoraLoader' || ct === 'LoraLoaderModelOnly') {
      if (typeof vals[0] === 'string') inputs.lora_name = vals[0]
      if (typeof vals[1] === 'number') inputs.strength_model = vals[1]
      if (typeof vals[2] === 'number') inputs.strength_clip = vals[2]
    } else {
      // 通用：数字/字符串/布尔原样铺进 inputs（widgets 顺序即 inputs 顺序的近似）
      let vi = 0
      for (const v of vals) {
        if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') {
          inputs[`w${vi}`] = v
        }
        vi++
      }
    }
    api[String(n.id)] = {
      class_type: ct,
      inputs,
      _meta: { title: n.title || ct }
    }
  }
  for (const link of graph.links ?? []) {
    if (!Array.isArray(link) || link.length < 6) continue
    const [, originId, originSlot, targetId, targetSlot, linkType] = link as [unknown, number | string, number, number | string, number, string]
    const target = api[String(targetId)]
    if (!target) continue
    const originNode = api[String(originId)]
    const targetClass = target.class_type ?? ''
    let key: string
    if (targetClass === 'KSampler' || targetClass === 'KSamplerAdvanced') {
      key = (['model', 'positive', 'negative', 'latent_image'] as const)[Number(targetSlot)] ?? (linkType === 'CONDITIONING' ? 'positive' : linkType === 'LATENT' ? 'latent_image' : `input_${targetSlot}`)
    } else if (targetClass === 'SaveImage' || targetClass === 'PreviewImage' || targetClass === 'VHS_VideoCombine') {
      key = 'images'
    } else if (targetClass === 'VAEDecode') {
      key = Number(targetSlot) === 0 ? 'samples' : 'vae'
    } else if (targetClass === 'VAEEncode') {
      key = Number(targetSlot) === 0 ? 'pixels' : 'vae'
    } else if (targetClass === 'CLIPTextEncode') {
      key = 'clip'
    } else if (originNode?.class_type?.includes('CLIP') || linkType === 'CLIP') {
      key = 'clip'
    } else if (linkType === 'MODEL') {
      key = 'model'
    } else if (linkType === 'LATENT') {
      key = 'latent_image'
    } else if (linkType === 'VAE') {
      key = 'vae'
    } else {
      key = `input_${targetSlot}`
    }
    target.inputs![key] = [String(originId), Number(originSlot)]
  }
  return api
}

/** 启发式槽位补全（对齐 infinite-canvas ingestWorkflow §4）：
 *  已有合规 _meta 标记的保留；没有的按 DAG 拓扑推断打标。返回打标后的图。 */
export function inferSlots(
  nodes: Record<string, NodeLike>,
  notes: string[]
): { slots: Array<{ slot: string; node: string; confidence: number }> } {
  const slots: Array<{ slot: string; node: string; confidence: number }> = []
  const entries = Object.entries(nodes)
  const titled = new Set(entries.filter(([, n]) => isSlotTitle(nodeTitle(n))).map(([id]) => id))
  const push = (slot: string, id: string, c: number): void => {
    if (titled.has(id)) return
    nodes[id]._meta = { ...nodes[id]._meta, title: slot }
    titled.add(id)
    slots.push({ slot, node: id, confidence: c })
  }

  const imageLoaders = entries.filter(([, n]) => n.class_type?.toLowerCase().includes('loadimage')).map(([id]) => id)
  const isOut = (ct: string): boolean =>
    ct.startsWith('SaveImage') || ct === 'PreviewImage' || ct === 'VHS_VideoCombine' || ct.startsWith('SaveVideo')
  const videoOut = entries.find(([, n]) => n.class_type === 'VHS_VideoCombine' || n.class_type === 'SaveVideo')
  const imageOut = entries.find(([, n]) => n.class_type === 'SaveImage' || n.class_type === 'PreviewImage')
  const sampler = entries.find(([id, n]) => n.class_type?.includes('KSampler') && !titled.has(id))

  // 输出标记
  if (videoOut && !titled.has(videoOut[0])) push('output_video', videoOut[0], 0.98)
  else if (imageOut && !titled.has(imageOut[0])) push('output_image', imageOut[0], 0.98)

  // 正向提示词：从采样器 positive 连线回溯到文本节点
  if (sampler) {
    const posRef = sampler[1].inputs?.positive
    if (Array.isArray(posRef) && typeof posRef[0] === 'string') {
      let cur: string = posRef[0]
      const seen = new Set<string>()
      while (cur && nodes[cur] && !seen.has(cur)) {
        seen.add(cur)
        const cls = (nodes[cur].class_type ?? '').toLowerCase()
        if (cls.includes('cliptextencode') || cls.includes('textencode') || cls.includes('primitivestring')) {
          const tRef = nodes[cur].inputs?.text
          const targetId = Array.isArray(tRef) && typeof tRef[0] === 'string' ? String(tRef[0]) : cur
          if (nodes[targetId]) push('prompt', targetId, 0.95)
          break
        }
        const nxt = nodes[cur].inputs?.positive ?? nodes[cur].inputs?.conditioning
        cur = Array.isArray(nxt) && typeof nxt[0] === 'string' ? nxt[0] : ''
      }
    }
    // seed：连线到 PrimitiveInt 打标；否则采样器字面量 seed 打标
    const seedRef = sampler[1].inputs?.seed ?? sampler[1].inputs?.noise_seed
    if (Array.isArray(seedRef) && typeof seedRef[0] === 'string' && nodes[String(seedRef[0])]) {
      push('seed', String(seedRef[0]), 0.95)
    } else if (typeof seedRef === 'number') {
      push('seed', sampler[0], 0.9)
    }
  }

  // 尺寸：EmptyLatentImage 的 width/height；已连 Primitive 提升打标，字面量则新建 PrimitiveInt 节点
  const latent = entries.find(([, n]) => n.class_type?.toLowerCase().includes('emptylatent'))
  if (latent) {
    const nextId = (): string => {
      const nums = Object.keys(nodes).map((k) => Number.parseInt(k, 10)).filter((x) => !Number.isNaN(x))
      return String((nums.length ? Math.max(...nums) : 1000) + 1)
    }
    for (const dim of ['width', 'height'] as const) {
      const ref = latent[1].inputs?.[dim]
      if (Array.isArray(ref) && typeof ref[0] === 'string' && nodes[String(ref[0])]) {
        push(dim, String(ref[0]), 0.9)
      } else if (typeof ref === 'number') {
        const id = nextId()
        nodes[id] = { class_type: 'PrimitiveInt', inputs: { value: ref }, _meta: { title: dim } }
        titled.add(id)
        latent[1].inputs![dim] = [id, 0]
        slots.push({ slot: dim, node: id, confidence: 0.9 })
      }
    }
  }

  // 参考图自动编号：未打标的 LoadImage 依序 ref_image_01…（跳过已打标的）
  if (videoOut || imageOut) {
    let idx = 1
    for (const id of imageLoaders) {
      if (!titled.has(id)) {
        push(`ref_image_${String(idx).padStart(2, '0')}`, id, 0.9)
        idx++
      }
    }
  }
  if (notes.length === 0) notes.length = notes.length // no-op 保持签名稳定
  return { slots }
}

type NodeLike = { class_type?: string; inputs?: Record<string, unknown>; _meta?: { title?: unknown } }

/** 槽位词表（对齐 infinite-canvas 的 RESERVED_SLOT_REGEX） */
const SLOT_TITLES = [
  'prompt',
  'negative',
  'seed',
  'step',
  'steps',
  'width',
  'height',
  'duration',
  'first_frame',
  'last_frame',
  'ref_mask',
  'mask',
  'output_image',
  'output_video',
  'output_text',
  'output_audio'
] as const

function isSlotTitle(title: string): boolean {
  const t = title.trim().toLowerCase()
  return (SLOT_TITLES as readonly string[]).includes(t) || /^ref_(image|video|audio)(_\d+)?$/.test(t)
}

function nodeTitle(n: NodeLike): string {
  const t = n._meta?.title
  return typeof t === 'string' ? t.trim().toLowerCase() : ''
}

const MODEL_LOADERS = ['UNETLoader', 'CheckpointLoaderSimple', 'UnetLoaderGGUF']
const LORA_LOADERS = ['LoraLoader', 'LoraLoaderModelOnly', 'MiniMaxH3PDD8StepSetupT8Advanced']
const CLIP_LOADERS = ['CLIPLoader', 'CLIPLoaderGGUF', 'DualCLIPLoader']
const VAE_LOADERS = ['VAELoader']
const VIDEO_OUT = ['VHS_VideoCombine', 'SaveAnimatedWEBP', 'SaveWEBM', 'SaveVideo']
const IMAGE_OUT = ['SaveImage', 'PreviewImage']

function findByClass(nodes: Record<string, NodeLike>, classes: string[]): [string, NodeLike] | null {
  for (const [id, n] of Object.entries(nodes)) {
    if (n.class_type && classes.includes(n.class_type)) return [id, n]
  }
  return null
}

/** _meta.title 标记节点上选实际存在的输入键 */
function titleInputKey(n: NodeLike, keys: string[]): string {
  const inputs = n.inputs ?? {}
  for (const k of keys) if (k in inputs) return k
  return keys[0]
}

/** 解析 ComfyUI API 格式的工作流，自动识别参数挂点 */
export function parseWorkflow(raw: string): ParseResult {
  const warnings: string[] = []
  const errors: string[] = []
  let json: Record<string, NodeLike>
  try {
    json = JSON.parse(raw) as Record<string, NodeLike>
  } catch {
    return { ok: false, warnings, errors: ['不是合法的 JSON'], nodeCount: 0, notes: [] }
  }
  if (!json || typeof json !== 'object') {
    return { ok: false, warnings, errors: ['JSON 结构不对'], nodeCount: 0, notes: [] }
  }
  // 兼容 UI 导出格式（nodes/links）→ 自动转 API 格式（不再拒收）
  const notes: string[] = []
  const rawObj = json as unknown as { nodes?: unknown; links?: unknown }
  if (Array.isArray(rawObj.nodes) && Array.isArray(rawObj.links)) {
    const converted = normalizeUiGraphToApi(
      rawObj as unknown as Parameters<typeof normalizeUiGraphToApi>[0]
    )
    notes.push('检测到 ComfyUI UI 导出格式，已自动转换为 API 格式（自定义节点参数可能需要复核）')
    json = converted as Record<string, NodeLike>
  }

  const entries = Object.entries(json).filter(([, n]) => n && typeof n === 'object' && n.class_type)
  const nodeCount = entries.length
  if (!nodeCount) return { ok: false, warnings, errors: ['没有找到任何节点'], nodeCount: 0, notes }

  const nodes0 = Object.fromEntries(entries) as Record<string, NodeLike>

  // 启发式槽位补全：把无标记工作流的 prompt/seed/width/height/ref_image_NN 推断成 _meta 标记
  const { slots: inferred } = inferSlots(nodes0, notes)
  if (inferred.length > 0) {
    notes.push(`自动识别并绑定 ${inferred.length} 个插槽：${inferred.map((s) => s.slot).join('、')}`)
  }
  const nodes = nodes0

  const mapping: WorkflowMapping = { kind: 'image' }

  // _meta.title 标记（imihoo 画布协议）：标记节点直接锁定挂点，优先于类名猜测
  const byTitle = (t: string): [string, NodeLike] | null => {
    const hit = Object.entries(nodes).find(([, n]) => {
      const title = typeof n._meta?.title === 'string' ? n._meta.title.trim().toLowerCase() : ''
      return title === t
    })
    return hit ?? null
  }
  const tPrompt = byTitle('prompt')
  const tWidth = byTitle('width')
  const tHeight = byTitle('height')
  const tSeed = byTitle('seed')
  const tRefImage = byTitle('ref_image')

  const model = findByClass(nodes, MODEL_LOADERS)
  if (model) {
    const key = model[1].class_type === 'CheckpointLoaderSimple' ? 'ckpt_name' : 'unet_name'
    mapping.primaryModel = { node: model[0], key, classType: model[1].class_type }
  } else errors.push('没有找到主模型加载节点（UNETLoader / CheckpointLoaderSimple）')

  if (tWidth) mapping.width = { node: tWidth[0], key: titleInputKey(tWidth[1], ['width', 'value']) }
  if (tHeight) mapping.height = { node: tHeight[0], key: titleInputKey(tHeight[1], ['height', 'value']) }
  if (tSeed) mapping.sampler = { node: tSeed[0], key: titleInputKey(tSeed[1], ['seed', 'noise_seed', 'value']), classType: tSeed[1].class_type }
  if (tPrompt) mapping.positive = { node: tPrompt[0], key: titleInputKey(tPrompt[1], ['text', 'prompt', 'value']), classType: tPrompt[1].class_type }
  if (tRefImage) mapping.refImage = { node: tRefImage[0], key: titleInputKey(tRefImage[1], ['image', 'value']), classType: tRefImage[1].class_type }

  const lora = findByClass(nodes, LORA_LOADERS)
  if (lora) {
    const key = lora[1].class_type === 'MiniMaxH3PDD8StepSetupT8Advanced' ? 'pdd_lora_name' : 'lora_name'
    mapping.lora = { node: lora[0], key, classType: lora[1].class_type }
  }

  const clip = findByClass(nodes, CLIP_LOADERS)
  if (clip) mapping.clip = { node: clip[0], key: 'clip_name', classType: clip[1].class_type }

  const vae = findByClass(nodes, VAE_LOADERS)
  if (vae) mapping.vae = { node: vae[0], key: 'vae_name', classType: vae[1].class_type }

  // 采样器：KSampler / SamplerCustomAdvanced
  const sampler = findByClass(nodes, ['KSampler', 'KSamplerAdvanced'])
  if (sampler) mapping.sampler = { node: sampler[0], key: '', classType: sampler[1].class_type }

  // 正负提示词：优先采样器连线指向的 CLIPTextEncode；否则退到任何带 prompt 字段的节点
  // （_meta.title=prompt 已锁定 positive 时跳过类名回退）
  if (!mapping.positive || !tPrompt) {
    const textNodes = entries.filter(([, n]) => n.class_type === 'CLIPTextEncode')
    const samplerInputs = sampler?.[1].inputs ?? {}
    const asRef = (v: unknown): string | null =>
      Array.isArray(v) && typeof v[0] === 'string' ? (v[0] as string) : null
    const posId = asRef(samplerInputs.positive)
    const negId = asRef(samplerInputs.negative)

    if (posId && textNodes.some(([id]) => id === posId)) {
      mapping.positive = { node: posId, key: 'text', classType: 'CLIPTextEncode' }
    } else if (textNodes[0]) {
      mapping.positive = { node: textNodes[0][0], key: 'text', classType: 'CLIPTextEncode' }
    } else {
      // 自定义节点（如 MiniMaxH3AudioConditioningT8）用 prompt 字段承载提示词
      const cp = entries.find(([, n]) => typeof (n.inputs ?? {}).prompt === 'string')
      if (cp) {
        mapping.positive = { node: cp[0], key: 'prompt', classType: cp[1].class_type }
        warnings.push(`提示词挂在自定义节点 ${cp[1].class_type} 的 prompt 字段上`)
      }
    }

    if (negId && textNodes.some(([id]) => id === negId)) {
      mapping.negative = { node: negId, key: 'text', classType: 'CLIPTextEncode' }
    } else {
      const other = textNodes.find(([id]) => id !== mapping.positive?.node)
      if (other) mapping.negative = { node: other[0], key: 'text', classType: 'CLIPTextEncode' }
    }
  }
  if (!mapping.positive) errors.push('没有找到提示词节点（CLIPTextEncode 或带 prompt 字段的节点）')

  // 输出
  const videoOut = findByClass(nodes, VIDEO_OUT)
  const imageOut = findByClass(nodes, IMAGE_OUT)
  if (videoOut) {
    mapping.kind = 'video'
    mapping.output = { node: videoOut[0], key: '', classType: videoOut[1].class_type }
    const fps = videoOut[1].inputs?.frame_rate
    if (typeof fps === 'number') mapping.fps = { node: videoOut[0], key: 'frame_rate' }
  } else if (imageOut) {
    mapping.kind = 'image'
    mapping.output = { node: imageOut[0], key: '', classType: imageOut[1].class_type }
  } else {
    errors.push('没有找到输出节点（SaveImage / VHS_VideoCombine）')
  }

  // 参考图：LoadImage（_meta.title=ref_image 已锁定时跳过）
  if (!tRefImage) {
    const loadImage = findByClass(nodes, ['LoadImage'])
    if (loadImage) mapping.refImage = { node: loadImage[0], key: 'image', classType: 'LoadImage' }
  }

  // 分辨率：EmptyLatentImage 或 ResolutionSelector（_meta 标记已锁定时跳过）
  if (!tWidth && !tHeight) {
    const latent = findByClass(nodes, ['EmptyLatentImage'])
    if (latent) {
      mapping.width = { node: latent[0], key: 'width' }
      mapping.height = { node: latent[0], key: 'height' }
    }
  }

  if (!mapping.sampler) warnings.push('没识别到 KSampler，步数/CFG/种子将无法注入')
  if (mapping.kind === 'video' && !mapping.refImage) warnings.push('视频工作流未找到 LoadImage，参考图不会被注入')

  return { ok: errors.length === 0, mapping, warnings, errors, nodeCount, slots: inferred, notes }
}

export interface CustomWorkflow {
  id: string
  name: string
  fileName: string
  json: string
  mapping: WorkflowMapping
  createdAt: number
}

export interface InjectValues {
  unet?: string
  lora?: string
  loraStrength?: number
  clip?: string
  vae?: string
  positive?: string
  negative?: string
  steps?: number
  cfg?: number
  seed?: number
  width?: number
  height?: number
  refImage?: string
  refImages?: string[]
  /** 视频时长秒数（_meta.title=duration 标记节点注入） */
  duration?: number
}

/** 把画布参数按映射注入到自定义工作流（imihoo 画布同款 _meta.title 标记协议）：
 *  节点 _meta.title 标记为 prompt/width/height/seed/ref_image/ref_image_01…/ref_mask 的节点
 *  会被直接注入对应参数；未标记的按 mapping 字段注入。注入后删除未连到输出的孤儿节点。 */
export function injectCustomWorkflow(
  template: string,
  mapping: WorkflowMapping,
  v: InjectValues
): Record<string, { inputs: Record<string, unknown>; class_type: string; _meta?: unknown }> {
  const wf = JSON.parse(template) as Record<string, { inputs: Record<string, unknown>; class_type: string; _meta?: { title?: unknown } }>
  const set = (ref: FieldRef | undefined, value: unknown): void => {
    if (!ref || value === undefined || value === null) return
    if (!wf[ref.node]) return
    wf[ref.node].inputs[ref.key] = value
  }

  // —— _meta.title 标记注入（优先于 mapping）——
  let seedInjected = false
  const refImages = v.refImages ?? (v.refImage ? [v.refImage] : [])
  for (const node of Object.values(wf)) {
    const title = typeof node._meta?.title === 'string' ? node._meta.title.trim().toLowerCase() : ''
    if (!title || !node.inputs) continue
    if (title === 'prompt' && v.positive !== undefined) {
      const key = 'text' in node.inputs ? 'text' : 'prompt' in node.inputs ? 'prompt' : 'value' in node.inputs ? 'value' : null
      if (key) node.inputs[key] = v.positive
    } else if (title === 'width' && v.width !== undefined) {
      const key = 'width' in node.inputs ? 'width' : 'value' in node.inputs ? 'value' : null
      if (key) node.inputs[key] = v.width
    } else if (title === 'height' && v.height !== undefined) {
      const key = 'height' in node.inputs ? 'height' : 'value' in node.inputs ? 'value' : null
      if (key) node.inputs[key] = v.height
    } else if (title === 'seed' && v.seed !== undefined) {
      const key = 'seed' in node.inputs ? 'seed' : 'noise_seed' in node.inputs ? 'noise_seed' : 'value' in node.inputs ? 'value' : null
      if (key) { node.inputs[key] = v.seed; seedInjected = true }
    } else if (title.startsWith('ref_image') && refImages.length > 0) {
      const m = /^ref_image_(\d{2})$/.exec(title)
      const idx = m ? Number(m[1]) - 1 : 0
      if (refImages[idx] !== undefined) {
        const key = 'image' in node.inputs ? 'image' : 'value' in node.inputs ? 'value' : null
        if (key) node.inputs[key] = refImages[idx]
      }
    } else if ((title === 'ref_mask' || title === 'mask') && v.refImage !== undefined) {
      const key = 'image' in node.inputs ? 'image' : null
      if (key) node.inputs[key] = v.refImage
    } else if (title === 'first_frame' && refImages[0] !== undefined) {
      const key = 'image' in node.inputs ? 'image' : 'value' in node.inputs ? 'value' : null
      if (key) node.inputs[key] = refImages[0]
    } else if (title === 'last_frame' && refImages[1] !== undefined) {
      const key = 'image' in node.inputs ? 'image' : 'value' in node.inputs ? 'value' : null
      if (key) node.inputs[key] = refImages[1]
    } else if (title === 'duration' && (v as { duration?: number }).duration !== undefined) {
      const key = 'duration' in node.inputs ? 'duration' : 'value' in node.inputs ? 'value' : null
      if (key) node.inputs[key] = (v as { duration?: number }).duration
    }
  }
  // 模板没有任何 seed 标记 → 兜底找第一个数字 seed/noise_seed 字段
  if (!seedInjected && v.seed !== undefined) {
    for (const node of Object.values(wf)) {
      if (!node.inputs) continue
      if (typeof node.inputs.seed === 'number') { node.inputs.seed = v.seed; break }
      if (typeof node.inputs.noise_seed === 'number') { node.inputs.noise_seed = v.seed; break }
    }
  }

  // —— mapping 常规注入（_meta 未标记的字段继续走）——
  set(mapping.primaryModel, v.unet)
  set(mapping.lora, v.lora)
  set(mapping.clip, v.clip)
  set(mapping.vae, v.vae)
  set(mapping.negative, v.negative)
  set(mapping.width, v.width)
  set(mapping.height, v.height)

  if (mapping.lora && v.loraStrength !== undefined) {
    const inputs = wf[mapping.lora.node].inputs
    if ('strength' in inputs) inputs.strength = v.loraStrength
    if ('strength_model' in inputs) inputs.strength_model = v.loraStrength
  }

  if (mapping.sampler) {
    const inputs = wf[mapping.sampler.node].inputs
    if (v.steps !== undefined && 'steps' in inputs) inputs.steps = v.steps
    if (v.cfg !== undefined && 'cfg' in inputs) inputs.cfg = v.cfg
    if (v.seed !== undefined && 'seed' in inputs) inputs.seed = v.seed
  }

  if (mapping.refImage) {
    const imgs = refImages
    if (imgs.length > 0) wf[mapping.refImage.node].inputs[mapping.refImage.key] = imgs[0]
  }

  // 剔除纯前端节点（rgthree comparer 之类没有输出的）
  for (const [id, n] of Object.entries(wf)) {
    const ct = n.class_type
    if (ct.includes('Comparer') || ct.includes('Note') || ct.includes('PreviewAny')) delete wf[id]
  }
  pruneOrphans(wf, refImages.length)
  return wf
}

/** imihoo 画布同款孤儿剪枝：
 *  ① 参考图数量不足时空置的 ref_image 标记节点直接删除；
 *  ② 从输出节点反向遍历连线，不可达的非输出节点整链删除，避免 ComfyUI 报 FileNotFound */
function pruneOrphans(
  wf: Record<string, { inputs: Record<string, unknown>; class_type: string; _meta?: { title?: unknown } }>,
  refCount: number
): void {
  // ① 多余的 ref_image 标记节点（ref_image_03 存在但只传了 2 张图）
  const dead = new Set<string>()
  for (const [id, node] of Object.entries(wf)) {
    const title = typeof node._meta?.title === 'string' ? node._meta.title.trim().toLowerCase() : ''
    const m = /^ref_image_(\d{2})$/.exec(title)
    if (m && Number(m[1]) - 1 >= refCount) dead.add(id)
    else if (title === 'ref_image' && refCount === 0) dead.add(id)
  }

  // ② 反向可达：从输出节点出发沿连线回溯，能走到的都保留
  const isOutput = (ct: string): boolean =>
    ct.startsWith('SaveImage') || ct.startsWith('SaveVideo') || ct === 'PreviewImage' || ct === 'VHS_VideoCombine'
  const alive = new Set<string>()
  const queue = Object.entries(wf).filter(([, n]) => isOutput(n.class_type)).map(([id]) => id)
  // 槽位标记节点（first_frame/last_frame/seed/width/height/duration…）即使暂不可达也保留，
  // 避免剪掉即将被注入但还没连线的参数节点（ref_image 空置的已在 ① 判 dead）
  for (const [id, n] of Object.entries(wf)) {
    const t = typeof n._meta?.title === 'string' ? n._meta.title.trim().toLowerCase() : ''
    if (t !== '' && !dead.has(id)) alive.add(id)
  }
  while (queue.length) {
    const id = queue.pop() as string
    if (alive.has(id) || dead.has(id)) continue
    alive.add(id)
    for (const val of Object.values(wf[id].inputs ?? {})) {
      if (Array.isArray(val) && val.length === 2 && typeof val[0] === 'string' && wf[val[0]]) queue.push(val[0])
    }
  }

  // 不可达的非输出节点全部删除
  for (const [id, n] of Object.entries(wf)) {
    if (!alive.has(id) && !isOutput(n.class_type)) dead.add(id)
  }
  for (const id of dead) delete wf[id]
  // 清理指向已删节点的悬空连线
  for (const node of Object.values(wf)) {
    for (const [k, val] of Object.entries(node.inputs ?? {})) {
      if (Array.isArray(val) && val.length === 2 && typeof val[0] === 'string' && dead.has(val[0])) {
        delete node.inputs[k]
      }
    }
  }
}
