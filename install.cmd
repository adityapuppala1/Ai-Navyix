@echo off
rem Navyix one-click installer for Windows. Works without Node.js. Options: --dry-run  --yes  --no-start  --user-local
rem Runs install.ps1 with a process-scoped execution policy (nothing is changed machine-wide).
setlocal
cd /d "%~dp0"
where powershell >nul 2>nul || (echo Windows PowerShell was not found. Install Node.js 22.16+ from https://nodejs.org and run setup.cmd.& exit /b 6)
powershell -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" %*
set CODE=%ERRORLEVEL%
if not "%NAVYIX_NO_PAUSE%"=="1" if "%~1"=="" pause
exit /b %CODE%
