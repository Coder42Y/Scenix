@echo off
setlocal
cd /d "%~dp0" || exit /b 1
if exist "..\out\tools\bin\uv.exe" set "PATH=%CD%\..\out\tools\bin;%PATH%"
if not defined UV_CACHE_DIR if exist "..\out\uv-cache\" set "UV_CACHE_DIR=%CD%\..\out\uv-cache"
where.exe uv.exe >nul 2>&1
if errorlevel 1 (
  echo Scenix needs uv on PATH. See app\README.md for Windows setup.
  pause
  exit /b 1
)
if not exist "node_modules\.bin\electron.cmd" (
  echo Run npm.cmd ci in app first.
  pause
  exit /b 1
)
call npm.cmd start
if errorlevel 1 (
  pause
  exit /b 1
)
