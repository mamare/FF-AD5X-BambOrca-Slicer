@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" goto :NO_VENV
echo Iniciando BambOrca 3D AI Segmenter RTX 3060 CUDA em http://127.0.0.1:8765 ...
".venv\Scripts\python.exe" server.py
pause
exit /b 0

:NO_VENV
echo Ambiente .venv nao encontrado. Execute install_rtx3060.bat primeiro!
pause
exit /b 1
