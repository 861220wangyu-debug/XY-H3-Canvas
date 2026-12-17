# MiniMax-H3 提示词要点（英文正文）

## 基础三段（T2VA / I2VA / FL2VA / L2VA）

```
integrated_multimodal_description: <画面主体、场景、动作、运镜、光影、材质>
overall_soundscape: <环境音 + 拟音 + 非语言人声>
non_diegetic_music: N/A
```

首帧模式在最前面加一行首帧对齐（`<Picture 1>`）；首尾帧模式写成首尾两帧对齐并给出有效时长 `S.SS`。

## 参考六段（Ref2VA / multiref）

```
subject_definitions: <Subject 1> = ...; <Picture 1> = ...
summary: <一句话>
retention_analysis: <必须保住的：脸型/发型/服装纹样/道具/场景结构>
detailed_description: [Shot 1] ... [Shot 2] At 00:03.000 ...
overall_soundscape: ...
non_diegetic_music: N/A
```

## 硬性写法

- 全部描述用英文；`<d>[Chinese] 台词原文</d>` 里保留中文原样，不翻译、不加括号注释。
- `[Shot 1]` 不带时间；后续镜头 `[Shot 2] At MM:SS.mmm, ...`，时间严格递增。
- 运镜写在镜头里：类型（推/拉/摇/移/跟/环绕/手持）+ 幅度（small/large）+ 速度（slow/fast）。
- 说话人 `(S1)`、`(S2)` 只给真正发声的主体；画外音要写 `says in an off-screen voiceover` 并说明唇形不动。
- `overall_soundscape` 只写环境与拟音，不复述台词；没有配乐一律 `N/A`。
- 屏上可见文字用英文双引号原样写，中文就写中文，别音译。

## 与画布参数的对照

| 画布字段 | 提示词里对应 |
|---|---|
| `seconds` | `[Shot N] At ...` 的时间轴必须落在该时长内 |
| `submode=multiref` | 用六段结构，并写清 `<Picture 1>` 是谁 |
| `submode=fl2va` | 首帧/尾帧两行对齐，别指望参考图 |
| `aspect` | 描述里的构图（横幅/竖幅）要一致 |
| 台词 | `<d>[Chinese] ...</d>` |

需要逐字级官方规范时，读引擎内置的 `h3-prompt-writing` skill（`tela/studio/skills/h3-prompt-writing/`）。
