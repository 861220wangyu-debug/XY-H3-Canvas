# Canvas Agent & Short-Drama Factory

## 1. The built-in Agent

The floating orb at the bottom-right opens the **Canvas Agent**. It uses the LLM configured under **Settings → Model API** and can:

- answer creative/technical questions and draft or rewrite prompts;
- inspect the current canvas summary and recent conversation (the last 12 turns are sent as context);
- emit whitelisted canvas operations — create nodes, create graphs, connect, rename, move, set prompts/parameters, group, layout, focus — which the renderer validates and applies;
- dangerous operations such as deleting nodes or running generation are held for your confirmation;
- read the built-in skill library under `resources/skills` on demand.

Agent panel header buttons: **短剧工厂** (Short-Drama Factory), **体检** (local canvas check — empty prompts, broken links, parameter conflicts), `+` (new conversation), `−` (collapse). The old header “剧本” button was removed because it conflicted with the drama pipeline; attachments are uploaded using the bottom **附件** button or by dropping `.md/.txt` files onto the Agent panel.

### Bundled skills

`resources/skills` is packed into the application and includes:

- `h3-canvas-pipeline` — canvas handbook: node semantics, wiring rules, H3 parameters, script→canvas procedure.
- `short-drama-factory` **v5.1** — the industrial short-drama writing system (outline, hooks, beats, dialogue doctor, reversals, QC scripts, etc.).
- `novel-outline`, `novel-characters`, `novel-art`, `novel-script`, `novel-storyboard`, `novel-staging` — the novel/short-drama adaptation suite (outline, casting, art, script, storyboard, staging).
- `h3-prompt-writing`, `acting-system-v7`, `电影级视频提示词-higgsfield风格`, `lira-image-prompt-optimizer`, `film-lira-assets`.

The Agent automatically picks a matching creative skill from the skill index based on your message keywords and injects it together with the pipeline handbook. The skill scanner supports Markdown, text, Python, MJS and JSON files up to 240 files per skill and several directory levels deep.

---

## 2. Short-Drama Factory 0→1 pipeline

Open **Agent → 短剧工厂**. The workbench is a staged wizard. Each stage produces a human-readable, editable JSON draft; nothing moves to the next stage until you review and confirm it. Progress and artifacts are saved per project in the browser's local storage (`h3:drama:<projectId>`) on this machine.

```
Brief  →  Outline  →  Asset prompts  →  Shot prompts  →  Lay out on canvas
```

### Stage ① Brief

Fill in:

- **Story idea / synopsis / script excerpt** (optional if an Agent attachment is enabled — see below)
- **Genre / track** (optional; the model can infer one)
- **Episodes** (1–20)
- **Shots per episode limit** (3–24)
- **Episode duration tier**: Standard 90–120 s · Long 150–195 s · Manju (animated-style) 60–90 s
- **Aspect ratio**: 9:16 (vertical short drama) by default, 16:9, 3:4, 1:1
- **Style / audience notes** (optional)

Press **Generate outline**.

### Using uploaded script attachments

If you uploaded a `.md` / `.txt` script through the Agent's **附件** button (or dragged it onto the Agent panel), the Brief stage automatically detects it and shows a strip:

> **已识别 Agent 附件 · title · characters/length · locally split shots** with a **作为故事素材** (“use as story material”) checkbox, enabled by default.

You can leave the Brief textarea empty and click Generate outline. If the source file exceeds **20,000 characters**, H3-Canvas splits it into chunks of about 12,000 characters (up to 12 chunks, i.e., roughly 144,000 characters) and asks the model to condense each chunk into a faithful story summary — keeping character names/relations, key events and causality, conflicts and reversals, important dialogue, locations and episode hooks. A progress line shows `长剧本分段压缩 i/N…`. Longer files should be split and used in separate runs. If the source file cannot be read, the pipeline falls back to the typed brief.

### Stage ② Outline

The pipeline injects `short-drama-factory` guidance (skill manual + character bible + first-three-episodes hook card + beat sheet) and asks for:

```json
{
  "title": "...",
  "genre": "...",
  "logline": "...",
  "world": "...",
  "characters": [{"id":"c1","name":"...","role":"...","identity":"...","appearance":"stable appearance anchors","personality":"...","goal":"..."}],
  "scenes": [{"id":"s1","name":"...","description":"..."}],
  "props": [{"id":"p1","name":"...","description":"..."}],
  "episodes": [{"no":1,"title":"...","summary":"...","hook":"..."}]
}
```

