# H3-Canvas Wiki

**H3-Canvas** is a local, offline-first AI video and image production workbench built as an infinite-canvas desktop app for Windows. It is an Electron + React front end for the local **[Tela](https://github.com/sfumato-ai/tela)** generation engine and **[Tela-H3-Studio](https://github.com/panxxpan/Tela-H3-Studio)** service layer.

Arrange text, images, video and audio on an unbounded canvas, wire nodes together, and let the connections define the data flow — from a first idea to generated video. Inference runs on your own GPU; prompts, reference assets and outputs stay on your machine.

> **Platform:** Windows 10 / 11 x64 · NVIDIA GPU (6 GB VRAM minimum, 12 GB recommended for longer 1080p segments)

---

## Product overview

- **One canvas for the whole workflow** — text, image, video, audio, script, swap, upscale and compare nodes on an infinite canvas, with drag, marquee selection, groups, node full-screen view, live previews and a resizable minimap for navigation.
- **Short-Drama Factory (0→1)** — start from a story idea or uploaded script and move through Brief → Outline → Character/Scene/Prop asset prompts → Episode shot prompts → Lay out on canvas. Every stage produces editable JSON that you review and confirm; the final deployment creates asset image nodes, shot video nodes, reference edges and groups.
- **Canvas Agent** — the particle orb at the bottom-right opens a conversational assistant that can create, connect, arrange, inspect and run canvas nodes through a whitelisted operation protocol. It loads the bundled creative skill library on demand and keeps recent conversation context.
- **Controllable prompts and models** — storyboard prompts use a strict six-section format (Ref2VA reference version, or a text-constraint version for T2VA); scene asset prompts use the strict five-part “场景主图” format. Main LoRA, secondary LoRA and swap-node LoRA all share a searchable picker with same-folder thumbnail previews on hover.
- **Local models and engine management** — bundled Tela runtime, a model catalog with download manager, task queue, live generation logs, project library and asset archive. Generated output is archived per project and can feed downstream nodes directly.
- **In-canvas app updates** — the update card in Settings checks Releases and, for the Windows zip distribution, downloads the new package inside the canvas with progress, exits, replaces the installation automatically and relaunches while keeping projects, models and generated assets. Source checkouts keep the pull → rebuild → restart flow.
- **Polished motion system** — spring press feedback, animated dropdowns, height-based expand/collapse panels, dialog enter/exit scale-fade, queue and sidebar drawer transitions, plus a particle Agent orb that reacts to the pointer.

## Wiki pages

| Page | Contents |
|---|---|
| **[Getting Started](Getting-Started.md)** | Download, requirements, first launch, Tela backend, models, LLM setup and first project |
| **[Usage Guide](Usage-Guide.md)** | Canvas UI, node types, wiring rules, generating, settings, LoRA picker, previews, copy/paste and keyboard shortcuts |
| **[Canvas Agent & Short-Drama Factory](Canvas-Agent-and-Short-Drama-Factory.md)** | Built-in agent, bundled skills, the 0→1 drama pipeline, attachments, prompt rules, character/scene asset formats and shot format |
| **[Tela Backend & Models](Tela-Backend-and-Models.md)** | Runtime layout, model management, preview bridge, network/proxy behavior, logs and integrity boundaries |
| **[Troubleshooting & FAQ](Troubleshooting.md)** | Backend startup, parameter conflicts, missing references, preview questions, aspect sizing and Agent/drama pipeline issues |

## Quick start

1. Download the latest Windows x64 archive from [Releases](https://github.com/861220wangyu-debug/XY-H3-Canvas/releases/latest) (`H3-Canvas-…-windows-x64.zip`) and extract it to a simple path (avoid non-ASCII characters in the path).
2. Run `H3-Canvas.exe`.
3. Open **Settings → Tela Backend**, confirm the engine address and model directory, then connect/save. The bundled runtime is started or connected automatically.
4. Open **Settings → Model Manager** to download the checkpoints you need (weights are not bundled in the release).
5. Create a canvas, add nodes from the left sidebar, wire them and press **Run** on a node (or `Ctrl+Enter`). For an end-to-end story workflow, open the particle orb at the bottom-right and choose **短剧工厂 (Short-Drama Factory)**.

## Updates and releases

- Every update is published only on the version download page: [GitHub Releases](https://github.com/861220wangyu-debug/XY-H3-Canvas/releases).
- Release notes list only what changed for users compared with the previous version.
- To roll back, download the corresponding historical archive from Releases.

## Source, license and credits

- Repository: <https://github.com/861220wangyu-debug/XY-H3-Canvas>
- License: MIT (third-party components and model weights keep their own licenses).
- Upstream: **[sfumato-ai/tela](https://github.com/sfumato-ai/tela)** (local inference engine) and **[panxxpan/Tela-H3-Studio](https://github.com/panxxpan/Tela-H3-Studio)** (FastAPI service layer / Web UI). H3-Canvas is the canvas layer; it does not modify upstream Studio or engine files.
