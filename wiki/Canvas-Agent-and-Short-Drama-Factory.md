# Canvas Agent & Short-Drama Factory

## 1. The built-in Agent

The particle orb at the bottom-right opens the **Canvas Agent**. It uses the LLM configured under **Settings → Model API** and can:

- answer creative/technical questions and draft or rewrite prompts;
- inspect the current canvas summary and recent conversation (the last 12 turns are sent as context);
- emit whitelisted canvas operations — create nodes, create graphs, connect, rename, move, set prompts/parameters, group, layout, focus — which the renderer validates and applies;
- dangerous operations such as deleting nodes or running generation are held for your confirmation;
- read the built-in skill library under `resources/skills` on demand.

Agent panel header buttons: **短剧工厂** (Short-Drama Factory), **体检** (local canvas check — empty prompts, broken links, parameter conflicts) and the collapse button. Attachments are uploaded using the bottom **附件** button or by dropping `.md/.txt` files onto the Agent panel. The panel expands from and collapses back to the orb center; messages slide in as they arrive.

### Bundled skills

`resources/skills` is packed into the application and includes:

- `h3-canvas-pipeline` — canvas handbook: node semantics, wiring rules, H3 parameters, script→canvas procedure and the forced asset/shot prompt format references.
- `short-drama-factory` **v5.1** — the industrial short-drama writing system (outline, hooks, beats, dialogue doctor, reversals, QC scripts, etc.).
- `novel-outline`, `novel-characters`, `novel-art`, `novel-script`, `novel-storyboard`, `novel-staging` — the novel/short-drama adaptation suite (outline, casting, art, script, storyboard, staging).
- `h3-prompt-writing`, `acting-system-v7`, `电影级视频提示词-higgsfield风格`, `lira-image-prompt-optimizer`, `film-lira-assets`.

The Agent automatically picks a matching creative skill from the skill index based on your message keywords and injects it together with the pipeline handbook.

---

## 2. Short-Drama Factory 0→1 pipeline

Open **Agent → 短剧工厂**. The workbench is a staged wizard. Each stage produces a human-readable, editable JSON draft; nothing moves to the next stage until you review and confirm it. Progress and artifacts are saved per project in the browser's local storage (`h3:drama:<projectId>`) on this machine.

```
Brief  →  Outline  →  Asset prompts  →  Shot prompts  →  Lay out on canvas
```

### Stage ① Brief

Fill in:

- **Story idea / synopsis / script excerpt** (optional if an Agent attachment is enabled)
- **Genre / track** (optional; the model can infer one)
- **Episodes** (1–20, free-typed numeric input)
- **Shots per episode limit** (3–24, free-typed numeric input)
- **Episode duration tier** (per episode): Standard 90–120 s · Long 150–195 s · Manju (animated-style) 60–90 s
- **Total film duration target (seconds, optional)**: leave blank to use tier × episodes; set an explicit total (for example `180` for a 3-minute film) to divide the duration evenly across episodes regardless of the tier preference. The form shows the live plan: episodes × shots per episode = total shots, average seconds per shot and total film length; impossible combinations (for example a target longer than shots × 15 s can hold) are flagged and blocked before generation.
- **Aspect ratio**: 9:16 (vertical short drama) by default, 16:9, 3:4, 1:1
- **Style / audience notes** (optional)

Press **Generate outline**.

### Using uploaded script attachments

If you uploaded a `.md` / `.txt` script through the Agent's attachment button (or dragged it onto the Agent panel), the Brief stage automatically detects it and shows an attachment strip with the recognized title, character count and locally split shot count. The **作为故事素材** (“use as story material”) checkbox is enabled by default.

You can leave the Brief textarea empty and click Generate outline. If the source file exceeds **20,000 characters**, H3-Canvas splits it into chunks of about 12,000 characters (up to 12 chunks, roughly 144,000 characters) and asks the model to condense each chunk into a faithful story summary — keeping character names/relations, key events and causality, conflicts and reversals, important dialogue, locations and episode hooks. A progress line shows `长剧本分段压缩 i/N…`. Longer files should be split and used in separate runs. If the source file cannot be read, the pipeline falls back to the typed brief.

### Stage ② Outline

The pipeline injects `short-drama-factory` guidance and asks for:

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

