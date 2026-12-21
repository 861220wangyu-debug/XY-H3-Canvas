# 短剧工厂 · 分镜提示词强绑定格式（H3-Canvas 内置约束）

> 用于短剧工厂第 4 阶段「分镜提示词」。**本文件优先级最高**：凡本技能库其他文件（h3-prompt-writing、h3-rules、novel-storyboard/h3-prompt.md 等）里的提示词结构、语言、段首键写法与本文件冲突，一律以本文件为准。
> 每个包含 `prompt` 字段的 `prompt` 必须严格遵守下面对应模式，**不能用别的格式、不能省略/合并/调换段落**。

## 一、参考生视频 Ref2VA（`asset_refs` 非空）——六段强绑定格式

六段标题必须按下列顺序、逐字拼写、各自独占一行，**段与段之间空一行**；段内内容逐行书写、不要 Markdown、代码围栏、列表符号、编号或额外解释。

```
subject_definitions:
<Subject 1> 是 <Picture 1> 中的角色<角色名>。只锁这个角色的外貌和服装。
<Subject 2> 是 <Picture 2> 中的角色<角色名>。只锁这个角色的外貌和服装。
<Subject 3> 是 <Picture 3> 中的场景<场景名>。这是这个分镜里用到的场景图，成片的空间和布景以这张图为准。
<Subject 4> 是 <Picture 4> 中的道具<道具名>。只锁这件道具的外形。

summary:
[reference generation] 用 <Subject N> 按顺序概括本镜动作/事件与关键变化（1–3 句）。

retention_analysis:
<Subject 1> (appears in [Shot 1]): fully_preserved - <角色名>的身份、面容、发型与<服装锚点>锁定为 <Picture 1>。
<Subject 2> (appears in [Shot 1]): fully_preserved - <角色名>的身份、面容、发型与<服装锚点>锁定为 <Picture 2>。
<Subject 3> (appears in [Shot 1]): fully_preserved - <场景名>的空间、陈设、灯光与色调锁定为 <Picture 3>。
<Subject 4> (appears in [Shot 1]): fully_preserved - <道具名>的外形、材质与关键细节锁定为 <Picture 4>。

detailed_description:
<风格总述：电影质感、光线/色温/调色、镜头质感、景深、皮肤或材质质感等，用中文写一行。>
[Shot 1]
00:00.000–00:03.000
<镜头正文：景别、机位/运镜、<Subject N> 的角色/场景/道具、动作、表情、光线、道具交互、声音触发点等。需要说话时写 角色名 (S1) 说：<d>[Chinese] 台词原文</d>，只给发声角色编号。>
[Shot 2]
00:03.000–00:07.000
<同一分镜内下一节拍/切点：时间码必须递增并落在该镜 seconds 时长内；可以在同一 prompt 里写多个 [Shot k] 拍点。>

overall_soundscape:
<用中文写环境声、拟音、人声/回声混响等；不要只写 N/A。>

non_diegetic_music:
N/A
```

### Ref2VA 硬性规则

1. **六段齐全、顺序固定**：`subject_definitions:` → `summary:` → `retention_analysis:` → `detailed_description:` → `overall_soundscape:` → `non_diegetic_music:`；每个标题独占一行、必须带冒号、不得改写为 `integrated_multimodal_description:` 等其它段首；除这六段外不加第七段、不加前言后记、不用 Markdown 标题/列表/代码围栏。
2. **段间空一行、段内逐行**：每个段标题下一行直接开始正文；六段之间用空行分隔；同一段内不插空行。
3. **`subject_definitions` 的每一行严格按资产类型写**（按 `asset_refs` 顺序编号，`<Subject k>` 与 `<Picture k>` 的 k 相同、从 1 连续到 N，最多 8 个）：
   - 角色：`<Subject k> 是 <Picture k> 中的角色<角色名>。只锁这个角色的外貌和服装。`
   - 场景：`<Subject k> 是 <Picture k> 中的场景<场景名>。这是这个分镜里用到的场景图，成片的空间和布景以这张图为准。`
   - 道具：`<Subject k> 是 <Picture k> 中的道具<道具名>。只锁这件道具的外形。`
   - 每个资产一行；一个都不能少、不能多；不能把角色/场景/道具的固定句式混用或删掉“只锁…”。
