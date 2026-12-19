export interface PresetOption {
  label: string
  /** 选中后追加到提示词前缀 */
  prompt: string
}

import { findEffectByName } from './effects'

export const STYLE_PRESETS: PresetOption[] = [
  { label: '电影感', prompt: 'cinematic lighting, film grain, shallow depth of field' },
  { label: '写实摄影', prompt: 'photorealistic, natural light, 85mm lens, high detail' },
  { label: '日系清新', prompt: 'japanese soft light, pastel tones, airy atmosphere' },
  { label: '国风', prompt: 'chinese traditional aesthetic, ink wash texture, elegant' },
  { label: '赛博朋克', prompt: 'cyberpunk, neon rim light, wet reflections' },
  { label: '胶片', prompt: '35mm film look, halation, warm grain' },
  { label: '3D 渲染', prompt: 'octane render, subsurface scattering, studio lighting' },
  { label: '二维动画', prompt: '2d animation cel shading, clean lineart' },
  { label: '黑白纪实', prompt: 'black and white documentary photo, high contrast' }
]

export const COLOR_PRESETS: PresetOption[] = [
  { label: '低饱和', prompt: 'desaturated color palette' },
  { label: '暖色调', prompt: 'warm color grading, golden hour' },
  { label: '冷色调', prompt: 'cool color grading, blue shadows' },
  { label: '高对比', prompt: 'high contrast, deep blacks' },
  { label: '莫兰迪', prompt: 'morandi muted palette' },
  { label: '霓虹', prompt: 'neon pink and cyan palette' },
  { label: '黑白', prompt: 'monochrome' }
]

export const COMPOSITION_PRESETS: PresetOption[] = [
  { label: '中心构图', prompt: 'centered composition' },
  { label: '三分法', prompt: 'rule of thirds composition' },
  { label: '对称', prompt: 'symmetrical composition' },
  { label: '特写', prompt: 'close-up shot' },
  { label: '中景', prompt: 'medium shot' },
  { label: '大远景', prompt: 'wide establishing shot' },
  { label: '俯拍', prompt: 'high angle top-down view' },
  { label: '仰拍', prompt: 'low angle view' }
]

export const RHYTHM_PRESETS: PresetOption[] = [
  { label: '一镜到底', prompt: 'one continuous take, no cuts' },
  { label: '慢切', prompt: 'slow paced editing, long takes' },
  { label: '快剪', prompt: 'fast cuts, rhythmic montage' },
  { label: '卡点', prompt: 'beat-synced cuts' }
]

export const CAMERA_PRESETS: PresetOption[] = [
  { label: '推', prompt: 'slow dolly in' },
  { label: '拉', prompt: 'slow dolly out' },
  { label: '摇', prompt: 'pan across the scene' },
  { label: '移', prompt: 'lateral tracking move' },
  { label: '跟', prompt: 'follow shot behind the subject' },
  { label: '环绕', prompt: 'orbit around the subject' },
  { label: '手持', prompt: 'handheld camera with slight shake' },
  { label: '固定', prompt: 'locked off static camera' }
]

export const PROMPT_PRESETS: Array<{ group: string; items: Array<{ label: string; prompt: string }> }> = [
  {
    group: '人物',
    items: [
      {
        label: '人物口播',
        prompt:
          'Use <Picture 1> as the visual identity reference. One continuous cinematic medium shot, the same subject speaks directly to camera in Mandarin exactly once: <d>你的台词</d>. Natural lip sync, soft key light, shallow depth of field, no cuts, no subtitles.'
      },
      {
        label: '人物转身',
        prompt:
          'Use <Picture 1> as the appearance reference. The same subject stands still, slowly turns the head toward the camera and blinks once. Stable scale, natural ambience, continuous single shot.'
      },
      {
        label: '角色定妆图',
        prompt:
          'Character sheet of the person in <Picture 1>: full body front, 90 degree side and back view side by side, plus one large head-and-shoulders close-up. Plain light grey background, consistent outfit and hairstyle, even studio lighting, photorealistic.'
      }
    ]
  },
  {
    group: '场景',
    items: [
      { label: '空镜推近', prompt: 'Empty scene, slow dolly in, atmospheric haze, no people, cinematic lighting.' },
      { label: '场景转场', prompt: 'The camera moves through the space, lighting shifts from day to dusk, continuous take.' }
    ]
  },
  {
    group: '商品',
    items: [
      {
        label: '产品环绕',
        prompt:
          'Product shot of the item in <Picture 1>, orbit around it, seamless dark background, soft studio reflections, macro detail, 8k.'
      },
      { label: '产品特写', prompt: 'Extreme close-up of the product surface texture, raking light, shallow depth of field.' }
    ]
  }
]

