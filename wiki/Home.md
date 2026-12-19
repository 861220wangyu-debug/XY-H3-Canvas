# H3-Canvas Wiki

**H3-Canvas** is a local, offline-first AI video and image production workbench built as an infinite-canvas desktop app for Windows. It is an Electron + React front end for the local **[Tela](https://github.com/sfumato-ai/tela)** generation engine and **[Tela-H3-Studio](https://github.com/panxxpan/Tela-H3-Studio)** service layer.

Arrange text, images, video and audio on an unbounded canvas, wire nodes together, and let the connections define the data flow — from a first idea to generated video. Inference runs on your own GPU; prompts, reference assets and outputs stay on your machine.

> **Current release:** v1.3.2 · Windows 10 / 11 x64 · NVIDIA GPU (6 GB VRAM minimum, 12 GB recommended for longer 1080p segments)

---

## What you can do

- **Infinite canvas** — pan, zoom, marquee-select, connect nodes, minimap navigation and per-node live previews.
- **Node-based generation** — text-to-video, image-to-video, multi-reference generation, first/last-frame, multi-shot storyboards, tail-frame continuation, long-video windowing, inpainting, image generation, upscaling and character replacement (Ref2VA / Viggle Remake / Viggle Edit).
- **Rich parameter panels** — recipes, samplers, steps, CFG, LoRA, LoRA strength, seeds and batch count; layered extras such as latent second-pass upscaling, control structure, step cache (`reuse+taylor`, `liteca`), Spectral trajectory caching, category presets (style, palette, composition, pacing, camera, lighting…) and 20 camera-move presets.
- **Built-in AI agent with a skill library** — the canvas Agent reads bundled creative skills (H3 prompting, acting, image prompting, `film-lira-assets`, `novel-storyboard`, the full `short-drama-factory` suite and more) and can build or edit canvas nodes through a whitelisted operation protocol.
- **Short-Drama Factory (0→1 pipeline)** — go from a story idea or uploaded script to an outline, character/scene/prop asset prompts, episode storyboard shots with complete H3 prompts, and finally a laid-out canvas of asset image nodes + shot video nodes with reference wiring and groups. Every stage produces editable JSON that you confirm before moving on.
- **Local models and engine management** — bundled Tela runtime, model catalog and download manager, engine status checks, queue, project library and asset archive.
- **No hidden runtime patching** — H3-Canvas talks to Tela/Studio through their HTTP APIs and keeps runtime integrity checks read-only.

## Wiki pages

| Page | Contents |
|---|---|
| **[Getting Started](Getting-Started.md)** | Download, requirements, first launch, connecting the Tela backend, models and first project |
| **[Usage Guide](Usage-Guide.md)** | Canvas UI, node types, wiring rules, generating, settings, previews, copy/paste and keyboard shortcuts |
| **[Canvas Agent & Short-Drama Factory](Canvas-Agent-and-Short-Drama-Factory.md)** | Built-in agent, bundled skills, the 0→1 drama pipeline, attachments, prompt rules and strict character asset format |
| **[Tela Backend & Models](Tela-Backend-and-Models.md)** | Bundled Studio/tela versions, models, preview bridge, network/proxy behavior, logs and troubleshooting hooks |
| **[Troubleshooting & FAQ](Troubleshooting.md)** | Parameter conflicts, missing reference materials, preview questions, residual/wrong-task issues, aspect and step settings |

## Quick start

1. Download `H3-Canvas-v1.3.2-windows-x64.zip` from [Releases](https://github.com/861220wangyu-debug/XY-H3-Canvas/releases/latest) and extract it to a simple path (avoid non-ASCII characters in the path).
2. Run `H3-Canvas.exe`.
3. Open **Settings → Tela Backend**, confirm the engine address and model directory, then connect/save.
4. Open **Settings → Model Manager** to download the checkpoints you need (weights are not bundled in the release).
5. Create a canvas, add nodes from the left sidebar, wire them and press **Run** on a node (or `Ctrl+Enter`).

## Source, license and credits

- Repository: <https://github.com/861220wangyu-debug/XY-H3-Canvas>
- License: MIT (third-party components and model weights keep their own licenses).
- Upstream: **[sfumato-ai/tela](https://github.com/sfumato-ai/tela)** (local inference engine) and **[panxxpan/Tela-H3-Studio](https://github.com/panxxpan/Tela-H3-Studio)** (FastAPI service layer / Web UI). H3-Canvas is the canvas layer; it does not modify upstream Studio or engine files.
