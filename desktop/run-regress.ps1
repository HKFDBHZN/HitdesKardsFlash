$ErrorActionPreference = "Continue"
$env:ELECTRON_RUN_AS_NODE = $null
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
$exe = "node_modules\electron\dist\electron.exe"
$log = "regress.log"
Set-Content -Path $log -Value "" -Encoding UTF8
function Run($name, $cmd) {
  Add-Content -Path $log -Value "`n===== $name =====" -Encoding UTF8
  $out = cmd /c "set ELECTRON_RUN_AS_NODE=&& $cmd 2>&1"
  $out | Add-Content -Path $log -Encoding UTF8
  $tail = ($out | Select-String -Pattern "PASS|FAIL|OK|error" | Select-Object -Last 3 | ForEach-Object { $_.Line }) -join " | "
  Write-Host "$name -> $tail"
}
Run "SELFTEST" "$exe . --no-sandbox --selftest"
Run "EXTENSION" "node tools\check-extension.js"
Run "EXTENSION-LOAD" "$exe tools\load-as-extension.js --no-sandbox"
Run "REFRESH" "$exe tools\probe-refresh.js --no-sandbox"
Run "DRAG" "$exe tools\probe-drag.js --no-sandbox"
Run "EDIT-UI" "$exe tools\probe-edit-ui.js --no-sandbox"
Run "STACK" "$exe tools\probe-stack.js --no-sandbox"
Run "SOURCES" "$exe tools\probe-sources.js --no-sandbox"
Run "ACTIONS" "$exe tools\probe-actions.js --no-sandbox"
Run "NAV" "$exe . --no-sandbox --nav-probe"
Run "CLICKTHROUGH" "$exe . --no-sandbox --click-probe"
Write-Host "DONE"
