@echo off
title Private games
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Node.js is not installed. Install the LTS version, then run start.bat again:
  echo     winget install OpenJS.NodeJS.LTS
  echo   or download it from https://nodejs.org
  echo.
  pause
  exit /b 1
)
where cloudflared >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Starting on this computer only. To let friends in over the internet, install cloudflared once:
  echo     winget install --id Cloudflare.cloudflared
  echo   then close this window and run start.bat again.
  node server.js --open
) else (
  node server.js --open --share
)
pause
