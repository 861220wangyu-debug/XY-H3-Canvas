#!/usr/bin/env pwsh
# H3-Canvas 打包脚本：electron dist + app.asar + 内置 Tela 引擎/工作台 -> dist\H3-Canvas-win32-x64 -> NSIS 安装程序
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$stage = Join-Path $root 'dist\.stage'
$dist = Join-Path $root 'dist\H3-Canvas-win32-x64'
$electronDist = Join-Path $root 'node_modules\electron\dist'
$telaRoot = 'E:\tela'
$telaDist = Join-Path $dist 'tela'
$py = 'C:\Users\Administrator\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe'

Write-Host '[1/8] 清理 staging'
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Force -Path $stage | Out-Null

Write-Host '[2/8] 复制 out / package.json / resources'
Copy-Item (Join-Path $root 'out') (Join-Path $stage 'out') -Recurse -Force
Copy-Item (Join-Path $root 'package.json') (Join-Path $stage 'package.json') -Force
New-Item -ItemType Directory -Force -Path (Join-Path $stage 'resources') | Out-Null
Copy-Item (Join-Path $root 'resources\icon.png') (Join-Path $stage 'resources\icon.png') -Force
if (Test-Path (Join-Path $root 'resources\effects')) {
  Copy-Item (Join-Path $root 'resources\effects') (Join-Path $stage 'resources\effects') -Recurse -Force
}
# 运镜预览视频（有就带上，没有则节点回退到 mo-*.jpg 静态封面）
if (Test-Path (Join-Path $root 'resources\motions')) {
  Copy-Item (Join-Path $root 'resources\motions') (Join-Path $stage 'resources\motions') -Recurse -Force
  Write-Host '  · resources/motions'
}
# 3D 导演台本体（术术画布原版 bundle）：独立窗口用 loadFile 读取，必须在 asar 内
if (Test-Path (Join-Path $root 'resources\director-desk')) {
  Copy-Item (Join-Path $root 'resources\director-desk') (Join-Path $stage 'resources\director-desk') -Recurse -Force
  Write-Host '  · resources/director-desk'
}

Write-Host '[3/8] 打包 app.asar'
if (-not (Test-Path $dist)) { New-Item -ItemType Directory -Force -Path $dist | Out-Null }
& $py (Join-Path $root 'scripts\asar_pack.py') $stage (Join-Path $dist 'resources\app.asar')

Write-Host '[4/8] 复制 Electron runtime'
if (-not (Test-Path (Join-Path $dist 'electron.exe'))) {
  Copy-Item (Join-Path $electronDist '*') $dist -Recurse -Force
}
Remove-Item (Join-Path $dist 'resources\default_app.asar') -Force -ErrorAction SilentlyContinue

Write-Host '[5/8] 内置 Tela 引擎 + 工作台（不含 models / cache / outputs）'
# 只带运行时：bin(引擎+CUDA) / studio(FastAPI 工作台) / assets / presets / tools(ffmpeg) / .venv / 启动脚本
$telaItems = @('bin', 'studio', 'assets', 'presets', 'tools', '.venv', 'run_tela.py', 'studio_config.json', 'studio_prompts.json', 'studio_recipes.json', 'requirements.txt')
if (-not (Test-Path $telaDist)) { New-Item -ItemType Directory -Force -Path $telaDist | Out-Null }
foreach ($item in $telaItems) {
  $src = Join-Path $telaRoot $item
  if (-not (Test-Path $src)) { Write-Host "  · 跳过缺失项 $item"; continue }
  $dst = Join-Path $telaDist $item
  if (Test-Path $dst) { Remove-Item $dst -Recurse -Force }
  Copy-Item $src $dst -Recurse -Force
  Write-Host "  · $item"
}
Get-ChildItem $telaRoot -Filter '*.bat' -File | ForEach-Object { Copy-Item $_.FullName (Join-Path $telaDist $_.Name) -Force }
# 打包版 Tela 配置：保留豆包调优后的档位（画质策略 / 量化 / ComfyUI 回退 / LLM 端点），
# 但清掉两项与本机绑定的值：models_dir（各人模型盘不同）和 llm_api_key（不能随安装包外泄）。
$cfgPath = Join-Path $telaDist 'studio_config.json'
if (Test-Path $cfgPath) {
  $cfg = Get-Content $cfgPath -Raw | ConvertFrom-Json
  $cfg.models_dir = ''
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
  $cfg | ConvertTo-Json -Depth 6 | Set-Content $cfgPath -Encoding UTF8
  Write-Host '  · studio_config.json 已同步豆包调优项（清空本机 models_dir 与 API Key）'
}

