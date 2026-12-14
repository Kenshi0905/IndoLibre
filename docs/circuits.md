# Building a Cuttack street circuit

The browser can download a route request as JSON. The compiler runs locally because a static host cannot write the catalogue or start LibreCorsa's headless physics tools. Once compiled, the assets are static. Rebuild the site after changing the catalogue.

## Phase 1 circuits

Use the full [Cuttack graph](geodata.md) for both routes. The two requests set `requireReal` to reject synthetic or estimated inputs. Run the commands in order so each catalogue update finishes before the next one starts.

```sh
python scripts/circuits/generate_street_circuit.py --graph public/world/cuttack/road_graph.json --request scripts/circuits/cuttack_city.json --light
python scripts/circuits/generate_street_circuit.py --graph public/world/cuttack/road_graph.json --request scripts/circuits/barabati_gp.json --light
node --import tsx scripts/tracks/verify-tracks.ts cuttack_city,barabati_gp
npm run rivals -- cuttack_city barabati_gp
```

Cuttack City follows an 8.021 km loop through Jobra, Ranihat and Bajrakabati. The historical anchors produced an illegal reversal on the updated network, so the current request uses two new GPS anchors. Barabati Grand Prix covers 4.629 km in the Cantonment area and on Mahanadi Ring Road. The eleven waypoints and enclosure check keep Barabati Stadium inside the loop. The extract lacks street names on some approaches, so the exact Cantonment Road label is unconfirmed.

All six native laps and four rival recordings completed without spins or wall contacts. The [validation record](cuttack-architecture.md) gives individual times and the replay digests. In time trial, append `?colliders=1` to the app URL to inspect the cyan road and pink wall meshes.

## Historical and fictional examples

Install the project's Node dependencies first. The Python compiler uses the standard library and can run with `uv run --python 3.14` in place of `python`. Run these commands from the repository root.

```sh
python scripts/world/road_graph.py --fixture --out data/fixture/road_graph.json
python scripts/circuits/generate_street_circuit.py --graph data/fixture/road_graph.json --id cuttack_ring --prompt "4.5 km high-speed Barabati Stadium Mahanadi Ring Road" --light
```

This is a fictional 4.490 km test loop with invented road names, four bends and a 12 m carriageway. No part of it should be presented as a survey of Barabati.

To revisit the historical alignment, follow the archive instructions in [Geodata](geodata.md). Use a separate output ID to preserve the current city circuit.

```sh
python scripts/world/road_graph.py --osm data/cuttack-roads.geojson --region cuttack --flat-preview --out data/cuttack/road_graph.json
python scripts/circuits/generate_street_circuit.py --graph data/cuttack/road_graph.json --request scripts/circuits/cuttack_legacy.json --id cuttack_legacy --light
```

