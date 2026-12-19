# Usage Guide

## 1. Canvas at a glance

- **Infinite canvas** — drag empty space to pan, Ctrl + mouse wheel to zoom at the pointer, pinch on a trackpad, marquee-select to pick multiple nodes.
- **Left sidebar** — entry points for Nodes, Asset Plaza (official presets with previews), Asset Library (per-project archive of generated results) and All Features. Opening/closing a section slides out from and retracts into the rail.
- **Bottom-left toolbar** — fit canvas, reset view, zoom percentage, minimap toggle (folded-map icon) and generation logs toggle (document/log icon). Hovering an icon shows its label; fit/reset move the viewport smoothly. The minimap is enlarged for easier navigation: click or drag anywhere in it to move there, with the selected node highlighted.
- **Generation logs** — the log button expands a live log drawer upward above the toolbar and collapses smoothly when closed.
- **Canvas Agent** — the particle orb at the bottom-right opens the conversational Agent; the panel expands from and collapses back to the orb center. Hovering the orb pushes particles outward from the pointer.
- **Queue drawer** — the queue button opens a right-side drawer with running tasks, queued tasks, reorder/pause/clear controls and a collapsible **Storyboard Concat** section that expands upward and collapses downward.
- **Node list / search** — `Ctrl+F` searches nodes by prompt and centers the match.
- **Full-screen viewer** — open a node's result full-screen for detail inspection. Clicking node action buttons (full-screen, continue, edit, error badge) does not select the node; clicking the node card itself does.
- **Groups** — `Ctrl+G` groups selected nodes; drag a group's title bar to move the whole group, double-click the title bar to rename, `Ctrl+Shift+G` ungroups.
- **Motion** — buttons use spring press feedback, dropdowns/selects expand and collapse progressively, panels and dialogs scale-fade, and running nodes breathe with a progress ring; the system reduced-motion preference is respected.

## 2. Node types

| Node | Purpose |
|---|---|
| **Text** (`text`) | Short text: dialogue, era notes, style constraints; can feed downstream nodes as an input resource once it has text. |
| **Script** (`script`) | Script text / storyboard draft; plain text, not sent to the model by itself. |
| **Image** (`image`) | Text-to-image generation, image-to-image with references, inpaint/FaceFix; sampled steps and sampler can be set explicitly. |
| **Video** (`video`) | Main output node: T2VA, Ref2VA / multiref, first-last-frame, dub, extend, shots, inpaint; supports reference images/videos/audio. |
| **Config hub** (`config`) | Aggregates multiple upstream inputs and shares one set of generation settings (aspect, seconds, sampler…) for downstream generation. |
| **Upscale** (`upscale`) | Pixel upscaling (SeedVR2 / other upscalers) for images or videos; takes content from upstream. |
| **Swap** (`swap`) | Character replacement: guide video supplies motion/camera, role image supplies the new subject. Engines: Ref2VA, Viggle Swap (Remake), Viggle Edit. |
| **Compare** (`compare`) | A/B comparison stage; does not generate content itself. |

### Connection semantics

- Drag from a node's **output handle** (right) to another node's **input handle** (left). A line means data flow; a normal connection from a node that holds content is an **input reference**.
- **Input references** — images, videos, audio and text that actually contain content are sent to the downstream request (reference images/video/audio/prompt context). If an upstream node is still empty, the line exists visually but is ignored for generation until the upstream produces content; once it does, the same line starts counting as a reference automatically.
- **Lineage links** — connecting to a node that has no content yet creates a flow/lineage link. Now an edge from a content-bearing upstream is treated as an input reference even if it was recorded as lineage when the upstream was empty (e.g., a Short-Drama Factory graph before asset images are generated).
- **Reference order matters** — For video prompts, upstream reference images are ordered by their incoming edge order (after explicit refs/mentions). `<Picture 1>`, `<Picture 2>`, … in the prompt must correspond to that order. `<Subject N>` definitions in Ref2VA prompts map to the same pictures.
- A video node can also hold its own reference images / `@` mentions in its parameter panel; those are merged with upstream resources.
- Use **multi-reference / `multiref`** mode for multiple images/videos/audio. If the mode is set to multiref (or the prompt contains `<Picture N>` / `<Subject N>`) but there are no usable references, H3-Canvas warns you before submitting: generate the upstream asset image nodes first.
- Disconnect a link by double-clicking the edge on the canvas. Deleting a node removes its edges.

