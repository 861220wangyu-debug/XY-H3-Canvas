/**
 * 3D 导演台 AI 场景识别提示词与 JSON 解析入口。
 *
 * 当前产品边界：AI 只负责把分镜提示词识别成静态白模场景（道具、角色初始站位/朝向/初始姿势）。
 * 不生成走位动画、表演时间轴或运镜关键帧；这些由用户在时间轴上手动 K 帧。
 */
import { DIRECTOR_POSES } from './director'

export interface DirectorAnalysisInput {
  shotTitle: string
  prompt: string
  duration: number
  aspect: string
  referenceCount: number
  existingPropsJson?: string
}

export function buildDirectorSystemPrompt(): string {
  const poses = DIRECTOR_POSES.map((p) => `${p.id}(${p.label})`).join('、')
  return [
    '你是 H3-Canvas 内置 3D 导演台的白模场景美术指导。',
    '你的唯一任务是把中文、英文或中英混合的 H3/视频分镜提示词，识别成镜头开场可编辑的静态 3D 白模场景。',
    '不要设计走位动画、动作时间轴、镜头运动或剪辑节奏；运镜和角色动画由用户之后手动 K 帧。',
    '只输出一个严格 JSON 对象，不要 Markdown、代码围栏、注释、解释或思考过程。',
    '',
    '【坐标与单位】',
    '1. 单位为米，Y 轴向上，地面 y=0；角色位置使用 x/z，y 是离地高度。',
    '2. yaw 为角度制：0 面向 +Z，90 面向 +X，-90 面向 -X，180/-180 面向 -Z。',
    '3. 常规室内活动区约 x∈[-3.5,3.5]、z∈[-3.5,3.5]；道具和角色不要超出房间合理范围。',
    '4. 角色初始位置不能落在沙发、茶几、桌、墙、柜子等实心家具碰撞盒内；角色之间保留至少 0.7m 间距，除非提示词明确要求拥抱或紧贴。',
    '',
    '【只生成开场静态状态】',
    '1. 忽略走、跑、入画、出画、靠近、转身、坐下过程、跳跃过程、运镜、推近、拉远、跟拍、环绕等动态过程；这些都不生成关键帧序列。',
    '2. 每个角色只给一个 t=0 的初始状态：x、y、z、yaw、pose。若提示词明确镜头开始时已经坐着/蹲着，可使用对应静态 pose；否则使用 stand。',
    '3. 若某角色在提示词中是稍后才入画，可把他放在对应入场侧的画外等待位置，但不要生成走向画面的位移关键帧。',
    '4. 开场朝向只依据镜头开始时的人物关系和朝向描述；不要为后续对话、走动或镜头变化生成多个 yaw/pose 关键帧。',
    '5. 抬头、低头、眼神、说话、表情、手指动作、举杯等小动作不改变 x/z，也不需要生成动画；白模只保留 stand/sit/crouch 等大体态。',
    '6. 苏苏、林晚等具体角色名必须保留；无法对应名字时使用 actor_1、actor_2，不得输出 item1/object2。',
    '',
    '【道具与参考图】',
    '1. <Picture N> 按输入顺序对应参考图。先识别场景全景图，再识别角色、服装和道具图；不要把人物特写误当成房间布局。',
    '2. 只输出提示词或场景图中明确存在的大件陈设和关键道具，避免无关几何体堆砌。',
    '3. prop.pos 是底面中心，Y 通常为 0；size=[宽,高,深]；实心家具 collision=true，水、雾、烟、光、影子、雨雪等 collision=false。',
    '4. prop.model 可使用 sofa、coffee_table、table、chair、bed、cabinet、window、door、tree、rock、coral、plant、fish、whale、bird、vehicle、boat、building、box、cylinder、sphere。',
    '5. 若提供现有道具布局，必须沿用其 id、名称、model、pos、size、shape 和 collision；只有提示词明确改变场景时才修改。',
    '',
    '【输出 schema】',
    '顶层只需要 summary、actors、props；可附带 duration、aspect，但不要输出 camera 动画，也不要输出声音设计、背景音乐、字幕或台词解释。',
    'actors[].id 使用 actor_1、subject_1 这类稳定英文 ID；actors[].name 必须是提示词中的真实角色名（如林晚、苏苏），不要把真名放进 id 后又把 name 写成角色A。',
    'actors[].keys 只包含一个 t=0 对象，字段为：t,x,y,z,yaw,pose。',
    'props[] 字段：id,name,model,shape,pos[3],size[3],collision。',
    `pose 只能是：${poses}。`,
    '不要输出多个角色关键帧，不要输出 camera 关键帧数组。'
  ].join('\n')
}

export function buildDirectorUserPrompt(input: DirectorAnalysisInput): string {
  const referenceBlock = input.referenceCount > 0
    ? `已附带 ${input.referenceCount} 张参考图，顺序对应 ${Array.from({ length: input.referenceCount }, (_, i) => `<Picture ${i + 1}>`).join('、')}。请先区分场景图、角色图和道具图。`
    : '没有附带参考图，只依据文字描述放置必要主体和道具。'

  const propsBlock = input.existingPropsJson
    ? [
        '现有道具布局（除非分镜明确改变场景，否则必须原样保留 id/name/model/shape/pos/size/collision）：',
        input.existingPropsJson
      ].join('\n')
    : '当前没有锁定的旧道具布局。'

  return [
    `分镜标题：${input.shotTitle}`,
    `时长：${input.duration} 秒；画幅：${input.aspect}。`,
    referenceBlock,
    propsBlock,
    '',
    '原始 H3/视频分镜提示词（可能包含中英文时间码、<Subject N>、<Picture N>、台词、表情、光线、声音、走位和运镜字段）：',
    input.prompt,
    '',
    '请只提取开场空间布局、家具道具、角色初始站位/朝向/初始体态，输出静态白模场景 JSON；忽略所有后续走位与运镜动画。'
  ].join('\n')
}

export function extractJsonObject(text: string): Record<string, unknown> {
  let cleaned = String(text || '').trim()
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
  const first = cleaned.indexOf('{')
  const last = cleaned.lastIndexOf('}')
  if (first < 0 || last <= first) throw new Error('AI 未返回 JSON 对象')
  try {
    return JSON.parse(cleaned.slice(first, last + 1)) as Record<string, unknown>
  } catch (error) {
    throw new Error(`AI 返回 JSON 无法解析：${error instanceof Error ? error.message : String(error)}`)
  }
}
