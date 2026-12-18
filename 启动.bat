@echo off
setlocal
set "NODE_EXE="

if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_EXE if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE_EXE=%LOCALAPPDATA%\Programs\nodejs\node.exe"
if not defined NODE_EXE (
    node --version >nul 2>nul
    if not errorlevel 1 set "NODE_EXE=node"
)

if not defined NODE_EXE (
    echo Node.js was not found. Install Node.js LTS and reopen this window.
    pause
    exit /b 1
)

cd /d "%~dp0"
if not exist "tiku.db" (
    echo tiku.db not found. Reassembling from tiku.db.part-* ...
    "%NODE_EXE%" tools\reassemble-tiku.mjs
    if errorlevel 1 (
        echo Failed to reassemble tiku.db. Please check the part files and try again.
        pause
        exit /b 1
    )
)
echo Local server: http://localhost:3000
echo Close this window to stop the server.
start "" /min cmd /c "timeout /t 2 /nobreak >nul & start http://localhost:3000"
"%NODE_EXE%" server.mjs 3000
pause
