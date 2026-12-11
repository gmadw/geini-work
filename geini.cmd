@echo off
rem Windows launcher: run the ESM entry with the local Node.js (>=22) instead of geini.exe.
rem Comments are ASCII only: cmd.exe reads this file in the OEM codepage.
rem Install: add this dist directory to PATH.
setlocal
set "ROOT=%~dp0"
node "%ROOT%\bin\geini.js" %*
set "EXIT_CODE=%ERRORLEVEL%"

if not "%EXIT_CODE%"=="0" pause
exit /b %EXIT_CODE%
