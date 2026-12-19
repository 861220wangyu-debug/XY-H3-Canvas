# Troubleshooting & FAQ

## Backend / startup

### “Tela backend is not connected” or the Studio process exits immediately

- Open **Settings → Tela Backend**, check the address/model directory and reconnect.
- Check `%APPDATA%\H3-Canvas\logs\tela-backend.log` — H3-Canvas records startup failures with the exit code and a short error summary (missing dependencies, ImportError, half-finished upgrade, etc.).
- If an old local Studio process is stuck on the configured port and stops responding, the launcher clears the local runtime process tree and starts a fresh instance automatically. If the port is held by an unrelated program, the message names the process and PID; close it or change the Tela port in Settings.
- Make sure the runtime was assembled/extracted completely; if the read-only integrity check reports missing or modified files, restore the official runtime from the release archive.
- After updating the canvas, fully restart it so Studio is restarted with the current preview bridge.

### Model Manager shows missing models / generation cannot start

Model weights are not shipped. Open **Settings → Model Manager** and install the checkpoints required by the selected mode (diffusion model, text encoder, VAE, LoRA, latent upscaler, refmods, preview decoder…), or copy files into `tela\models`. For GPU memory errors: lower megapixels, close other GPU applications, or adjust the VRAM budget in Tela settings.

### Proxy / LLM timeouts in China

Run `resources\tools\install-net-routing.ps1` once (installs `sitecustomize.py` in the Tela venv; local and Chinese endpoints go direct, overseas hosts probe the local proxy). Also check **Settings → Model API** — the base URL must be reachable from the canvas main process (it applies the same routing policy).

## Generation errors

### “Parameter conflict guard” (参数冲突拦截)

The backend blocks incompatible feature combinations instead of wasting a run. Common cases:

- **Spectral (`--spectral on/speed`)** is mutually exclusive with: latent second-pass upscaler (`--latent-upscaler`), windowing, extend, dub, Viggle Remake (`--remake`), inpaint/mask/FaceFix, ControlNet/structure control, strong guidance (guidance/slg), and others. Spectral also only supports samplers `lcm`, `euler`, `piflow`, `res_multistep`, `dpmpp_2m`.
  - To use Spectral: set the **latent upscaler** block to off (and any other conflicting feature).
  - To use latent second-pass upscaling: set Spectral to `off`.
  - On swap nodes, selecting **Viggle Swap (Remake)** or filling **keyframe anchors** (pins / lock ratio) shows a yellow Spectral conflict notice with a **turn off Spectral** button.
- **Multiref with no usable references**: see below.
- Other messages follow the same pattern — disable the named feature or follow the conflict's suggested fix.

### “At least one reference asset or RefMod module is required in multiref mode” (multiref_empty)

The request arrived with `submode=multiref` but zero reference items. In the canvas:

- Make sure the upstream asset image nodes have **actually finished generating** (they need an `assetPath`). Empty image nodes are ignored as references.
- Edges from content-bearing upstream nodes are counted as input references even if they were created as lineage edges while the upstream was still empty. No re-wiring is needed; after the upstream gets its image, rerun the video node.
- `create_graph` records edges from image/video/audio/text nodes as input from the start, so deployed Short-Drama Factory graphs do not hit this.
- If a video node uses multiref (or the prompt contains `<Picture N>` / `<Subject N>`) with no usable references, H3-Canvas shows a preflight notice asking you to run the upstream asset image nodes first instead of submitting a failing job.
- Check `<Picture N>` references match the incoming reference order; each shot's `asset_refs`/connections must be in the intended order.

### `refmod` / LoRA / VAE errors

Install the referenced models in Model Manager or choose the appropriate recipe; the error text from the engine is shown on the node (click to expand) and logged in Studio's log panel / `%APPDATA%\H3-Canvas\logs\tela-backend.log`.

### Long generation keeps windowing / stops at time limit

Long video prompts are split into windows by the engine. Check duration limits and per-request warnings; split into shorter shots or use tail-frame continuation.

## Preview questions

### Why is an image preview low-resolution / blurry?

Image jobs use `linear` latent preview (a low-resolution projection of the latent) because TAEH3 does not provide stepwise frames for images or large images. It updates during sampling and is replaced by the clear final image on completion. The preview is intentionally coarse (tens of pixels) — useful for composition and tonal guidance only.

### Image preview used to be blank; how do I get it to show?

- The preview bridge is installed in the Tela `.venv` when the canvas launches Studio. After updating, restart the canvas **and** the backend so the bridge (`--preview linear` for images, TAEH3 for video) is loaded. A Studio process that is already running keeps the bridge it loaded at startup.
- Video preview needs the TAEH3 decoder installed; without it video preview falls back to linear/HUD.

### The node still shows the previous task's image while a new task is starting

The canvas clears the node preview the moment a new generation starts, and the main process routes preview frames only to the Studio queue's actually active task. If stale content appears, fully restart the canvas so the main-process routing is reloaded.

### Selected 9:16 but the frame/preview looks like 16:9

