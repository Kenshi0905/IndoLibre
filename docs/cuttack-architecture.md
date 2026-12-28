# Cuttack architecture and release checks

This guide describes the **15 December 2026 Phase 2** map. The playable regions are Cuttack and a smaller, overlapping Barabati extract. Count each road and building once in the city inventory. The two separate time trials are Cuttack City and Barabati Grand Prix.

Use the asset directory named by `INDOLIBRE_ASSETS_DIR` for evidence. On this Windows installation it is `D:\IndoLibre\IndoLibre-Assets`. All `build/` and `qa/` paths below are relative to that directory. The [previous packaged release](../releases/cuttack/manifest.json) and older reports in the checkout describe other builds.

## Which evidence to trust

Start with [the local QA report](../IndoLibre-Assets/qa/phase2-report.json) and [drive review](../IndoLibre-Assets/qa/review.html). The preceding full run is in `build/data/verification/status.json`. Three renderer revisions followed. See `qa/lighting.log`, `qa/shader-release.log` and `qa/river-release.log` for their targeted checks, builds and browser runs. The previous simulator scripts and checks are archived in `qa/before-lighting-fix/`, `qa/before-shader-fix/` and `qa/before-river-fix/`. A missing entry, interrupted log or unmatched recording leaves that check unverified. The map coverage gate alone cannot certify a complete release.

| Question | Evidence to inspect |
| --- | --- |
| Which exports passed? | `build/data/verification/status.json` contains the stage history, region manifest digests and overall result. Check `dist.json` and `out.json` beside it for the two browser runs. |
| Which map was tested? | Compare each `build/public/world/<region>/world_manifest.json` SHA-256 with `build/data/cuttack.tiles.json` or `build/data/barabati.tiles.json`. Check the same manifest in the served export. |
| Where is the map coverage? | `qa/coverage.png`, `qa/coverage.svg` and `qa/coverage.json` show spatial distribution. `qa/geography-cuttack.json` and `qa/geography-barabati_real.json` record decoded geometry and source digests. |
| Which features are approximate? | See [Geodata](geodata.md), `qa/independent-geography.json`, `qa/terrain-building-check.json` and `qa/geometry-views/inspection.json`. |
| Did the car stay on the road? | `qa/routes-before.json`, `qa/routes-after.json`, `qa/stress-before.json` and `qa/stress-after.json` use fixed input ticks. `qa/physics.json` measures the source worker against its own clock. |
| What reached the screen and audio output? | Review each MP4 and same-name JSON in `qa/drives/`, then `temporal.json` and `audio.json` there. See `qa/audio-listening.json` for listening notes. `qa/engine-loops.json` measures decoded source clips separately. |

The measurements below use the merged Cuttack graph with SHA-256 `dcfd3fab065873297dfc4a68113f27246bdf21c56d226431121ae4e8792fd19d`. The initial decoded city audit used manifest `4231d965c4801625b41e9ef6a217352ebde27f5dc8ad2256cbec699363f980c3`. A visual repair can change mesh bytes while leaving the road graph and manifest unchanged. Use the GLB inventory digest (`glbsSha256`) and bundle hashes to distinguish those revisions. Never transfer performance measurements between builds solely because the road counts agree.

## Map compiler

The [input audit](geodata.md) records the 13 December 2026 Geofabrik Eastern Zone OSM snapshot, the Mapzen-derived `N20E085.hgt` grid and the 12 November 2026 Microsoft Global ML Building Footprints catalogue. The build uses these local sources. The optional six-layer [Overture importer](../scripts/world/overture.py) requires one complete, checksummed release. DNS failures and a missing CLI blocked live acquisition. See `qa/overture-status.json` for the checks. The portable client disables the Google imagery integration.

| Measured inventory | Cuttack | Barabati |
| --- | ---: | ---: |
| Road length | 920.827297 km | 93.014133 km |
| Drivable OSM ways | 4,237 | 477 |
| Navigation nodes | 100,238 | 10,653 |
| Graph edges | 102,288 | 10,863 |
| OSM building outlines | 1,084 | 195 |
| Microsoft outlines retained | 43,202 | 7,884 |
| Distinct footprints | 44,286 | 8,079 |
| 500 m tiles | 682 | 42 |
| GLBs across three layers | 2,046 | 126 |
| Bytes including graph, navigation and manifest after mesh repair | 234,538,873 | 25,923,412 |

