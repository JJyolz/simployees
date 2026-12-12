@echo off
rem Double-click to start Simployees. Works from any folder. Extra options go to start.ps1 (for example -NoBrowser).
rem The execution-policy bypass applies to this one PowerShell process only; no setting on this computer is changed.
cd /d "%~dp0.."
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\start.ps1 %*
if errorlevel 1 pause
