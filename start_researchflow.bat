@echo off
setlocal
pushd "%~dp0" || exit /b 1
set "PYTHONUTF8=1"
if not exist ".venv\Scripts\python.exe" (
    echo [ERROR] No .venv found. Follow the Windows setup in README.md.
    popd
    pause
    exit /b 1
)
".venv\Scripts\python.exe" -B -m backend.launch %*
set "RESULT=%ERRORLEVEL%"
popd
if not "%RESULT%"=="0" (
    echo [ERROR] ResearchFlow did not start. See README.md for setup and troubleshooting.
    pause
)
exit /b %RESULT%
