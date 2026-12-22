@echo off
rem ATIKVIEWER - Windows kurulum (cift tiklamayla calistirin)
rem Git, Node.js, Python paketleri ve yapay zeka modellerini kendisi kurar.
setlocal
cd /d "%~dp0.."
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0Kurulum.ps1" %*
set "EXITCODE=%errorlevel%"
echo.
if not "%EXITCODE%"=="0" (
    echo KURULUM BASARISIZ - ayrintilar windows\kurulum.log dosyasinda.
) else (
    echo KURULUM TAMAM. Simdi "windows\Baslat.bat" ile programi baslatabilirsiniz.
)
pause
exit /b %EXITCODE%
