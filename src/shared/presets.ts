/**
 * Tela 工作流方案（从 E:\下载\tela工作台 + E:\tela 面板提炼）：
 * 生成 = 子模式（文生/多参考/首尾帧/重绘/分镜）+ 采样配方（recipe）+ 尺寸档 + 批量种子。
 * 画布节点只暴露这些「有语义」的档位，不暴露 tela CLI 的原始参数名。
 */

export const ASPECTS = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', 'auto'] as const
export const VIDEO_MPS = ['0.4', '0.5', '0.7', '0.98', '1.5', '2.0', 'auto'] as const
/**
 * 图片像素档：**只能**是这三个 —— Tela 的 IMAGE_SIZE_MAP 里只有 4mp / 8mp / 16mp 的映射，
 * 以前面板还列了 1mp / 2mp，发过去后端查不到键，会静默兜底成 1536x2720（竖图 4MP），
 * 面板写 1mp、实际出 4MP 竖图。宁可少列，也不能给假档位。
 */
export const IMAGE_MPS = ['4mp', '8mp', '16mp'] as const
export const SECONDS = [2.5, 3, 4, 5, 6, 8, 10, 15, 20, 30] as const

/**
 * 采样器：与 Tela 后端 VALID_SAMPLERS 一一对应（app.py:2860-2873）。
 * cap 是对应的 tela_caps 能力位——能不能用只看引擎真实能力，不看 Studio 版本号。
 * minVer 仅用于提示文案（这个能力从哪个引擎版本开始有）。
 */
export interface SamplerOption {
  id: string
  label: string
  /** 需要的能力位；缺省表示老引擎也支持 */
  cap?: 'multistep_samplers' | 'res_multistep' | 'res_2s'
  /** 提示用：该能力要求的最低引擎版本 */
  minVer?: string
  hint?: string
}

export const SAMPLER_OPTIONS: SamplerOption[] = [
  { id: 'auto', label: '自动', hint: '交给引擎按底座 / LoRA 家族自选；图片底座此处等于「不传 --sampler」，走内建 6 步 PDD' },
  { id: 'euler', label: 'euler', hint: '通用一阶；lightx2v / pika_8step / anyflow2 家族只能用它' },
  { id: 'lcm', label: 'lcm · 6步', hint: 'pika / pika_6step 加速 LoRA 配套' },
  { id: 'piflow', label: 'piflow · 4步', hint: 'pi-H3 DWD 适配器专用，需配 4 步 + CFG 1.0' },
  { id: 'euler_ancestral', label: 'euler_ancestral', cap: 'multistep_samplers', minVer: '0.5.5', hint: '带噪声的 euler，纹理更活但一致性略降' },
  { id: 'res_multistep', label: 'res_multistep · 多步', cap: 'res_multistep', minVer: '0.5.3', hint: '多步积分，分窗渲染时必须配 --window-blend pin' },
  { id: 'res_2s', label: 'res_2s · 二阶', cap: 'res_2s', minVer: '0.5.19', hint: '二阶无历史，需引擎 0.5.19+' },
  { id: 'dpmpp_2m', label: 'dpmpp_2m · 多步', cap: 'multistep_samplers', minVer: '0.5.5', hint: '稳定、细节干净，适合写实' },
  { id: 'dpmpp_2m_sde', label: 'dpmpp_2m_sde · 多步', cap: 'multistep_samplers', minVer: '0.5.5', hint: '带 SDE 噪声，出图更「活」' },
  { id: 'er_sde', label: 'er_sde · 多步', cap: 'multistep_samplers', minVer: '0.5.5', hint: '指数积分 + SDE' },
  { id: 'dpmpp_3m_sde', label: 'dpmpp_3m_sde · 多步', cap: 'multistep_samplers', minVer: '0.5.5', hint: '三阶 SDE，步数少时收敛更差' }
]

export const SAMPLERS: string[] = SAMPLER_OPTIONS.map((o) => o.id)

