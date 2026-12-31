@echo off
setlocal
cd /d "%~dp0"
echo ========================================
echo        MATERIAL STUDIO - WINDOWS
echo ========================================
echo This step downloads the required build tools if they are not cached.
where node >nul 2>nul || (echo Node.js is required. Install Node.js LTS from https://nodejs.org and run this file again.& pause & exit /b 1)
call npm install
if errorlevel 1 (echo Dependency installation failed.& pause & exit /b 1)
call npm run dist
if errorlevel 1 (echo Build failed. See the messages above.& pause & exit /b 1)
echo.
echo Installer created in the release folder.
explorer "%~dp0release"
pause
