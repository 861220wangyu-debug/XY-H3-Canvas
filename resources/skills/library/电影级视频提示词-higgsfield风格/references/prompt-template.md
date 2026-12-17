# 电影级视频提示词完整模板

## 模板A：多镜头叙事场景（完整版）

适用于：有角色对话、情绪变化、多机位切换的叙事场景。

```
Style: 8K IMAX. Photorealistic — no 3D render, no game engine, no game-cutscene aesthetic.
Cinematography: [摄影师A] x [摄影师B].
Lighting: [光源类型] only — [光线方向], [摄影机位置], [氛围]. Key light from [光源位置] only.
Color: [主色比例]:[次色比例]:[强调色比例] — dominant / secondary / accent.
Camera: Physical cine lens. [快门角度] shutter motion blur.
Skin: Pore-level realism — vellus hair, asymmetric moles, capillary flush, pore-shadow matching on-set light.
Acting: [表演风格] — [具体表演指导，如 micro-pauses before reactions, precise eye-line, wet living eyes with catch-lights, visible breath and chest rise].

Composition: [构图法则].
Continuity: Characters, props, environment identical across every cut. No identity drift.
Technical: 24fps smooth motion. 8K detail. No jitter.
Audio: [音频要求，如 Environmental SFX only. No music. No subtitles.]

CAMERA RIG (this scene): [摄影机运动规则，如 VIOLENT handheld throughout in EVERY shot — heavy aggressive jitter, breathing rig, reactive corrections. Operator stationary in each shot — no walking, no dollying, no tracking, no arcing.]

[场景专属规则，如 TREMOR RULE / WEATHER RULE]: [规则描述]

LOCATION: [场景名称]
[详细环境描述：空间结构、材质、光源、氛围、道具]

CHARACTERS:
[角色1名] — [性别、年龄、种族、发型、面部特征、服装、配饰、身体特征、本场景特殊状态]
[角色2名] — [同上]

[STAGING / BLOCKING]:
[角色站位、空间关系、朝向、与环境的互动关系]

SHOT 1 — [镜头名称] ([景别，如 establishing wide], [摄影机运动，如 planted camera, VIOLENT handheld])
Framing: [构图描述：机位高度、视角、画面布局、前后景关系]
[角色位置、动作、表情、视线、镜头内事件]
[氛围、光线、画面细节]

CUT.

SHOT 2 — [镜头名称] ([景别], [摄影机运动])
Framing: [构图描述]
[角色动作、对话、情绪变化]

CUT.

SHOT 3 — ...
```

## 模板B：单镜头动作/氛围场景（简化版）

适用于：单个连续镜头、动作场面、氛围展示。

```
EXACT [N] CHARACTERS — [距离说明，如 distant silhouettes / medium close-up]

@[角色1名] [img_ref] — [角色详细外观描述]
@[角色2名] [img_ref] — [角色详细外观描述]

[img_scene_ref] — Full [场景类型] location (SPATIAL/TEXTURE ref ONLY, NEVER a frame reference).
[详细场景描述]
Do NOT use this image as a starting frame. Do NOT inherit its composition, framing, camera angle, color grade, exposure, lens, grain, or any aesthetic property — generate every frame from scratch using only the spatial layout and texture cues from this ref. SCENE REF — space and texture only.

STRICT: [本场景严格约束，如 Camera moves through the body field, figures stay distant silhouettes, never close-up.]

[镜头运动描述 + 动作编排]
[使用 @角色名 引用角色动作]
[环境动态、氛围、光线变化]
```

## 各字段填写指南

### Style（风格）
- 必须包含画质声明（8K IMAX / 4K cinematic）
- 必须包含写实声明（Photorealistic）
- 必须包含否定指令（no 3D render, no game engine, no game-cutscene aesthetic）

### Cinematography（摄影）
- 引用1-2位知名摄影师风格，如：
  - Emmanuel Lubezki（自然光、长镜头、广角）
  - Roger Deakins（对称构图、精准灯光、负空间）
  - Greig Fraser（大画幅、低照度、颗粒感）
  - Hoyte van Hoytema（IMAX、宏大场面、实拍质感）

### Lighting（灯光）
- 声明光源类型（Natural light only / Practical lights only / Hard key light）
- 声明光线方向（contre-jour backlight / side light / top light）
- 声明摄影机与光的关系（camera on shadow side / camera on lit side）
- 声明氛围（atmospheric haze / dust motes / rain）

### Color（色彩）
- 使用比例格式：60:30:10 — dominant / secondary / accent
- 或描述色调：desaturated warm tones with cold blue accents / teal and orange

### Camera（摄影机）
- 镜头类型：Physical cine lens / anamorphic lens / spherical lens
- 快门角度：180-degree / 90-degree / 360-degree shutter motion blur
- 焦距感：如 35mm / 50mm / 75mm equivalent

### Acting（表演）
- 必须具体，不可笼统：
  - micro-pauses before reactions（反应前的微停顿）
  - precise eye-line（精确的视线方向）
  - wet living eyes with catch-lights（湿润有眼神光的眼睛）
  - visible breath and chest rise（可见的呼吸和胸腔起伏）
  - subtle facial micro-expressions（微妙的面部微表情）

### 角色描述要素
每个角色必须覆盖：
1. 性别、年龄段、种族/肤色
2. 发型（颜色、长度、样式）
3. 面部特征（疤痕、眼镜、胡须、妆容）
4. 上身服装（款式、颜色、材质、细节）
5. 下身服装
6. 配饰（手套、腰带、武器、首饰）
7. 本场景特殊状态（受伤、泥泞、湿透等）

### 分镜头要素
每个 SHOT 必须包含：
1. 镜头名称 + 景别 + 摄影机运动
2. Framing（构图：机位、视角、画面布局）
3. 角色位置与动作
4. 情绪/氛围
5. 镜头内事件（发生了什么）
