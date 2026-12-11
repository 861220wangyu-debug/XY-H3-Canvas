import { MOTION_PRESETS } from '../../lib/motions'

export interface EffectItem {
  id: string
  name: string
  author?: string
  /** 追加到提示词前 */
  prompt: string
  /** 缩略图渐变（三段色） */
  colors: [string, string, string]
  /** 可选：缩略图上的纹理风格 */
  texture?: 'grain' | 'dots' | 'scan' | 'raster' | 'glow' | 'none'
}

export interface EffectGroup {
  key: 'style' | 'color' | 'composition' | 'rhythm' | 'fx' | 'motion' | 'prompt' | 'shotSize' | 'cameraAngle' | 'lighting'
  label: string
  items: EffectItem[]
}

/** 运镜组（源自 imihoo 20 预设）：由 motions.ts 生成，仅视频节点可用 */
const MOTION_COLORS: Array<[string, string, string]> = [
  ['#0f1d26', '#2f5d70', '#a8c9d6'],
  ['#1a2530', '#557a8f', '#c9dbe6'],
  ['#10151c', '#3d5a7a', '#b8cde0'],
  ['#22262b', '#5b6b78', '#b9c6cf'],
  ['#1c2a1e', '#4a7a52', '#bfe0c2'],
  ['#2a1a12', '#b06a3b', '#f0d3b8'],
  ['#141c22', '#3b6b80', '#cfe6f0'],
  ['#1b1035', '#6d28d9', '#22d3ee'],
  ['#0c1b2a', '#155e75', '#38bdf8'],
  ['#2b2b2b', '#8a8f98', '#e8e4da'],
  ['#1f2937', '#7c3aed', '#c4b5fd'],
  ['#3b2a1e', '#d59a55', '#f2e3c6'],
  ['#0b0616', '#7c2bff', '#00f0ff'],
  ['#101828', '#7c3aed', '#fbbf24'],
  ['#12001f', '#ff2d95', '#00e5ff'],
  ['#0f1720', '#31657d', '#9fd0e0'],
  ['#1a1a24', '#4a4a6a', '#b0b0d0'],
  ['#111827', '#334155', '#60a5fa'],
  ['#2a0f14', '#a8232f', '#ffb3ba'],
  ['#0d2233', '#2f6f9e', '#a8d8f0']
]
const MOTION_GROUPS: EffectGroup[] = [
  {
    key: 'motion',
    label: '运镜',
    items: MOTION_PRESETS.map((m, i) => ({
      id: m.id,
      name: m.name,
      prompt: m.prompt,
      colors: MOTION_COLORS[i % MOTION_COLORS.length],
      texture: 'raster' as const
    }))
  }
]

