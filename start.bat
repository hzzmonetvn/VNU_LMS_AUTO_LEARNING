@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Chua co Node.js. Cai Node 18+ truoc: https://nodejs.org
  pause
  exit /b 1
)
if "%1"=="run" (
  if not exist accounts.json if not exist token.txt if "%MSTOKEN%"=="" (
    echo Chua co tai khoan hoac token. Chay "node tick.js login" hoac mo web UI de them tai khoan.
    pause
    exit /b 1
  )
  node tick.js run %2 %3 %4 %5 %6
) else (
  echo Mo http://localhost:4321
  node tick.js serve --port 4321
)
pause
