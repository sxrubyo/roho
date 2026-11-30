@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tv_service.ps1" on %*
