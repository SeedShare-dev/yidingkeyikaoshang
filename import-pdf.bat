@echo off
setlocal
set "ROOT=%~dp0"
cd /d "%ROOT%" 2>nul
if not exist "tools\pdf-to-bank.mjs" goto WRONGFOLDER
if "%~1"=="" goto USAGE
set "PDF=%~1"
if "%~2"=="" (set "NAME=%~n1") else (set "NAME=%~2")
echo.
echo  PDF  : %PDF%
echo  Name : %NAME%
echo.
echo  [1/2] Checking Umi-OCR (auto start if needed, ~10s)
echo  [2/2] OCR + split + import (~2 min)
echo.
node tools\pdf-to-bank.mjs "%PDF%" --name="%NAME%" --import
if errorlevel 1 (
  echo.
  echo  FAILED: Umi-OCR not running / PDF encrypted / bad path
  echo.
  goto END
)
echo.
echo  DONE. Check the bookshelf in the app or web page.
echo.
goto END
:USAGE
echo Usage: drag a PDF onto this bat, or:
echo    import-pdf.bat "F:\path\paper.pdf" [book-name]
echo.
echo TIP: use the desktop shortcut "PDF-Import" instead.
goto END
:WRONGFOLDER
echo.
echo  [ERROR] This bat must stay inside the project folder:
echo      G:\<project>\  (the folder that contains tools\pdf-to-bank.mjs)
echo.
echo  You ran a COPY of it from: %ROOT%
echo  Use the desktop shortcut "PDF-Import" instead, or move this bat back.
echo.
:END
if "%NOPAUSE%"=="" pause
