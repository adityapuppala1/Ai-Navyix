@echo off
rem Start Navyix (web + api). Only one instance runs; free ports are chosen automatically.
setlocal
cd /d "%~dp0"
where node >nul 2>nul || (call "%~dp0setup.cmd" & exit /b %ERRORLEVEL%)
node scripts\navyix.mjs start
set CODE=%ERRORLEVEL%
if not "%NAVYIX_NO_PAUSE%"=="1" pause
exit /b %CODE%
