@echo off
setlocal
cd /d "%~dp0"
rem Build HitdesKardsFlash release packages into D:\HitdesKardsFlash-build
rem   (green folder + zip + portable single exe + setup exe)
where node >nul 2>nul || (echo [ERROR] node.exe not found in PATH. & pause & exit /b 1)
if not exist "node_modules\electron\dist\electron.exe" (echo [ERROR] electron not installed. Run: npm i & pause & exit /b 1)
echo Building HitdesKardsFlash ...
node "tools\build-portable.js" %*
echo.
echo Done. See D:\HitdesKardsFlash-build
pause
