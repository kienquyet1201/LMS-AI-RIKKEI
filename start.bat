@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo =====================================================
echo   Rikkei LMS AI Desktop (by 27NETTEAMxBI)
echo =====================================================

where node >nul 2>nul
if %errorlevel% neq 0 (
  echo [LOI] May chua cai Node.js.
  echo Hay tai va cai Node.js LTS (v20+) tai: https://nodejs.org/
  echo Sau khi cai xong, mo lai file start.bat nay.
  pause
  exit /b 1
)

if not exist "node_modules\ws" (
  echo [INFO] Dang cai thu vien...
  call npm install
  if %errorlevel% neq 0 (
    echo [LOI] npm install that bai.
    pause
    exit /b 1
  )
)

echo [INFO] Dang khoi dong Rikkei LMS AI Desktop...
call npm start
