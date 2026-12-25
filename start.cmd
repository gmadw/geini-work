@echo off
setlocal
if not defined GEINI_START_CWD (
  set "GEINI_START_CWD=%CD%"
  if /I "%GEINI_START_CWD%"=="%SystemRoot%\System32" set "GEINI_START_CWD=%~dp0"
)

where node >nul 2>nul
if errorlevel 1 (
  echo [geini] Node.js 22.18 or newer is required. Install it from https://nodejs.org/
  pause
  exit /b 1
)

node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=6)?0:1)" >nul 2>nul
if errorlevel 1 (
  echo [geini] Node.js 22.18 or newer is required. Install it from https://nodejs.org/
  pause
  exit /b 1
)
set "STRIP="
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)" >nul 2>nul
if errorlevel 1 set "STRIP=--experimental-strip-types"

node %STRIP% "%~dp0start.ts" %*
set "EXIT_CODE=%ERRORLEVEL%"

if not "%EXIT_CODE%"=="0" pause
exit /b %EXIT_CODE%