The pipeline produces one prompt for every character, scene and prop:

- **character** → a character turnaround sheet (three-view sheet, 16:9)
- **scene** → an empty scene concept image (no people; aspect follows the drama aspect, usually 9:16 or 16:9)
- **prop** → a prop design image on a neutral background (16:9)

Output JSON: `{"assets":[{"id":"c1","type":"character","name":"...","aspect":"16:9","prompt":"..."}]}`.

#### Character prompt format (strict, three paragraphs)

Character prompts must be **exactly three paragraphs, in this fixed order, each on its own line**, separated by single newlines in the JSON string:

1. Starts with the literal marker **`左侧【三视图】`** — only the three full-body views (front, side, back). Do not mention a facial close-up in this paragraph.
2. Starts with **`右侧【面部特写】`** — facial close-up description (gaze, mouth, brows, expression, mood; natural skin texture).
3. Starts with **`【画风】`** — lighting, neutral film-photography look, clean character-model render quality, high detail, restrained realism.

Rules: no extra/missing/reordered paragraphs, no blank lines, numbering, Markdown or lead-in remarks; the first paragraph must not contain `特写`; prompts are written in Chinese; costume/hair/accessories follow the outline's `appearance` anchors. The complete Chinese template and a full example are in `resources/skills/h3-canvas-pipeline/references/asset-prompt-format.md`. The generation step validates the format and asks you to regenerate or fix the JSON if it fails.

#### Scene prompt format (strict, six lines / five sections)

Scene prompts are forced to this exact layout, in Chinese, with six lines:

```
场景主图
【主场景】...
【光线】...
【地标】...
【材质】...
【画风】...
```

1. **`场景主图`** is the fixed first line.
2. **`【主场景】`** — camera position/view, aspect and how the frame is filled, near-to-far spatial depth, furniture/objects, left/right/back placement, time of day and atmosphere; end with `画面里没有人。` (empty scene, no people).
3. **`【光线】`** — time of day, key-light direction/color temperature/falloff, fill lights, warm/cool contrast, light quality and shadow depth.
4. **`【地标】`** — every key landmark/furniture/prop position relative to the camera (left/right/front/back/near/far) and state; finish with `左右前后关系不可调换。`.
5. **`【材质】`** — surface materials, stains, wear, aging, moisture, oil sheen, wrinkles, chips, etc.
6. **`【画风】`** — cinematic texture, palette and brightness, light quality, restrained sharpening, grain, depth of field and composition depth.

The five markers must appear once each, in the order above, on their own lines; no extra lines, no `<Picture>`/`<Subject>` markers, no people, no Chinese/English mixing in prose. The full Chinese examples live in `asset-prompt-format.md`; the canvas validates the scene format and asks for regeneration if it is wrong. Changing the brief aspect changes the orientation description in `【主场景】` (for example vertical 9:16 or horizontal 16:9).

### Stage ④ Shot prompts

The pipeline writes per-episode shots:

```json
{"episodes":[{"no":1,"title":"...","shots":[{"id":"e1s01","title":"...","seconds":5,"asset_refs":["c1","s1"],"prompt":"..."}]}]}
```

- Every episode gets at most the configured number of shots and at least three; `seconds` is an integer 1–15; per-episode total duration aims at the chosen tier.
- `asset_refs` lists asset ids in the exact order of `<Picture 1..N>` / `<Subject 1..N>` in the prompt (max 8). Each shot must reference at least one valid asset when assets exist, and every asset id must be referenced by at least one shot so no node is left disconnected.
- **Strict shot prompt format (canvas enforced)** — every prompt uses the following six section headers, each on its own line, in this order, with exactly one blank line between sections:
  `subject_definitions:` → `summary:` → `retention_analysis:` → `detailed_description:` → `overall_soundscape:` → `non_diegetic_music:`.
  - **Reference video (Ref2VA, non-empty `asset_refs`)**: `subject_definitions` has one line per asset in `asset_refs` order: `<Subject k> 是 <Picture k> 中的角色/场景/道具…` with the fixed role/scene/prop sentences; `summary` begins `[reference generation] `; `retention_analysis` has one `<Subject k> (appears in [Shot 1]): fully_preserved - …锁定为 <Picture k>。` line per subject; `detailed_description` starts with a Chinese style line, then `[Shot k]`, a standalone time-code line such as `00:00.000–00:03.000`, and the shot body; dialogue uses `角色名 (S1) … <d>[Chinese] …</d>`.
  - **Text-to-video (T2VA, empty `asset_refs`)**: the same six headers and layout, but **no `<Picture` anywhere**; `subject_definitions` lines become pure text constraints (`<Subject k> 是角色/场景/道具…，文字约束：…。`), `summary` begins `[text generation] `, and `retention_analysis` uses `按文字约束保持…` instead of `锁定为 <Picture k>`.
