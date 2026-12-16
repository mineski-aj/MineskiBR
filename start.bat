@echo off
cd /d "%~dp0"
title MineskiBR Server

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js not found. Install it from https://nodejs.org
  pause
  exit /b 1
)

if not exist node_modules call npm install

echo Starting MineskiBR server (Ctrl+C to stop)...
node server.js
echo.
echo Server stopped.
pause