Up to 5 characters, 4 scenes, 3 props, and the requested number of episodes. Every character gets stable **appearance anchors** (face/hair/costume colors/accessories) that later asset and shot prompts must reuse. Review/edit the JSON and confirm.

### Stage ③ Asset prompts

The pipeline injects `novel-characters`, `novel-art`, `lira-image-prompt-optimizer` (light), `film-lira-assets` (light) and the canvas asset-prompt format reference. It produces one prompt for every character, scene and prop:

- **character** → a character turnaround sheet (three-view sheet)
- **scene** → an empty scene concept image (no characters)
- **prop** → a prop design image on a neutral background

Output JSON: `{"assets":[{"id":"c1","type":"character","name":"...","aspect":"16:9","prompt":"..."}]}`.

#### Strict character prompt format (enforced)

Character prompts must be **exactly three paragraphs, in this fixed order, each on its own line**, separated by a single newline in the JSON string (written as `\n`):

1. Starts with **`左侧【三视图】`** — only the three full-body views (front, side, back). **Do not mention a facial close-up in the first paragraph.**
2. Starts with **`右侧【面部特写】`** — facial close-up description (gaze, mouth, brows, expression, mood; natural skin texture).
3. Starts with **`【画风】`** — lighting, neutral film-photography look, clean character-model render quality, high detail, restrained realism, suitable as a consistent reference for later video generation.

Template:

```
左侧【三视图】<era/theme>的<age/identity>概念设定图，同一角色的正面、侧面、背面三个全身视图。人物为<age, gender, build, identity>，<facial features, weathering, hair, expression>；身着<clothing: colors/materials, worn cuffs, hat/helmet/accessories, trousers, boots>。三个视图中的脸型、发型、服装、身材比例和气质保持一致。浅灰色无缝影棚背景，地面有轻微投影；画面中不出现任何文字、标签、Logo或水印，除该角色外无其他人物。
右侧【面部特写】<era/identity>，眼神…，嘴唇…，眉头…，气质…；皮肤保留自然纹理，不做过度磨皮，呈现<age range>真实的面部细节。
【画风】均匀柔和的前侧方影棚布光，中性胶片摄影质感，结合干净的角色模型渲染效果，高细节、写实克制，整体像可用于后续视频生成的统一角色设定参考图。
```

Example (Chinese, as required):

```
左侧【三视图】中国抗日时期的年轻战士概念设定图，同一角色的正面、侧面、背面三个全身视图。人物为18至20岁瘦削男性前线士兵，面容清瘦，脸上有风霜痕迹，短发，神情坚毅；身着灰蓝色棉军装，袖口磨白，头戴旧钢盔，下装灰蓝色棉质军裤，脚穿破旧军靴。三个视图中的脸型、发型、服装、身材比例和气质保持一致。浅灰色无缝影棚背景，地面有轻微投影；画面中不出现任何文字、标签、Logo或水印，除该角色外无其他人物。
右侧【面部特写】中国抗日时期的革命军士兵，眼神警惕而隐忍，嘴唇紧闭，眉头微蹙，气质坚毅克制；皮肤保留自然纹理，不做过度磨皮，呈现十八岁至二十岁年轻士兵真实的面部细节。
【画风】均匀柔和的前侧方影棚布光，中性胶片摄影质感，结合干净的角色模型渲染效果，高细节、写实克制，整体像可用于后续视频生成的统一角色设定参考图。
```

Rules enforced by the canvas:

- No extra/missing/reordered paragraphs, no blank lines, no numbering, Markdown, quotes, lead-in or trailing remarks.
- Markers must be exactly `左侧【三视图】`, `右侧【面部特写】`, `【画风】`.
- The first paragraph must not contain “特写” (close-up); the facial close-up belongs only in paragraph 2.
- Prompts are in Chinese; costume/hair/accessories follow the outline's `appearance` anchors; `aspect` is `"16:9"`.
- `parseAssets` automatically joins a one-line response into the three-line layout; `characterPromptProblems` validates missing/misordered paragraphs and flags “特写” in paragraph 1; the generation step fails with a clear message if a character prompt is invalid so you can regenerate or edit the JSON.
- The full reference lives in `resources/skills/h3-canvas-pipeline/references/asset-prompt-format.md`; `novel-characters/SKILL.md` carries the same constraint.