export const RATIOS = ['16:9', '9:16', '4:3', '3:4', '1:1', '21:9']
export const IMAGE_SIZES = ['1K', '2K', '4K']
export const IMAGE_COUNTS = ['1张', '2张', '3张', '4张']
export const VIDEO_MODES = ['文生视频', '参考生视频', '首帧生视频', '首尾帧生视频']
export const VIDEO_RES = ['Auto', '480P', '720P', '1080P']
export const VIDEO_LENS = ['3s', '5s', '8s', '10s', '15s']
export const VIDEO_COUNTS = ['1个', '2个', '3个', '4个']

export const RATIO_TO_ASPECT: Record<string, string> = {
  '16:9': '16:9 (Widescreen)',
  '9:16': '9:16 (Portrait)',
  '4:3': '4:3 (Standard)',
  '3:4': '3:4 (Portrait)',
  '1:1': '1:1 (Square)',
  '21:9': '21:9 (Cinematic)'
}

export const RATIO_TO_WH: Record<string, [number, number]> = {
  '16:9': [864, 480],
  '9:16': [480, 864],
  '4:3': [720, 540],
  '3:4': [540, 720],
  '1:1': [640, 640],
  '21:9': [1008, 432]
}

export const SIZE_TO_MP: Record<string, number> = { '1K': 1, '2K': 2, '4K': 4 }

export function presetPrompt(list: PresetOption[], label?: string): string {
  return list.find((p) => p.label === label)?.prompt ?? ''
}

/**
 * 把节点上选的景别/角度/光影/风格/配色/构图/节奏/相机/特效拼成画面辅助后缀。
 * 生成时由 Workspace.runNode 追加在用户提示词之后（用户主体/族裔/动作优先，预设只做风格修饰）。
 *
 * 预设提示词是「句子级」的影像描述（镜头焦段、光位、调色），按组顺序靠前=优先级高。
 * 9 组全开时原文可到 1800+ 字符，超出多数视频模型的文本编码窗口（T5 类约 256 token），
 * 尾部会被静默丢弃且是随机丢句。这里按句子粒度做预算裁剪：每条至少保留首句（核心镜头/光位），
 * 额度用尽就跳过后续句子，而不是把句子拦腰截断。
 */
const VISION_PREFIX_BUDGET = 900

export function buildVisionPrefix(vision?: Record<string, string | undefined>): string {
  if (!vision) return ''
  const parts: string[] = []
  let used = 0
  for (const key of ['shotSize', 'cameraAngle', 'lighting', 'style', 'color', 'composition', 'rhythm', 'camera', 'fx']) {
    const name = vision[key]
    if (!name) continue
    const hit = findEffectByName(name)
    if (!hit) continue
    const sentences = hit.prompt.split(/(?<=[.!?;])\s+/).filter(Boolean)
    const keep: string[] = []
    for (const s of sentences) {
      // 每组首句无条件保留，保证「选了什么就在提示词里有一句」
      if (keep.length > 0 && used + s.length > VISION_PREFIX_BUDGET) break
      keep.push(s)
      used += s.length + 1
    }
    if (keep.length) parts.push(keep.join(' '))
  }
  return parts.length ? parts.join(' ') + ' ' : ''
}