/** 某个采样器在当前引擎能力下是否可用；caps 没拿到时不拦（避免误伤） */
export function samplerBlocked(o: SamplerOption, caps?: Record<string, unknown>): boolean {
  return !!o.cap && caps?.[o.cap] === false
}

export interface SubmodeOption {
  id: string
  label: string
  hint: string
}

export const VIDEO_SUBMODES: SubmodeOption[] = [
  { id: 'standard', label: '文生视频', hint: '只有提示词，或单张参考图' },
  { id: 'multiref', label: '全能参考', hint: '多图 / 视频 / 音频一起参考，保人物服装道具一致' },
  { id: 'fl2va', label: '首尾帧', hint: '首帧 + 尾帧插值出运动' },
  { id: 'inpaint', label: '局部重绘', hint: '画布遮罩 + 重绘强度，只改选区' },
  { id: 'shots', label: '分镜多段', hint: '多段镜头一次排产，按顺序接龙' },
  { id: 'dub', label: '有声配音', hint: '给已有成片换一条 AI 音轨：视频流原样拷贝，不做重编码（省时、不掉画质）' },
  { id: 'extend', label: '视频续写', hint: '从某一片段继续往下生成：画幅继承底片，可指定续写帧数与拼接位置' }
]

export const IMAGE_SUBMODES: SubmodeOption[] = [
  { id: 'standard', label: '文生图', hint: '提示词直出，可带参考图做图生图' },
  { id: 'inpaint', label: '局部重绘', hint: '遮罩 + 重绘强度，只改选区' }
]

/** 素材广场·预设提示词（对应 LibTV 的风格/构图/特效库，按 Tela 文档口径写成 H3 结构短语） */
export const PROMPT_PRESETS: Array<{ id: string; group: string; label: string; text: string }> = [
  {
    id: 'cinematic',
    group: '风格',
    label: '电影感写实',
    text: '电影感写实，35mm 胶片颗粒，浅景深，柔和轮廓光，冷青阴影暖肤色高光，16:9 横画幅，无字幕无水印'
  },
  {
    id: 'product',
    group: '风格',
    label: '产品广告',
    text: '高端产品广告质感，无缝背景，柔光箱主光 + 侧逆光勾边，材质细节清晰，微距推近，干净构图'
  },
  {
    id: 'portrait',
    group: '风格',
    label: '人像定妆',
    text: '人物定妆照，中近景，85mm，平视，均匀柔光，肤色自然，背景简洁，人物占画面三分之二'
  },
  {
    id: 'anime',
    group: '风格',
    label: '二维动画',
    text: '二维动画赛璐璐质感，干净线稿，平涂上色，柔和阴影，构图留白，色调统一'
  },
  {
    id: 'cyber',
    group: '风格',
    label: '赛博霓虹',
    text: '赛博朋克夜景，霓虹青紫双色光，湿润地面反射，高对比，体积雾，电影级暗部层次'
  },
  {
    id: 'shot-push',
    group: '运镜',
    label: '缓推',
    text: '[Shot 1] 固定机位极缓推近，8 秒内推近 8%，呼吸感轻微手持'
  },
  {
    id: 'shot-orbit',
    group: '运镜',
    label: '环绕',
    text: '[Shot 1] 围绕主体 30 度缓慢环绕，机位保持平视，背景视差自然'
  },
  {
    id: 'shot-turn',
    group: '运镜',
    label: '转身回眸',
    text: '[Shot 1] 人物先侧身再转正回眸，发丝与衣料有惯性摆动，动作连贯不跳帧'
  },
  {
    id: 'music-video',
    group: '音频',
    label: 'MV 节奏',
    text: 'overall_soundscape: 低频环境铺底，细节拟音清晰\nnon_diegetic_music: 电子流行，110 BPM，四拍底鼓，副歌加入合成器铺底'
  },
  {
    id: 'dialogue',
    group: '音频',
    label: '人物口播',
    text: 'overall_soundscape: 室内近场人声，轻微房间混响\nnon_diegetic_music: N/A'
  }
]
