@echo off
title Bulk Image to WebP Converter (network)
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 (
  echo.
  echo  Node.js was not found. Install the LTS version from https://nodejs.org and run this file again.
  echo.
  pause
  exit /b 1
)

rem Other devices on the same network can open the address shown below.
rem PIN and shared folders are set in config.json.
rem The first time, Windows Firewall asks to allow Node.js: choose "Private networks".
node server\server.js --network --open
pause
