# IndoLibre

Drive a compact sedan or a V8 GT3 in Cuttack, Odisha. The portable client runs native LibreCorsa vehicle physics in a dedicated worker. It supports free roam, checkpoint time trials and recorded AI reference laps.

**[Powered by LibreCorsa](https://librecorsa.org)** · [Pinned upstream source](https://github.com/librecorsa/librecorsa/tree/0bdfa57556955762ab7c17e377fd7f44c5199a3a) · [Architecture](docs/cuttack-architecture.md)

## Updated Cuttack map

The current source build combines 1,084 OpenStreetMap footprints with 23,094 satellite detections. ESA WorldCover supplies land cover. The separate Barabati map contains 2,385 buildings. See [data sources and limitations](docs/geodata.md#satellite-layers).

![Updated Cuttack at the park approach](docs/cuttack-satellite.png)

To rebuild from a fresh clone with the matching inputs, install the dependencies described below and run these commands at the project root. Use Python 3.11 or later.

```sh
python scripts/site/unpack_release.py --map-inputs
npm run barabati
npm run city
npm run dev
```

## Play the original verified build from GitHub

The numbered ZIP parts below preserve the original release. They predate the additional buildings and terrain colours.

The [Cuttack release](releases/cuttack/manifest.json) includes both cars, both street circuits and their rivals, all city and Barabati tiles, the source, map inputs and browser evidence. GitHub stores this 165 MB ZIP in numbered parts. From a clone or extracted GitHub source download, use Python 3.11 or newer to verify, join and extract them.

```sh
python scripts/site/unpack_release.py --extract
python -m http.server 4173 --bind 127.0.0.1 --directory IndoLibre-Cuttack/dist
```

Open [the game](http://127.0.0.1:4173/). The extracted project is self-contained for play. The archive SHA-256 is `414b4c60d5b30aa327f8adf1d44d4441499a54a935bbf67927186beb3e039db1`. The verification results cover both the [portable](data/verification/dist.json) and [Next.js](data/verification/out.json) exports. See the [city geometry audit](data/cuttack.tiles.json) for coverage and clearance results.

[Morning](data/verification/dist/cuttack-morning.png) · [Noon](data/verification/dist/cuttack-noon.png) · [Golden hour](data/verification/dist/cuttack-golden-hour.png) · [Night](data/verification/dist/cuttack-night.png)

![Cuttack free roam at golden hour](data/verification/dist/cuttack-golden-hour.png)

## Drive Cuttack

The December 2026 build covers 682 city tiles plus a separate 42-tile Barabati area. The city starts on a tree-lined park approach. Choose a different starting point in garage **Settings** or select **Morning**, **Noon**, **Golden Hour** or **Night** in Settings or Pause. Choose **Free roam → Cuttack city** for the full map or **Time trial** for Cuttack City (8.021 km) and Barabati Grand Prix (4.629 km). Both cars have a recorded opponent on each circuit. The earlier standalone HTML and project archive contain Phase 0 previews.

Extract the project archive before running it. From the extracted directory, use Python 3 to serve the prebuilt site.

```sh
python -m http.server 4173 --bind 127.0.0.1 --directory dist
```

Open [127.0.0.1:4173](http://127.0.0.1:4173/) in a WebGL2 browser. On Windows, `py -3` also works in place of `python`. No Node installation or API key is needed to drive the prebuilt site. Cross the start line to start the clock. Append `?colliders=1` to inspect circuit road and wall collision geometry.

| Action | Controls |
| --- | --- |
| Drive | WASD, arrow keys, gamepad left stick and triggers, or the touch stick and pedals |
| Reverse | Hold the brake at a stop |
| Handbrake | Space |
| Change view | C or Camera |
| Reset | R |
| Plan a route | Click or tap a destination on the free-roam map |
| Pause, export telemetry or leave | Esc or Pause |

## Map coverage

Distances use a WGS84 local frame in metres. The full city and Barabati use two crops of the 13 December 2026 Geofabrik Eastern Zone snapshot. Both use the N20E085 elevation grid. The road and feature databases are available from Credits under ODbL 1.0. See [Geodata](docs/geodata.md) for source hashes and coverage limits, [Tiles](docs/tiles.md) for memory estimates and [Architecture](docs/cuttack-architecture.md) for test evidence.

The original release uses OpenStreetMap for building outlines and water coverage. Roof heights, unspecified road widths and bridge decks are modelled. A 1.385 km stretch of Kathajodi has a mapped river line but lacks mapped banks. No building infill is used. The city has 1,084 mapped building footprints. Its 5,421 trees and 1,535 shrubs are placed inside mapped green polygons because the extract has no individual tree nodes or rows within the city. This is a driving simulation and is unsuitable for navigation.

The portable client has a non-contact AI ghost. The full Next.js export also builds the upstream race client under `/play`. Live racing, wheel hardware and Google imagery are separate from the city checks.

## Build from source

Use Node 24, npm and Python 3.11 or newer. The verified toolchain uses Node 24.7, Python 3.11.9, Three.js 0.187.0 and meshoptimizer 1.3.0. Install Pyosmium with `python -m pip install osmium` for PBF imports and PBF tests. The JSON path uses Python's standard library. Browser checks use a local Chrome, Edge or Chromium installation. Set `CHROME_PATH` to the executable if it is outside the default locations.

```sh
npm install
# From the project ZIP, copy the prebuilt assets into ignored development directories once.
python scripts/site/restore.py
npm run dev
```

For a fresh checkout run `npm install`, then `npm run phase1`. This builds Barabati before Cuttack, generates and verifies both circuits, and checks the portable and Next.js exports in Chromium. Reuse existing generated assets with `npm run phase1 -- --verify-only`. Add `--local-files` on hosts where Chromium cannot connect to loopback TCP. Use `npm run fixture` for the isolated fictional test course. Historical roads are kept for local regression work only.

| Command | Result |
| --- | --- |
| `npm run build` | Static portable client and generated assets in `dist/` |
| `npm run single` | Single-file HTML containing only the fictional course, after `npm run fixture` |
| `python scripts/site/project.py` | Package the real portable build, inputs, source and available verification results in `IndoLibre-Cuttack.zip` |
| `npm run upstream` | Add missing Next.js race client sources from the pinned commit, preserving existing files |
| `npm run dev:next` | Start the combined Next.js app, including the native race client under `/play` |
| `npm run build:next` | Full Next.js static export to `out/` |
| `npm test` and `npm run test:python` | Vehicle, streaming, timing, geodata, car and circuit tests |

The Next.js bootstrap needs Git and network access. With a pre-downloaded, pinned GitHub source archive, use `python scripts/site/upstream.py --zip path/to/archive.zip` before the Next.js commands. Its projection imports missing engine, UI, script and shared asset files. It excludes upstream deployment workflows and promotional pages. Upstream's proprietary hosted cars and tracks are not included. Keep your own changes under version control before importing more source.

## Create a circuit

The in-game **Circuit builder** exports a JSON request. Put it in the project root. These commands compile it, record optional AI ghosts and rebuild the local app.

```sh
npm run circuit -- --request my_circuit.json --light
npm run rivals -- my_circuit
npm run build
```

The procedural planner accepts distance, road names, route cues, ordered IDs or GPS waypoints. It is deterministic and requires no model account. Specify `--graph` to force a particular graph. Requests may fail width, straight length, connectivity or lap checks. The compiler restores a previous circuit on failure. See [Circuits](docs/circuits.md) for the two real routes and how to verify an export. The Phase 1 release catalogue includes only the two verified circuits. Preview additional layouts from the local development catalogue.

## Credits and release

IndoLibre changes dated 14 December 2026 are licensed under [AGPL-3.0-or-later](LICENSE). Retain the [additional terms](ADDITIONAL-TERMS.md), [upstream credits](CREDITS.md), [trademark policy](TRADEMARK.md), [third-party notices](THIRD_PARTY_NOTICES.md) and [portable dependency licenses](docs/portable-notices.md). The generated car shells and synthesized engine loops are original CC0 placeholders. See [the car workflow](docs/cars.md). The car physics and engine source remain under their applicable upstream terms.

[© OpenStreetMap contributors](https://www.openstreetmap.org/copyright) · [ODbL](https://opendatacommons.org/licenses/odbl/1-0/). Keep map and asset licenses distinct from the source license. The build creates `source.zip` and links it in Credits. Keep that offer current when changing or serving the software. Never put secrets in public build variables or the source archive.