The post-repair audits in `qa/geometry-repair/` checked both complete regions. Their GLB hashes cover the files in audit order. Only `visual_lod0.glb` changed. The collider files and navigation index were unchanged.

| Audit | Changed tiles | GLB inventory SHA-256 |
| --- | ---: | --- |
| `cuttack.tiles.json` | 441 | `def703654ebbcdf80e1d1ccc9492c906dcba79b41baadfa0aa8cc6f8b1197b69` |
| `barabati_real.tiles.json` | 41 | `e9f9615e447c0d18a49d432b12ec3085d4f88ad650de240a19c39ca8db78d772` |

### Build stages

1. **Project and classify.** Python and TypeScript use a WGS84 tangent plane centred at 20.4625° N, 85.8830° E, altitude 36 m. X points east, Y up and Z south. Heading increases clockwise from north. Cuttack spans 20.420–20.515° N and 85.800–85.945° E. The source audit accounts for 4,377 highway ways. Access and classification rules exclude 140 from driving.
2. **Grade the roads.** The compiler samples the DEM, levels junctions, ramps the allowed grade over 24 m and smooths transitions in four passes. Short bridge approaches may use the full 6% grade allowance. The deck solver adjusted 393 nodes to meet a modelled 5.5 m clearance at 57 crossings. This is an engineering assumption about road elevations.
3. **Merge footprints and place scenery.** OSM takes priority. Of 47,270 Microsoft candidates, overlap and road or water checks removed 4,068. Another 5,186 retained outlines were trimmed at roads. The placement pass distributed 5,193 trees and 1,501 shrubs inside mapped green areas. The extract contained no individual tree nodes or rows. Building textures, entrances, lamp placement, stadium fittings and the fort gate are illustrative.
4. **Build and decode the tiles.** Every tile carries a near visual, a distant visual and a collider. Meshopt compresses each GLB. The decoder checks both visual levels, building references, road and bridge probes, tile seams and prop clearance. In the city audit all 102,288 road midpoints at each visual level cleared terrain by at least 0.140 m. The audit examined 1,311 neighbouring tile pairs and 4,676 seam-side probes. River checks sampled the Mahanadi, Kathajodi and Birupa at intervals up to 10 m.
5. **Compile the circuits.** Both [circuit requests](circuits.md) use the city graph. The native verifier uses the circuit GLB. The portable worker loads collision chunks. Player timing uses ordered checkpoints and forward crossings. Each recorded opponent is tied to the corresponding `track_data.json` hash. The opponent and ambient traffic are visual only.

The full city's minimum gate is 500 km and 40,000 footprints. Both regions report `synthetic=false`, `estimatedElevation=false` and `estimatedScenery=false`. These flags distinguish the mapped inputs from a generated fixture. They do not establish measured heights, façade detail, lane width or complete coverage of the physical city.

## From launch to a driving frame

**Streaming.** The client reads one regional manifest at a time. The city’s 2,430,324-byte `navigation.bin` supplies node positions, directions and widths for the minimap and visual traffic. The loader checks sizes and counts, plus SHA-256 when Web Crypto is available. The attributed `road_graph.json` remains available for inspection and route compilation.

Tile IDs use `tile_<floor(x/500)>_<floor(z/500)>`, including for negative coordinates. A full interior radius-three plan requests nine detailed visuals, nine colliders and 40 distant visuals. The streamer prioritises colliders, gates launch on the inner ring and limits concurrent jobs to six on desktop or three on touch devices. Visuals occupy at most half the slots, rounded up. A replacement mounts before the previous visual is released. Cancelled decodes are disposed. Even at low quality the streamer requests nearby detail within 100 m of a tile edge.

**Simulation.** The main thread transfers local triangle positions and the absolute tile corner to the dedicated worker. The chunk registry installs road and wall queries together. It suspends movement at uncovered boundaries. A temporary placement ceiling 2 m above the requested spawn keeps the car below an overhead deck. The worker starts its live clock after cold vehicle construction.

