@echo off
setlocal
rem PEScape one-click build for Windows.
rem This file is ASCII only on purpose; all messages in Chinese are printed by scripts\build-all.mjs.
cd /d "%~dp0"
if not exist "%~dp0package.json" goto notfound
if not exist "%~dp0scripts\build-all.mjs" goto notfound
where node >nul 2>nul
if errorlevel 1 goto nonode
node "%~dp0scripts\build-all.mjs" %*
set "RC=%ERRORLEVEL%"
echo.
pause
exit /b %RC%

:notfound
echo.
echo [ERROR] package.json was not found next to this file:
echo         %~dp0
echo Please EXTRACT the whole zip first (right click - Extract All),
echo then run build-windows.bat inside the extracted "qforge" folder.
echo Do not double-click it inside the zip preview window.
pause
exit /b 1

:nonode
echo.
echo [ERROR] Node.js was not found. Install Node.js 22 LTS from https://nodejs.org/ and try again.
pause
exit /b 1