4. **`summary`**：正文第一行必须以 `[reference generation] ` 开头（方括号英文小写），随后用中文概要本镜事件；用 `<Subject N>` 指代资产，不出现未定义编号。
5. **`retention_analysis`**：每个已定义的 `<Subject k>` 都要有一行，格式固定为：`<Subject k> (appears in [Shot 1]): fully_preserved - <名称/需要锁定的特征>锁定为 <Picture k>。`；出镜多个节拍可写 `(appears in [Shot 1], [Shot 2])`；`fully_preserved` 和 `锁定为 <Picture k>` 必须保留。
6. **`detailed_description`**：第一行是中文风格总述；每个镜头节拍按 `[Shot k]` 独占一行 → 时间码行 `MM:SS.mmm–MM:SS.mmm`（或 `-` 连接）独占一行 → 镜头正文的顺序排列；至少一个 `[Shot 1]` 和有效时间码；正文可用 `<Picture k>`（如“来自 <Picture 1> 的李静”）和 `<Subject k>` 指代，但引用的编号必须在 `subject_definitions` 里定义过；正文写具体可拍的动作、表情、景别、机位、运镜、光线、道具交互。
7. **`overall_soundscape` / `non_diegetic_music`**：`overall_soundscape` 必须有中文环境声/拟音描述；`non_diegetic_music` 固定逐字写 `N/A`，不生成背景音乐、配乐、BGM、乐器或音乐情绪。
8. **语言**：正文一律中文；英文仅保留六段标题、`<Subject N>`、`<Picture N>`、`[Shot k]`、`fully_preserved`、`[reference generation]`、`<d>[Chinese] …</d>` 这类技术标记与时间码。
9. **字数/完整度**：单个分镜的完整六段通常 600–2500 中文字符；不要缩写成一行、不要只写 `subject_definitions` 后省略。

### Ref2VA 站位 / 走位 / 入画时间（3D 导演台硬依赖，缺一条导演台就只能靠猜）

10. **每个 `[Shot k]` 的第一句必须是「景别 + 运镜」**：固定 / 推近 / 拉远 / 摇 / 移 / 升降 / 环绕 / 跟拍 / 手持，二选一不要含糊。
11. **紧跟一句站位句**，写清镜首这一秒角色在哪：画面左 / 中 / 右 + 前景 / 中景 / 后景 + 脚下参照物（沙发前、桌边、门右侧、床沿）。例：`镜首 00:00.000 她已在画面中景偏右，站在香槟色沙发前方，身体面朝画面左侧的礼物桌`。
12. **每个位移必须带「起始时间码 + 方向 + 终点参照物」**：写入写 `00:01.000 从礼物桌前向画面左侧移动半步，停在圣诞树右前方`；禁止只写「走过去」「转身走向他」「来到窗边」这类没有起点、终点和时间码的模糊走位。
13. **入画 / 出画必须显式给时间码和进/出的画面侧**：`00:00.000 从画面左侧入画，走到茶几前停下`、`00:07.500 从画面右侧出画`。没有这句，就默认该角色全程在画面内，不要中途凭空出现或消失。
14. **停留期间不得再写位移**：同一站位持续的时间段里只写表演（拿、放、抬头、低头、看、皱眉、说话、表情变化），这些词不加时间码也不会被别人移动。凡是写了站位又写了「站、坐、蹲」等静止姿势的时间点，位置和朝向必须与上一个动作的终点一致。
15. **同一画面多个角色时，每人单独一句站位**，不要合并成「两人相对而立」；站位句里写明两人左右关系与朝向，3D 预演才能排出正确遮挡关系。
16. **每个时间区间至少有一句机器可解析的调度句**，固定句式：`MM:SS.mmm <角色> 在画面左/中/右（参照物+方位）站定/坐下，面朝X；MM:SS.mmm 起向画面某侧移动，MM:SS.mmm 停在参照物+方位；MM:SS.mmm 镜尾保持某姿态/从某侧出画。` 走位必须写清起点、方向和终点参照物；所属节拍已有 `MM:SS.mmm–MM:SS.mmm` 时间区间时，区间内连续动作不必每句重复时间码，只有区间外或跨区间的独立走位才补单点时间。

### Ref2VA 满分范例（逐字参照这个段落结构）

