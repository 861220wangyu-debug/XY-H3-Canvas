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
      { id: 'st-cinema', name: '电影感', prompt: 'Cinematic feature-film image. Anamorphic 40mm at T2.0, shallow focus with creamy falloff; single motivated key light from 45 degrees camera-left, cool grey-blue fill at quarter strength, warm practical rim separating subject from background. Gentle halation on specular highlights, fine 35mm grain, teal-and-amber grade with lifted blacks and rolled-off highlights, natural skin texture, no digital sharpening.', colors: ['#1b2a3a', '#d97706', '#f8d9a0'], texture: 'grain' },
      { id: 'st-photo', name: '写实摄影', prompt: 'Photorealistic editorial photograph. 85mm at f/1.8, natural window light from the side falling off into a muted interior background; true-to-life skin with visible pores and fine vellus hair, accurate 5600K white balance, subtle film-like contrast, restrained saturation, no beauty retouching, no HDR look.', colors: ['#2b2b2b', '#8a8f98', '#e8e4da'] },
      { id: 'st-jp', name: '日系清新', prompt: 'Japanese natural-light photography. 50mm at f/2, overcast sky acting as a giant softbox, delicate highlights and very low contrast; pastel palette of pale mint, blush and cream, airy haze in the background, slight lens bloom, highlights gently overexposed, clean bare skin with minimal makeup.', colors: ['#dcefe6', '#f7d9d9', '#fff7e6'] },
      { id: 'st-cn', name: '国风', prompt: 'Chinese classical aesthetic. Ink-wash atmosphere with visible paper texture and muted mineral pigments (indigo, cinnabar, ochre); diffuse directional light raking across silk and hair, shallow depth of field, mist softening the background, restrained contrast, scholarly calm, no neon and no modern signage.', colors: ['#101820', '#3f4d4a', '#c9b79c'], texture: 'grain' },
      { id: 'st-cyber', name: '赛博朋克', prompt: 'Cyberpunk night street. Magenta and cyan neon are the only light sources, wet asphalt and puddles mirroring every sign, volumetric haze catching the beams; magenta key from screen-left with cyan rim from behind, high contrast with deep but tinted shadows, anamorphic flares, faint chromatic aberration at the edges, fine grain.', colors: ['#0b0616', '#7c2bff', '#00f0ff'], texture: 'glow' },
      { id: 'st-film', name: '胶片', prompt: 'Shot on 35mm motion-picture film. Warm Kodak-style stock, visible halation around windows and practicals, organic grain that thickens in the shadows, slightly soft focus with gentle lens breathing; honey-warm highlights, milky green-brown shadows, low micro-contrast, gentle highlight rolloff, no digital clarity.', colors: ['#3b2a1e', '#d59a55', '#f2e3c6'], texture: 'grain' },
      { id: 'st-3d', name: '3D 渲染', prompt: 'Photoreal 3D render. Path-traced look with a large soft area key plus two rim strips, subtle subsurface scattering in skin, accurate Fresnel on every surface; clean contact shadows, HDRI environment reflections, physically plausible depth of field, zero plastic or waxy sheen.', colors: ['#1b1f2a', '#5b8def', '#c9d8ff'], texture: 'glow' },
      { id: 'st-2d', name: '二维动画', prompt: 'Hand-drawn 2D animation cel. Clean confident lineart with varying line weight, flat colour fills with one hard shadow tone per shape, painterly background plate; limited palette, deliberate brush texture in the scenery, no gradients on characters, no 3D shading, subtle paper grain.', colors: ['#f6e05e', '#4ecdc4', '#2d3348'] },
      { id: 'st-bw', name: '黑白纪实', prompt: 'Black-and-white documentary photograph. Tri-X style tonal range, hard directional daylight or a single bare bulb, deep blacks that still hold shadow detail, bright specular highlights; grain visible in the midtones, no colour cast, no digital clarity boost, candid unposed framing.', colors: ['#0d0d0d', '#6b6b6b', '#e6e6e6'], texture: 'grain' }
    ]
  },
  {
    key: 'color',
    label: '配色',
    items: [
      { id: 'cl-low', name: '低饱和', prompt: 'Muted desaturated grade: overall saturation pulled to roughly 60 percent, chroma rolled off in the highlights, cool grey-green midtones, skin kept subtly warm so faces never go grey; low contrast with soft open blacks, no colour pop, restrained editorial mood.', colors: ['#8a8578', '#a9a396', '#cfcabd'] },
      { id: 'cl-warm', name: '暖色调', prompt: 'Warm golden grade: amber-honey highlights, skin pushed toward peach, shadows lifted into warm brown rather than black, soft golden bloom around practicals, white balance near 3200K; keep the contrast gentle and avoid the orange-and-teal cliche.', colors: ['#7a2f10', '#e07a2f', '#ffd39b'] },
      { id: 'cl-cool', name: '冷色调', prompt: 'Cool blue grade: steel-blue shadows, slightly cyan highlights, white balance near 7000K, skin kept neutral so it stays believable; low saturation through the midtones, crisp but not harsh contrast, faint blue atmospheric haze in the far background.', colors: ['#0d2233', '#2f6f9e', '#a8d8f0'] },
      { id: 'cl-contrast', name: '高对比', prompt: 'High-contrast grade: true blacks crushed just at the toe, bright clipped speculars, a steep S-curve through the midtones; driven by one hard light source, strong graphic shadow shapes, minimal fill, faint halation on the brightest edges, no lifted blacks.', colors: ['#000000', '#7f1d1d', '#ffffff'] },
      { id: 'cl-morandi', name: '莫兰迪', prompt: 'Morandi palette: dusted beige, sage and clay, extremely low saturation and low contrast, the whole frame wrapped in a soft grey veil; diffuse window light, no pure white and no pure black, matte fabric textures, quiet still-life calm.', colors: ['#a9a29c', '#c8bdae', '#dfd8cd'] },
      { id: 'cl-neon', name: '霓虹', prompt: 'Neon palette: electric magenta and cyan as the dominant accents against near-black surroundings, coloured bounce light on every surface, wet reflections doubling each source, slight bloom and chromatic fringing; shadows stay deep but tinted, no daylight anywhere.', colors: ['#12001f', '#ff2d95', '#00e5ff'], texture: 'glow' },
      { id: 'cl-bw', name: '黑白', prompt: 'Monochrome grade: pure greyscale with a long tonal ramp, deep black background, luminous mid-grey skin, controlled specular highlights; mild film grain, no sepia tint, no split-toning, print-like density.', colors: ['#111111', '#666666', '#f2f2f2'] }
    ]
  },
  {
    key: 'composition',
    label: '构图',
    items: [
      { id: 'cp-center', name: '中心构图', prompt: 'Dead-centre composition: subject locked on the exact optical axis, symmetrical negative space on both sides, horizon perfectly level, 50mm perspective with no converging verticals; the frame reads as a formal portrait with nothing competing at the edges.', colors: ['#1c1c1c', '#4a5568', '#cbd5e0'] },
      { id: 'cp-thirds', name: '三分法', prompt: 'Rule-of-thirds composition: subjects eyes on the upper-third intersection, body mass on the right vertical third, horizon on the lower third line; foreground and background layered across the empty third, 35mm wide-normal perspective.', colors: ['#1c1c1c', '#4a5568', '#cbd5e0'], texture: 'raster' },
      { id: 'cp-sym', name: '对称', prompt: 'Perfect bilateral symmetry: mirrored architecture or a reflection plane splitting the frame down the middle, vanishing point on the centre line, level horizon, wide lens with corrected verticals; identical light and detail on both halves.', colors: ['#141c22', '#3b6b80', '#cfe6f0'], texture: 'raster' },
      { id: 'cp-cu', name: '特写', prompt: 'Close-up: the face fills roughly 70 percent of the frame height, eyes on the upper third, 85mm at T2 with the background melted into soft shapes; clear catchlights, skin texture and fine hair readable, no cropping through the chin.', colors: ['#2a1a12', '#b06a3b', '#f0d3b8'] },
      { id: 'cp-mid', name: '中景', prompt: 'Medium shot: framed from mid-thigh to just above the head, 50mm at T2.8, subject occupying the centre third with clean headroom; hands and posture readable, background compressed but still recognisable.', colors: ['#1a2530', '#557a8f', '#c9dbe6'] },
      { id: 'cp-wide', name: '大远景', prompt: 'Wide establishing shot: subject small in the lower third of a vast environment, 24mm deep focus with everything from foreground to distant horizon sharp; strong scale contrast, atmospheric layering, sky filling the upper half.', colors: ['#0f1d26', '#2f5d70', '#a8c9d6'] },
      { id: 'cp-high', name: '俯拍', prompt: 'High-angle top-down view: camera 60 to 80 degrees above the subject looking straight down, the face turned up to the lens, ground plane filling the frame with readable texture and geometry; strong foreshortening, no horizon line.', colors: ['#22262b', '#5b6b78', '#b9c6cf'] },
      { id: 'cp-low', name: '仰拍', prompt: 'Low-angle view: camera below waist height looking up, converging verticals, subject looming against sky or ceiling, wide lens exaggerating scale; underside of chin and clothing catching light, dramatic upward perspective.', colors: ['#10151c', '#3d5a7a', '#b8cde0'] }
    ]
  },
  {
    key: 'rhythm',
    label: '节奏',
    items: [
      { id: 'rh-one', name: '一镜到底', prompt: 'Single continuous take with no cuts: the camera performs one unbroken choreographed move from establishing framing to a held final composition, real occlusion and parallax carrying every transition; consistent axis, lighting and subject position throughout, stable stop at the end.', colors: ['#0f1720', '#31657d', '#9fd0e0'] },
      { id: 'rh-slow', name: '慢切', prompt: 'Slow-burn pacing: long held takes with minimal camera movement, action unfolding in real time with generous pauses before and after each beat; the frame breathes, nothing is rushed, cuts land only after the emotion has settled.', colors: ['#1a1a24', '#4a4a6a', '#b0b0d0'] },
      { id: 'rh-fast', name: '快剪', prompt: 'Fast rhythmic cutting: short punchy shots of 0.5 to 1.5 seconds, each cut landing on a beat, match-on-action and whip transitions between them; constant forward momentum, camera moves stay short and decisive, no shot overstays.', colors: ['#2a0f14', '#a8232f', '#ffb3ba'], texture: 'scan' },
      { id: 'rh-beat', name: '卡点', prompt: 'Beat-synced editing: every cut lands exactly on the musical downbeat, motion direction carries across the cut, speed ramps accelerate into each beat and release after it; visual rhythm locked to the track, accents hitting on the kick.', colors: ['#101010', '#00b3a4', '#7ef9e5'], texture: 'scan' }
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
        prompt: 'The background tears open like fabric: a ragged vertical rip widens across the frame revealing a different world behind it, thread-like frayed edges, the light spilling through the opening is a different colour temperature than the foreground; single continuous take, physically believable tearing, cinematic.',
        colors: ['#8ea6b8', '#dfe9f0', '#5b7386'],
        texture: 'grain'
      },
      {
        id: 'fx-desktop',
        name: 'Windows桌面',
        author: 'vibe fckuing',
        prompt: 'The scene dissolves into the classic rolling green hill wallpaper: real depth flattens into a sky-blue and grass-green panorama with soft cumulus clouds, the edges of the real set curling and fading into the image; wide shot, seamless transition, no hard boundary.',
        colors: ['#2f9e44', '#7bd389', '#3aa0ff']
      },
      {
        id: 'fx-shift',
        name: '瞬息万变',
        author: 'vibe fckuing',
        prompt: 'Rapid environment shift: the same street flickers between neon night and bright daylight within a few frames, motion blur smearing the transition, light colour and shadow direction flipping with it; the subject stays anchored while the world strobes around them.',
        colors: ['#111827', '#334155', '#60a5fa'],
        texture: 'scan'
      },
      {
        id: 'fx-parallel',
        name: '平行宇宙',
        author: 'vibe fckuing',
        prompt: 'Parallel-universe doubling: the same moment plays out twice with different outfits and colour grades, the two versions sliding past each other along a soft feathered seam, both in perfect sync; dreamlike, no hard frame division, no caption.',
        colors: ['#1b1035', '#6d28d9', '#22d3ee'],
        texture: 'glow'
      },
      {
        id: 'fx-food',
        name: '美食飞溅',
        author: 'vibe fckuing',
        prompt: 'Food and drink exploding toward the lens in slow motion: coffee arcing out of a cup, berries and crumbs suspended mid-air, droplets frozen with crisp specular highlights; high-speed flash lighting, dark background, macro detail, commercial food-ad finish.',
        colors: ['#4a1d0f', '#c2410c', '#fbbf24']
      },
      {
        id: 'fx-speed',
        name: '意外升格镜头',
        author: 'vibe fckuing',
        prompt: 'Unexpected speed ramp: normal motion suddenly drops into extreme slow motion at the peak of the action, 240fps clarity on the frozen instant while the background keeps drifting, then snaps back to real time; the transition is smooth with no frame jumps.',
        colors: ['#0c1b2a', '#155e75', '#38bdf8'],
        texture: 'scan'
      },
      {
        id: 'fx-glitch',
        name: '故障艺术',
        author: 'H3-Canvas',
        prompt: 'Digital glitch: RGB channel separation, horizontal datamosh smearing, blocky compression artefacts crawling through the frame, VHS tracking lines rolling upward; the subject silhouette stays readable beneath the corruption, harsh contrast, no clean areas left.',
        colors: ['#0a0a0a', '#ff004c', '#00ffd0'],
        texture: 'scan'
      },
      {
        id: 'fx-double',
        name: '双重曝光',
        author: 'H3-Canvas',
        prompt: 'Double exposure: two scenes blended with soft-light logic, a portrait silhouette filled with a second landscape, feathered organic edges, density building where the two overlap; monochrome-leaning, dreamy, no hard masks or cut-out lines.',
        colors: ['#1f2937', '#6b7280', '#e5e7eb'],
        texture: 'glow'
      },
      {
        id: 'fx-pixel',
        name: '像素化',
        author: 'H3-Canvas',
        prompt: '16-bit pixel art: chunky square pixels at roughly 96-pixel sprite height, limited 24-colour palette, ordered dithering in the gradients, hard-edged shading with no anti-aliasing; retro console screenshot framing, crisp readable silhouettes.',
        colors: ['#111827', '#7c3aed', '#34d399'],
        texture: 'dots'
      },
      {
        id: 'fx-trail',
        name: '慢门拖影',
        author: 'H3-Canvas',
        prompt: 'Long exposure light trails: a 2-second shutter dragging every light source into continuous streaks, the subject crisp where they held still and ghosted where they moved; night city, deep blacks, saturated red and cyan trails, no camera shake.',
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
          'Use <Picture 1> as the visual identity reference. One continuous cinematic medium shot at 50mm T2.8, the same subject speaks directly to camera in Mandarin exactly once: <d>你的台词</d>. Soft key light at 45 degrees with a gentle rim on the hair, shallow depth of field and a clean background; natural lip sync and micro-expressions, stable framing, no cuts, no subtitles, no overlay text.',
        colors: ['#1f2937', '#7c3aed', '#c4b5fd']
      },
      {
        id: 'pr-turn',
        name: '人物转身',
        prompt:
          'Use <Picture 1> as the appearance reference. Locked-off medium close-up: the same subject stands still, slowly turns the head toward the lens and blinks once; consistent scale and lighting, soft key with a subtle rim, natural room ambience, continuous single shot, no zoom, no cuts.',
        colors: ['#1f2937', '#0ea5e9', '#bae6fd']
      },
      {
        id: 'pr-sheet',
        name: '角色定妆图',
        prompt:
          'Character reference sheet: full-body front, 90-degree profile and back view standing side by side at identical scale and lighting, plus one large head-and-shoulders close-up; plain light-grey seamless background, even soft studio light from both sides, consistent outfit, hairstyle and skin tone across every view, photorealistic, no props.',
        colors: ['#2b2b2b', '#a1a1aa', '#f4f4f5']
      },
      {
        id: 'pr-empty',
        name: '空镜推近',
        prompt: 'Empty atmospheric scene with no people: slow dolly in at 35mm, volumetric haze drifting through the space, dust motes catching a single shaft of light, deep layered depth; cinematic contrast, muted grade, ambient stillness.',
        colors: ['#0f1a1f', '#39697a', '#bfe0ea']
      },
      {
        id: 'pr-trans',
        name: '场景转场',
        prompt: 'The camera moves continuously through the space as the lighting shifts from bright day to deep dusk, shadows lengthening while practicals switch on mid-move; single take with no cut, exposure adapting smoothly, colour temperature sliding from 5600K to 2800K.',
        colors: ['#101828', '#7c3aed', '#fbbf24']
      },
      {
        id: 'pr-orbit',
        name: '产品环绕',
        prompt:
          'Product shot of the item in <Picture 1>: the camera orbits 180 degrees around it at macro distance on a seamless dark background, two soft strip lights raking the surface plus a subtle reflection card; crisp edge highlights, true material response, shallow focus on the logo, 8k commercial finish.',
        colors: ['#0b0b0d', '#3f3f46', '#e4e4e7']
      },
      {
        id: 'pr-macro',
        name: '产品特写',
        prompt: 'Extreme macro of the product surface: 100mm macro at f/4, raking light revealing micro-texture and machining marks, a narrow band of focus with creamy falloff, controlled specular highlights on a dark background, dust-free flawless finish.',
        colors: ['#141414', '#52525b', '#d4d4d8']
      },
      {
        id: 'pr-portrait',
        name: '人像摄影',
        prompt: 'Editorial portrait: 85mm at f/1.4, soft window light from camera-right with a white bounce card filling the shadow side, real skin texture with no retouching, muted neutral background falling away, calm direct gaze, gentle contrast.',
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
  { id: 'cam-in', name: '推', prompt: 'Slow dolly in along the optical axis at constant speed, the subject growing steadily in frame while the background compresses; optical move, not a zoom.', colors: ['#101820', '#2f6f9e', '#a8d8f0'] },
  { id: 'cam-out', name: '拉', prompt: 'Slow dolly out along the optical axis, the subject shrinking as the surrounding space is revealed, steady speed with a settled final composition.', colors: ['#101820', '#2f6f9e', '#d6e9f5'] },
  { id: 'cam-pan', name: '摇', prompt: 'Level pan across the scene from a fixed position at constant angular speed, motion blur forming only at the frame edges.', colors: ['#141c22', '#3b6b80', '#cfe6f0'] },
  { id: 'cam-track', name: '移', prompt: 'Lateral tracking move on a parallel rail, camera height and focal length fixed, foreground sweeping past to reveal parallax.', colors: ['#151a24', '#44618c', '#c7d8ee'] },
  { id: 'cam-follow', name: '跟', prompt: 'Follow shot from behind the subject at walking pace, matching their speed with a slight handheld float and consistent distance.', colors: ['#1a1420', '#5b3a7a', '#dcc6f0'] },
  { id: 'cam-orbit', name: '环绕', prompt: 'Smooth orbit around the subject at constant radius and height, the background rotating with true parallax, no change in focal length.', colors: ['#101c18', '#2f7a5e', '#c2ead8'] },
  { id: 'cam-hand', name: '手持', prompt: 'Handheld camera with low-amplitude organic shake tied to breathing and footsteps, the subject still readable, horizon never over-rolling.', colors: ['#201a14', '#7a5b3a', '#e6d3b8'] },
  { id: 'cam-static', name: '固定', prompt: 'Locked-off static camera on a tripod, absolutely no movement, the action playing out entirely within the fixed frame.', colors: ['#16181c', '#4a4f57', '#c9ccd1'] }
]

/**
 * LibTV 接受词表里 TWY 侧缺的三组：景别 / 角度 / 光影。
 * 口径来源：LibTV i18n（shotSizeCloseup 特写 … lightingSilhouette 剪影），
 * 移植成 H3 能吃的英文摄影短语，跟现有 风格/配色/构图 一样按名字匹配进前缀。
 * 这三组不进素材广场 tab（宽高比不同），只挂在节点设置里当胶囊。
 */
export const SHOT_SIZE_ITEMS: EffectItem[] = [
  { id: 'ss-closeup', name: '特写', prompt: 'Extreme close-up: eyes and mouth fill the frame, 100mm at T2, focus locked on the near iris, skin texture and individual lashes readable, background fully abstract.', colors: ['#2a1a12', '#b06a3b', '#f0d3b8'] },
  { id: 'ss-close', name: '近景', prompt: 'Close shot: head and shoulders, the top of the frame just above the hair, 85mm at T2, background softly compressed into clean shapes.', colors: ['#2b2118', '#8a6a3f', '#e8d3b4'] },
  { id: 'ss-medium', name: '中景', prompt: 'Medium shot: waist up, framed from mid-torso to just above the head, 50mm at T2.8, natural perspective with readable posture and hands.', colors: ['#1a2530', '#557a8f', '#c9dbe6'] },
  { id: 'ss-full', name: '全景', prompt: 'Full shot: the entire body inside the frame with a small margin above the head and below the feet, 35mm at f/4, environment visible around the subject.', colors: ['#141c22', '#3b6b80', '#cfe6f0'] },
  { id: 'ss-long', name: '远景', prompt: 'Long shot: the subject small within a wide environment, 24mm deep focus, landscape and architecture dominating the frame, atmospheric layering between planes.', colors: ['#0f1d26', '#2f5d70', '#a8c9d6'] }
]

export const CAMERA_ANGLE_ITEMS: EffectItem[] = [
  { id: 'ca-level', name: '平视', prompt: 'Eye-level angle: camera exactly at the subject eye height, horizon level, neutral perspective, no tilt.', colors: ['#1c1c1c', '#4a5568', '#cbd5e0'] },
  { id: 'ca-bird', name: '俯视', prompt: 'High angle: camera 45 degrees above looking down at the subject, ground plane visible, the subject compressed against the floor.', colors: ['#151a24', '#44618c', '#c7d8ee'] },
  { id: 'ca-worm', name: '仰视', prompt: 'Low angle: camera near ground level looking up, converging verticals, the subject towering against the sky.', colors: ['#10151c', '#3d5a7a', '#b8cde0'] },
  { id: 'ca-over', name: '过肩', prompt: 'Over-the-shoulder shot: foreground shoulder and head soft in the near corner, the subject face sharp beyond it, 50mm at T2, strong depth layering.', colors: ['#1f1a24', '#6a4a7a', '#dcc6f0'] }
]

export const LIGHTING_ITEMS: EffectItem[] = [
  { id: 'li-natural', name: '自然光', prompt: 'Natural daylight: soft overcast key from a large sky source, gentle shadow transitions, neutral 5500K white balance, no artificial fill.', colors: ['#dfeaf2', '#b8cdda', '#f4f8fa'] },
  { id: 'li-warm', name: '暖光', prompt: 'Warm key light: golden 3200K source from camera-left, amber bounce filling the shadow side, warm practical highlights glowing in the background.', colors: ['#7a2f10', '#e07a2f', '#ffd39b'] },
  { id: 'li-cool', name: '冷光', prompt: 'Cool light: blue 7000K key with a cyan rim, cold shadows, no warm tones anywhere in the frame, crisp clean separation.', colors: ['#0d2233', '#2f6f9e', '#a8d8f0'] },
  { id: 'li-back', name: '逆光', prompt: 'Backlight: a strong source behind the subject drawing a bright rim along hair and shoulders, the face held by soft reflected fill, atmospheric haze glowing around the silhouette.', colors: ['#221a12', '#c07a3a', '#ffe3b8'] },
  { id: 'li-silhouette', name: '剪影', prompt: 'Silhouette: the subject rendered as a near-black shape against a bright background, no facial detail, clean contour line, strong tonal separation.', colors: ['#05070d', '#2a3140', '#f0b060'] }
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
