# Tela Backend & Models

H3-Canvas is the canvas/desktop layer. Actual inference is performed by the bundled **Tela** runtime:

| Component | Role | Bundled |
|---|---|---|
| **tela** (`tela\bin\tela.exe`) | Native local audio/video generation engine (checkpoint loading, sampling, VAE decode, H.264/FFmpeg output) | Yes |
| **Tela-H3-Studio** (`tela\studio`) | FastAPI service layer, `/api/generate/*` endpoints, task queue, model catalog and Web UI | Yes |
| **FFmpeg / FFprobe**, CUDA runtime | Media encoding/probing and GPU support | Yes |
| **Portable Python venv** | Runs Studio and hosts the preview bridge | Yes |

H3-Canvas only calls the Studio HTTP API; it does not modify upstream Studio or engine files. The runtime distributed in the release is assembled from the official upstream release archives, with checksum and signed-manifest verification during packaging. At startup the canvas performs a read-only integrity check and reports any missing/tampered runtime files — it does not patch or “self-heal” Studio files. If an old Studio process is left on the configured port and stops responding, the launcher clears the local runtime process tree and starts a fresh one; if an unrelated program owns the port, it reports that program immediately.

## Runtime directory layout

Inside the extracted release folder:

```
H3-Canvas.exe
resources\
  app.asar                  # canvas code, UI and bundled skills (resources/skills inside the asar)
  tools\downloader\...      # fast downloader
logs → %APPDATA%\H3-Canvas\logs\tela-backend.log
tela\
  bin\tela.exe              # engine binary
  studio\                   # Tela-H3-Studio Python sources (unmodified)
  .venv\                    # portable Python environment (+ preview bridge in site-packages)
  models\                   # checkpoints (download via Model Manager or place manually)
  assets\ presets\          # engine assets and built-in recipes
  outputs\                  # generated media, caches
  updates\                  # update/backup area
```

User projects/configs are stored in `%APPDATA%\H3-Canvas`, separate from the program folder. To remove the app completely delete both locations.

## Connecting the backend

1. **Settings → Tela Backend**: confirm the base URL (for the bundled runtime it is started/connected automatically on localhost) and the model directory.
2. Click **Connect and Save**. The status panel shows engine/Python availability, GPU/CUDA info, FFmpeg, and capabilities.
3. The canvas logs backend startup output and shows immediate errors if the Studio process exits (with exit code / short message). Full startup logs are written to `%APPDATA%\H3-Canvas\logs\tela-backend.log`.

### Backend settings in the canvas

Under **Settings → Tela Backend** you can tune:

- **VRAM budget**: recommended / low / high / custom / unlimited.
- **Video codec / preset**: `libx264` / `auto` / `h264_nvenc` (NVENC availability depends on engine capabilities), and libx264 or NVENC presets (p1–p7, ultrafast…placebo).
- **Preview mode** (Studio setting `preview_mode`: `auto`, `taeh3_12`, `taeh3_24`, `linear`, `off`). H3-Canvas's bridge overrides image jobs to use latent linear preview while keeping TAEH3 for video (see below).
- Model directory, download source, extra model directories, network routing, engine update/maintenance controls.

## Models

Model weights are **not shipped** in the release archive. Use the built-in **Model Manager** (**Settings → Model Manager**) to view the catalog, check installed/missing status and download checkpoints (with multi-threaded accelerated downloads, mirror fallback, live progress and cancel). Alternatively place weight files directly under `tela\models` following Tela's expected subdirectories (diffusion models, text encoders, VAEs, LoRAs, latent upscalers, refmods, preview decoders, etc.).

Hardware guidance:

- NVIDIA GPU with 6 GB VRAM minimum; 12 GB is recommended for longer 1080p footage / larger image checkpoints.
- Model storage is typically 60–120 GB depending on the chosen checkpoints; an independent disk is advised.
- Generation is globally single-concurrency in Studio; additional jobs queue.

### Preview decoder (TAEH3)

TAEH3 (`taeh3_decoder_int8.safetensors`, ~9.9 MB) powers real-time neural preview frames. Its catalog entry in Model Manager can be installed with one click; for packaged builds the file is looked up in the model directory (`vae_approx/` or `vae/`). Without it, video preview falls back to linear/HUD preview.

