@echo off
rem Asks a few questions and writes config.json. Run it once, and again any time you want to change an answer.
cd /d "%~dp0"
node setup.js
pause
