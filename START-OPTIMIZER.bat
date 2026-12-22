@echo off
title Strategy Optimizer
cd /d "%~dp0"

if not exist "node_modules\.bin\electron.cmd" (
    echo.
    echo  First-time setup: installing dependencies, please wait...
    echo.
    powershell -ExecutionPolicy Bypass -File "%~dp0install.ps1"
    if errorlevel 1 (
        echo.
        echo  Setup failed. Please double-click INSTALL.bat and try again.
        pause
        exit /b 1
    )
)

start "" "node_modules\.bin\electron.cmd" .