- The full exact templates and complete Ref2VA/T2VA examples are in `resources/skills/h3-canvas-pipeline/references/shot-prompt-format.md` and are injected into the stage. Prompts are Simplified Chinese; only the six section keys, `<Subject N>`, `<Picture N>`, `[Shot k]`, `[reference generation]` / `[text generation]`, `fully_preserved`, `<d>[Chinese] …</d>` and time codes remain technical English tokens.
- **Budget validation**: the outline must contain exactly the requested number of episodes. Shot generation runs episode by episode and in batches of up to six shots, with each batch told its exact shot count and required seconds sum. After every response the canvas checks the shot count, per-shot 1–15 integer seconds, exact per-episode and total duration budgets, valid non-empty `asset_refs`, and the prompt format; failures are retried automatically with concrete feedback and are never silently accepted. Edited JSON is checked again before deployment.
- **Validation**: generated shots are checked immediately; missing/misordered sections, wrong subject-definition sentences, missing retention lines, missing `[Shot k]`/time codes, T2VA containing `<Picture`, stray text or wrong summary prefixes are reported and the stage asks you to regenerate. The same checks run again when you press **确认分镜 → 铺到画布**, which blocks deployment if the format is invalid. One-line `summary: content` style output is normalized into the proper six-section layout automatically.

### Language rules for the whole pipeline

All human-readable output is **Simplified Chinese**: titles, episode names, shot titles, summaries, descriptions, asset prompts and the body of H3 video prompts. Only machine-readable/mandated technical tokens stay in English: JSON keys/enums/ids; the six section labels; `<Subject N>`, `<Picture N>`, `<d>[Chinese] …</d>`, `[Shot k]`, time codes and format markers. These rules override contradicting language defaults in the source skills.

### Stage ⑤ Lay out on canvas

Press **确认分镜 → 铺到画布** (after the format checks pass). The canvas generates one `create_graph` operation from the confirmed JSON:

- **Asset image nodes** — one per asset, Chinese prompt, `aspect` per asset (`16:9` for characters/props, drama aspect for scenes), `mp: 4mp`, grouped as `资产·角色`, `资产·场景`, `资产·道具`.
- **Shot video nodes** — one per shot, prompt as authored, `seconds`, drama `aspect`, `mp: 0.98`; `submode: multiref` when `asset_refs` is non-empty, otherwise `standard`; grouped by episode. Node frames use the same `fitNodeSize` longest-side-340 rule as every other media node (9:16 → 191×340).
- **Reference edges** — added in `asset_refs` order from each asset image node to the shot video node, so `<Picture N>` in the prompt matches the incoming reference order.
- Up to 160 nodes and 600 edges per deployment. If the graph would exceed the node cap, reduce episodes/shots/assets.

The pipeline **does not run generation automatically**. After deployment:

1. Run the asset image nodes (one per character/scene/prop) — they must produce actual images.
2. Then run each episode's shot video nodes. Their upstream asset images now have `assetPath` and become input references; if an upstream is still empty, the video node warns you before submitting instead of failing with a misleading “no reference material” error.

### Notes and limits

- A capable LLM is required (64k+ context recommended). Each stage injects roughly 20–35k characters of skill guidance plus your confirmed artifacts; a small context model can truncate output or return invalid JSON.
- Model failures are shown in the workbench as red error text; you can regenerate the stage or edit the JSON directly.
- The bundled `short-drama-factory` Python validation scripts are included as skill files for reference/inspection; the current pipeline relies on the canvas's structural validation (JSON schema, asset references, strict character/scene/shot formats) plus your stage-by-stage review.
- Short-Drama Factory changes are part of the canvas front end only; Studio/engine files are not modified.
