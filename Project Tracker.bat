@echo off
REM Project Tracker on this computer. Double-click and choose:
REM   1 Start staging - runs the app at http://localhost:4000 and keeps it on the newest version from GitHub
REM   2 Copy live data from production into staging
REM   3 Start staging by itself when you sign in to Windows (on / off)
REM Other setups (a computer without auto-update, Mac, Linux) are in the tools folder.
setlocal
cd /d "%~dp0"
set "PT_LAUNCHER=%~nx0"
set "LINK=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Project Tracker STAGING.lnk"

REM Use a portable Node.js if one was unzipped into this folder (no admin rights needed),
REM e.g. ProjectTracker\node\node.exe or ProjectTracker\node-v24.11.0-win-x64\node.exe
set "PORTABLE_NODE="
if exist "%~dp0node\node.exe" set "PORTABLE_NODE=%~dp0node"
if not defined PORTABLE_NODE (
  for /d %%D in ("%~dp0node-v*-win-x64") do if exist "%%~fD\node.exe" set "PORTABLE_NODE=%%~fD"
)
if defined PORTABLE_NODE set "PATH=%PORTABLE_NODE%;%PATH%"

if /i "%~1"=="staging" goto staging

:menu
title Project Tracker
cls
echo.
echo   PROJECT TRACKER
echo   ===============
echo.
echo   1  Start staging       runs the app at http://localhost:4000 and installs every new version
echo   2  Copy live data      replaces the data here with the live data from production
if exist "%LINK%" (
  echo   3  Auto-start: ON      staging starts by itself when you sign in. Press 3 to switch it off
) else (
  echo   3  Auto-start: OFF     press 3 to start staging by itself when you sign in to Windows
)
echo   4  Exit
echo.
choice /c 1234 /n /m "  Press 1, 2, 3 or 4: "
if errorlevel 4 exit /b 0
if errorlevel 3 goto autostart
if errorlevel 2 goto sync
goto staging

:needs_node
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
  echo    %~dp0node-v...-win-x64\node.exe
  echo  Then open Project Tracker again.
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
exit /b 0

:staging
call :needs_node || exit /b 1
title Project Tracker - STAGING
:run
node scripts\staging-runner.js
if errorlevel 3 if not errorlevel 4 goto run
pause
exit /b 0

:sync
call :needs_node || goto menu
cls
echo.
echo  COPY LIVE DATA
echo.
echo  This replaces ALL data in your local staging copy with the live data.
echo  Your current local data is saved in data\backups first.
echo  Staging must be running ^(option 1, in another window^).
echo.
choice /m " Continue"
if errorlevel 2 goto menu
set "RESET="
if exist "data\sync-settings.json" (
  choice /m " Use the saved live address and sync key (N = enter new ones)"
  if errorlevel 2 set "RESET=--reset"
)
node scripts\sync-from-production.js %RESET%
echo.
pause
goto menu

:autostart
if exist "%LINK%" (
  del "%LINK%"
  echo.
  echo  Auto-start is now OFF. Staging will no longer start when you sign in.
  echo.
  pause
  goto menu
)
powershell -NoProfile -Command "$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:LINK); $s.TargetPath='%~f0'; $s.Arguments='staging'; $s.WorkingDirectory='%~dp0'; $s.WindowStyle=7; $s.Description='Project Tracker staging (auto-updates from GitHub)'; $s.Save()"
if not exist "%LINK%" (
  echo  Could not create the auto-start shortcut.
  pause
  goto menu
)
echo.
echo  Auto-start is now ON.
echo  Staging will start by itself ^(minimized^) every time you sign in to Windows,
echo  and it installs every new change from GitHub within about a minute.
echo  Open: http://localhost:4000
echo.
pause
goto menu
