@echo off
setlocal
if not defined GEINI_START_CWD (
  set "GEINI_START_CWD=%CD%"
  if /I "%GEINI_START_CWD%"=="%SystemRoot%\System32" set "GEINI_START_CWD=%~dp0"
)

where node >nul 2>nul
if errorlevel 1 (
  echo [geini] Node.js 22 or newer is required. Install it from https://nodejs.org/
  pause
  exit /b 1
)

node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 22 ? 0 : 1)" >nul 2>nul
if errorlevel 1 (
  echo [geini] Node.js 22 or newer is required. Current version:
  node --version
  pause
  exit /b 1
)

node "%~dp0start.js" %*
set "EXIT_CODE=%ERRORLEVEL%"

if not "%EXIT_CODE%"=="0" pause
exit /b %EXIT_CODE%
