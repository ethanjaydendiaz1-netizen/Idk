@echo off
rem Runs any Project Velocity command with the right Python:   velocity doctor   velocity learn2 --pc auto ...
setlocal
set "PYTHONUTF8=1"
if not exist "%~dp0.venv\Scripts\python.exe" (
  echo Not set up yet: run scripts\setup_windows.bat first.
  exit /b 1
)
"%~dp0.venv\Scripts\python.exe" -m velocity %*
