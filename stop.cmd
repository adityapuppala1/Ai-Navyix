@echo off
rem Stop Navyix services started by start.cmd.
setlocal
cd /d "%~dp0"
where node >nul 2>nul || if exist "%~dp0.navyix\runtime\node\node.exe" set "PATH=%~dp0.navyix\runtime\node;%PATH%"
node scripts\navyix.mjs stop
set CODE=%ERRORLEVEL%
if not "%NAVYIX_NO_PAUSE%"=="1" pause
exit /b %CODE%
