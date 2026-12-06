@echo off
rem Starts Centauri (if it is not running yet) and opens its window.
cd /d "%~dp0"
if not exist config.json (
  echo Centauri is not set up yet. Running Setup first...
  node setup.js
  if not exist config.json pause
  if not exist config.json exit /b 1
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Start-Centauri.ps1"
