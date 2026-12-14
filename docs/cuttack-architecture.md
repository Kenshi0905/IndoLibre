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

The renderer disposes each unloaded scene's geometries, material textures and materials. The two desktop and mobile ladders use the upstream governor. The portable renderer implements WebGL2, daylight, vehicle paint, moving sun shadows, three views and procedural ambient traffic. The optional Google layer is disabled in portable builds. The production service worker extends the upstream LRU to same-origin world assets. Offline HTTP play covers fetched resources subject to browser quota and eviction. The standalone HTML embeds both the worker and compressed assets, so it needs no service worker.

## Offline compiler

1. Fetch Overpass JSON or read a local PBF, and sample an elevation grid. [Geodata](geodata.md) explains the temporary historical input and grade assumptions.
2. Emit one directed road graph with widths, surface grip, layer, bridge and feature metadata. The minimap uses A* on that graph. [City tiles](tiles.md) details clipping, material extras and lossless meshopt encoding.
3. Select a loop with a prompt or ordered waypoints. The default width is 8.5 m. A start straight must span 180 m. Generate the closed roadway, 1.6 m collider margin, pit geometry, barriers, sector and camera data, and DRS straights from 450 m.
4. Generate `public/tracks/<id>/<id>.glb` and `track_data.json`. Register in the track index and local content set, run the F1 and GT3 optimizers and verify native laps. The portable mode clips the same circuit into collision chunks for its worker. The original race mode uses the single file. See [Circuit contract](circuits.md).
5. Replay clean native AI laps at recorded simulation times. Match checkpoints and direction before accepting a time. Ambient traffic is visual only. Ghosts do not collide with the player.

## Validation record

| Converted loop | Length | Turns | DRS zones | LC26 | F1 2026 | GT3 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Cuttack City, historical roads | 8,231.082 m | 19 | 3 | 162.27 s | 168.17 s | 196.20 s |
| Cuttack Ring, synthetic | 4,489.623 m | 4 | 3 | 72.73 s | 73.83 s | 94.22 s |

The native verifier passed all six laps at 0.9 pace with zero spins. On the city course, the F1 2026 car's centre reached 0.2 m beyond an edge within the verifier's tolerance. The optimizer retained the centreline where quicker paths hit barriers. These results validate simulated traversal, not road surveys or real-world driving safety.

The portable builds were assembled using local dependencies. Automated checks exercised all three map builds, real worker message transfer, both vehicles, the four AI replays, native laps and static assets. No end-to-end visual browser pass, full Next.js typecheck, WebHID device test, Google request or live Overpass/DEM build was available during initialization.
