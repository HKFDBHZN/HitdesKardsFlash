@echo off
rem Restart the desktop widget: kill any running instance of THIS app, then start it again.
rem (double-clicking the normal launcher while it is already running does nothing: single instance)
cd /d "%~dp0"
set ELECTRON_RUN_AS_NODE=
set "EXE=%~dp0node_modules\electron\dist\electron.exe"
if not exist "%EXE%" (
  echo [x] electron not found. run: npm install
  pause
  exit /b 1
)
echo [*] stopping old instance...
powershell -NoProfile -Command "Get-Process electron -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '*newtab-desktop*' } | Stop-Process -Force"
ping -n 2 127.0.0.1 >nul
echo [*] starting desktop mode...
start "" "%EXE%" . --mode=desktop --no-sandbox
exit /b 0
