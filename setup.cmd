@echo off
rem One-click Navyix setup: checks/installs prerequisites and dependencies, auto-fixing failures.
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js not found. Trying to install Node LTS with winget...
  where winget >nul 2>nul && winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
  set "PATH=%ProgramFiles%\nodejs;%PATH%"
  where node >nul 2>nul || (echo Node.js is still unavailable. Install Node 22.16+ from https://nodejs.org, reopen this window and rerun.& pause & exit /b 1)
)
node scripts\navyix.mjs setup
set CODE=%ERRORLEVEL%
if not "%NAVYIX_NO_PAUSE%"=="1" pause
exit /b %CODE%
