# Troubleshooting & FAQ

## Backend / startup

### “Tela 后端未连接” or the Studio process exits immediately

- Open **Settings → Tela Backend** and check the address/model directory, then reconnect.
- Check `%APPDATA%\H3-Canvas\logs\tela-backend.log` — H3-Canvas records startup failures with the exit code and a short error summary (missing dependencies, ImportError, half-finished upgrade, etc.).
- Make sure the runtime was assembled/extracted completely; if the read-only integrity check reports missing or modified files, restore the official Studio runtime (a complete release runtime is included in the release zip).
- After updating the canvas, fully restart it so the current Studio process is restarted with the updated preview bridge.

### Model manager shows missing models / generation cannot start

Model weights are not shipped. Open **Settings → Model Manager** and install the checkpoints required by the selected mode (diffusion model, text encoder, VAE, LoRA, latent upscaler, refmods, preview decoder…), or copy files into `tela\models`. GPU memory errors: lower megapixels, close other GPU applications, or adjust the VRAM budget in Tela settings.

### Proxy / LLM timeouts in China

Run `resources\tools\install-net-routing.ps1` once (installs `sitecustomize.py` in the Tela venv; local and Chinese endpoints go direct, overseas hosts probe the local proxy). Also check **Settings → Model API** — the base URL must be reachable from the canvas main process (it applies the same routing policy).

## Generation errors

### “参数冲突拦截（防呆保护）…” (parameter conflict guard)

The backend blocks incompatible feature combinations instead of wasting a run. Common cases:

- **Spectral (`--spectral on/speed`)** is mutually exclusive with: latent second-pass upscaler (`--latent-upscaler`), windowing, extend, dub, Viggle Remake (`--remake`), inpaint/mask/FaceFix, ControlNet/structure control, strong guidance (guidance/slg), and others. Spectral also only supports samplers `lcm`, `euler`, `piflow`, `res_multistep`, `dpmpp_2m`.
  - To use Spectral: set the **latent upscaler** block to off (and any other conflicting feature).
  - To use latent second-pass upscaling: set Spectral to `off`.
  - On swap nodes, selecting **Viggle Swap (Remake)** or filling **keyframe anchors** (pins / lock ratio) shows a yellow Spectral conflict notice with a **关闭 Spectral** button.
- **Multiref with no usable references**: see below.
- Other messages follow the same pattern — disable the named feature or consult the conflict's suggested fix.

### “多参模式下请至少添加 1 个参考素材或 RefMod 模块” (multiref_empty)

The request arrived with `submode=multiref` but zero reference items. In the canvas:

- Make sure the upstream asset image nodes have **actually finished generating** (they need an `assetPath`). Empty image nodes are ignored as references.
- As of v1.3.1, edges from content-bearing upstream nodes are counted as input references **even if they were created as lineage edges while the upstream was still empty**. No re-wiring is needed; after the upstream gets its image, rerun the video node.
- `create_graph` now records edges from image/video/audio/text nodes as `input` from the start, so newly deployed Short-Drama Factory graphs don't hit this.
- If the video node uses multiref (or the prompt contains `<Picture N>` / `<Subject N>`) with no usable references, H3-Canvas now shows a preflight toast asking you to run the upstream asset image nodes first instead of submitting a failing job.
- Check `<Picture N>` references match the incoming reference order; each shot's `asset_refs`/connections must be in the intended order.

### `refmod` / LoRA / VAE errors

Install the referenced models in Model Manager or choose the appropriate recipe; the error text from the engine is shown on the node (click to expand) and logged in Studio's log panel / `%APPDATA%\H3-Canvas\logs\tela-backend.log`.

### Long generation keeps windowing / stops at time limit

Long video prompts are split into windows by the engine. Check duration limits and per-request warnings; split into shorter shots or use tail-frame continuation.

## Preview questions

### Why is the preview for an image low-resolution / blurry colors?

Image jobs use `linear` latent preview (low-resolution projection of the latent) because TAEH3 does not provide stepwise frames for images / large images. It updates during sampling and is replaced by the clear final image on completion. The preview is intentionally coarse (tens of pixels) — good for composition/tonal guidance only.

### Image preview was blank before; now it works, but my current window still doesn't show it

- The preview bridge is installed in the Tela `.venv` when the canvas launches Studio. Restart the canvas **and** the backend (or restart the whole app) after updating so the bridge v2 (`--preview linear` for images, TAEH3 for video) is loaded. A Studio process that is already running keeps its old bridge.
- Video preview needs the TAEH3 decoder installed; without it video preview falls back to linear/HUD.

### The node still shows the previous task's image while a new task is starting