The [LibreCorsa physics adapters](physics.md) drive the Liana and LC-GT3. A worker timer requests a wake every 4 ms. Its elapsed time funds fixed 2 ms control ticks, each with four 0.5 ms physics substeps. It publishes snapshots at up to 120 Hz. A 100 ms catch-up cap discards excess backlog. Pausing and missing colliders suspend accumulation. Render quality changes leave the 500 Hz integration step intact. Only the rendered world, camera, traffic, ghost and car shift to a nearby 500 m corner after travelling 2 km from the render origin. Physics and routing keep absolute coordinates.

**Rendering and sound.** Three.js WebGL2 renders the chase, cockpit and elevated views. The cockpit uses the model seat transform and live speed and RPM gauges. Morning, Noon, Golden Hour and Night drive sky, shadows, windows, vehicle lights and street lighting. The adaptive quality plan can reduce the scenery radius, prop density, render scale, shadow resolution, multisampling, ambient occlusion and bloom. The facade staging audit in `qa/facade-staging.json` found all 44,286 buildings in both visual levels and no conflicting feature assignments.

Web Audio blends the generated exterior on/off loops by throttle and RPM. The decoder restores the declared two-second period and blends neighbouring engine cycles across the seam. Filtered rolling noise follows road speed. All 32 Chromium checks at 44.1 and 48 kHz passed. The worst boundary sample change fell from 103.33 times the largest internal step to 0.88 times. This tests loop continuity. The CC0 car meshes and synthesised loops are approximations.

## What the drives establish

### Fixed controls and live worker

| Replay set | Matched runs | Distance after regrading | Ticks with fewer than four loaded wheels, before → after | Non-road ticks after |
| --- | ---: | ---: | ---: | ---: |
| All five corridors, both cars | 10 | 2,575.02 m | 0 → 0 | 0 |
| Faster Buxi and CDA approaches, both cars | 4 | 888.53 m | 781 → 0 | 0 |

These are source-level `DriveSession` runs with decoded colliders. Each uses 945 commands over 21 seconds, applied to the same sequence of 10,500 worker ticks. Compare `inputsSha256` for the matching route and car across reports. All 14 input digests matched. A wheel counts as loaded only when grounded with positive normal force. Peak speed was 123.09 km/h. These headless replays do not measure rendering or browser scheduling.

The separate Node worker audit in `qa/physics.json` exercised six locations and both cars with and without 120 ms parent-thread stalls. Its 24 results recorded 62,490 ticks, 119 individual ticks over 2 ms, no dropped backlog and an effective 499.81–500.00 Hz. Timer wake-ups were irregular. The worst individual tick took 16.01 ms. The worker reproduced each recorded pose in the deterministic check. Timings apply to that host and run.

### Recorded gameplay

Browser capture uses [five pinned routes](../scripts/verify/routes.mjs), a graph-derived launch point and a virtual gamepad. The control loop follows the road centreline, brakes at 17 seconds and accelerates again at 18.6 seconds. This can place a car on a lane divider. Ambient traffic is disabled for recording. Actual game assets, worker poses, renderer and final Web Audio mix supply the footage. The matrix alternates the two cars across five locations and three lighting presets. It does not cover every car and lighting combination.

| Route | OSM way | Target speed |
| --- | ---: | ---: |
| Barabati Stadium | 1230825646 | 43 km/h |
| Mahanadi Ring Road | 1213513245 | 62 km/h |
| Buxi Bazaar | 77355403 | 23 km/h |
| CDA Sector 6 | 462049948 | 28 km/h |
| Mahanadi Bridge | 44946872 | 125 km/h |

In the first complete capture set, all 15 raw WebM files had matching telemetry and file lengths. Chromium 159 on AMD Radeon graphics reported 16,781 gameplay frames, zero browser errors, no waits for coverage, zero lost-contact or off-road ticks and no additional dropped simulation time during the drives. This set used the city visuals before the shoulder repair and simulator bundle SHA-256 `dd130aa30be99081e2b36b04f89576286af0c78c3421811fc5bf6431f132aab2`.