Scenes and props are a single Chinese paragraph (empty scene, no people/text; prop on a neutral background). Scene aspect follows the drama aspect (usually 9:16 or 16:9); props use 16:9.

### Stage ④ Shot prompts

The pipeline injects `novel-script`, `novel-storyboard` (including `h3-prompt.md` and `shot-writing.md`), `h3-prompt-writing` and the canvas `h3-rules`, then writes per-episode shots:

```json
{"episodes":[{"no":1,"title":"...","shots":[{"id":"e1s01","title":"...","seconds":5,"asset_refs":["c1","s1"],"prompt":"..."}]}]}
```

- Every episode gets at most the configured number of shots and at least three; `seconds` is an integer 1–15; per-episode total duration aims at the chosen tier.
- `asset_refs` lists asset ids in the exact order of `<Picture 1..N>` / `<Subject 1..N>` in the prompt (max 8). **Each shot must reference at least one valid asset, and every asset id must be referenced by at least one shot** so no node is left disconnected.
- Prompts are complete MiniMax-H3 video prompts: Ref2VA six-section format when references exist (`subject_definitions`, `summary`, `retention_analysis`, `detailed_description`, `overall_soundscape`, `non_diegetic_music`), or T2VA three-section format when there are no references. Dialogue lines use `(S1) says: <d>[Chinese] …</d>`.
- The review header shows `episodes · shots · per-episode seconds · reference edges N`; yellow warnings list any isolated shot (empty/invalid `asset_refs`) or unreferenced asset before you deploy. You can edit the JSON directly and fix them.

### Language rules for the whole pipeline

All human-readable output is **Simplified Chinese**: titles, episode names, shot titles, summaries, descriptions, asset prompts and the body of H3 video prompts. Only machine-readable/mandated technical tokens stay in English:

- JSON keys, enum values (`character`/`scene`/`prop`), `id`s and `asset_refs` ids;
- H3 section labels (`subject_definitions:`, `summary:`, `retention_analysis:`, `detailed_description:`, `overall_soundscape:`, `non_diegetic_music:`, `integrated_multimodal_description:`);
- `<Subject N>`, `<Picture N>`, `(S1) says: <d>[Chinese] …</d>`, `[Shot k]` / `At MM:SS.mmm` time codes.

These rules override contradicting language defaults in the source skills (e.g., the English-first H3 prompt docs).

### Stage ⑤ Lay out on canvas

Press **确认分镜 → 铺到画布**. The canvas generates one `create_graph` operation from the confirmed JSON:

- **Asset image nodes** — one per asset, Chinese prompt, `aspect` per asset (`16:9` for characters/props, drama aspect for scenes), `mp: 4mp`, grouped as `资产·角色`, `资产·场景`, `资产·道具`.
- **Shot video nodes** — one per shot, prompt as authored, `seconds`, drama `aspect`, `mp: 0.98`; `submode: multiref` when `asset_refs` is non-empty, otherwise `standard`; grouped by episode.
- **Reference edges** — added in `asset_refs` order from each asset image node to the shot video node, so `<Picture N>` in the prompt matches the incoming reference order.
- Up to 160 nodes and 600 edges per deployment. If the graph would exceed the node cap, reduce episodes/shots/assets.

The pipeline **does not run generation automatically**. After deployment:

1. Run the asset image nodes (one per character/scene/prop) — they must produce actual images.
2. Then run each episode's shot video nodes. Their upstream asset images now have `assetPath` and become input references; if an upstream is still empty, the video node warns you before submitting instead of failing with a misleading “no reference material” error.

The same canvas build validates that every generated character asset prompt follows the strict three-paragraph format; scenes and props have no such paragraph requirement.

### Notes and limits

- A capable LLM is required (64k+ context recommended). Each stage injects roughly 20–35k characters of skill guidance plus your confirmed artifacts; a small context model can truncate output or return invalid JSON.
- Model failures are shown in the workbench as red error text; you can regenerate the stage or edit the JSON directly.
- The bundled `short-drama-factory` Python validation scripts (`validate_episode.py`, `final_qc.py`, etc.) are included as skill files for reference/inspection; the current pipeline relies on the canvas's structural validation (JSON schema, asset references, strict character format) plus your stage-by-stage review instead of automatically executing those scripts.
- Short-Drama Factory changes are part of the canvas front end only; Studio/engine files are not modified.
