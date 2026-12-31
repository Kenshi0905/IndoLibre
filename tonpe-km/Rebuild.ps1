# SPDX-License-Identifier: AGPL-3.0-or-later
# Run from a prepared checkout. Recreates the Blender master.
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
$work=Join-Path $env:INDOLIBRE_ASSETS_DIR 'tonpe-km'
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
function Invoke-TonpeStep {
    param ([string]$Program, [string[]]$Arguments)
    & $Program @Arguments
    if($LASTEXITCODE -ne 0){throw "$Program $Arguments failed with code $LASTEXITCODE"}
}
Invoke-TonpeStep python @('-B','src/survey.py')
foreach($task in @('road','botany','soil','art','context')) {
    Invoke-TonpeStep node @("src/$task.mjs")
}
Invoke-TonpeStep python @('-B','src/planting.py')
Invoke-TonpeStep $blender @('--background','--factory-startup','--disable-autoexec','--python-exit-code','1','--python','src/build.py')
Invoke-TonpeStep node @('src/pack.mjs')
Invoke-TonpeStep node @('tonpe.mjs','--build')