```
subject_definitions:
<Subject 1> 是 <Picture 1> 中的角色李静。只锁这个角色的外貌和服装。
<Subject 2> 是 <Picture 2> 中的角色值班警员。只锁这个角色的外貌和服装。
<Subject 3> 是 <Picture 3> 中的场景派出所走廊。这是这个分镜里用到的场景图，成片的空间和布景以这张图为准。
<Subject 4> 是 <Picture 4> 中的道具碎屏手机。只锁这件道具的外形。

summary:
[reference generation] <Subject 1> 在 <Subject 3> 的走廊里攥住 <Subject 2> 的袖口，<Subject 4> 从她指间滑落砸在长椅上碎裂；她嘶吼着喊话，警员抽回袖子。

retention_analysis:
<Subject 1> (appears in [Shot 1]): fully_preserved - 李静的身份、面容、发型与套装外套锁定为 <Picture 1>。
<Subject 2> (appears in [Shot 1]): fully_preserved - 值班警员的身份、面容、发型与制服锁定为 <Picture 2>。
<Subject 3> (appears in [Shot 1]): fully_preserved - 走廊空间、长椅、顶灯与陈设锁定为 <Picture 3>。
<Subject 4> (appears in [Shot 1]): fully_preserved - 碎屏手机的裂纹、外壳与外形锁定为 <Picture 4>。

detailed_description:
写实电影质感，冷白荧光灯下的派出所走廊，克制的手持静感，浅景深，自然皮肤纹理，青灰色调配硬顶光。
[Shot 1]
00:00.000–00:03.000
中景固定。走廊空间取自 <Subject 3>。<Subject 1>，来自 <Picture 1> 的李静，站在画面左侧，套装外套搭在臂弯，身体朝向画面右侧的 <Subject 2>，来自 <Picture 2> 的值班警员，他穿着制服。冷白顶灯从上方压下来，走廊尽头沉进暗处。李静右手猛地探出，一把攥住警员的袖口，指节发白，布料被攥得皱起。就在她手指收紧的瞬间，<Subject 4>，来自 <Picture 4> 的碎屏手机，从她指间滑脱，在空中翻了一下，平拍在身旁的长椅上发出一声闷响；本就裂开的玻璃进一步炸开，玻璃碴溅到椅面和地上，在冷光里闪了一下。
00:03.000–00:07.000
同一中景固定。李静 (S1) 仍攥着袖口，脸朝警员，下颌绷紧，眼睛湿而发烫。她嘶吼着，嗓子劈了，<d>[Chinese] 他是我儿子！我这就带他回家！</d> 警员 (S2) 神色沉稳，随后一记干脆的动作抽回袖子；李静的手被带得晃开，上身随之一倾。冷白顶灯嗡嗡作响，身后走廊空着。

overall_soundscape:
顶灯发出持续电流嗡鸣，填满空荡走廊；手机砸在长椅上的闷响，玻璃碴散落地面的一声轻碎，攥住与抽回袖口时的布料摩擦声，以及李静劈裂嘶哑的喊声在走廊里回荡。

non_diegetic_music:
N/A
```

---

## 二、文生视频 T2VA（`asset_refs` 为空 / 无参考图）——六段文字约束版

没有参考图时**仍保持上面同样的六段标题、顺序、各占一行、段间空一行、段内逐行**，但**整段 prompt 任何位置都不得出现 `<Picture`**，把参考图片锁定改成**文字约束**：

- `subject_definitions:` 每行改为纯文字约束（`<Subject k>` 从 1 连续编号）：
  - `<Subject 1> 是角色<角色名>，文字约束：<年龄、面容、发型、肤色、服装、配饰等稳定特征>。`
  - `<Subject 2> 是场景<场景名>，文字约束：<空间结构、陈设、光线、色调、时段等>。`
  - `<Subject 3> 是道具<道具名>，文字约束：<外形、材质、裂纹/颜色等>。`
- `summary:` 第一行改为以 `[text generation] ` 开头（不是 `[reference generation]`），仍用 `<Subject N>` 指代。
- `retention_analysis:` 每行改为：`<Subject k> (appears in [Shot 1]): fully_preserved - 按文字约束保持<名称/身份/面容/发型/服装/场景/外形>。`（不出现 `<Picture N>`、不出现 `锁定为 <Picture k>`）。
- `detailed_description:` 版式与 Ref2VA 完全一致（中文风格总述一行 → 每个节拍 `[Shot k]` 一行 → 时间码 `MM:SS.mmm–MM:SS.mmm` 一行 → 中文镜头正文）；正文用 `<Subject N>` 指代，需要时把关键文字约束再写一遍（例：`李静，黑色齐肩发、米色套装外套……`），不得引用 `<Picture N>`。
- `overall_soundscape:` 写中文环境声/拟音；`non_diegetic_music:` 固定写 `N/A`，不生成背景音乐。

### T2VA 文字约束版范例

