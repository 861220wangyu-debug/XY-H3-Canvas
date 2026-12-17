---
name: 电影级视频提示词-Higgsfield风格
description: 从Higgsfield Studio专业作品（HELL GRIND）中提炼的电影级视频提示词方法论。适用于MiniMax H3、Seedance等视频生成模型的高质量提示词编写。当用户需要生成电影质感、多镜头叙事、角色一致性强的AI视频提示词时使用；涵盖全局风格定义、摄影灯光规范、技术参数、场景描述、角色设定、分镜调度的完整多层结构。关键词：H3提示词、Seedance提示词、电影质感、分镜脚本、角色一致性、HELL GRIND、视频生成。
---

# Higgsfield 电影级视频提示词方法论

源自 Higgsfield Studio 专业项目 HELL GRIND（11万+次生成迭代）的提示词工程体系，用于生成具有院线电影质感的AI视频。

## 核心原则

1. **分层架构**：提示词必须按层级组织，从全局风格到具体镜头，逐层收窄。
2. **否定指令**：明确声明不要什么（NO 3D render / NO game engine / NO subtitles），比正向描述更有效。
3. **参考图边界**：使用参考图时必须声明其用途范围（仅空间/纹理参考，不可作为起始帧/构图参考）。
4. **角色锚定**：每个角色必须有独立、精确的外观描述，使用 `@角色名` 标记在动作描述中引用。
5. **镜头独立**：多镜头场景中，每个 SHOT 独立描述构图、机位、动作、情绪。

## 提示词结构（按顺序）

### 第一层：全局风格定义（所有镜头共享）

```
Style: 8K IMAX. Photorealistic — no 3D render, no game engine, no game-cutscene aesthetic.
Cinematography: [摄影师风格参考，如 Emmanuel Lubezki x Roger Deakins]
Lighting: [光源类型、方向、氛围]
Color: [色彩比例，如 60:30:10 — dominant / secondary / accent]
Camera: [镜头类型、快门角度、运动模糊]
Skin: [皮肤质感要求]
Acting: [表演风格指导]
```

### 第二层：技术规范

```
Composition: [构图法则，如 rule of thirds + golden ratio]
Continuity: Characters, props, environment identical across every cut. No identity drift.
Technical: 24fps smooth motion. 8K detail. No jitter.
Audio: Environmental SFX only. No music. No subtitles.
```

### 第三层：场景特定规则（可选，按场景需要添加）

```
CAMERA RIG (this scene): [本场景摄影机运动规则]
[TREMOR RULE / WEATHER RULE / 其他场景专属规则]: [具体规则描述]
```

### 第四层：环境描述

```
LOCATION: [场景名]
[详细的空间、材质、光线、氛围描述]
```

### 第五层：角色设定

```
CHARACTERS:
[角色名] — [性别、年龄、种族、发型、面部特征、服装、配饰、身体特征]
```

### 第六层：场景调度（多角色时必需）

```
[STAGING / BLOCKING]: [角色之间的空间关系、站位、朝向]
```

### 第七层：分镜头描述

```
SHOT 1 — [镜头名称] ([景别], [摄影机运动])
Framing: [构图描述]
[角色动作、表情、视线、镜头内事件]

CUT.

SHOT 2 — [镜头名称] ...
```

## 单镜头简化结构

对于单镜头视频，可省略分镜层，直接在角色/环境描述后接镜头动作描述：

```
EXACT [N] CHARACTERS — [距离说明]

@角色名 [img_ref] — [角色详细描述]
[img_scene_ref] — [场景描述 + 参考图使用边界声明]

[镜头运动 + 动作编排，使用 @角色名 引用]
```

## 参考图使用规范

当使用参考图时，必须声明其用途边界：

```
[img_ref] — (SPATIAL/TEXTURE ref ONLY, NEVER a frame reference)
Do NOT use this image as a starting frame. Do NOT inherit its composition, framing,
camera angle, color grade, exposure, lens, grain, or any aesthetic property —
generate every frame from scratch using only the spatial layout and texture cues.
```

## 输出要求

- 生成提示词时，根据用户需求选择完整七层结构或单镜头简化结构。
- 所有标签使用大写英文（如 `Style:`, `LIGHTING:`, `SHOT 1:`），与原项目保持一致。
- 角色描述必须精确到可识别的程度（发型、服装、疤痕、配饰等）。
- 包含明确的否定指令列表。
- 多镜头场景必须标注 `CUT.` 分隔。

## 详细资源

- **完整模板与填空指南**：见 [references/prompt-template.md](references/prompt-template.md)
- **HELL GRIND 真实示例（对话场景 + 动作场景）**：见 [references/examples.md](references/examples.md)
