@echo off
rem Restart Explorer to rebuild the desktop composition (ghost window / dead spot fix).
rem The delay + retry logic lives in tools\restart-explorer.js on purpose.
title Restart Explorer
cd /d "%~dp0"
echo All File Explorer windows will be closed. Taskbar will flash and come back.
ping -n 3 127.0.0.1 >nul
node "%~dp0tools\restart-explorer.js"
echo.
pause
exit /b 0
