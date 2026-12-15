@echo off
chcp 65001 >nul
title Prumo
cd /d "%~dp0"
if not exist server.js (
  echo Extraia o arquivo zip inteiro antes de abrir.
  pause & exit /b 1
)
node -e "require('node:sqlite')" >nul 2>nul
if errorlevel 1 (
  echo O Prumo precisa do Node.js 22.13 ou mais novo.
  echo Vou abrir a pagina de download. Instale a versao LTS e abra este arquivo de novo.
  start "" https://nodejs.org/pt/download
  pause & exit /b 1
)
set LOCAL=1
echo Prumo aberto em http://localhost:3000
echo Deixe esta janela aberta. Para encerrar, feche-a.
start "" cmd /c "timeout /t 2 >nul & start http://localhost:3000"
node --disable-warning=ExperimentalWarning server.js
pause