## Preview pipeline (how frames reach the canvas)

1. Studio streams log events over SSE (`/api/logs/stream`); the canvas Tela service (`src/main/tela/service.ts`) subscribes and routes frames to the **actually rendering task** by matching Studio's `/api/queue` `active.id` with a local job. Queued/finished jobs do not receive preview frames, and starting a new job resets per-task preview buffers and clears the node preview in the UI.
2. A venv-level preview bridge is written by the canvas to `tela\.venv\Lib\site-packages\h3_canvas_preview_bridge.py` (+ `.pth`) at backend startup. It is an import hook — **no Studio source file is modified** and the signed manifest stays intact:
   - It sets `TELA_PREVIEW_PROTO=kitty` so TAEH3 frames arrive as kitty graphics (`\x1b_G…`) and are decoded to PNG (`kittyToPng`).
   - It also wraps Studio's preview CLI resolver so **image jobs** use `--preview linear` (latent linear-projection colour blocks, updated each sampling step), while **video/swap** jobs keep TAEH3 (`on:fps=24` or per config); `preview_mode=off` stays off.
3. The canvas converts ANSI HUD previews (`hudToPng`): sparse status rows are dropped, the frame is cropped to the job's aspect ratio, and low-dynamic-range latent frames get per-channel auto-levels (`boostLevels`) so they are visible as early previews instead of being discarded as blank. When TAEH3 true frames arrive for video they replace the HUD preview.
4. Practical result: video/swap show TAEH3 true frames; image jobs show a soft low-resolution latent preview during sampling. Image preview is intentionally low-detail (tens of pixels) until the final image is decoded and written on completion.
5. Restart the canvas / reconnect the backend after upgrading to a new release so Studio is launched with the updated bridge. Existing running Studio processes keep the bridge version they loaded at startup.

## Network, proxy and update checks

- Tela (Python) only honors `HTTP_PROXY` / `HTTPS_PROXY`. The canvas main process uses its own routing in `src/main/net/proxy.ts` (local and Chinese endpoints direct; overseas hosts go through a verified proxy).
- To avoid hard-coding a proxy into user environment variables, run `resources\tools\install-net-routing.ps1` (Windows PowerShell). It installs `sitecustomize.py` into the Tela venv:
  - `127.0.0.1`, private ranges and `.local` always direct;
  - Chinese endpoints (Volcano Ark, Tongyi, DeepSeek, Zhipu, Kimi, Xunfei, SiliconFlow, ModelScope, `*.cn`, …) always direct;
  - other overseas domains probe local proxy ports (7890, 10801, 10808, 1080, …) and use the proxy only while it is alive (30 s cache);
  - if no proxy is usable it falls back to direct connection.
- Update checks are designed to work without a proxy as well.

## Integrity and upgrade boundaries

- `scripts/package.ps1` verifies the official Studio archive SHA-256 and the Studio-signed integrity manifest before assembling the runtime; the engine/Studio packages are pinned by script parameters.
- Canvas startup performs read-only verification only. If files mismatch the manifest, it lists them so you can repair with the official complete package; the canvas does not write into `studio/` or `bin/`.
- Upgrading the canvas replaces its own code (`app.asar` / canvas source). Reinstalling a runtime replaces runtime code directories (`tela\studio`, `tela\bin`, …) while preserving `models`, `outputs`, `updates` and user configuration.
- Logs: `%APPDATA%\H3-Canvas\logs\tela-backend.log` (canvas-side startup), plus Studio's own task log view in its UI or `/api/logs/full`. The canvas **Logs** button at the bottom-left opens the live generation log drawer.

## Runtime limits worth knowing

- Engine cannot read paths with Chinese characters; H3-Canvas stages assets into ASCII-only directories before submitting to Tela.
- Sampling parameters are passed through a whitelist; new engine flags require canvas mapping updates in a release.
- Studio runs generation tasks one at a time; batch submits queue.
- The release archive is roughly 0.7–1.4 GB depending on bundled runtime components; model weights are separate.
