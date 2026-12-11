@echo off
REM Project Tracker - Windows start script. Double-click to run.
setlocal
cd /d "%~dp0.."
title Project Tracker

REM Use a portable Node.js if one was unzipped into this folder (no admin rights needed),
REM e.g. ProjectTracker\node\node.exe or ProjectTracker\node-v24.11.0-win-x64\node.exe
set "PORTABLE_NODE="
if exist "%CD%\node\node.exe" set "PORTABLE_NODE=%CD%\node"
if not defined PORTABLE_NODE (
  for /d %%D in ("%CD%\node-v*-win-x64") do if exist "%%~fD\node.exe" set "PORTABLE_NODE=%%~fD"
)
if defined PORTABLE_NODE (
  set "PATH=%PORTABLE_NODE%;%PATH%"
  echo Using portable Node.js from "%PORTABLE_NODE%"
)

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  Node.js was not found.
  echo.
  echo  With admin rights: install the LTS version from https://nodejs.org
  echo.
  echo  Without admin rights: download the Windows ZIP from
  echo    https://nodejs.org/dist/latest-v24.x/   ^(the file ending in -win-x64.zip^)
  echo  and unzip it INTO this folder, so that this file exists:
  echo    %CD%\node-v...-win-x64\node.exe
  echo  Then run tools\start.bat again.
  echo.
  pause
  exit /b 1
)

node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)"
if errorlevel 1 (
  echo.
  echo  Your Node.js version is too old. Use Node.js 22.13 or newer ^(LTS^) from https://nodejs.org
  echo.
  pause
  exit /b 1
)

node scripts\check.js need-install
if errorlevel 1 (
  echo Installing components. This takes a minute the first time...
  call npm install --no-audit --no-fund
  if errorlevel 1 ( echo npm install failed. Check the internet connection and try again. & pause & exit /b 1 )
  node scripts\check.js stamp-install
)

node scripts\check.js need-build
if errorlevel 1 (
  echo Building the web interface...
  call npm run build
  if errorlevel 1 ( echo Build failed. & pause & exit /b 1 )
  node scripts\check.js stamp-build
)

call npm start
pause
