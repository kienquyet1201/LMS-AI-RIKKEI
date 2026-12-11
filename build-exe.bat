@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo =====================================================
echo   Build Windows .EXE - Rikkei LMS AI (27NETTEAMxBI)
echo =====================================================

where node >nul 2>nul
if %errorlevel% neq 0 (
  echo [LOI] May chua cai Node.js. Tai Node.js LTS tai: https://nodejs.org/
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

echo [INFO] Dang don sach ban build cu trong thu muc dist...
taskkill /f /im "Rikkei LMS AI.exe" >nul 2>nul
taskkill /f /im "Rikkei-LMS-AI-Portable.exe" >nul 2>nul
if exist "dist" rmdir /s /q "dist"

echo [INFO] Dang dong goi file .exe (Portable + Installer)...
set CSC_IDENTITY_AUTO_DISCOVERY=false
call npm run build:win
if %errorlevel% neq 0 (
  echo [LOI] Build .exe that bai.
  pause
  exit /b 1
)

echo [INFO] Dang don cac file tam sau khi build...
if exist "dist\win-unpacked" rmdir /s /q "dist\win-unpacked"
if exist "dist\builder-effective-config.yaml" del /f /q "dist\builder-effective-config.yaml"
if exist "dist\builder-debug.yml" del /f /q "dist\builder-debug.yml"
del /f /q "dist\*.blockmap" >nul 2>nul

echo.
echo [OK] Build sach & thanh cong! Chi giu lai 2 file .exe moi nhat trong:
echo      %~dp0dist\Rikkei-LMS-AI-Portable.exe
echo      %~dp0dist\Rikkei-LMS-AI-Setup.exe
explorer "%~dp0dist"
pause