export const EFFECT_GROUPS: EffectGroup[] = [
  {
    key: 'style',
    label: '风格',
    items: [
      { id: 'st-cinema', name: '电影感', prompt: 'cinematic lighting, film grain, shallow depth of field', colors: ['#1b2a3a', '#d97706', '#f8d9a0'], texture: 'grain' },
      { id: 'st-photo', name: '写实摄影', prompt: 'photorealistic, natural light, 85mm lens, high detail', colors: ['#2b2b2b', '#8a8f98', '#e8e4da'] },
      { id: 'st-jp', name: '日系清新', prompt: 'japanese soft light, pastel tones, airy atmosphere', colors: ['#dcefe6', '#f7d9d9', '#fff7e6'] },
      { id: 'st-cn', name: '国风', prompt: 'chinese traditional aesthetic, ink wash texture, elegant', colors: ['#101820', '#3f4d4a', '#c9b79c'], texture: 'grain' },
      { id: 'st-cyber', name: '赛博朋克', prompt: 'cyberpunk, neon rim light, wet reflections', colors: ['#0b0616', '#7c2bff', '#00f0ff'], texture: 'glow' },
      { id: 'st-film', name: '胶片', prompt: '35mm film look, halation, warm grain', colors: ['#3b2a1e', '#d59a55', '#f2e3c6'], texture: 'grain' },
      { id: 'st-3d', name: '3D 渲染', prompt: 'octane render, subsurface scattering, studio lighting', colors: ['#1b1f2a', '#5b8def', '#c9d8ff'], texture: 'glow' },
      { id: 'st-2d', name: '二维动画', prompt: '2d animation cel shading, clean lineart', colors: ['#f6e05e', '#4ecdc4', '#2d3348'] },
      { id: 'st-bw', name: '黑白纪实', prompt: 'black and white documentary photo, high contrast', colors: ['#0d0d0d', '#6b6b6b', '#e6e6e6'], texture: 'grain' }
    ]
  },
  {
    key: 'color',
    label: '配色',
    items: [
      { id: 'cl-low', name: '低饱和', prompt: 'desaturated color palette', colors: ['#8a8578', '#a9a396', '#cfcabd'] },
      { id: 'cl-warm', name: '暖色调', prompt: 'warm color grading, golden hour', colors: ['#7a2f10', '#e07a2f', '#ffd39b'] },
      { id: 'cl-cool', name: '冷色调', prompt: 'cool color grading, blue shadows', colors: ['#0d2233', '#2f6f9e', '#a8d8f0'] },
      { id: 'cl-contrast', name: '高对比', prompt: 'high contrast, deep blacks', colors: ['#000000', '#7f1d1d', '#ffffff'] },
      { id: 'cl-morandi', name: '莫兰迪', prompt: 'morandi muted palette', colors: ['#a9a29c', '#c8bdae', '#dfd8cd'] },
      { id: 'cl-neon', name: '霓虹', prompt: 'neon pink and cyan palette', colors: ['#12001f', '#ff2d95', '#00e5ff'], texture: 'glow' },
      { id: 'cl-bw', name: '黑白', prompt: 'monochrome', colors: ['#111111', '#666666', '#f2f2f2'] }
    ]
  },
  {
    key: 'composition',
    label: '构图',
    items: [
      { id: 'cp-center', name: '中心构图', prompt: 'centered composition', colors: ['#1c1c1c', '#4a5568', '#cbd5e0'] },
      { id: 'cp-thirds', name: '三分法', prompt: 'rule of thirds composition', colors: ['#1c1c1c', '#4a5568', '#cbd5e0'], texture: 'raster' },
      { id: 'cp-sym', name: '对称', prompt: 'symmetrical composition', colors: ['#141c22', '#3b6b80', '#cfe6f0'], texture: 'raster' },
      { id: 'cp-cu', name: '特写', prompt: 'close-up shot', colors: ['#2a1a12', '#b06a3b', '#f0d3b8'] },
      { id: 'cp-mid', name: '中景', prompt: 'medium shot', colors: ['#1a2530', '#557a8f', '#c9dbe6'] },
      { id: 'cp-wide', name: '大远景', prompt: 'wide establishing shot', colors: ['#0f1d26', '#2f5d70', '#a8c9d6'] },
      { id: 'cp-high', name: '俯拍', prompt: 'high angle top-down view', colors: ['#22262b', '#5b6b78', '#b9c6cf'] },
      { id: 'cp-low', name: '仰拍', prompt: 'low angle view', colors: ['#10151c', '#3d5a7a', '#b8cde0'] }
    ]
  },
  {
    key: 'rhythm',
    label: '节奏',
    items: [
      { id: 'rh-one', name: '一镜到底', prompt: 'one continuous take, no cuts', colors: ['#0f1720', '#31657d', '#9fd0e0'] },
      { id: 'rh-slow', name: '慢切', prompt: 'slow paced editing, long takes', colors: ['#1a1a24', '#4a4a6a', '#b0b0d0'] },
      { id: 'rh-fast', name: '快剪', prompt: 'fast cuts, rhythmic montage', colors: ['#2a0f14', '#a8232f', '#ffb3ba'], texture: 'scan' },
      { id: 'rh-beat', name: '卡点', prompt: 'beat-synced cuts', colors: ['#101010', '#00b3a4', '#7ef9e5'], texture: 'scan' }
    ]
  },
  {
    key: 'fx',
    label: '特效',
    items: [
      {
        id: 'fx-tear',
        name: '撕裂幕布',
        author: 'vibe fckuing',
        prompt: 'the background tears open like fabric, revealing a different world behind it, seamless transition, cinematic',
        colors: ['#8ea6b8', '#dfe9f0', '#5b7386'],
        texture: 'grain'
      },
      {
        id: 'fx-desktop',
        name: 'Windows桌面',
        author: 'vibe fckuing',
        prompt: 'the scene morphs into the classic rolling green hill wallpaper, blue sky with white clouds, wide shot',
        colors: ['#2f9e44', '#7bd389', '#3aa0ff']
      },
      {
        id: 'fx-shift',
        name: '瞬息万变',
        author: 'vibe fckuing',
        prompt: 'the environment shifts rapidly between city night and daytime, motion blur, dynamic transition',
        colors: ['#111827', '#334155', '#60a5fa'],
        texture: 'scan'
      },
      {
        id: 'fx-parallel',
        name: '平行宇宙',
        author: 'vibe fckuing',
        prompt: 'the same moment repeats with different outfits and colors, split screen feeling, parallel universe vibe',
        colors: ['#1b1035', '#6d28d9', '#22d3ee'],
        texture: 'glow'
      },
      {
        id: 'fx-food',
        name: '美食飞溅',
        author: 'vibe fckuing',
        prompt: 'food and drink splash toward the camera in slow motion, high speed photography, droplets frozen in air',
        colors: ['#4a1d0f', '#c2410c', '#fbbf24']
      },
      {
        id: 'fx-speed',
        name: '意外升格镜头',
        author: 'vibe fckuing',
        prompt: 'the camera unexpectedly switches to extreme slow motion at the peak moment, 240fps look',
        colors: ['#0c1b2a', '#155e75', '#38bdf8'],
        texture: 'scan'
      },
      {
        id: 'fx-glitch',
        name: '故障艺术',
        author: 'H3-Canvas',
        prompt: 'digital glitch, RGB channel split, datamosh artifacts, VHS distortion',
        colors: ['#0a0a0a', '#ff004c', '#00ffd0'],
        texture: 'scan'
      },
      {
        id: 'fx-double',
        name: '双重曝光',
        author: 'H3-Canvas',
        prompt: 'double exposure blend of two scenes, soft overlay, dreamy',
        colors: ['#1f2937', '#6b7280', '#e5e7eb'],
        texture: 'glow'
      },
      {
        id: 'fx-pixel',
        name: '像素化',
        author: 'H3-Canvas',
        prompt: 'pixel art style, 16-bit sprite aesthetic, limited palette',
        colors: ['#111827', '#7c3aed', '#34d399'],
        texture: 'dots'
      },
      {
        id: 'fx-trail',
        name: '慢门拖影',
        author: 'H3-Canvas',
        prompt: 'long exposure light trails, motion streaks, night city',
        colors: ['#05070d', '#1e3a8a', '#f472b6'],
        texture: 'scan'
      }
    ]
  },
  {
    key: 'prompt',
    label: '提示词',
    items: [
      {
        id: 'pr-talk',
        name: '人物口播',
        prompt:
          'Use <Picture 1> as the visual identity reference. One continuous cinematic medium shot, the same subject speaks directly to camera in Mandarin exactly once: <d>你的台词</d>. Natural lip sync, soft key light, shallow depth of field, no cuts, no subtitles.',
        colors: ['#1f2937', '#7c3aed', '#c4b5fd']
      },
      {
        id: 'pr-turn',
        name: '人物转身',
        prompt:
          'Use <Picture 1> as the appearance reference. The same subject stands still, slowly turns the head toward the camera and blinks once. Stable scale, natural ambience, continuous single shot.',
        colors: ['#1f2937', '#0ea5e9', '#bae6fd']
      },
      {
        id: 'pr-sheet',
        name: '角色定妆图',
        prompt:
          'Character sheet: full body front, 90 degree side and back view side by side, plus one large head-and-shoulders close-up. Plain light grey background, consistent outfit and hairstyle, even studio lighting, photorealistic.',
        colors: ['#2b2b2b', '#a1a1aa', '#f4f4f5']
      },
      {
        id: 'pr-empty',
        name: '空镜推近',
        prompt: 'Empty scene, slow dolly in, atmospheric haze, no people, cinematic lighting.',
        colors: ['#0f1a1f', '#39697a', '#bfe0ea']
      },
      {
        id: 'pr-trans',
        name: '场景转场',
        prompt: 'The camera moves through the space, lighting shifts from day to dusk, continuous take.',
        colors: ['#101828', '#7c3aed', '#fbbf24']
      },
      {
        id: 'pr-orbit',
        name: '产品环绕',
        prompt:
          'Product shot of the item in <Picture 1>, orbit around it, seamless dark background, soft studio reflections, macro detail, 8k.',
        colors: ['#0b0b0d', '#3f3f46', '#e4e4e7']
      },
      {
        id: 'pr-macro',
        name: '产品特写',
        prompt: 'Extreme close-up of the product surface texture, raking light, shallow depth of field.',
        colors: ['#141414', '#52525b', '#d4d4d8']
      },
      {
        id: 'pr-portrait',
        name: '人像摄影',
        prompt: 'Editorial portrait, soft window light, 85mm f1.4, natural skin texture, muted background.',
        colors: ['#2a1f1a', '#a16207', '#fde68a']
      }
    ]
  },
  // 运镜组接在这里：之前 MOTION_GROUPS 定义了却没挂进 EFFECT_GROUPS，
  // 导致素材广场根本没有「运镜」标签页，20 个运镜预设无法从广场选取。
  ...MOTION_GROUPS
]

