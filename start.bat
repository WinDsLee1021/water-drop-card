@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在啟動「水滴集點卡」私人提醒 APP 模擬站...
start "" http://127.0.0.1:8765
python server.py 8765
pause
