---
name: h3-prompt-writing
description: 为 MiniMax H3 五种视频生成模式（T2VA、I2VA、FL2VA、L2VA、Ref2VA）编写结构化提示词。用于将多模态需求改写为 H3 提示词结构，包括 integrated_multimodal_description、overall_soundscape、non_diegetic_music，对齐关键帧，定义图片、视频、音频的参考标签。
---

# H3 提示词写作

## 工作流程

1. 识别输入模式：T2VA、I2VA、FL2VA、L2VA 或全参考 Ref2VA。

2. 对于基础文本/关键帧模式，读取 `references/base-cn.txt` 并遵循其最终提示词结构。

3. 对于全参考模式，读取 `references/ref-cn.txt` 并遵循其六段改写格式。

4. 严格保留所选指南中的字段名称、段落顺序、标签和时间表示法。

## 基础模式

- **T2VA**：从文本构建完整的音视频时间线。
- **I2VA**：从第一帧开始，向前发展。
- **FL2VA**：描述第一帧到最后一帧之间的连续路径。
- **L2VA**：推断合理的开场，然后收敛到提供的最后一帧。

按照 `references/base-cn.txt` 中显示的顺序使用 `integrated_multimodal_description`、`overall_soundscape` 和 `non_diegetic_music`。

## 全参考模式

Ref2VA 改写按以下顺序使用六个部分：`subject_definitions`、`summary`、`retention_analysis`、`detailed_description`、`overall_soundscape`、`non_diegetic_music`。参考标签在所有部分中保持一致。

读取 `references/ref-cn.txt` 了解标签规则、保留分析和完整示例。

## 输出规则

- 改写部分用中文编写；对话、歌词和可见的场景文本保留原始语言。

- 每个镜头通过构图、主体、环境、动作、摄影机、声音以及参考内容出现的确切点来描述。

- 避免剧情概述、未解析的参考标签，以及与请求时长不匹配的时间。