/** 相机运动（不进素材广场 tab，只给节点胶囊用） */
export const CAMERA_ITEMS: EffectItem[] = [
  { id: 'cam-in', name: '推', prompt: 'slow dolly in', colors: ['#101820', '#2f6f9e', '#a8d8f0'] },
  { id: 'cam-out', name: '拉', prompt: 'slow dolly out', colors: ['#101820', '#2f6f9e', '#d6e9f5'] },
  { id: 'cam-pan', name: '摇', prompt: 'pan across the scene', colors: ['#141c22', '#3b6b80', '#cfe6f0'] },
  { id: 'cam-track', name: '移', prompt: 'lateral tracking move', colors: ['#151a24', '#44618c', '#c7d8ee'] },
  { id: 'cam-follow', name: '跟', prompt: 'follow shot behind the subject', colors: ['#1a1420', '#5b3a7a', '#dcc6f0'] },
  { id: 'cam-orbit', name: '环绕', prompt: 'orbit around the subject', colors: ['#101c18', '#2f7a5e', '#c2ead8'] },
  { id: 'cam-hand', name: '手持', prompt: 'handheld camera with slight shake', colors: ['#201a14', '#7a5b3a', '#e6d3b8'] },
  { id: 'cam-static', name: '固定', prompt: 'locked off static camera', colors: ['#16181c', '#4a4f57', '#c9ccd1'] }
]