```
subject_definitions:
<Subject 1> 是角色李静，文字约束：二十八岁女性，黑色齐肩发，面容清秀，身穿米色套装外套与浅色内搭。
<Subject 2> 是角色值班警员，文字约束：三十多岁男性，短寸头，身穿深蓝色警用制服，戴警号牌。
<Subject 3> 是场景派出所走廊，文字约束：冷白顶灯照亮的狭长走廊，青灰色墙面，一侧有长椅，尽头沉入暗处。
<Subject 4> 是道具碎屏手机，文字约束：黑色外壳，屏幕有放射状裂纹，边角有磕碰磨损。

summary:
[text generation] <Subject 1> 在 <Subject 3> 的走廊里攥住 <Subject 2> 的袖口，<Subject 4> 从她指间滑落砸在长椅上碎裂；她嘶吼着喊话，警员抽回袖子。

retention_analysis:
<Subject 1> (appears in [Shot 1]): fully_preserved - 按文字约束保持李静的身份、面容、齐肩黑发与米色套装外套。
<Subject 2> (appears in [Shot 1]): fully_preserved - 按文字约束保持值班警员的面容、短寸头与深蓝色制服。
<Subject 3> (appears in [Shot 1]): fully_preserved - 按文字约束保持走廊空间、冷白顶灯、青灰墙面与长椅陈设。
<Subject 4> (appears in [Shot 1]): fully_preserved - 按文字约束保持碎屏手机的黑色外壳、放射状裂纹与磨损边角。

detailed_description:
写实电影质感，冷白荧光灯下的派出所走廊，克制的手持静感，浅景深，自然皮肤纹理，青灰色调配硬顶光。
[Shot 1]
00:00.000–00:03.000
中景固定。<Subject 1>，黑色齐肩发、米色套装外套的李静，站在画面左侧，身体朝向画面右侧身穿深蓝制服的 <Subject 2>。冷白顶灯从上方压下来，走廊尽头沉进暗处。李静右手猛地探出，一把攥住警员的袖口，指节发白，布料被攥得皱起。就在她手指收紧的瞬间，<Subject 4>，黑色外壳、屏幕带放射状裂纹的碎屏手机，从她指间滑脱，平拍在身旁的长椅上碎裂，玻璃碴在冷光里闪了一下。
00:03.000–00:07.000
同一中景固定。李静 (S1) 仍攥着袖口，脸朝警员，下颌绷紧，眼睛湿而发烫。她嘶吼着，嗓子劈了：<d>[Chinese] 他是我儿子！我这就带他回家！</d> 警员 (S2) 神色沉稳，随后一记干脆的动作抽回袖子；李静的手被带得晃开，上身随之一倾。冷白顶灯嗡嗡作响，身后走廊空着。

overall_soundscape:
顶灯发出持续电流嗡鸣，填满空荡走廊；手机砸在长椅上的闷响，玻璃碴散落地面的一声轻碎，攥住与抽回袖口时的布料摩擦声，以及李静劈裂嘶哑的喊声在走廊里回荡。

non_diegetic_music:
N/A
```

### T2VA 硬性规则

1. 六段标题、顺序、独占一行、段间空一行、段内逐行，与 Ref2VA 完全一致；`integrated_multimodal_description:` 等旧三段式写法不再使用。
2. 全文禁止出现 `<Picture` 字符串；角色/场景/道具只能通过 `subject_definitions` 的文字约束与 `<Subject N>` 指代。
3. `subject_definitions` 每行必须带 `文字约束：`；`summary` 第一行必须以 `[text generation] ` 开头；`retention_analysis` 每行用 `按文字约束保持…`，不得写 `锁定为 <Picture N>`。
4. 角色/场景/道具描述要足够具体可拍（年龄、面容、发型、服装、空间陈设、光线色调、道具外形材质等），后续镜头正文可重复关键约束避免跑形。
5. `overall_soundscape` 写环境声/拟音；`non_diegetic_music` 固定为 `N/A`，不生成背景音乐。

---

## 三、两种模式通用的最终检查

- 六个段首行**逐字**为：`subject_definitions:`、`summary:`、`retention_analysis:`、`detailed_description:`、`overall_soundscape:`、`non_diegetic_music:`；一个不少、顺序不变、全部顶格独占一行。
- 每段都有内容；`overall_soundscape` 写环境声/拟音，`non_diegetic_music` 必须逐字为 `N/A`；段与段之间恰好空一行，段内不空行，结尾不追加解释。
- `asset_refs` 非空 → 必须用 Ref2VA 六段式（含 `<Picture N>`/`[reference generation]`/`锁定为 <Picture N>`）；`asset_refs` 为空 → 必须用 T2VA 文字约束版（全文无 `<Picture`、`[text generation]`、`按文字约束保持`）。
- 需要台词时写 `角色名 (S1) 说：<d>[Chinese] 台词原文</d>` 或 `角色名 (S1) …：<d>[Chinese] …</d>`，主体编号必须是发声角色；没有台词不写。
- 只输出 JSON，`prompt` 字段里的换行用 `\n` 表示；不要 Markdown 代码围栏或额外说明。
