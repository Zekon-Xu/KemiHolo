@echo off
title KemiHolo WebGL2 3D Web Hub (Port 19541)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-mobile-remote.ps1" -Role hub %*
if errorlevel 1 (
  echo.
  pause
)