- Changing the aspect ratio reshapes the node frame to the chosen aspect and discards the old output's pixel dimensions for layout.
- At generation start the node frame is checked against the submitted `aspect` and corrected if mismatched; generating and ungenerated media nodes follow the selected aspect.
- All media nodes use the unified longest-side-340 rule: 9:16 → 191×340, 16:9 → 340×191, 1:1 → 340×340. Completed nodes with real output dimensions use the actual pixel ratio.
- If an existing node still looks wrong, refresh the canvas or reselect the aspect ratio / start the job — the frame is corrected automatically. Preview images may be object-cover cropped to the node frame; the actual output retains the selected aspect.

### Image node steps/sampler are locked

Image nodes can set **steps** and **sampler** in the panel. `steps = 0` / `sampler = auto` keeps the engine default; `steps > 0` is sent as `--steps N`; the chosen sampler is sent as `--sampler`. Restart the canvas completely after upgrading because the request mapping runs in the Electron main process.

## Short-Drama Factory / Agent

### “Configure the API address and model in Settings → Model API first”

The built-in Agent and drama pipeline need an OpenAI-compatible chat model. Configure it in **Settings → Model API**, test, then reopen the Agent. A 64k+ context model is recommended; the pipeline injects large skill texts per stage.

### Stage JSON is invalid / model returned no JSON

The stage shows red error text. You can edit the JSON in the textarea and confirm again, or click the regenerate-stage button. Missing fields, unknown asset ids and wrong prompt formats are reported explicitly. For very long episodes/scripts, lower the episode count or shots-per-episode, or split the input.

### Character prompts fail validation

Character prompts must be exactly three paragraphs, each on its own line, starting with `左侧【三视图】`, `右侧【面部特写】`, `【画风】` in that order. Do not mention a facial close-up (`特写`) in the first paragraph — it belongs only to paragraph 2. One-line responses are normalized automatically, but missing/misordered markers or a close-up mention in paragraph 1 is rejected; regenerate the assets stage or fix the JSON manually.

### Scene prompts fail validation

Scene prompts must be exactly six lines: `场景主图` followed by `【主场景】`, `【光线】`, `【地标】`, `【材质】`, `【画风】` — each marker on its own line, in that order, with no extra lines or `<Picture>`/`<Subject>` markers. A cramped single-line response is normalized when it contains the markers; missing/misordered markers or extra lines are rejected. Regenerate the assets stage or fix the JSON manually.

### Shot prompts fail validation

Shot prompts must use the six headers in order: `subject_definitions:`, `summary:`, `retention_analysis:`, `detailed_description:`, `overall_soundscape:`, `non_diegetic_music:`, each on its own line with exactly one blank line between sections. Reference shots need `<Subject k> 是 <Picture k> 中的角色/场景/道具…`, `[reference generation]`, and `fully_preserved - …锁定为 <Picture k>。` lines; text-only shots use the six-section text-constraint version with `文字约束：`, `[text generation]`, `按文字约束保持…`, and no `<Picture` anywhere. Missing/misordered sections, wrong retention lines, missing `[Shot k]`/time codes or stray text are reported and block deployment — regenerate or edit the JSON to match the format examples in the built-in skill reference.

### Long uploaded script fails or is truncated

Attachments longer than 20,000 characters are automatically split into ~12,000-character chunks and summarized (up to 12 chunks ≈ 144,000 characters). Files beyond that limit should be split into several documents and processed in separate runs. If the file path moved, the pipeline falls back to the brief text — re-upload the attachment.

### A shot video node says it has no reference / stays isolated

Every shot should include at least one valid asset id in `asset_refs`, and every asset should be referenced by at least one shot. The shots stage shows the reference edge count plus yellow warnings listing isolated shots/unreferenced assets; edit the JSON or regenerate before deploying. The pipeline only deploys nodes/prompts/edges — remember to run the asset image nodes first, then the shot video nodes.

### The stage text or prompts are in Chinese although the skill docs are English

That is intended: Short-Drama Factory outputs Chinese prose and Chinese H3 prompt bodies, keeping only machine-required keys/tokens in English. The canvas language rules override conflicting skill defaults.

## Copy / paste / wiring

### Copied nodes lose their connections?

`Ctrl+C` / `Ctrl+V` and `Ctrl+D` preserve **internal edges between copied nodes** and **incoming edges from external nodes into the copied nodes** (the new copies connect from the same external upstream). Edges from a selected node to an unselected external downstream node are not duplicated by design — select both ends to copy that connection too.

### An existing line is ignored as a reference

Make sure the upstream node actually contains content (`assetPath` for image/video/audio, non-empty text). Lines from empty nodes only represent flow/lineage until content exists; once it exists, the canvas treats the incoming edge from a content-bearing upstream as an input reference.

### Clicking a node's buttons selects the whole node

Only clicking the node card/title/preview focuses the node and opens its settings card. Action buttons such as zoom/fullscreen, continue/tail-extend, text edit and the failure badge act without selecting the node.

## Still stuck?

- Open an issue at <https://github.com/861220wangyu-debug/XY-H3-Canvas/issues> with the application version shown in the title bar / release page, the node type/mode, the error text from the node, and the relevant backend log lines.
- For upstream engine behavior also see [sfumato-ai/tela](https://github.com/sfumato-ai/tela) and [panxxpan/Tela-H3-Studio](https://github.com/panxxpan/Tela-H3-Studio).
