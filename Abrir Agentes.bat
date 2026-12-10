@echo off
cd /d "%~dp0"
rem Abre o app numa janela própria (sem barra do navegador) e sobe o servidor.
start "" /b cmd /c "timeout /t 2 >nul & start msedge --app=http://localhost:8770"
python servidor.py --sem-navegador
pause
