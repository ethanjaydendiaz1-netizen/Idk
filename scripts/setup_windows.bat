@echo off
rem Project Velocity - one-time setup on Windows 10/11 (engine and game on the same PC: no VM, no relay).
rem Needs Python 3.10+ from https://www.python.org/downloads/windows/  (tick "Add python.exe to PATH" in the installer).
setlocal
cd /d "%~dp0\.."
set "PYTHONUTF8=1"
set "PY=python"
where py >nul 2>nul
if %errorlevel%==0 set "PY=py -3"
%PY% -c "import sys; assert sys.version_info >= (3, 10)" 2>nul
if errorlevel 1 (
  echo Python 3.10 or newer was not found.
  echo Install it from https://www.python.org/downloads/windows/ and tick "Add python.exe to PATH", then run this again.
  pause
  exit /b 1
)
if not exist .venv (
  echo Creating the virtual environment in .venv ...
  %PY% -m venv .venv || goto :error
)
call .venv\Scripts\activate.bat || goto :error
python -m pip install --upgrade pip || goto :error
pip install -e ".[dev]" || goto :error
echo.
echo Installing the game connectors (each one is optional; a failure here does not stop the setup):
pip install tminterface || echo   [warn] tminterface did not install: only needed for real TMNF runs.
echo   vgamepad opens a ViGEmBus driver installer window: accept it (needed for real TM2020 runs).
pip install vgamepad || echo   [warn] vgamepad did not install: only needed for real TM2020 runs.
echo.
echo Running a quick self-test ...
python -m pytest -q tests/test_core.py tests/test_learned_policy.py tests/test_hardware.py -k "not chunked" || goto :error
echo.
python -m velocity doctor
echo.
echo Setup finished. From this folder, run commands as:   velocity doctor     velocity hardware     velocity --help
echo Next step: docs\START_HERE_WINDOWS.md
pause
exit /b 0
:error
echo.
echo Setup failed (see the message above). Copy the whole window text when asking for help.
pause
exit /b 1
