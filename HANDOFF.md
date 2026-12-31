# Contributing to IndoLibre CDA

This branch contains the playable CDA district, the linked Blender project, and the scripts that turn the scene into streaming browser meshes. Work from the repository root. A fresh checkout can run the committed build without Blender, npm packages or a Google Maps key.

## Drive the build

Use Python 3.11 or newer, Node 24 or newer and a WebGL2 browser. Keep the checkout on a drive with room for both the download and the unpacked city. On the original machine use D. The city release is split into six parts under `releases/cda`. Keep them together.

```sh
git clone --branch feat/cda-street-atlas --single-branch https://github.com/Kenshi0905/IndoLibre.git
cd IndoLibre
python -B scripts/site/prepare_cda.py
node cda-blender/cda.mjs --prebuilt
```

The first command after `cd` verifies the part checksums, archive, member integrity and road revision, then restores `dist` and the matching public assets. It leaves conflicting files in place and reports them. Use a clean checkout if a previous export differs. Use `python -B scripts/site/prepare_cda.py --verify` for subsequent integrity checks. The launcher [Start-CDA.cmd](cda-blender/Start-CDA.cmd) also starts the prepared build on Windows.

Open [the local garage](http://127.0.0.1:4206/), choose **Free roam → Cuttack**, then select a CDA starting point. Try **CDA 1 · PMCA approach** or **CDA 18 · Dr Tonpe Road plantation**. Use WASD, C to change cameras and R to reset. Leave the terminal running. Ctrl+C stops it.

Open these files from the checkout in a browser. Their content is bundled locally and the reference links lead to external sites.

- [Street index](cda-blender/Street-Index.html) searches 71 destinations. Choose a place to see a suggested path from a game start. The final dotted segment is the offset from a reachable road node. Some markers represent related facilities at the same campus. This is a game map.
- [Driving atlas](cda-blender/CDA.html) compares all 13 actual drives with seven selected offline Cycles renders. The garage uses the real-time renderer.
- [Contributor skill](.agents/skills/indolibre-cda/SKILL.md) is plain Markdown. In Codex, open the checkout and invoke `$indolibre-cda`. For example, ask it to check the placement of a particular shop and cite its evidence before editing the scene.

![Reconstructed Parbati Medical Store, adjoining red Airtel board and photocopy sign on Dr Tonpe Road](cda-blender/qa/blender-cda18.png)

*Blender study of the [Dr Tonpe Road storefronts](https://www.google.com/maps/@?api=1&map_action=pano&pano=EpZVaAI2CasuZrJ_GCuGBA&heading=20&pitch=0&fov=85). The in-game [plantation capture](cda-blender/qa/city/cda18.png) shows the real-time renderer.*

## What has been verified

| Layer | Evidence | Gaps to resolve |
| --- | --- | --- |
| Roads | [Road checks](cda-blender/qa/roads.json) cover 817 ways and 143.28 km in the project polygon. All 41,654 tested surface triangles match the driving colliders. | The installed OSM extract supplies no explicit width tags in this sample. Centreline agreement with that snapshot does not measure the road against real kerbs. |
| Places | [48 mapped displays and 16 reviewed business matches](cda-blender/qa/places.json) plus [four Dr Tonpe signs](tonpe-km/src/frontages.json). [Review criteria and credits](cda-blender/data/PLACES.md) explain the sources. | Confirm shop entrances, occupancy and neighbouring storefronts with dated evidence. The other signs describe categories. Goods and colours can differ from reality. |
| Landmarks | [PMCA](https://www.openstreetmap.org/way/575913553) follows the mapped three-storey footprint. The park shelter, water tank, boundary walls, sapling guards and plantation draw on [street references](cda-blender/qa/references.json). | Heights, materials, sign positions and landscaping include estimates. Sector labels approximate local neighbourhoods. |
| Performance | [13 starts](cda-blender/qa/city/report.json) averaged 59.90 FPS. [Continuous 1 km](cda-blender/qa/smooth/report.json) averaged 59.69 FPS. Both passed the project gates with no missing tiles. | Medium, 60 FPS cap, noon, traffic, AMD integrated graphics, 1280 × 720 viewport and 1024 × 576 internal resolution after warm-up. Longest frames were 75.7 and 44.2 ms. |

## Make a change

Use a topic branch. Read [the CDA notes](cda-blender/README.md) and [Dr Tonpe notes](tonpe-km/README.md). Open [CDA-Cuttack.blend](cda-blender/CDA-Cuttack.blend) in Blender 5.3 with both project folders intact. The 23 linked libraries use relative paths. Camera markers correspond to sector frames. Library numbers are spatial batches.

| Task | Source |
| --- | --- |
| Review a business | [places.json](cda-blender/data/places.json), [sign artwork](cda-blender/src/art.mjs), [rules](cda-blender/src/places.mjs) |
| Edit a building or landmark | [houses](cda-blender/src/housing.py), [shops](cda-blender/src/shops.py), [amenities](cda-blender/src/amenities.py) |
| Adjust road visuals | [audit and plan](cda-blender/src/streets.mjs), [decoder](cda-blender/src/streets.ts), [paving](cda-blender/src/paving.ts) |
| Edit the Dr Tonpe strip | [signs](tonpe-km/src/frontages.json), [survey](tonpe-km/src/survey.py), [generator](tonpe-km/src/build.py) |
| Adjust streaming or starts | [cells](cda-blender/src/cells.ts), [bundle hooks](cda-blender/cda.mjs), [routes](cda-blender/src/routes.py) |

The web export is generated from the scripts. A saved Blender viewport edit alone will not update it. Keep artist experiments separately before rebuilding. For road geometry, submit a dated source and way IDs. Update the graph, visual surface and collision mesh together. Preserve the revision guard. The road audit extract in this checkout is a filtered subset for checking the existing build. Rebuilding a different base city requires its own full geodata inputs.

## Rebuild and test

Use PowerShell 7, Blender 5.3, Node 24, Python with NumPy, SciPy, Pillow and Shapely 2.1+, and a Chromium browser. Use an Odia-capable font such as Nirmala UI. Set `BLENDER_EXE` or `CHROME_PATH` when the applications are outside the detected locations. Use a project-local Python environment. For a new checkout run the preparation step above first.

```powershell
$cache = Join-Path $PWD '.cache-cda'
$env:TEMP = $env:TMP = $env:TMPDIR = Join-Path $cache 'tmp'
New-Item -ItemType Directory -Force -Path $env:TEMP | Out-Null
$env:npm_config_cache = Join-Path $cache 'npm'
$env:PIP_CACHE_DIR = Join-Path $cache 'pip'
python -m venv .venv
$env:Path = (Join-Path $PWD '.venv/Scripts') + [IO.Path]::PathSeparator + $env:Path
python -m pip install numpy scipy pillow "shapely>=2.1"
npm install
```

Stop the server before replacing its assets. If the Tonpe strip changed, run `./tonpe-km/Rebuild.ps1` first. Run `./cda-blender/Rebuild.ps1` from the repository root to regenerate all district libraries, verify links and build the client. For a client-only change, `node cda-blender/cda.mjs --build` suffices. Recreate the source download with `python -B scripts/site/source.py` and copy the generated `public/source.zip` to `dist/source.zip` before serving a changed build.

Restart the prebuilt server. In a second terminal with the same environment, run the checks below. A complete run replaces the release reports. For a short review use `node qa/drive.mjs --key cda01 --out trial` instead. Keep rendering separate from performance measurements.

```powershell
Set-Location cda-blender
node qa/check.mjs
node qa/drive.mjs --all --out city
node qa/drive.mjs --key cda18 --distance 1000 --no-shots --out smooth
./Render.ps1
node qa/tour.mjs
node qa/directory.mjs
node qa/gallery-check.mjs
```

The performance gates include 59 FPS average and p95 frame times up to 22 ms. Keep the recordings and the assets they measure together. The atlas checks file fingerprints. Report any failures or changed resolution alongside the timings.

## Submit an improvement

Include the way ID or seed, observation date, evidence link, what changed, any remaining uncertainty, an in-game comparison and test results. Prefer a focused correction that someone else can reproduce. Keep generated caches, raw imagery, private records and access credentials out of Git. Preserve the [project credits](CREDITS.md), [licence](LICENSE) and map attribution. The original artwork uses no embedded Street View photographs.
