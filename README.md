<p align="center">
  <img src="resources/brand/h3-mark-1024.png" width="128" alt="H3-Canvas" />
</p>

<h1 align="center">H3-Canvas</h1>

<p align="center">无限画布 AI 视频 / 图像创作工作台 · 本地 Tela 引擎驱动</p>

---

## 这是什么

把文本、图片、视频、音频、3D 场景、脚本摆到一张无限画布上，用连线决定数据流向，节点之间自动串成一条从灵感到成片的流水线。生成全部跑在本机显卡，不走云端、不上传素材。

## 主要能力

- **生成节点**：文生视频、全能参考（多图/视频/音频混参）、首尾帧、分镜多段、局部重绘、图片生成、高清超分、尾帧续拍
- **编排**：生成配置枢纽聚合多路上游、画幅自动识别、长视频多窗口自动规划
- **3D 导演台**：画布内嵌全屏舞台（three.js），白模搭建 / 角色站位 / 机位取景 / 场景 JSON 生成分镜与提示词
- **素材**：素材广场、抽卡结果、本地导入，按项目统一归档
- **模型通道**：自定义接口 + 模型拉取，配置落盘不用每次重填

## 环境要求

| 项 | 要求 |
|---|---|
| 系统 | Windows 10 / 11 x64 |
| 显卡 | NVIDIA，显存 6 GB 起（12 GB 可跑 1080p 长片段） |
| 引擎 | Tela（`tela.exe` + h3 系列权重），由安装包内置或单独部署 |
| 磁盘 | 权重总量约 60–120 GB，建议独立盘位 |

## 从源码运行

```powershell
git clone https://github.com/861220wangyu-debug/XY-H3-Canvas.git
cd XY-H3-Canvas
npm install                                # 或复用已有 node_modules
node node_modules\electron-vite\bin\electron-vite.js build
node_modules\electron\dist\electron.exe .
```

启动后到 **设置 → Tela 后端** 填引擎地址（默认 `http://127.0.0.1:17860`）与模型目录，点「连接并保存」。

## 从仓库更新

源码模式（本目录带 `.git` 与 `node_modules`）下，画布会直接对着仓库 main 分支比对提交：

- 设置 → **版本更新** → 「H3-Canvas 画布本体」卡片，点「检查仓库」看本地/远端提交号
- 点「更新并重启」后：后台脚本执行 `git pull --ff-only` → 重新构建 → 自动拉起新版本
- 更新日志：`%APPDATA%\H3-Canvas\app-update.log`

装成安装包（没有 `.git`）时，该卡片只能检查版本，更新请从仓库 Releases 下载新安装包。

## 打包成安装程序

```powershell
pwsh -File scripts\package.ps1
```

产物：`dist\H3-Canvas-win32-x64\H3-Canvas.exe` 与 `dist\H3-Canvas-安装程序.exe`（NSIS，自包含 Tela 运行时与可移植 Python）。

## 目录结构

```
src/
  main/          主进程：窗口、IPC、Tela 客户端与任务服务、画布自更新
  preload/       预加载桥
  renderer/      React 画布、节点面板、3D 导演台舞台、素材库、设置
  renderer/      React 画布、节点面板、素材库、设置
  shared/        主/渲染共享类型与预设（节点类型、子模式、配方白名单）
resources/       图标、特效缩略图、运镜预览、品牌资产
scripts/         打包、品牌资产、asar 打包、NSIS 安装脚本
```

## 画布 → Tela 参数映射（节选）

| 画布控件 | Tela 字段 |
|---|---|
| 子模式 | `video_submode`（standard / multiref / fl2va / inpaint / shots）、`image_submode` |
| 画幅 / 像素档 | `aspect` / `mp`（视频）、`megapixels`（图片） |
| 时长 | `seconds`（帧对齐由 Tela 处理） |
| 采样 | `sampler` / `steps` / `cfg` / `lora` / `seed` |
| 上游图片 | `ref_image` / `ref_items`（多张自动 multiref） |
| 首尾帧 | `first_frame` / `last_frame` |
| 上游音视频 | `audio_file` / `ref_items` |
| 分镜 | `shots[]` + `shots_follow_first` |

## 数据位置

| 内容 | 路径 |
|---|---|
| 配置 | `%APPDATA%\H3-Canvas\twy.config.json` |
| 项目与资产 | `%APPDATA%\H3-Canvas\projects\<id>\` |
| 任务队列 | `%APPDATA%\H3-Canvas\jobs.json` |

> 从旧版（TWY画布）升级时，首次启动会把 `%APPDATA%\TWY画布` 整个搬运到 `%APPDATA%\H3-Canvas`，项目与设置不丢。

## 已知限制

- Tela 提交是同步预检，参数冲突会直接 400，节点显示原文错误，不静默失败。
- Tela 队列全局单并发，批量提交会排队。
- 引擎读不了含中文的路径，素材会先上传到 Tela 的 `outputs\uploads\`（纯英文）再送入推理。
- 采样配方按白名单透传，Tela 新增键需要同步 `src/main/tela/mapping.ts`。
- 打包体积约 1.2 GB（引擎 + CUDA 库 + ffmpeg + venv），模型不打包。

## 第三方组件

- **Tela**：本地音视频生成引擎（`bin/`、`studio/`），随安装包分发，模型权重需自行获取。
- **three.js**：3D 导演台的渲染内核（MIT）。导演台舞台代码为本项目自研，随画布一起走同一套大模型通道，不再内置任何第三方导演台 bundle。

## 许可

本仓库代码以 MIT 发布；第三方组件与模型权重遵循其各自许可。