The longest raw video packet interval in that set was 231 ms at Barabati at night. Capture targets differed across takes. Check `qa/review.html` and the paired MP4 metadata for the selected takes, including retakes. The controller responds to live poses, so changes in frame timing can change its inputs. Use fixed-tick replays for matched controls and uncaptured diagnostics for performance comparisons. Canvas frame rate, encoded frame rate and simulation tick rate are separate measurements.

### Frame pacing and rendering revisions

The 15 selected MP4s in `qa/drives` contain 10,643 decoded frames. The game delivered 16,689 render intervals at 54.35 FPS with a 25.3 ms 95th percentile during those captures. The worker advanced 153,511 ticks at 499.997 Hz. Of those ticks, 677 took over 2 ms. No covered route lost wheel contact, waited for a collider or dropped simulation time during its measured window. Video encoding is variable rate. The 60-second edit uses 30 FPS.

The sound checks measured no full-scale samples, prolonged silence or pitch mismatch intervals in the selected drives. Estimated engine pitch lag was 50–70 ms, including RPM smoothing and encoder timing. The listening notes distinguish seven selected takes from three earlier ones. Steady cruising still has a synthetic drone. There is no separate cabin or traffic mix.

The frame scan found a light change at 16.38 s in Barabati at sunset and 16.76 s on Ring Road at noon. The quality governor had replaced the filtered sky with garage lighting. The renderer now retains a matching sky map until the hour changes or the physical sky is released. Neither Medium retake showed the brightness jump. Both stayed on their starting quality settings. Two unrecorded High drives exercised the change at 5.34 s and 5.06 s respectively and retained the correct sky map. These High drives both used the Barabati route.

At Barabati, the first render of `tile_-5_-4/lod0` introduced a rolled steel shutter program. Mounting the tile took about 0.2 ms. The subsequent frame took 150.1 ms at noon and 162.5 ms at night in the two unrecorded Medium LC-GT3 runs. Compiling a matching position-only material against the actual HDR target at startup brought those intervals down to 34.2 and 33.3 ms. Compare `qa/streaming-check` and `qa/shutter-warm`. The two corresponding captures in `qa/final-video` crossed that tile in 46.4 and 23.2 ms. Their 1,228 decoded video frames produced zero temporal flags. These clips include the shutter fix and precede the river fix.

On Ring Road, the first detailed render of `tile_-3_-5` coincided with a 113.6 ms frame at 12.47 s. The separate `qa/ring-trace` diagnostic logged one new program during movement, the smooth water material in the HDR pass. The renderer now prepares both flat and smooth water programs at startup, sharing the packed wave map with streamed tiles. On the 17-second repeat the longest interval was 31.3 ms. Average FPS rose from 59.61 to 59.90, while P95 rose from 18.3 to 18.6 ms. The benefit is visible in the worst interval. Compare `qa/final-ring` before this change and `qa/river-warm` after it. Shader warmup shifts work into startup. Other materials and hardware can have different stalls.

| Chromium 159, AMD Radeon, 1920 × 1080, recording off | FPS | Median frame | P95 | P99 |
| --- | ---: | ---: | ---: | ---: |
| Barabati High, earlier graph, 7 s | 47.75 | 20.8 ms | 26.6 ms | 31.0 ms |
| Barabati High, corrected sky, 7 s | 38.13 | 25.9 ms | 31.5 ms | 36.2 ms |
| Same High build, ambient occlusion disabled, 7 s | 38.49 | 25.8 ms | 30.6 ms | 35.8 ms |
| Barabati High, shutter warmup, 7 s | 42.97 | 22.9 ms | 26.6 ms | 31.4 ms |
| Medium, shutter warmup, Ring Road, Buxi, CDA and Mahanadi, 9 s each | 59.92 | 16.7 ms | 18.4 ms | 19.3 ms |
| Medium, both shader fixes, Ring Road, 17 s | 59.90 | 16.7 ms | 18.6 ms | 19.9 ms |
| Medium, corrected sky, Mahanadi at 30 km/h, 60 s | 59.83 | 16.7 ms | 18.5 ms | 19.4 ms |

The four-route run recorded median CPU work of 8.2 ms and a median GPU query of 8.88 ms. These can overlap. Background conversion of the two lighting retakes overlapped part of this run. The High runs on different maps also differed in renderer and scene complexity. The baseline exposed no pass timings. Disabling ambient occlusion changed the short High run by only 0.36 FPS, so the evidence does not isolate one cause of the slowdown. The detailed report separates each build digest, memory estimate, launch and moving tile latencies, GC trace, frame percentile and late tick count.

