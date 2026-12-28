@echo off
rem Map which window owns each part of the screen.
rem Waits 3 seconds so you can move the mouse away and let the screen settle.
cd /d "%~dp0"
echo Sampling the screen in 3 seconds (do not click anything)...
ping -n 4 127.0.0.1 >nul
node "%~dp0tools\hitmap.js"
start "" notepad.exe "%~dp0hitmap.txt"
echo.
pause
exit /b 0