As of v1.3.1 the canvas clears the node preview the moment a new generation starts, and the main process routes preview frames only to the Studio queue's actually active task. If you still see stale content, make sure you are on v1.3.1 or newer and restart the canvas (main-process routing code is loaded at startup; a renderer-only refresh is not enough for the routing change).

### Selected 9:16 but the preview/frame looks like 16:9

Fixed in v1.3.1:

- Changing the aspect ratio reshapes the node frame to the chosen aspect and discards the old output's pixel dimensions for layout (`applyAspectFrame`).
- At generation start the node frame is checked against the actual `aspect` being submitted and corrected if mismatched.
- Agent-created graphs size frames from each node's `tela.aspect` (9:16 → 259×460, 16:9 → 460×259, etc.).

If an existing node still looks wrong, reselect the aspect ratio from the dropdown or start the job — the frame will be corrected before preview. Preview images may be object-cover cropped to the node frame; the actual output retains the selected aspect.

### Image node steps/sampler were locked

Fixed in v1.3.1: image nodes can set **steps** and **sampler** in the panel. `steps = 0` / `sampler = auto` keeps the engine default (embedded-PDD image checkpoints use their built-in ~6-step default); `steps > 0` is sent as `--steps N`; the chosen sampler is sent as `--sampler`. **Restart the canvas completely** after upgrading because the request mapping runs in the Electron main process.

## Short-Drama Factory / Agent

### “先到 设置 → 模型 API 配置接口地址与模型”

The built-in Agent and drama pipeline need an OpenAI-compatible chat model. Configure it in **Settings → Model API**, test, then reopen the Agent. A 64k+ context model is recommended; the pipeline injects large skill texts per stage.

### Stage JSON is invalid / model returned no JSON

The stage shows red error text. You can edit the JSON in the textarea and confirm again, or click **重新生成本阶段**. Missing fields, unknown asset ids and wrong paragraph formats are reported explicitly. For very long episodes/scripts, lower the episode count or shots-per-episode, or split the input.

### Character prompts fail validation

Character prompts must be exactly three paragraphs, each on its own line, starting with `左侧【三视图】`, `右侧【面部特写】`, `【画风】` in that order. Do not mention a facial close-up (“特写”) in the first paragraph — it belongs only to paragraph 2. A one-line response is normalized automatically, but missing/misordered markers or a close-up mention in paragraph 1 is rejected; regenerate the assets stage or fix the JSON manually. See [Canvas Agent & Short-Drama Factory](Canvas-Agent-and-Short-Drama-Factory.md).

### Long uploaded script fails or is truncated

Attachments longer than 20,000 characters are automatically split into ~12,000-character chunks and summarized (up to 12 chunks ≈ 144,000 characters). Files beyond that limit (or very large files) should be split into several documents and processed in separate runs. If the file path moved, the pipeline falls back to the brief text — re-upload the attachment.

### A shot video node says it has no reference / stays isolated

Every shot should include at least one valid asset id in `asset_refs`, and every asset should be referenced by at least one shot. The shots stage shows `引用连线 N 条` plus yellow warnings listing isolated shots/unreferenced assets; edit the JSON or regenerate before pressing **确认分镜 → 铺到画布**. The pipeline only deploys nodes/prompts/edges — remember to run the asset image nodes first, then the shot video nodes.

### The stage text or prompts are in Chinese although the skill docs are English

That is intended: Short-Drama Factory outputs Chinese prose and Chinese H3 prompt bodies, keeping only machine-required keys/tokens in English (see the language section in the pipeline page). The rules override conflicting skill defaults.

## Copy / paste / wiring

### Copied nodes lose their connections?

Fixed in v1.3.1. `Ctrl+C` / `Ctrl+V` and `Ctrl+D` preserve **internal edges between copied nodes** and **incoming edges from external nodes into the copied nodes** (the new copies connect from the same external upstream). Edges from a selected node to an unselected external downstream node are not duplicated by design — select both ends to copy that connection too.

### An existing line is ignored as a reference

Make sure the upstream node actually contains content (`assetPath` for image/video/audio, non-empty text). Lines from empty nodes only represent flow/lineage until content exists; once it exists, the canvas treats the incoming edge from a content-bearing upstream as an input reference.

## Still stuck?

- Open an issue at <https://github.com/861220wangyu-debug/XY-H3-Canvas/issues> with the version (currently v1.3.2), the node type/mode, the error text from the node, and the relevant backend log lines.
- For upstream engine behavior also see [sfumato-ai/tela](https://github.com/sfumato-ai/tela) and [panxxpan/Tela-H3-Studio](https://github.com/panxxpan/Tela-H3-Studio).
