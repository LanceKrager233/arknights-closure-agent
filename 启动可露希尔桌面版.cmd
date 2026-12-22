@echo off
cd /d "%~dp0"
if not exist "node_modules\electron\dist\electron.exe" (
  call npm ci --include=dev
  if errorlevel 1 exit /b 1
)
call npm run desktop
