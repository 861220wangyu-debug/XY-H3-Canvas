<#!
  H3-Canvas · Tela 网络分流安装脚本

  解决两个真实问题：
    1) Tela 是 Python，只看环境变量，不看系统代理也不看 TUN —— 海外网关（如 apihub.agnes-ai.com）
       在国内被 DNS 污染，直连必然超时；
    2) 如果把代理写死进用户环境变量，代理软件一关，全机器依赖该变量的程序都连不上网；
       用户换用国内端点（火山方舟 / 通义 / DeepSeek / 智谱）时还会平白多绕一跳。

  这个脚本只做三件事：
    - 把 sitecustomize.py 放进 Tela 的 venv/site-packages（Python 启动自动加载，不碰 studio 源码，升级不丢）
    - 清掉用户级 HTTP_PROXY/HTTPS_PROXY（如果它们指向一个已经关掉的代理）
    - 打印检测结果

  用法：
    powershell -ExecutionPolicy Bypass -File install-net-routing.ps1
    powershell -ExecutionPolicy Bypass -File install-net-routing.ps1 -TelaDir "E:\tela"
#>
param(
  [string]$TelaDir = "E:\tela"
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$src  = Join-Path $here 'sitecustomize.py'
if (-not (Test-Path $src)) { throw "缺少 sitecustomize.py：$src" }

$venvPy = Join-Path $TelaDir '.venv\Scripts\python.exe'
if (-not (Test-Path $venvPy)) { throw "没找到 Tela 的 venv：$venvPy（用 -TelaDir 指定实际安装目录）" }

# 1) 取 site-packages 真实路径（别用字符串拼，venv 布局各版本略有差异）
$pycode = "import sysconfig, os; print(os.path.join(sysconfig.get_paths()['purelib']))"
$sp = (& $venvPy -c $pycode).Trim()
if (-not (Test-Path $sp)) { throw "site-packages 不存在：$sp" }

$dst = Join-Path $sp 'sitecustomize.py'
if (Test-Path $dst) {
  $bak = "$dst.bak"
  Copy-Item $dst $bak -Force
  "已备份旧文件 → $bak"
}
Copy-Item $src $dst -Force
"已写入 → $dst"

# 2) 清理指向死代理的用户级变量
$alive = $false
foreach ($port in 7890, 7891, 10801, 10808, 1080, 8888) {
  if ((Test-NetConnection -ComputerName 127.0.0.1 -Port $port -WarningAction SilentlyContinue).TcpTestSucceeded) { $alive = $true; break }
}
if (-not $alive) {
  foreach ($n in 'HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','NO_PROXY','http_proxy','https_proxy','all_proxy') {
    [Environment]::SetEnvironmentVariable($n, $null, 'User')
  }
  "本机未检测到本地代理 → 已清空用户级代理变量（避免代理没开导致全机器断网）"
} else {
  "本机检测到本地代理，用户级变量保持不动（决策交给 sitecustomize 按域名判断）"
}

# 3) 自检（走临时 .py 文件：PowerShell 5.1 会把 here-string 里的引号剥掉，直接 -c 传会语法报错）
"`n自检："
$probe = Join-Path $env:TEMP 'h3_net_probe.py'
@'
import sitecustomize as sc
urls = ["https://apihub.agnes-ai.com/v1", "https://api.deepseek.com/v1",
        "https://ark.cn-beijing.volces.com/api/v3", "http://127.0.0.1:17860/api/queue"]
for u in urls:
    print(("  PROXY  " if sc.proxies_for(u) else "  DIRECT ") + u)
print("  当前可用代理:", sc.live_proxy())
'@ | Set-Content -Path $probe -Encoding UTF8
& $venvPy $probe
Remove-Item $probe -Force -ErrorAction SilentlyContinue
"`n完成。重启 Tela 后生效：E:\tela\.venv\Scripts\python.exe run_tela.py"
