#!/usr/bin/env pwsh
# H3-Canvas 打包脚本：electron dist + app.asar + 官方 Tela Studio / tela 引擎 -> dist\H3-Canvas-win32-x64 -> NSIS 安装程序
#
# 重要（2026-12 起）：运行时【只从官方 release 组装】，不再从本机 E:\tela 拷贝 studio 源码/静态资源。
#   - 官方 Studio 包：Tela-H3-Studio-<StudioTag>.zip（含它自己的签名清单 integrity_manifest.json）
#   - 官方引擎包：  tela-windows-x86_64-<cuda>.zip（同版本）
#   - 画布不改写 Studio / tela 的任何文件；升级只发生在画布侧（画布自己的 out / asar）
#   - .venv 是第三方依赖环境（不属于 Studio 源码），沿用本机已装好的 venv；runtime\python 来自构建机
param(
  [string]$StudioTag = 'v0.5.8',
  [string]$EngineTag = 'v0.5.26',
  [string]$EngineAsset = 'tela-windows-x86_64-cu134.zip',
  [switch]$Installer
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$stage = Join-Path $root 'dist\.stage'
$dist = Join-Path $root 'dist\H3-Canvas-win32-x64'
$electronDist = Join-Path $root 'node_modules\electron\dist'
$telaRoot = 'E:\tela'
$telaDist = Join-Path $dist 'tela'
$py = 'C:\Users\Administrator\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe'
$dl = Join-Path $root 'dist\_downloads'
$official = Join-Path $root 'dist\_official'
New-Item -ItemType Directory -Force -Path $dl | Out-Null

function Get-Cached([string]$url, [string]$name) {
  $out = Join-Path $dl $name
  if (-not (Test-Path -LiteralPath $out)) {
    Write-Host "  · 下载 $name"
    Invoke-WebRequest -Uri $url -OutFile $out -UseBasicParsing -TimeoutSec 900
  }
  return $out
}
function Get-Sha256([string]$path) { (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLower() }

Write-Host '[1/8] 清理 staging'
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Force -Path $stage | Out-Null

Write-Host '[2/8] 复制 out / package.json / resources'
Copy-Item (Join-Path $root 'out') (Join-Path $stage 'out') -Recurse -Force
Copy-Item (Join-Path $root 'package.json') (Join-Path $stage 'package.json') -Force
New-Item -ItemType Directory -Force -Path (Join-Path $stage 'resources') | Out-Null
Copy-Item (Join-Path $root 'resources\icon.png') (Join-Path $stage 'resources\icon.png') -Force
Copy-Item (Join-Path $root 'resources\icon.ico') (Join-Path $stage 'resources\icon.ico') -Force
if (Test-Path (Join-Path $root 'resources\effects')) {
  Copy-Item (Join-Path $root 'resources\effects') (Join-Path $stage 'resources\effects') -Recurse -Force
}
if (Test-Path (Join-Path $root 'resources\motions')) {
  Copy-Item (Join-Path $root 'resources\motions') (Join-Path $stage 'resources\motions') -Recurse -Force
  Write-Host '  · resources/motions'
}
if (Test-Path (Join-Path $root 'resources\skills')) {
  # 内置 Agent 技能库（含短剧工厂 / novel-* 流水线技能）：必须进 app.asar，否则打包版 Agent 读不到
  Copy-Item (Join-Path $root 'resources\skills') (Join-Path $stage 'resources\skills') -Recurse -Force
  Write-Host '  · resources/skills（内置技能库 -> app.asar）'
}
# 直连 Tela 后端所需的内置清单（模型管家目录 + 配方预设），运行时不再依赖 Studio
foreach ($rf in @('tela-models.json', 'tela-recipes.json', 'video_done.wav')) {
  $rfSrc = Join-Path $root "resources\$rf"
  if (Test-Path -LiteralPath $rfSrc) {
    Copy-Item -LiteralPath $rfSrc (Join-Path $stage "resources\$rf") -Force
    Write-Host "  · resources/$rf"
  } else {
    throw "缺少 resources/$rf（直连 Tela 后端内置清单）"
  }
}
Write-Host '[3/8] 打包 app.asar'
if (-not (Test-Path $dist)) { New-Item -ItemType Directory -Force -Path $dist | Out-Null }
& $py (Join-Path $root 'scripts\asar_pack.py') $stage (Join-Path $dist 'resources\app.asar')
if ($LASTEXITCODE -ne 0) { throw 'app.asar 打包失败' }

Write-Host '[4/8] 复制 Electron runtime'
if (-not (Test-Path (Join-Path $dist 'electron.exe')) -and -not (Test-Path (Join-Path $dist 'H3-Canvas.exe'))) {
  Copy-Item (Join-Path $electronDist '*') $dist -Recurse -Force
}
Remove-Item (Join-Path $dist 'resources\default_app.asar') -Force -ErrorAction SilentlyContinue

Write-Host '[5/8] 官方 Studio 完整包 + 官方 tela 引擎 -> 干净运行时（不碰本机 E:\tela 的源码）'
$studioZipName = "Tela-H3-Studio-$StudioTag.zip"
$baseUrl = "https://github.com/panxxpan/Tela-H3-Studio/releases/download/$StudioTag"
$studioZip = Get-Cached "$baseUrl/$studioZipName" $studioZipName
$sumsTxt = Get-Cached "$baseUrl/SHA256SUMS.txt" "Studio-$StudioTag-SHA256SUMS.txt"
$sumLine = Get-Content -LiteralPath $sumsTxt | Where-Object { $_ -match [regex]::Escape($studioZipName) } | Select-Object -First 1
if (-not $sumLine) { throw "SHA256SUMS 里没有 $studioZipName" }
$expectStudio = ($sumLine -split '\s+')[0].ToLower()
$gotStudio = Get-Sha256 $studioZip
if ($gotStudio -ne $expectStudio) { throw "Studio 更新包 SHA256 不符：$gotStudio != $expectStudio" }
Write-Host "  · Studio $StudioTag zip SHA256 OK"

$cleanStudio = Join-Path $official "studio-$StudioTag"
if (-not (Test-Path (Join-Path $cleanStudio 'studio\app.py'))) {
  if (Test-Path $cleanStudio) { Remove-Item $cleanStudio -Recurse -Force }
  New-Item -ItemType Directory -Force -Path $cleanStudio | Out-Null
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [IO.Compression.ZipFile]::ExtractToDirectory($studioZip, $cleanStudio)
}

# 用官方自带的签名清单做一次本地校验（文本按 CRLF→LF 归一化，与 Studio integrity_guard 的 canonical 算法一致）
$manifest = Get-Content -LiteralPath (Join-Path $cleanStudio 'studio\integrity_manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$bad = @()
$textExts = @('.py', '.js', '.html', '.css', '.json', '.txt', '.bat', '.ps1', '.sh', '.md')
foreach ($p in $manifest.files.PSObject.Properties) {
  $f = Join-Path $cleanStudio ($p.Name -replace '/', '\')
  if (-not (Test-Path -LiteralPath $f)) { $bad += $p.Name; continue }
  $bytes = [IO.File]::ReadAllBytes($f)
  if ($textExts -contains [IO.Path]::GetExtension($f).ToLower()) {
    $text = [Text.Encoding]::GetEncoding(28591).GetString($bytes).Replace("`r`n", "`n")
    $bytes = [Text.Encoding]::GetEncoding(28591).GetBytes($text)
  }
  $sha = [Security.Cryptography.SHA256]::Create()
  $hash = ([BitConverter]::ToString($sha.ComputeHash($bytes))).Replace('-', '').ToLower()
  if ($hash -ne $p.Value.ToLower()) { $bad += $p.Name }
}
if ($bad.Count -gt 0) { throw "官方 Studio $StudioTag 包与自带签名清单不一致：$($bad -join ', ')" }
Write-Host "  · Studio $StudioTag 完整性清单校验通过（$($manifest.files.PSObject.Properties.Name.Count) 项）"

# 引擎：优先用官方更新器暂存的同版本 stage（E:\tela\updates\engine\<ver>\stage）；否则从 tela release 下载
$stageEngine = Join-Path $telaRoot "updates\engine\$EngineTag\stage"
if (-not (Test-Path (Join-Path $stageEngine 'bin\tela.exe'))) {
  $telaZip = Get-Cached "https://github.com/sfumato-ai/tela/releases/download/$EngineTag/$EngineAsset" "$EngineTag-$EngineAsset"
  $stageEngine = Join-Path $official "engine-$EngineTag"
  if (-not (Test-Path (Join-Path $stageEngine 'bin\tela.exe'))) {
    if (Test-Path $stageEngine) { Remove-Item $stageEngine -Recurse -Force }
    New-Item -ItemType Directory -Force -Path $stageEngine | Out-Null
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::ExtractToDirectory($telaZip, $stageEngine)
  }
}

if (Test-Path $telaDist) { Remove-Item $telaDist -Recurse -Force }
New-Item -ItemType Directory -Force -Path $telaDist | Out-Null
Copy-Item (Join-Path $cleanStudio 'studio') (Join-Path $telaDist 'studio') -Recurse -Force
foreach ($f in @('run_tela.py', '启动Tela创作中台.bat', 'README.md', 'README.zh-CN.md', 'CHANGELOG.md', 'CHANGELOG.zh-CN.md', 'LICENSE', 'requirements.txt')) {
  $src = Join-Path $cleanStudio $f
  if (Test-Path -LiteralPath $src) { Copy-Item -LiteralPath $src (Join-Path $telaDist $f) -Force }
}
foreach ($d in @('bin', 'assets', 'presets')) {
  if (-not (Test-Path (Join-Path $stageEngine $d))) { throw "官方引擎暂存目录缺少 $d" }
  Copy-Item (Join-Path $stageEngine $d) (Join-Path $telaDist $d) -Recurse -Force
}
if (Test-Path (Join-Path $telaRoot 'tools')) { Copy-Item (Join-Path $telaRoot 'tools') (Join-Path $telaDist 'tools') -Recurse -Force }
$bundledFfmpeg = Join-Path $telaDist 'tools\ffmpeg\bin\ffmpeg.exe'
$bundledFfprobe = Join-Path $telaDist 'tools\ffmpeg\bin\ffprobe.exe'
if (-not (Test-Path -LiteralPath $bundledFfmpeg) -or -not (Test-Path -LiteralPath $bundledFfprobe)) {
  throw "发行包缺少内置 FFmpeg/FFprobe：$telaDist\tools\ffmpeg\bin（请确认打包机 $telaRoot\tools\ffmpeg 完整）"
}
Write-Host "  · Studio 文件来自官方 $StudioTag zip；引擎 bin/assets/presets 来自 $EngineTag；内置 FFmpeg/FFprobe 已校验"

# fork 引擎（MOSS-Image / Qwen-Image 2.1 / Krea 2）：官方 tela release 里没有这三族，
# 所以单独带一份 fork 版，放在 tela\fork（官方引擎更新只替换 tela\bin|assets|presets，不会覆盖它）。
# 画布侧 src/main/tela/forkImage.ts 按 <tela>\fork\bin\tela.exe 直连调用。
$forkSrc = Join-Path $telaRoot 'fork'
if (Test-Path (Join-Path $forkSrc 'bin\tela.exe')) {
  Copy-Item $forkSrc (Join-Path $telaDist 'fork') -Recurse -Force
  # fork 自带的静态 ffmpeg/ffprobe 与主包 tools/ffmpeg 重复（压缩后约 114MB）。
  # 画布直连 fork 时通过 TELA_FFMPEG/TELA_FFPROBE 指向主包版本，发行包不保留第二份。
  foreach ($forkMediaTool in @('ffmpeg.exe', 'ffprobe.exe')) {
    $forkMediaPath = Join-Path $telaDist "fork\bin\$forkMediaTool"
    if (Test-Path -LiteralPath $forkMediaPath) { Remove-Item -LiteralPath $forkMediaPath -Force }
  }
  $forkTok = @('qwen35-tokenizer', 'qwen3vl-tokenizer') | Where-Object { Test-Path (Join-Path $telaDist "fork\assets\$_") }
  Write-Host "  · fork 引擎已随包：tela\fork（复用主包 FFmpeg；tokenizer：$($forkTok -join ', ')）"
} else {
  Write-Warning "未找到 $forkSrc\bin\tela.exe：本次发行包不含 MOSS-Image / Qwen-Image 2.1 / Krea 2 图片能力"
}

# 配置模板：保留作者调优过的档位，但清空与本机绑定的值（models_dir 各人不同；API Key 不能随包分发）
# 注意：studio_config.json 不在 Studio 签名清单里，属于用户配置；安装器升级时会保留用户已有的一份
$srcCfg = Join-Path $telaRoot 'studio_config.json'
if (Test-Path $srcCfg) {
  $cfg = Get-Content -LiteralPath $srcCfg -Raw -Encoding UTF8 | ConvertFrom-Json
  $cfg.models_dir = ''
  # 附加目录可能包含打包机的 E:\tela\models 等本机路径，不能随发行模板带给用户。
  $cfg.extra_models_dirs = @()
  $cfg.llm_api_key = ''
  $cfg.onboarding_done = $true
  $cfg.user_mode = 'comfyui'
  $cfg.vram_policy = 'quality'
  $cfg.vram_budget_mode = 'high'
  $cfg.text_quant = 'int4'
  $cfg.text_int4 = $true
  $cfg.comfyui_fallback = $true
  $cfg.llm_api_base = 'https://apihub.agnes-ai.com/v1'
  $cfg.llm_model = 'agnes-3.0-flash'
  $cfg | ConvertTo-Json -Depth 6 | Set-Content (Join-Path $telaDist 'studio_config.json') -Encoding UTF8
  Write-Host '  · studio_config.json 模板已写入（已清空 models_dir 与 llm_api_key）'
}

Write-Host '[6/8] 打包第三方依赖环境（.venv 非 Studio 源码）+ 可移植 Python 运行时'
if (Test-Path (Join-Path $telaRoot '.venv')) { Copy-Item (Join-Path $telaRoot '.venv') (Join-Path $telaDist '.venv') -Recurse -Force }

# 体积优化（不动 Studio / 引擎）：本 venv 没有 torch，Studio 也不 import nvidia；pip 残留的 nvidia-cublas / cuda-nvrtc
# 共约 915 MB 对运行时无用。清掉它们 + 所有 __pycache__（Python 运行时自动重建），并清掉不属于运行时的构建日志等。
$sitePk = Join-Path $telaDist '.venv\Lib\site-packages'
if (Test-Path $sitePk) {
  Get-ChildItem $sitePk -Force | Where-Object { $_.Name -eq 'nvidia' -or $_.Name -like 'nvidia_*' } | Remove-Item -Recurse -Force
  $removedBytes = 0
}
Get-ChildItem $telaDist -Recurse -Directory -Filter '__pycache__' -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
Get-ChildItem $telaDist -Recurse -File -Filter '*.pdb' -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
Write-Host '  · 已剔除 .venv 里无用的 nvidia-cublas/cuda-nvrtc 残留、__pycache__ 与 PDB 调试符号（Studio/引擎文件未动）'
$runtimePy = Join-Path $telaDist 'runtime\python'
$basePy = 'E:\Comfy-Desktop\ComfyUI-Installs\comfy\standalone-env'
$venvCfgSrc = Join-Path $telaRoot '.venv\pyvenv.cfg'
if (Test-Path $venvCfgSrc) {
  $m = [regex]::Match((Get-Content $venvCfgSrc -Raw), '(?m)^home\s*=\s*(.+)$')
  if ($m.Success -and (Test-Path (Join-Path $m.Groups[1].Value.Trim() 'python.exe'))) { $basePy = $m.Groups[1].Value.Trim() }
}
if (Test-Path (Join-Path $basePy 'python.exe')) {
  if (Test-Path $runtimePy) { Remove-Item $runtimePy -Recurse -Force }
  New-Item -ItemType Directory -Force -Path $runtimePy | Out-Null
  foreach ($f in @('python.exe', 'pythonw.exe', 'python3.dll', 'python313.dll', 'python312.dll', 'vcruntime140.dll', 'vcruntime140_1.dll')) {
    $src = Join-Path $basePy $f
    if (Test-Path $src) { Copy-Item $src $runtimePy -Force }
  }
  Copy-Item (Join-Path $basePy 'DLLs') (Join-Path $runtimePy 'DLLs') -Recurse -Force
  $skipDirs = @('site-packages', 'test', 'idlelib', 'turtledemo', 'tkinter', 'lib2to3', 'ensurepip', '__pycache__')
  robocopy (Join-Path $basePy 'Lib') (Join-Path $runtimePy 'Lib') /E /XD $skipDirs /XF *.pdb /NFL /NDL /NJH /NJS /NP | Out-Null
  $rtSize = (Get-ChildItem $runtimePy -Recurse -File | Measure-Object Length -Sum).Sum
  Write-Host ("  · runtime\python: {0:N1} MB" -f ($rtSize / 1MB))
  $venvCfg = Join-Path $telaDist '.venv\pyvenv.cfg'
  if (Test-Path $venvCfg) {
    $ver = [regex]::Match((Get-Content $venvCfg -Raw), '(?m)^version\s*=\s*(.+)$').Groups[1].Value.Trim()
    @(
      "home = $runtimePy"
      'include-system-site-packages = false'
      "version = $ver"
      "executable = $(Join-Path $runtimePy 'python.exe')"
    ) | Set-Content $venvCfg -Encoding UTF8
    Write-Host '  · .venv/pyvenv.cfg -> 随包运行时'
  }
} else {
  Write-Host "  · 警告：未找到基准解释器 $basePy，跳过内置运行时"
}

# 打包后自检：在干净组装出来的运行时上，用【打包产物里的 Python】加载 Studio 并跑官方完整性校验（只读）
$venvPy = Join-Path $telaDist '.venv\Scripts\python.exe'
if (Test-Path $venvPy) {
  $check = "import sys; sys.path.insert(0, sys.argv[1]); import studio.app; from studio.core.integrity_guard import verify_studio_integrity as v; r=v(trigger='manual'); print('PACKAGED-INTEGRITY', r.get('ok'), r.get('version'), r.get('reason')); sys.exit(0 if r.get('ok') else 1)"
  & $venvPy '-B' '-c' $check $telaDist 2>&1 | ForEach-Object { "  $_" }
  if ($LASTEXITCODE -ne 0) { throw '打包产物的 Studio 完整性自检失败' }
}

# 极速下载器：打包后 resolveDownloader 会找 process.resourcesPath/tools/downloader/downloader.exe
# （process.resourcesPath = <安装目录>\resources），这一步把下载器放进 dist\resources\tools\downloader
$dlSrc = Join-Path $root 'resources\tools\downloader\downloader.exe'
if (Test-Path $dlSrc) {
  $dlDstDir = Join-Path $dist 'resources\tools\downloader'
  New-Item -ItemType Directory -Force -Path $dlDstDir | Out-Null
  Copy-Item $dlSrc (Join-Path $dlDstDir 'downloader.exe') -Force
  Write-Host '  · 极速下载器 -> resources\tools\downloader\downloader.exe'
}

Write-Host '[7/8] 生成 H3-Canvas.exe'
# 可重跑：上次打包已经把 electron.exe 改名成 H3-Canvas.exe 时不再重复改名
$electronOut = Join-Path $dist 'electron.exe'
$appExeOut = Join-Path $dist 'H3-Canvas.exe'
if (Test-Path $electronOut) {
  Copy-Item $electronOut $appExeOut -Force
  Remove-Item $electronOut -Force -ErrorAction SilentlyContinue
} elseif (-not (Test-Path $appExeOut)) {
  Copy-Item (Join-Path $electronDist 'electron.exe') $appExeOut -Force
}
if (-not (Test-Path $appExeOut)) { throw '缺少 H3-Canvas.exe / electron.exe' }

# Electron 原始 exe 的资源图标不会因为替换 resources/icon.png 而改变；
# zip 绿色版在资源管理器/任务栏里仍会显示 Electron 默认图标，打包末尾用 rcedit 写入正式 ICO。
$rceditCandidates = @(
  $env:H3_RCEDIT,
  (Join-Path $env:LOCALAPPDATA 'electron-builder\Cache\winCodeSign\winCodeSign-2.6.0\rcedit-x64.exe'),
  'E:\_release\rcedit.exe'
) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }
$rcedit = $rceditCandidates | Select-Object -First 1
if ($rcedit) {
  & $rcedit $appExeOut --set-icon (Join-Path $root 'resources\icon.ico')
  if ($LASTEXITCODE -ne 0) { throw "rcedit 写入 exe 图标失败（退出码 $LASTEXITCODE）" }
  Write-Host '  · H3-Canvas.exe 图标已写入'
} else {
  Write-Host '  · 警告：未找到 rcedit，跳过 exe 图标写入'
}

Write-Host '[8/8] 编译 NSIS 安装程序（可选）并生成 zip 发行包'
$pkg = Get-Content (Join-Path $root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$appVer = [string]$pkg.version
$appVerNumMatch = [regex]::Match($appVer, '^(\d+)\.(\d+)\.(\d+)')
if (-not $appVerNumMatch.Success) { throw "package.json 版本号无法用于安装器：$appVer" }
$appVerNum = "$($appVerNumMatch.Groups[1].Value).$($appVerNumMatch.Groups[2].Value).$($appVerNumMatch.Groups[3].Value).0"
$makensis = 'C:\Users\Administrator\AppData\Local\electron-builder\Cache\nsis\nsis-3.0.4.1\Bin\makensis.exe'
$nsiSrc = Join-Path $root 'scripts\h3-installer.nsi'
$payload = Join-Path $root 'dist\payload'
if (-not $Installer) {
  Write-Host '  · 默认跳过 NSIS 安装程序（发行包以 zip 为准；需要 exe 安装器时加 -Installer）'
} elseif (-not (Test-Path $makensis)) {
  Write-Host "  · 跳过 NSIS：未找到 makensis（$makensis）"
} elseif (-not (Test-Path $nsiSrc)) {
  Write-Host "  · 跳过 NSIS：未找到 $nsiSrc"
} else {
  if (Test-Path $payload) { Remove-Item $payload -Recurse -Force }
  New-Item -ItemType Directory -Force -Path $payload | Out-Null
  robocopy $dist $payload /E /NFL /NDL /NJH /NJS /NP /XF debug.log | Out-Null
  $outExe = Join-Path $root 'dist\H3-Canvas-安装程序.exe'
  Push-Location (Split-Path $nsiSrc)
  try {
    & $makensis '/V2' "/DH3_ICON=$root\resources\icon.ico" "/DAPP_VER=$appVer" "/DAPP_VER_NUM=$appVerNum" $nsiSrc
    $mkCode = $LASTEXITCODE
  } finally { Pop-Location }
  if ($mkCode -ne 0) {
    Write-Host "  · 警告：NSIS 编译未成功（退出码 $mkCode；2 GB 级 payload 在 32 位 makensis 下容易内存映射失败）。分发以 zip 发行包为准。"
  } elseif (Test-Path $outExe) {
    Write-Host ("  · {0} / {1:N0} MB" -f (Split-Path $outExe -Leaf), ((Get-Item $outExe).Length / 1MB))
  }
}

# zip 发行包（README 的主分发格式）：dist\H3-Canvas-v<version>-windows-x64.zip
# 解压后顶层是 H3-Canvas-win32-x64\，内含 H3-Canvas.exe 与官方 tela 运行时
$zipOut = Join-Path $root ("dist\H3-Canvas-v{0}-windows-x64.zip" -f $pkg.version)
if (Test-Path $zipOut) { Remove-Item $zipOut -Force }
Write-Host "  · 生成 zip 发行包（约 2 GB，需要几分钟）..."
# 本机没有 tar.exe；PowerShell 5.1 自带的 ZipFile 会写反斜杠条目，所以用 scripts\make_zip.py（正斜杠、排除 __pycache__/debug.log）
& $py (Join-Path $root 'scripts\make_zip.py') $dist $zipOut
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $zipOut)) { throw 'zip 发行包生成失败' }
Write-Host ("  · {0} / {1:N0} MB" -f (Split-Path $zipOut -Leaf), ((Get-Item $zipOut).Length / 1MB))

Write-Host "完成: $dist"
Get-ChildItem $dist | Select-Object Name, @{n='MB';e={[math]::Round($_.Length/1MB,2)}} | Format-Table -AutoSize
$telaSize = (Get-ChildItem $telaDist -Recurse -File | Measure-Object Length -Sum).Sum
Write-Host ("内置 tela: {0} 个文件 / {1:N0} MB" -f (Get-ChildItem $telaDist -Recurse -File).Count, ($telaSize/1MB))
