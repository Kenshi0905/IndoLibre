@echo off
setlocal
cd /d "%~dp0"
set "TEMP=%~dp0..\.cache-cda\tmp"
set "TMP=%TEMP%"
set "TMPDIR=%TEMP%"
set "XDG_CACHE_HOME=%~dp0..\.cache-cda"
set "npm_config_cache=%~dp0..\.cache-cda\npm"
if not exist "%TEMP%" mkdir "%TEMP%"
node -e "fetch('http://127.0.0.1:4196/tonpe/tonpe.glb',{method:'HEAD'}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
if not errorlevel 1 (
  echo The Dr Tonpe Road server is already running at http://127.0.0.1:4196/
  start "" "http://127.0.0.1:4196/"
  exit /b 0
)
node tonpe.mjs --prebuilt
if errorlevel 1 pause
