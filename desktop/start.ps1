# 从源码目录直接启动（开发用）
# 用法：
#   .\start.ps1              # 普通窗口
#   .\start.ps1 -Desktop     # 桌面组件模式（无边框 + 置底 + 钉壁纸层）
#   .\start.ps1 -DevTools    # 带开发者工具
param(
  [switch]$Desktop,
  [switch]$DevTools,
  [string]$Shot
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$exe = Join-Path $here 'node_modules\electron\dist\electron.exe'
if (-not (Test-Path $exe)) { throw "没找到 electron.exe，先跑：npm install（见 README.md）" }

# 这个环境变量会让 electron.exe 退化成 node，必须清掉
$env:ELECTRON_RUN_AS_NODE = $null

$argv = @('.')
if ($Desktop) { $argv += '--mode=desktop' }
if ($DevTools) { $argv += '--devtools' }
if ($Shot) { $argv += "--shot=$Shot" }

# 沙箱在受限环境里起不来（0x80000003），先试带沙箱，失败再退回 --no-sandbox
& $exe @argv
if ($LASTEXITCODE -ne 0) {
  Write-Host "[start] 带沙箱启动失败（$LASTEXITCODE），改用 --no-sandbox 重试" -ForegroundColor Yellow
  & $exe @argv '--no-sandbox'
}
