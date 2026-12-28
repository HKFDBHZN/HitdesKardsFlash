# One-click diagnostic. ASCII only on purpose: Windows PowerShell 5.1 chokes on
# UTF-8-without-BOM scripts that contain non-ASCII text.
$root = Split-Path -Parent $PSCommandPath
Set-Location $root
$env:ELECTRON_RUN_AS_NODE = $null
$log = Join-Path $root "selfcheck.txt"
$exe = Join-Path $root "node_modules\electron\dist\electron.exe"
Remove-Item $log -Force -ErrorAction SilentlyContinue
function W($s) { $s | Out-File -FilePath $log -Append -Encoding utf8 }
W ("==== selfcheck " + (Get-Date -Format "yyyy-MM-dd HH:mm:ss") + " ====")
W "[1] electron.exe = $exe"
W ("    exists = " + (Test-Path $exe))
W "[2] running instances"
$procs = Get-Process electron -ErrorAction SilentlyContinue
if (-not $procs) { W "    none (single-instance lock is free)" }
else { $procs | ForEach-Object { W ("    pid=" + $_.Id + " start=" + $_.StartTime + " path=" + $_.Path) } }
W "[3] user store"
$cfg = Join-Path $root "data\config.json"
if (Test-Path $cfg) {
  $j = Get-Content $cfg -Raw -Encoding UTF8 | ConvertFrom-Json
  $c = $j."newtab.config.v1"
  if (-not $c) { $c = $j }
  W ("    cards=" + $c.cards.Count + " packs=" + $c.packs.Count + " mtime=" + (Get-Item $cfg).LastWriteTime)
  $links = $c.cards | Where-Object { $_.type -eq "links" }
  foreach ($lc in $links) {
    W ("    links card " + $lc.id + " display=" + $lc.display + " tiles=" + ($lc.config.links).Count)
    ($lc.config.links) | ForEach-Object { W ("      - " + $_.title + " kind=" + $_.kind + " url=" + $_.url) }
  }
} else { W "    missing: data\config.json" }
W "[4] click probe (opens the first URL tile in the default browser once)"
if (Test-Path $exe) {
  & $exe . --no-sandbox --mode=desktop --launch-probe 2>&1 | ForEach-Object { W ("    " + $_) }
  W ("    exit code = " + $LASTEXITCODE)
} else { W "    skipped" }
W "==== done ===="
Start-Process notepad.exe $log