### Circuit opponents

The rebuilt track metadata and `qa/rivals.log` give these reference laps at pace 0.78. Both opponent files matched their track hashes. These laps use native AI control, separate from the browser's free-roam gamepad.

| Circuit | Length | Liana | LC-GT3 |
| --- | ---: | ---: | ---: |
| Cuttack City | 8,020.175 m | 340.478 s | 215.870 s |
| Barabati Grand Prix | 4,628.704 m | 203.788 s | 128.767 s |

## Remaining limits

- **Connectivity.** Ignoring direction, the city has 11 connected components. The largest contains 97.37% of total road length. One-way restrictions further limit routing. These maps are for simulation.
- **Building accuracy.** All 44,286 normalised outlines are distinct. Five pairs overlap by more than 30% intersection over union after clipping. Only 70 heights use mapped floor counts. The other 44,216 use type-based estimates.
- **Ground and pavement.** At 469 footprints at least one sampled terrain vertex was more than 1.5 m above the chosen building base. No sampled vertex exceeded the estimated roof height. This check cannot establish façade visibility. Raised approaches and irregular pavement walls obscure parts of some ground floors, especially around Buxi. Ring Road has sparse roadside detail. Thin stadium bands and surfaces can interfere at oblique angles.
- **Mesh inspection.** The first Blender import dropped 393 repeated shoulder triangles at the stadium and 666 at Buxi. After the near-mesh repair, Blender 5.3 passed all six sampled assets. Compare `qa/geometry-repair/blender-before.json`, `qa/geometry-repair/changes.json` and `qa/blender-assets.json`. This checks imported geometry and car rigs. It cannot reproduce the runtime shader pipeline.
- **Performance and audio.** The collider extraction benchmark in `qa/streaming-final.json` compared all 682 byte-identical payloads. Median extraction fell from 5.92 to 2.19 ms. It excludes I/O, GLB decoding, transfer, physics and rendering. A high-pass transient or a long encoded frame interval needs playback review. The pitch analysis measures alignment to recorded RPM, including smoothing and codec effects. It cannot measure speaker latency.
- **Deployment.** Playwright local routing exercises local export bytes without requiring a TCP listener. Browser cache coverage depends on fetched resources and available quota. These checks cannot establish mobile performance, wheel hardware compatibility or third-party hosting behaviour.

## Reproduce on Windows

Use a prepared checkout with Node 24, npm, Python 3.11 or newer, Chromium or Edge and the dependencies in [pyproject.toml](../pyproject.toml). Install the Node dependencies and prepare the [map inputs](geodata.md) under the asset directory. The full Next.js client also requires the pinned upstream source or a local bootstrap archive. Set `CHROME_PATH` if needed.

Run these commands in PowerShell from the checkout. The build wrapper creates the cache folders and copies sources into an isolated build tree. Use this local-input command when the dated PBF or audited extracts, DEM and Microsoft crop with its metadata are already available.

```powershell
$env:INDOLIBRE_ASSETS_DIR = 'D:\IndoLibre\IndoLibre-Assets'
$assets = $env:INDOLIBRE_ASSETS_DIR
$qa = Join-Path $assets 'qa'
$world = Join-Path $assets 'build\public\world\cuttack'
$env:TEMP = $env:TMP = Join-Path $assets 'cache\tmp'
$env:UV_CACHE_DIR = Join-Path $assets 'cache\uv'
$env:PYTHONDONTWRITEBYTECODE = '1'
python -B scripts/site/ssd.py phase2 --offline --local-files
```

Place the dated Geofabrik PBF under `data/osm/`. The builder also reads older flat `data/` layouts. Use `--pbf` for an explicit selection. The wrapper stages Barabati first, verifies both regions, builds circuits and rivals, then checks the Python and Node suites, the source and bundled worker, TypeScript and both web exports. `--offline` concerns cached geodata. A missing upstream client can still require a network connection. The phase builder retains previous candidates under `build/data/phase2/runs/` and restores replaced paths on verification failure. After a successful full run the wrapper snapshots validated assets under `public-world/`, `public-tracks/` and `public-cars/`.

