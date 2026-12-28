@echo off
setlocal
cd /d "%~dp0"
title IndoLibre - Cuttack map build
set PYTHONUTF8=1
if not defined INDOLIBRE_ASSETS_DIR set "INDOLIBRE_ASSETS_DIR=%~dp0IndoLibre-Assets"
set "TEMP=%INDOLIBRE_ASSETS_DIR%\cache\tmp"
set "TMP=%TEMP%"
set "UV_CACHE_DIR=%INDOLIBRE_ASSETS_DIR%\cache\uv"
echo Checking local Microsoft footprints and downloading missing data if needed.
echo The old city is kept until the new data passes all geometry and worker checks.
python -B scripts\site\ssd.py phase2 --local-files
if errorlevel 1 (
    echo.
    echo Build failed. See the error above. Local build files are in "%INDOLIBRE_ASSETS_DIR%\build\data\phase2\runs".
    pause
    exit /b 1
)
echo.
echo Cuttack passed the release checks. Starting the game at http://127.0.0.1:4173
call Play-Cuttack.cmd