The local preview uses road polylines in the [FLOOD-GIS Cuttack export](https://github.com/Almas0596/FLOOD-GIS/blob/4cefa2a6e42a0ba9352267ae1b8cf4e28db41c30/data/roads_3.js). Its two GPS anchors snap onto an 8.231 km clockwise loop in eastern Cuttack with 19 turns and three DRS zones. Widths and some junctions are inferred. Ground starts at 36 m with approximate grade-separated decks. Buildings and trees are procedural. The virtual pit apron and barriers are temporary race geometry. Keep this archive build for local tests. The exported layer has no separate licence statement. For distribution, use a current OSM extract, measured DEM and applicable attributions as described in [Geodata](geodata.md). Recheck the route on the new data. A changed road network can produce a different loop or no valid loop.

## Author a request

```json
{
  "id": "cuttack_legacy",
  "name": "Cuttack City (estimated elevation)",
  "waypoints": [[20.4689427, 85.9064103], [20.49525595, 85.91357112]],
  "minWidthM": 8.5,
  "corridorM": 150,
  "lineMarginM": 3.25,
  "estimatedScenery": true
}
```

Use `--request file.json` for browser or agent output. The CLI also accepts `--id`, `--name`, `--prompt`, `--waypoints` (a JSON array), `--min-width`, `--line-margin`, `--corridor`, `--estimated-scenery` and `--sprint`. Explicit CLI flags override the file. The default input is the first available graph from `cuttack`, `cuttack_legacy` and `test_district`, in that order. The CLI prints its choice. Use `--graph` to select an exact source.

- A prompt alone invokes a deterministic search. It matches landmark and street words, parses a target in kilometres, and rewards wider roads for high-speed requests. A specified target rejects loops more than 35% away. A place name is a preference. Use ordered waypoints when the route matters. There is no external language model call.
- Waypoints are graph node IDs or WGS84 pairs in latitude, longitude order, snapped to the nearest eligible node within 250 m. One anchor seeds the loop search. Multiple waypoints route in order via Dijkstra, excluding already used nodes and future waypoints. The directed graph respects one-way restrictions and the minimum paved width. Bounded alternatives and greedy path selection can miss a feasible route.
- A loop closes back to the first waypoint. The starting line rotates to a long straight. A sprint requires two or more distinct waypoints. Reserve the last 100 m for braking. A non-drivable return spline closes the simulator's indexing domain, and the mesh stops at the physical end. The native catalogue uses `hillclimb` for point-to-point courses.
- The compiler rejects U-turns, same-level overlapping centreline corridors, pinched corners and starting straights shorter than 180 m. Width screening uses the graph's estimates. It cannot rule out every conflict with existing buildings, traffic infrastructure or private property. Inspect a real course before offering it publicly.
- A starting straight of at least 350 m adds a 20-box pit lane. Its barrier tapers open at entry and exit. The road extends 1.6 m each side to the walls, with a wider right apron at the pits. Continuous perimeter barriers close side streets. Straights of at least 450 m can receive one of three DRS zones.

## Compile and verify

The compiler samples the smoothed centreline at approximately 5 m. `track_data.json` carries positions, tangents, cross-sections, grip, approximate turn metadata, sectors, 22 checkpoints, 12 TV cameras, a staggered grid, pit geometry, DRS and per-class lines. The GLB includes `Track_Collider_Road`, `Track_Collider_Wall_Left`, `Track_Collider_Wall_Right`, road, kerb and runoff surfaces, loose centreline edges, start transform and optional pit lane. The corridor clips scenery by footprint vertices, with a 20 m terrain grid and side-road visuals outside the temporary barriers. The encoder in `scripts/world/meshopt.mjs` round-trips every compressed view to preserve geometry, including loose edges and unquantized collider positions.

`public/tracks/<id>/` receives the GLB, `track_data.json` and `circuit.json`. The compiler updates the track index and `REPO_TRACK_IDS`, then runs LibreCorsa's `scripts/ai/optimize-lines.ts` sequentially for F1 and GT3. The optimiser can retain the current line if a faster candidate hits a wall or leaves the course. Inspect both the logged result and metadata. The final step runs the upstream lap verifier. On failure the compiler restores the previous files and catalogue. Do not run two catalogue writes concurrently.

- `--light` uses one native optimizer sweep with two worker threads, a 90-second time budget per class and no optional optimal-control solver. The normal path uses the full search, with `uv` and the solver packages in `scripts/ai/mintime/` for the optional starting line.
- `--draft` skips native optimisation and laps. `--draft --compress` adds meshopt. Both previews write the catalogue and mark the JSON as a draft.
- For a sprint the upstream lap verifier is copied temporarily beside the original. The two distance checks stop at the sprint finish instead of continuing through the dead return spline. The same vehicles, pace, off-track and spin checks apply.

```sh
python scripts/circuits/test_circuits.py
node --import tsx scripts/tracks/verify-tracks.ts cuttack_city,barabati_gp
```

The Node invocation uses the local tsx loader, equivalent to `npx tsx scripts/tracks/verify-tracks.ts cuttack_city`. A successful headless lap is evidence for the simulated drivers at the tested pace. It does not test every race, pit strategy, input device or browser.
