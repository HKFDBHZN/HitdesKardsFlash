@echo off
rem ==========================================================
rem  Double-click: start in DESKTOP mode (cards on the desktop)
rem  Autostart: Win+R -> shell:startup -> put a shortcut here
rem ==========================================================
cd /d "%~dp0"
set "ELECTRON_RUN_AS_NODE="
if not exist "node_modules\electron\dist\electron.exe" (
  echo Electron.exe not found. Run "npm install" in this folder first.
  pause
  exit /b 1
)
start "" "node_modules\electron\dist\electron.exe" . --mode=desktop --no-sandbox
exit /b 0
