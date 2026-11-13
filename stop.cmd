@echo off
rem Stop Navyix services started by start.cmd.
setlocal
cd /d "%~dp0"
node scripts\navyix.mjs stop
set CODE=%ERRORLEVEL%
if not "%NAVYIX_NO_PAUSE%"=="1" pause
exit /b %CODE%
