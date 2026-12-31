# SPDX-License-Identifier: AGPL-3.0-or-later
$ErrorActionPreference='Stop'
$env:INDOLIBRE_ASSETS_DIR = Split-Path -Parent $PSScriptRoot
$cache = Join-Path $env:INDOLIBRE_ASSETS_DIR '.cache-cda'
$env:TEMP = $env:TMP = $env:TMPDIR = Join-Path $cache 'tmp'
$env:PYTHONDONTWRITEBYTECODE='1'
$env:npm_config_cache=Join-Path $cache 'npm'
$env:TSX_DISABLE_CACHE='1'
$env:PLAYWRIGHT_BROWSERS_PATH=Join-Path $cache 'playwright'
$env:Path=(Join-Path $env:INDOLIBRE_ASSETS_DIR 'node_modules/.bin')+[IO.Path]::PathSeparator+$env:Path
$env:PYTHONUTF8='1'
$work=$PSScriptRoot
$blender=$env:BLENDER_EXE
if (-not $blender) {
    $command=Get-Command blender -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($command) { $blender=$command.Source }
    elseif ($env:ProgramFiles) { $blender=Join-Path $env:ProgramFiles 'Blender Foundation/Blender 5.3/blender.exe' }
}
if (-not $blender -or -not (Test-Path -LiteralPath $blender -PathType Leaf)) {
    throw 'Set BLENDER_EXE to the full path of the Blender executable.'
}
$env:BLENDER_USER_RESOURCES=Join-Path $work 'bpy'
$env:BLENDER_USER_CONFIG=Join-Path $work 'bpy\config'
$env:BLENDER_USER_SCRIPTS=Join-Path $work 'bpy\scripts'
$env:BLENDER_USER_DATAFILES=Join-Path $work 'bpy\datafiles'
$env:BLENDER_USER_EXTENSIONS=Join-Path $work 'bpy\extensions'
$env:BLENDER_USER_CACHE=Join-Path $work 'bpy\cache'
$env:BLENDER_USER_TEMP=$env:TEMP
$env:XDG_CACHE_HOME=$cache
$env:PYTHONPYCACHEPREFIX=Join-Path $work 'bpy\pycache'
Set-Location -LiteralPath $work
foreach ($folder in @('qa','cache','assets','overlay',$env:TEMP)) {
    New-Item -ItemType Directory -Force -Path $folder | Out-Null
}

if (-not (Test-Path -LiteralPath 'cache/context/layout.json')) {
    & node src/context.mjs
    if ($LASTEXITCODE -ne 0) { throw 'Unable to prepare the terrain and tree index for rendering.' }
}
$views=@(
    'cda06 1 -46 0.21 23 16 1440',
    'cda08 29 -49 0.17 24 16 1440',
    'cda01 123 80 0.119 34 14 1280',
    'cda13 106 118 0.31 21 14 1280',
    'cda10 6 49 0.16 29 16 1440',
    'cda12 48 -45 0.05 28 14 1280',
    'cda18 880 49 0.15 21 16 1440'
)
foreach ($view in $views){
    $settings=$view.Split(' ')
    $key=$settings[0]
    & $blender --background --threads 11 --factory-startup --disable-autoexec --python-exit-code 1 --python qa/stills.py -- @settings *> "qa/render-$key.log"
    if ($LASTEXITCODE -ne 0){Get-Content "qa/render-$key.log" -Tail 18;throw "Render failed at $key"}
    Write-Output "Rendered $key"
}