Write-Host '[6/8] 内置可移植 Python 运行时（studio 依赖它，装到别人机器必须自包含）'
$runtimePy = Join-Path $telaDist 'runtime\python'
$basePy = 'E:\Comfy-Desktop\ComfyUI-Installs\comfy\standalone-env'
if (Test-Path (Join-Path $basePy 'python.exe')) {
  if (Test-Path $runtimePy) { Remove-Item $runtimePy -Recurse -Force }
  New-Item -ItemType Directory -Force -Path $runtimePy | Out-Null
  foreach ($f in @('python.exe', 'pythonw.exe', 'python3.dll', 'python313.dll', 'vcruntime140.dll', 'vcruntime140_1.dll')) {
    $src = Join-Path $basePy $f
    if (Test-Path $src) { Copy-Item $src $runtimePy -Force }
  }
  Copy-Item (Join-Path $basePy 'DLLs') (Join-Path $runtimePy 'DLLs') -Recurse -Force
  # 标准库：剔除 site-packages(含 torch 等)、示例、GUI、缓存
  $skipDirs = @('site-packages', 'test', 'idlelib', 'turtledemo', 'tkinter', 'lib2to3', 'ensurepip', '__pycache__')
  robocopy (Join-Path $basePy 'Lib') (Join-Path $runtimePy 'Lib') /E /XD $skipDirs /XF *.pdb /NFL /NDL /NJH /NJS /NP | Out-Null
  $rtSize = (Get-ChildItem $runtimePy -Recurse -File | Measure-Object Length -Sum).Sum
  Write-Host ("  · runtime\python: {0:N1} MB" -f ($rtSize / 1MB))
  # venv 的 base 解释器改指向随包运行时，装到任何机器都能直接跑（不依赖首次启动修复）
  $venvCfg = Join-Path $telaDist '.venv\pyvenv.cfg'
  if (Test-Path $venvCfg) {
    $ver = [regex]::Match((Get-Content $venvCfg -Raw), '(?m)^version\s*=\s*(.+)$').Groups[1].Value.Trim()
    @(
      "home = $runtimePy"
      'include-system-site-packages = false'
      "version = $ver"
      "executable = $(Join-Path $runtimePy 'python.exe')"
    ) | Set-Content $venvCfg -Encoding UTF8
    Write-Host "  · .venv/pyvenv.cfg -> 随包运行时"
  }
} else {
  Write-Host "  · 警告：未找到基准解释器 $basePy，跳过内置运行时"
}

Write-Host '[7/8] 生成 H3-Canvas.exe'
Copy-Item (Join-Path $dist 'electron.exe') (Join-Path $dist 'H3-Canvas.exe') -Force
Remove-Item (Join-Path $dist 'electron.exe') -Force -ErrorAction SilentlyContinue

Write-Host '[8/8] 编译 NSIS 安装程序'
# 复用 electron-builder 缓存里的 makensis（本机没有 npm/pnpm，也没装 Inno Setup）
$makensis = 'C:\Users\Administrator\AppData\Local\electron-builder\Cache\nsis\nsis-3.0.4.1\Bin\makensis.exe'
$nsiSrc = Join-Path $root 'scripts\h3-installer.nsi'
$payload = Join-Path $root 'dist\payload'
if (-not (Test-Path $makensis)) {
  Write-Host "  · 警告：未找到 makensis（$makensis），跳过安装包"
} elseif (-not (Test-Path $nsiSrc)) {
  Write-Host "  · 警告：未找到 $nsiSrc，跳过安装包"
} else {
  if (Test-Path $payload) { Remove-Item $payload -Recurse -Force }
  New-Item -ItemType Directory -Force -Path $payload | Out-Null
  robocopy $dist $payload /E /NFL /NDL /NJH /NJS /NP /XF debug.log | Out-Null
  $outExe = Join-Path $root 'dist\H3-Canvas-安装程序.exe'
  Push-Location (Split-Path $nsiSrc)
  try {
    & $makensis '/V2' $nsiSrc
    if ($LASTEXITCODE -ne 0) { Write-Host "  · makensis 退出码 $LASTEXITCODE" }
  } finally { Pop-Location }
  if (Test-Path $outExe) {
    Write-Host ("  · {0} / {1:N0} MB" -f (Split-Path $outExe -Leaf), ((Get-Item $outExe).Length / 1MB))
  }
}

Write-Host "完成: $dist"
Get-ChildItem $dist | Select-Object Name, @{n='MB';e={[math]::Round($_.Length/1MB,2)}} | Format-Table -AutoSize
$telaSize = (Get-ChildItem $telaDist -Recurse -File | Measure-Object Length -Sum).Sum
Write-Host ("内置 tela: {0} 个文件 / {1:N0} MB" -f (Get-ChildItem $telaDist -Recurse -File).Count, ($telaSize/1MB))



