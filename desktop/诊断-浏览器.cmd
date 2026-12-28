@echo off
rem Check why clicking a tile does not open the browser.
rem Safe: reads info and tries ONE browser launch.
cd /d "%~dp0"
node "%~dp0tools\browser-test.js"
pause
exit /b 0