/**
 * LibTV 接受词表里 TWY 侧缺的三组：景别 / 角度 / 光影。
 * 口径来源：LibTV i18n（shotSizeCloseup 特写 … lightingSilhouette 剪影），
 * 移植成 H3 能吃的英文摄影短语，跟现有 风格/配色/构图 一样按名字匹配进前缀。
 * 这三组不进素材广场 tab（宽高比不同），只挂在节点设置里当胶囊。
 */
export const SHOT_SIZE_ITEMS: EffectItem[] = [
  { id: 'ss-closeup', name: '特写', prompt: 'close-up shot, face fills the frame', colors: ['#2a1a12', '#b06a3b', '#f0d3b8'] },
  { id: 'ss-close', name: '近景', prompt: 'close shot, head and shoulders', colors: ['#2b2118', '#8a6a3f', '#e8d3b4'] },
  { id: 'ss-medium', name: '中景', prompt: 'medium shot, waist up', colors: ['#1a2530', '#557a8f', '#c9dbe6'] },
  { id: 'ss-full', name: '全景', prompt: 'full shot, entire body in frame', colors: ['#141c22', '#3b6b80', '#cfe6f0'] },
  { id: 'ss-long', name: '远景', prompt: 'long shot, subject small in a wide environment', colors: ['#0f1d26', '#2f5d70', '#a8c9d6'] }
]

