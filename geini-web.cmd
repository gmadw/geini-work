@echo off
rem Windows launcher: run the TypeScript entry with the local Node.js (>=22.18; 22.6-22.17 gets --experimental-strip-types).
rem Comments are ASCII only: cmd.exe reads this file in the OEM codepage.
rem Install: add this dist directory to PATH.
setlocal
set "ROOT=%~dp0"
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=6)?0:1)" >nul 2>nul
if errorlevel 1 (
  echo [geini] Node.js 22.18 or newer is required. Install it from https://nodejs.org/
  pause
  exit /b 1
)
set "STRIP="
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)" >nul 2>nul
if errorlevel 1 set "STRIP=--experimental-strip-types"
if "%~1"=="" (
    node %STRIP% "%ROOT%\bin\geini.ts" web --open
) else (
    node %STRIP% "%ROOT%\bin\geini.ts" %*
)
set "EXIT_CODE=%ERRORLEVEL%"

if not "%EXIT_CODE%"=="0" pause
exit /b %EXIT_CODE%
