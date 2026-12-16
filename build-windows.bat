@echo off
setlocal
echo ====================================================
echo   Cyanide Windows Installer (.EXE) Builder
echo ====================================================
echo.
where node >nul 2>nul
if %errorlevel% neq 0 (
  echo [ERROR] Node.js 20+ is required. Install from https://nodejs.org/
  pause
  exit /b 1
)

echo [1/4] Installing dependencies...
call npm install
if %errorlevel% neq 0 exit /b %errorlevel%

echo [2/4] Building Cyanide Liquid Glass UI and embedded backend...
call npm run build:win:prepare
if %errorlevel% neq 0 exit /b %errorlevel%

echo [3/4] Packaging Cyanide-Setup Windows Installer (.exe) + Portable (.exe)...
call npx --yes electron-builder --win nsis portable --x64 --config electron-builder.json
if %errorlevel% neq 0 exit /b %errorlevel%

echo.
echo [4/4] Done! Run Cyanide-Setup-*.exe in release-win\ to install Cyanide.
echo      After installing, use the Setup Wizard inside Cyanide to connect Google/Spotify!
explorer release-win
pause
