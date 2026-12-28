@echo off
setlocal
cd /d "%~dp0"
title IndoLibre - Play Cuttack
if not defined INDOLIBRE_ASSETS_DIR set "INDOLIBRE_ASSETS_DIR=%~dp0IndoLibre-Assets"
set "SITE=%INDOLIBRE_ASSETS_DIR%\build\dist"
if not exist "%SITE%\world\cuttack\world_manifest.json" set "SITE=%~dp0dist"
if not exist "%SITE%\world\cuttack\world_manifest.json" (
    echo This folder needs the portable city build. Run Build-Cuttack.cmd first.
    pause
    exit /b 1
)
echo Open http://127.0.0.1:4173/ in a WebGL2 browser.
echo Keep this window open while driving. Press Ctrl+C to stop.
python -B -m http.server 4173 --bind 127.0.0.1 --directory "%SITE%"
if errorlevel 1 pause
