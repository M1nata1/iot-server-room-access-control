@echo off
REM Starts the gateway (Node-RED) and opens the dashboard.
cd /d "%~dp0"
if not exist node_modules (
  echo Run setup.ps1 first.
  pause
  exit /b 1
)
start "" cmd /c "timeout /t 8 >nul && start http://127.0.0.1:1880/dashboard"
call npm start
pause
