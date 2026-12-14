# Cuttack architecture

This repository vendors the runtime needed for two cars, track geometry, simulation, adaptive quality, AI line optimization and lap verification. The [physics](librecorsa-physics-files.json) and [circuit](librecorsa-circuit-files.json) inventories identify core source files. Additional original shader helpers, vehicle registry files, notices, worker cache code and verification scripts come from [LibreCorsa 0bdfa57](https://github.com/librecorsa/librecorsa/tree/0bdfa57556955762ab7c17e377fd7f44c5199a3a). The optional bootstrap adds the full race client to the existing tree. The portable build compiles the same React garage and driving worker with esbuild. Static hosting requires no application server.

## Regional coordinates

| Parameter | Definition |
| --- | --- |
| Reference | WGS84, 20.4625° N, 85.8830° E, 36.0 m |
| Cuttack | 20.420–20.515° N, 85.800–85.945° E |
| Future Bhubaneswar area | 20.230–20.420° N, 85.750–85.920° E |
| Coordinates | X east, Y up, Z south in metres. Heading zero points north and increases clockwise. |
| Tile ID | `tile_<floor(x/500)>_<floor(z/500)>` |
| Render origin | Shift to a nearby 500 m corner at 2,000 m radial displacement |

Python and TypeScript project geographic points through Earth-centred Cartesian coordinates and rotate them into one tangent plane. Local tiles have 0–500 m X and Z coordinates. The world group, car, camera, visual traffic and opponent subtract the same origin before rasterization. Worker poses and navigation stay in absolute metres. Collider queries subtract the tile corner. The second city can reuse this frame. Stitch the graph and shared edge nodes across the NH-16 and Trisulia corridors before generating tiles. The current client loads one manifest at a time.

## Streaming budget

Each manifest records origin, spawn, tile size, source flags and relative GLB paths. For an interior spawn, the normal square rings request 9 detailed visuals, 9 collider files and 40 distant visuals. Outside the manifest missing cells cost nothing. Concurrency is three requests on touch devices or six on desktop. Colliders have priority. Each job owns an abort signal and a generation-specific entry. A late decode is disposed. A covering visual stays until its replacement mounts.

The main thread expands indexed collider geometry into transferable XYZ buffers. The dedicated worker stages its local road and wall queries, then swaps the chunk atomically. The car waits at uncovered boundaries. The original single-GLB query also remains in use by the native verifier. Rendering can trim the outer ring, simplify adjacent visuals or reduce traffic independently. A heavy main-thread stall can delay rendering, but does not change the fixed integration step. See [Physics](physics.md), [Tiles](tiles.md) and [Graphics](graphics.md).

The renderer disposes each unloaded scene's geometries, material textures and materials. The two desktop and mobile ladders use the upstream governor. The portable renderer implements WebGL2, four solar presets, vehicle clearcoat, moving sun shadows, three views and procedural ambient traffic. The optional Google layer is disabled in portable builds. The production service worker extends the upstream LRU to same-origin world assets. Offline HTTP play covers fetched resources subject to browser quota and eviction. The old standalone HTML embeds the Phase 0 preview. Serve the current release from `dist/` or `out/`.

## Offline compiler

1. Fetch Overpass JSON or read a local PBF, and sample an elevation grid. [Geodata](geodata.md) explains the two dated OSM inputs, elevation checks and grade assumptions.
2. Emit one directed road graph with widths, surface grip, layer, bridge and feature metadata. The minimap uses A* on that graph. [City tiles](tiles.md) details clipping, material extras and lossless meshopt encoding.
3. Select a loop with a prompt or ordered waypoints. The default width is 8.5 m. A start straight must span 180 m. Generate the closed roadway, 1.6 m collider margin, pit geometry, barriers, sector and camera data, and DRS straights from 450 m.
4. Generate `public/tracks/<id>/<id>.glb` and `track_data.json`. Register in the track index and local content set, run the F1 and GT3 optimizers and verify native laps. The portable mode clips the same circuit into collision chunks for its worker. The original race mode uses the single file. See [Circuit contract](circuits.md).
5. Replay clean native AI laps at recorded simulation times. Match checkpoints and direction before accepting a time. Ambient traffic is visual only. Ghosts do not collide with the player.

## Cuttack visual build verification on 14 December 2026

The production catalogue contains two real regions and two circuits. Each world has `synthetic`, `estimatedElevation`, `estimatedScenery` and `estimatedNodeIds` set to `false`. The source records are in [Geodata](geodata.md). [Tiles](tiles.md) gives the graph and mesh inventory hashes and decoded payload estimates.

| Area | 500 m tiles | GLBs | Compressed GLB bytes | Total bytes with graph and manifest |
| --- | ---: | ---: | ---: | ---: |
| Barabati | 42 | 126 | 15,660,128 | 19,190,847 |
| Cuttack | 682 | 2,046 | 176,945,100 | 211,010,113 |

| Region | Manifest SHA-256 |
| --- | --- |
| Barabati | `86a56d0ac0c031e1a57b2aafdb1795347934f4f0b688034305cb3145b7302560` |
| Cuttack | `709d8351d24c0230ad761b55dde35617c00e07b044afe79933d14957843c65b8` |

### Laps and rivals

| Circuit | Length | Turns | DRS | LC26 | F1 2026 | GT3 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Cuttack City | 8,020.663 m | 25 | 2 | 184.96 s | 187.79 s | 223.82 s |
| Barabati Grand Prix | 4,629.020 m | 20 | 0 | 112.08 s | 114.87 s | 135.71 s |

At pace 0.90 all six native laps had zero spins, wall contacts or falls. The verifier reported 0.0 m of centreline excursion beyond the road edges in every lap. The separate pace 0.78 rival recordings use the two playable cars. Each replay is tied to its own `track_data.json` hash. Both exports reject mismatched track hashes and incomplete replays.

| Circuit | Liana | LC-GT3 | `rivals.json` SHA-256 |
| --- | ---: | ---: | --- |
| Cuttack City | 340.633 s | 216.088 s | `53a1b60e4de90eacf7032875473a8280608b093689bc8b75ef22493ad9b412b2` |
| Barabati Grand Prix | 204.265 s | 129.057 s | `3d7ca8d26630f517498a8eea3038e33bd0ab1973d1572a233c0dcced0452070e` |

### Simulation and browser acceptance

| Check | Observed result |
| --- | --- |
| Python | 41 geodata, tile and street tests, 9 circuit tests and 4 car tests passed with Pyosmium enabled. |
| Node | All Node suites passed with Cuttack enabled. Car rig and service-worker cache verification also passed. |
| Real worker | 11 Barabati checks and 26 city checks passed. The bundled worker passed the city checks again. |
| TypeScript and production | `tsc --noEmit`, portable export and full Next.js export including `/play` passed. |
| Chromium with WebGL2 | Each export passed four drives with no uncaught exceptions, console errors, missing assets or lost wheel contacts. |
| Offline and quality | Each export served six cached files offline with matching SHA-256 values. Replaying slow and fast frame samples in the browser moved quality from 3 to 1 and back to 3. |

`tests/cuttack-real.test.ts` loads the actual worker, manifest and decoded colliders. It launches both cars at Barabati Stadium, Mahanadi Ring Road, Badambadi, the park approach, Netaji Park and Jaya Prakash Park. Separate tests exercise a tile crossing and a bridge deck. The driving runs cover at least 2,600 steps at 500 Hz, or 5.2 simulated seconds. The tests check wheel contact and road coverage throughout and compare absolute poses across a floating-origin shift. An overlapping junction at a Barabati seam initially produced a 51.371 mm step. Levelling the common approach reduced the measured difference to 0.535 mm over 20 mm.

The browser drives both cars in free roam and one on each circuit with `?colliders=1`. Keyboard acceleration must move the car, update speed and RPM and produce a non-blank WebGL frame. The test inspects adjacent tile mounts, visible OpenStreetMap, ODbL and DEM credits, and the debug meshes against road and wall geometry. Service-worker checks cover the manifest, a collider, both car models and both rival files. This samples the cache and the driven routes. It cannot establish coverage for every driving line or a particular phone's graphics performance.

The browser also compares Morning, Noon, Golden Hour and Night from a fixed position. It checks the vegetation and building batches in the view, the selected sky and lighting, image differences, and frame intervals on hardware WebGL2. The test host blocked TCP loopback. Chromium used Playwright routing to a local HTTP/1.1 server over in-process streams. This exercised the exported files, browser WebGL2, worker and service worker with no external network. A conventional TCP listener and third-party hosting configuration remain untested. Next static hosting must resolve `/play` to `play.html`.

### Repeat the checks

After installing the dependencies, use `npm run phase1` for a fresh build or the following command with the original geodata and generated assets in place.

```sh
npm run phase1 -- --verify-only --local-files
```

Omit `--local-files` for a conventional loopback test. Verification-only mode keeps the map and rival inputs and rebuilds the two web exports. Check `data/verification/status.json` for step results, `dist.json` and `out.json` in the same directory for the browser evidence, and their adjacent screenshot folders. The [circuit compiler instructions](circuits.md) include the individual native verifier and rival commands.
