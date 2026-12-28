@echo off
rem Find out which window is eating clicks. Hover the dead spot first, then run this.
cd /d "%~dp0"
echo Put the mouse on the dead spot in 5 seconds...
ping -n 6 127.0.0.1 >nul
node "%~dp0tools\deadzone.js"
pause
exit /b 0