export const CAMERA_ANGLE_ITEMS: EffectItem[] = [
  { id: 'ca-level', name: '平视', prompt: 'eye-level angle', colors: ['#1c1c1c', '#4a5568', '#cbd5e0'] },
  { id: 'ca-bird', name: '俯视', prompt: 'high angle looking down', colors: ['#151a24', '#44618c', '#c7d8ee'] },
  { id: 'ca-worm', name: '仰视', prompt: 'low angle looking up', colors: ['#10151c', '#3d5a7a', '#b8cde0'] },
  { id: 'ca-over', name: '过肩', prompt: 'over-the-shoulder shot', colors: ['#1f1a24', '#6a4a7a', '#dcc6f0'] }
]

export const LIGHTING_ITEMS: EffectItem[] = [
  { id: 'li-natural', name: '自然光', prompt: 'natural daylight', colors: ['#dfeaf2', '#b8cdda', '#f4f8fa'] },
  { id: 'li-warm', name: '暖光', prompt: 'warm golden light', colors: ['#7a2f10', '#e07a2f', '#ffd39b'] },
  { id: 'li-cool', name: '冷光', prompt: 'cool blue light', colors: ['#0d2233', '#2f6f9e', '#a8d8f0'] },
  { id: 'li-back', name: '逆光', prompt: 'backlit, rim light on the subject', colors: ['#221a12', '#c07a3a', '#ffe3b8'] },
  { id: 'li-silhouette', name: '剪影', prompt: 'silhouette against a bright background', colors: ['#05070d', '#2a3140', '#f0b060'] }
]

/** 节点设置里的三组扩展（不参与素材广场 tab 列表） */
export const NODE_EXTRA_GROUPS: Array<{ key: 'shotSize' | 'cameraAngle' | 'lighting'; label: string; items: EffectItem[] }> = [
  { key: 'shotSize', label: '景别', items: SHOT_SIZE_ITEMS },
  { key: 'cameraAngle', label: '角度', items: CAMERA_ANGLE_ITEMS },
  { key: 'lighting', label: '光影', items: LIGHTING_ITEMS }
]

export function findEffect(id: string): EffectItem | undefined {
  for (const g of EFFECT_GROUPS) {
    const hit = g.items.find((i) => i.id === id)
    if (hit) return hit
  }
  for (const g of NODE_EXTRA_GROUPS) {
    const hit = g.items.find((i) => i.id === id)
    if (hit) return hit
  }
  return CAMERA_ITEMS.find((i) => i.id === id)
}

export function findEffectByName(name: string): EffectItem | undefined {
  for (const g of EFFECT_GROUPS) {
    const hit = g.items.find((i) => i.name === name)
    if (hit) return hit
  }
  for (const g of NODE_EXTRA_GROUPS) {
    const hit = g.items.find((i) => i.name === name)
    if (hit) return hit
  }
  return CAMERA_ITEMS.find((i) => i.name === name)
}

export function groupOf(id: string): EffectGroup | undefined {
  return EFFECT_GROUPS.find((g) => g.items.some((i) => i.id === id))
}
