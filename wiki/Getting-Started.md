# Getting Started

## 1. Requirements

| Item | Requirement |
|---|---|
| OS | Windows 10 / 11 x64 |
| GPU | NVIDIA GPU, 6 GB VRAM minimum; 12 GB is recommended for longer 1080p clips |
| Engine | Tela local audio/video generation engine (bundled in the release package, or deployed separately) |
| Disk | Model weights typically total 60–120 GB; an independent drive is recommended |
| Other | An OpenAI-compatible LLM endpoint is needed only for the canvas Agent, prompt optimization and the Short-Drama Factory |

## 2. Install and run (release package)

1. Open the [Releases](https://github.com/861220wangyu-debug/XY-H3-Canvas/releases/latest) page and download the latest Windows x64 archive (`H3-Canvas-…-windows-x64.zip`).
2. Extract the archive to any folder. Prefer a data drive and avoid non-ASCII characters in the path (the Tela engine cannot read paths containing Chinese characters; H3-Canvas stages assets into ASCII-only directories before inference).
3. Double-click **`H3-Canvas.exe`**.

The archive already contains the local Tela runtime, CUDA runtime libraries, FFmpeg and a portable Python environment; you can copy the whole folder to another machine. **Model weights are not bundled.** Release notes are published only on the Releases page and describe user-visible changes compared with the previous version.

### Where things are stored

- Projects and settings: `%APPDATA%\H3-Canvas`
- Canvas-side backend logs: `%APPDATA%\H3-Canvas\logs\tela-backend.log`
- Bundled runtime root inside the extracted folder: `tela\` (`tela\models`, `tela\.venv`, `tela\studio`, `tela\bin`, …)
- Generated outputs: under the Tela outputs directory configured in the Studio/runtime (`tela\outputs` by default in the bundled runtime).
- To remove the application completely, delete the extracted program folder and `%APPDATA%\H3-Canvas`.

## 3. First launch setup

### 3.1 Tela backend and model directory

1. Open **Settings → Tela Backend**.
2. Confirm the backend address and the model directory, then click **Connect and Save**.
3. H3-Canvas starts or connects to the bundled Tela Studio service. If an old Studio process is stuck on the configured port and stops responding, the launcher restarts the local runtime automatically; if another unrelated program holds the port, the app reports which process is blocking it.
4. Open **Settings → Model Manager** to browse the catalog, check install state/size, and download the checkpoints you need. Downloads use the built-in multi-threaded downloader with progress, cancellation and mirror fallback. You can also place your own weights in `tela\models`.

Weights are large and are not included in the release archive.

### 3.2 LLM endpoint (for AI features)

The built-in Agent, prompt rewriting and the Short-Drama Factory need a chat model:

1. Open **Settings → Model API**.
2. Enter a compatible base URL and model name (plus API key if required), then test it.
3. Recommended: a model with at least a 64k-token context window for the drama pipeline, because each stage injects creative-skill guidance plus the previously confirmed artifacts.

### 3.3 Network / proxy

Tela is a Python process and only honors `HTTP_PROXY` / `HTTPS_PROXY` environment variables. To avoid hard-coding a proxy into your user environment, run the domain-aware routing installer from the repository/package resources:

```powershell
powershell -ExecutionPolicy Bypass -File resources\tools\install-net-routing.ps1
```

It installs a `sitecustomize.py` in the Tela venv (without modifying Studio source). Local addresses and Chinese endpoints go direct; overseas domains use a detected local proxy port only while it is alive; if no proxy is available, it falls back to direct connection. The Electron main process uses the same policy in `src/main/net/proxy.ts` (system proxy → local port probing for overseas hosts; direct for local and Chinese endpoints).

## 4. First project

1. On the start screen, create a new canvas or open an existing project.
2. Use the left sidebar (**Nodes / Asset Plaza / Library / All Features**) or press `Tab` to add a node at the pointer: image, video, text, script, config hub, upscale, swap, compare, etc.
3. Select a node and fill in its prompt and parameters in the settings card. The main LoRA selector is always visible in the core section; secondary LoRA options live under the expert parameters. Both open the same searchable picker with same-folder thumbnail previews when you hover a LoRA name.
4. Connect upstream reference material by dragging from an output dot to an input dot (or use the node handles). See [Usage Guide](Usage-Guide.md) for wiring rules.
5. Press **Run** on the node, or `Ctrl+Enter` with the node selected. The job enters the queue; progress, live preview, batch results and history stay in the node/queue panels.
6. Drag a finished result into the next node as input to continue the pipeline.
7. For a complete story-to-canvas workflow, open the particle orb at the bottom-right and click **短剧工厂 (Short-Drama Factory)** in the Agent header — see [Canvas Agent & Short-Drama Factory](Canvas-Agent-and-Short-Drama-Factory.md).

## 5. Updating the canvas itself

Open **Settings → 版本更新 (Updates)** and use the **H3-Canvas 画布本体 (H3-Canvas app)** update card:

1. Click the check button. The zip distribution compares its installed version with the latest GitHub Release; source checkouts compare the local commit with `main`.
2. When a newer release exists, click **Update and restart**. In the zip distribution the canvas downloads the new archive in-app (a progress bar shows download progress), verifies that it is a zip, exits, cleanly replaces the program files (stale files from the previous version are discarded), and relaunches automatically. No backup of the previous version is kept and there is no rollback.
3. User data is preserved: projects, settings, assets and logs under `%APPDATA%\H3-Canvas`; user models under `tela\models`; generated outputs under `tela\outputs`; and `tela\studio_config.json`. The update log is `%APPDATA%\H3-Canvas\app-update.log`.
4. In source mode the same button pulls `main`, rebuilds with electron-vite and restarts the app.
5. Release notes are published only on the version download page (Releases) and list only user-visible changes compared with the previous version.

## 6. Build from source (developers)

Prerequisites: Windows x64 with Node.js and npm available, plus the Tela runtime for actual generation.

```powershell
git clone https://github.com/861220wangyu-debug/XY-H3-Canvas.git
cd XY-H3-Canvas
npm install
npm run dev        # electron-vite dev
npm run typecheck  # tsc --noEmit for tsconfig.node.json and tsconfig.web.json
npm run build      # electron-vite build → out/
npm start          # electron-vite preview
```

Release packaging uses Windows PowerShell 5.1 and the official Studio/engine archives:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\package.ps1
```

The script verifies the official runtime checksums/manifest, assembles a clean `dist\H3-Canvas-win32-x64`, and creates `dist\H3-Canvas-…-windows-x64.zip`. By default it skips the optional NSIS installer (pass `-Installer` to attempt it). The zip is the supported distribution artifact.

## Next steps

- [Usage Guide](Usage-Guide.md)
- [Canvas Agent & Short-Drama Factory](Canvas-Agent-and-Short-Drama-Factory.md)
- [Troubleshooting & FAQ](Troubleshooting.md)
