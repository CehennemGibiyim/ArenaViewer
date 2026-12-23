@echo off
rem ATIKVIEWER - Windows baslatici (cift tiklamayla calisir)
rem Yapay zeka worker'ini ve goruntuleyiciyi birlikte acar.
setlocal
cd /d "%~dp0.."
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0Baslat.ps1" %*
set "EXITCODE=%errorlevel%"
if not "%EXITCODE%"=="0" (
    echo.
    echo Kurulum eksik olabilir. Once "windows\Kurulum.bat" dosyasini calistirin.
    pause
)
exit /b %EXITCODE%
