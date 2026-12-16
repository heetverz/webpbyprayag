@echo off
title Bulk Image to WebP Converter
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 (
  echo.
  echo  Node.js was not found. Install the LTS version from https://nodejs.org and run this file again.
  echo.
  pause
  exit /b 1
)

rem Only this computer can use it. For other devices on the network use start-network.bat
node server\server.js --local --open
pause
