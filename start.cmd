@echo off
rem Start Navyix (web + api). Only one instance runs; free ports are chosen automatically.
setlocal
cd /d "%~dp0"
where node >nul 2>nul || if exist "%~dp0.navyix\runtime\node\node.exe" set "PATH=%~dp0.navyix\runtime\node;%PATH%"
where node >nul 2>nul || (call "%~dp0setup.cmd" & exit /b %ERRORLEVEL%)
node scripts\navyix.mjs start
set CODE=%ERRORLEVEL%
if not "%NAVYIX_NO_PAUSE%"=="1" pause
exit /b %CODE%
