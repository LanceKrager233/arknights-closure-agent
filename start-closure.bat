@echo off
chcp 65001 >nul
title Closure Personal Agent - Arknights
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [Error] 未检测到 Node.js，请先安装 Node.js 22.13 或更高版本 ^(https://nodejs.org/^)。
  pause
  exit /b 1
)

if not exist "node_modules\" (
  echo [Setup] 首次运行正在安装依赖，请稍候...
  call npm install
  if errorlevel 1 (
    echo [Error] npm install 失败，请检查网络连接。
    pause
    exit /b 1
  )
)

echo [Start] 正在启动可露希尔个人助手（访问 http://127.0.0.1:5218/）...
call npm start
pause