## 3. Generating

1. Select the node, type the prompt and choose mode/settings (see below).
2. Press the node's **Run** action or `Ctrl+Enter` with the node selected. Jobs go through the local Tela queue (global single concurrency; batches queue).
3. While running you see a progress ring, stage text (e.g., `encode 9.6 s`, `step 3/6`), elapsed time and **live preview** inside the node.
4. On success, the node shows the real output and keeps it as its asset. Failed jobs show the backend error message on the node; click the error to expand, copy the message for reporting.
5. Batch runs (batch count) produce several candidates; pick one in the batch/result panel and reuse it as input for the next node.
6. Drag a finished video/image node's output to a new downstream node to continue the pipeline.

### Live preview

- **Video / swap** jobs use TAEH3 neural preview frames delivered through a kitty graphics bridge (real decoded frames, typically 12/24 fps depending on preview mode).
- **Image** jobs use `linear` preview — a low-resolution projected view of the latent that updates during sampling. It is intentionally soft/blocky (tens of pixels) and is replaced by the final image when generation finishes. This gives you an early composition/tonal hint instead of a blank frame during 4 MP+ renders.
- Preview frames belong to the task that is actually rendering (determined by the Studio queue's active task). Starting a new job clears that node's old preview immediately, so you no longer see the previous task's image while waiting for the first new frame.
- The old “4MP · preview frames are slow / waiting for first frame” badge on the canvas has been removed.

## 4. Settings overview

### Video node

- **Prompt**: describe the scene/action/camera. Ref2VA prompts use a strict six-section format (`subject_definitions`, `summary`, `retention_analysis`, `detailed_description`, `overall_soundscape`, `non_diegetic_music`); T2VA uses the same six-section layout in a text-constraint version with no `<Picture>` references. Short-Drama Factory shot prompts are validated against this format.
- **Mode / sub-mode**: standard (T2VA), multiref/Ref2VA, FL2VA (first/last frame), shots, dub, extend, inpaint depending on the panel.
- **Aspect ratio** (`16:9`, `9:16`, `1:1`, `4:3`, `3:4`, `21:9`, `auto`) — changing it reshapes the node frame to the chosen aspect using the unified longest-side-340 rule (9:16 → 191×340, 16:9 → 340×191).
- **Seconds** (1–15 per clip; longer prompts are windowed automatically up to engine limits), **megapixels** (`mp`), **sampler**, **steps**, **CFG**, **seed**, **batch count / seed mode**, **negative prompt**, **LoRA / LoRA strength**, **ref size mode**.
- **LoRA picker**: the main LoRA row is always visible in the core section of the settings card; the expert parameters add a secondary LoRA (image/video nodes) and the swap node has its own LoRA entry. All of them open the same searchable dropdown; hovering a LoRA filename shows its same-folder thumbnail (`.png/.jpg/.jpeg/.webp/.avif/.gif` with the same base name). The dropdown fades/slides upward on open and fades/slides downward on close. Use the `×` control to clear, or choose the “none/auto” entry.
- **Recipes**: Studio recipes inject their presets into a node; the recipe's `steps` / `sampler` / `cfg` etc. are shown in the panel and sent to the backend.
- **Extras** (layered parameters): latent upscaler / second-pass settings (`latent_upscaler`, split sigma, refine steps 1–2), multi-LoRA, control structure, steering vectors, custom size, step cache (`reuse+taylor`, `liteca`), **Spectral** trajectory cache, strong guidance, etc. Some combinations are mutually exclusive — the backend rejects them (see Troubleshooting).

### Image node

- Standard image generation with prompt, negative prompt, aspect ratio, megapixels (`4mp`, `8mp`, `16mp`), sampler, **steps**, CFG, seed, batch count.
- **`steps = 0` / `sampler = auto`** means “let the engine decide” (an embedded-PDD image checkpoint uses its built-in ~6-step default). Set `steps > 0` to explicitly send `--steps N`; choose a sampler to send `--sampler`. Backend and canvas both honor explicit values.
- Image jobs have no latent second-pass settings (the image request schema does not carry those fields). For larger images use megapixels or the upscale node.

### Aspect ratio display

- All media nodes (image, video, swap, upscale) use a unified **longest-side 340** frame: 9:16 → **191×340**, 16:9 → **340×191**, 1:1 → 340×340. Same-aspect nodes are the same visual size whether they are idle, generating or completed.
- Changing the ratio reshapes the node frame immediately and discards old output pixel dimensions for layout. At generation start the frame is checked against the submitted aspect and corrected if needed; generating and ungenerated nodes follow the selected aspect, while completed nodes with real output dimensions use their actual pixel ratio. Copying/pasting and Agent-created graphs use the same rule.

### Copy, paste and duplication

- `Ctrl+C` copies selected nodes **plus the internal edges between them and incoming edges from external nodes into the selection**.
- `Ctrl+V` pastes at the pointer (each paste shifts 28 px): copied nodes keep their original edges — internal edges are recreated between the new copies, and boundary incoming edges still point from the same external upstream node to the new copy. Outgoing edges from a selected node to external downstream nodes are not duplicated (avoid altering the original pipeline). Edge kinds (input/lineage) are preserved.
- `Ctrl+D` duplicates selected nodes in place (+40 px) and keeps the same internal/incoming connections.
- `Alt + drag` duplicates a single node without generated results and without edges, then drags the copy.
- Pasted copies reset result fields (`assetPath`, status, progress) and receive fresh sequence numbers.

## 5. Keyboard shortcuts

| Action | Shortcut / gesture |
|---|---|
| Group selected nodes | `Ctrl+G` |
| Rename group | double-click the group title bar |
| Ungroup | `Ctrl+Shift+G` |
| Create a connected downstream node from selection | `Ctrl+L` |
| Cut a connection | double-click the edge |
| Multi-select | `Shift` + click, or marquee drag |
| Copy nodes + connections | `Ctrl+C` |
| Paste with connections | `Ctrl+V` |
| Duplicate with connections | `Ctrl+D` |
| Generate selected node | `Ctrl+Enter` |
| Add node menu at pointer | `Tab` |
| Duplicate a node by dragging | `Alt` + drag |
| Zoom in / out | `Ctrl` + `+` / `Ctrl` + `-` |
| Fit all nodes | `Ctrl+0` |
| Zoom at pointer | `Ctrl` + mouse wheel |
| Pan | drag empty canvas, `Space` + drag, wheel (vertical), `Shift` + wheel (horizontal) |
| Select tool / hand tool | `V` / `H` |
| Auto-arrange by topology | `Alt+Shift+F` |
| Undo / redo | `Ctrl+Z` / `Ctrl+Shift+Z` or `Ctrl+Y` |
| Search nodes | `Ctrl+F` |
| Delete selection | `Del` / `Backspace` |
| Shortcuts overlay | `?` |

## 6. Tips

- Use a **Config hub** when many downstream nodes should share the same aspect, duration, sampler and other settings.
- Keep upstream reference order deliberate: the `<Picture N>` numbers in a video prompt depend on connection order and explicit reference order.
- For repeatable experiments, set a fixed seed; for exploration use batch generation and inspect candidates in the result panel.
- Aspect changes on nodes with an existing result are allowed now; the node frame updates, and the next completed output writes back its real pixel dimensions.
- Copying a whole pipeline segment (e.g., an asset image + its shot node) preserves both internal and incoming reference connections.