To recheck an existing installation, run `python -B scripts/site/ssd.py verify --local-files`. To serve its portable export, run `python -B scripts/site/ssd.py start` and open [the local game](http://127.0.0.1:4173/). For direct static hosting, use `build/dist/` or `build/out/`. The Next export needs a host that resolves `/play` to `play.html`.

### Focused checks

The two replay commands read the original controls in the QA directory. To establish a fresh baseline, use `--record` with a new filename on the reference world, then `--replay` that same file against the candidate. Use `--stress` on both sides of a stress comparison. The recorder refuses to overwrite a file.

```powershell
node scripts/world/audit_tiles.mjs "$world" --real
node --import tsx scripts/verify/facade-staging.ts --world "$world"
node --import tsx scripts/verify/route-replay.ts --world "$world" --replay "$qa\route-controls-before.json"
node --import tsx scripts/verify/route-replay.ts --world "$world" --stress --replay "$qa\stress-controls-before.json"
node scripts/verify/engine-loops.mjs "$assets\build\public\cars"
```

### Gameplay review

Use FFmpeg and FFprobe on `PATH`, the Python media dependencies and an available hardware WebGL2 device. Keep a separate QA directory for each release. The capture and edit tools write to the named directories and can replace matching outputs. Run capture separately from performance tests. Change `--dir` for a new recording experiment. The standard trimming and edit commands expect `qa/raw/`.

```powershell
node scripts/verify/drive-capture.mjs --dir raw --record --quality medium --seconds 21 --fps 30
python -B scripts/verify/trim_drives.py
python -B scripts/verify/temporal_review.py "$qa\drives"
python -B scripts/verify/audio_review.py "$qa\drives"
python -B scripts/verify/edit_showcase.py --check
python -B scripts/verify/edit_showcase.py
```

Raw WebM includes encoder warm-up. Trimming removes the pre-roll and keeps 20.5 seconds of driving with variable video timestamps and paired telemetry. Check that each expected clip has its own JSON, that the temporal and audio reports have no unpaired files or decoding errors, and that any flags have been inspected. The 60-second `qa/cuttack-phase2-showcase.mp4` uses ten six-second selections from `qa/showcase-edit.json`. Inspect the cut timings in `qa/edit/cuttack-phase2-showcase.json` beside the edit assets. The 30 fps presentation edit is unsuitable for judging frame pacing.

To measure the delivered code, run the following commands individually with recording off. Keep prior evidence intact by choosing unused directory names for new runs.

```powershell
node scripts/verify/drive-capture.mjs --dir check-corridors --route 'buxi,cda,mahanadi,ring' --hour noon --seconds 9 --quality medium
node scripts/verify/drive-capture.mjs --dir check-bridge --route mahanadi --hour noon --seconds 60 --car liana --quality medium --cruise-kmh 30
node scripts/verify/drive-capture.mjs --dir check-stadium --route barabati --hour 'noon,night' --seconds 15 --quality medium
```

Regenerate this release's results from its retained QA tree with the commands below. The consolidator uses the three archived revisions, original evidence and five follow-up captures. The source offer excludes the multi-gigabyte evidence tree.

```powershell
python scripts/verify/drive_metrics.py
python scripts/verify/drive_gallery.py
node scripts/verify/review-player.mjs
python scripts/verify/phase2_report.py
python scripts/verify/drive_gallery.py
```

## Distribution

The portable build uses the React garage and worker compiled by esbuild. The optional Next.js export adds the upstream race client. Core runtime sources are inventoried in [Physics](librecorsa-physics-files.json) and [Circuits](librecorsa-circuit-files.json) at [LibreCorsa 0bdfa57](https://github.com/librecorsa/librecorsa/tree/0bdfa57556955762ab7c17e377fd7f44c5199a3a).

Regenerate `source.zip` from the same sources as the served export. Retain the [source licence](../LICENSE), [additional terms](../ADDITIONAL-TERMS.md), [credits](../CREDITS.md), [dependency notices](portable-notices.md), `world/NOTICE.txt`, the attributed ODbL graph and the [Microsoft data licence](CDLA-Permissive-2.0.txt).
