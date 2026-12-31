# IndoLibre

Drive a compact sedan or a V8 GT3 in Cuttack, Odisha. The portable client runs native LibreCorsa vehicle physics in a dedicated worker. It supports free roam, checkpoint time trials and recorded AI reference laps.

**[Powered by LibreCorsa](https://librecorsa.org)** · [Pinned upstream source](https://github.com/librecorsa/librecorsa/tree/0bdfa57556955762ab7c17e377fd7f44c5199a3a) · [Architecture](docs/cuttack-architecture.md)

## Drive and contribute to the Blender CDA build

See the **[contributor handoff](HANDOFF.md)**, [Codex skill](.agents/skills/indolibre-cda/SKILL.md) and [CDA coverage notes](cda-blender/README.md). With Python 3.11+ and Node 24+, run these commands from this checkout.

```sh
python -B scripts/site/prepare_cda.py
node cda-blender/cda.mjs --prebuilt
```

Open [the CDA garage](http://127.0.0.1:4206/) and select **Free roam → Cuttack**. Open `cda-blender/Street-Index.html` from disk to locate a shop or landmark. The following city launcher runs the base export without the Blender overlay.

## Play the expanded Cuttack map

1. On Windows, double-click **[Play-Cuttack.cmd](Play-Cuttack.cmd)**. Keep the console open while driving.
2. Open [http://127.0.0.1:4173/](http://127.0.0.1:4173/) in a WebGL2 browser. Choose **Free roam**, select **Cuttack city** and start driving.
3. Press **C** to cycle between the chase, cockpit and elevated cameras. Press **Esc** to pause. To stop the server, press **Ctrl+C** in the console.

The launcher serves `IndoLibre-Assets\build\dist` by default, using the location in `INDOLIBRE_ASSETS_DIR` if set. If that export has no city manifest, it falls back to the checkout's `dist` folder, which may hold an older build. A prebuilt site requires only Python 3 and a WebGL2 browser. For an installation without a built site, follow [Build from source](#build-from-source).

Choose **Buxi Bazar Rd · Arcades** for multistorey shopfronts or **Choudhury Bazaar · Stalls** for the market lanes. In CDA, try **Dr Tonpe Road · Plantation** for the wooded road, **CDA 9 · Courtyard homes** for the residential lanes or **CDA 10–11 · Bakery road** for a drive along a shopping street.

The map has **1,723.312 km of drivable streets and 63,784 building outlines**. Mapped displays use OpenStreetMap names or categories. Additional generated storefronts have invented names. Most building heights, trees and streetside details are estimates. See [map coverage and verification](docs/cuttack-parity.md).

### Earlier Phase 2 recordings

On the default local installation, open the [drive review](IndoLibre-Assets/qa/review.html) to watch the recorded runs with telemetry. Keep the `drives` folder beside `review.html`. The [coverage map](IndoLibre-Assets/qa/coverage.png), [geometry audit](IndoLibre-Assets/qa/geography-cuttack.json) and [matched route replays](IndoLibre-Assets/qa/routes-after.json) are also local files outside version control.

Watch the [60-second showcase](IndoLibre-Assets/qa/cuttack-phase2-showcase.mp4) or open the [Phase 2 QA report](IndoLibre-Assets/qa/phase2-report.json). The [rendering comparisons](IndoLibre-Assets/qa/lighting.json) separate the original recordings, the sky fix and the final shader warmup. The city uses OSM, Microsoft building footprints and local elevation data. No Overture snapshot was available for this build.

## Play the previous Phase 1 release from GitHub

The [Cuttack release](releases/cuttack/manifest.json) includes both cars, both street circuits and their rivals, all city and Barabati tiles, the source, map inputs and browser evidence. GitHub stores this 165 MB ZIP in numbered parts. From a clone or extracted GitHub source download, use Python 3.11 or newer to verify, join and extract them.

```sh
python scripts/site/unpack_release.py --extract
python -m http.server 4173 --bind 127.0.0.1 --directory IndoLibre-Cuttack/dist
```

Open [the game](http://127.0.0.1:4173/). The extracted project is self-contained for play. The archive SHA-256 is `414b4c60d5b30aa327f8adf1d44d4441499a54a935bbf67927186beb3e039db1`. The evidence inside that archive applies to Phase 1.

## Drive Cuttack

The city covers 682 tiles. The 42-tile Barabati region is an overlapping extract. The default city start is a park approach. Choose a different starting point in garage **Settings** or select **Morning**, **Noon**, **Golden Hour** or **Night** in Settings or Pause. **Time trial** offers Cuttack City (8.020 km) and Barabati Grand Prix (4.629 km). Both cars have a recorded opponent on each circuit.

For a standalone portable archive, extract it first. From the extracted directory containing `dist`, serve the prebuilt site with Python 3.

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

The Phase 2 map combines OSM and Microsoft building outlines without synthetic infill. Roof heights, unspecified road widths and bridge decks are modelled. A 1.385 km stretch of Kathajodi has a mapped river line but lacks mapped banks. The 5,193 trees and 1,501 shrubs are placed inside mapped green polygons because the extract has no individual tree nodes or rows within the city. This is a driving simulation and is unsuitable for navigation.

The portable client has a non-contact AI ghost. The full Next.js export also builds the upstream race client under `/play`. Live racing, wheel hardware and Google imagery are separate from the city checks.

## Build from source

Use Node 24, npm and Python 3.11 or newer. For the Windows build, put the [Eastern Zone PBF](https://download.geofabrik.de/asia/india/eastern-zone.html) in `IndoLibre-Assets\data` on D: with a dated filename such as `eastern-zone-261213.osm.pbf`. A newer snapshot can change way identifiers and coverage. Set `CHROME_PATH` if Chrome or Edge is outside the default locations.

```sh
npm install
python -m pip install "osmium>=4.1" "numpy>=1.26" "shapely>=2.1"
```

Then double-click [Build-Cuttack.cmd](Build-Cuttack.cmd) or run `python -B scripts/site/ssd.py phase2 --local-files`. The wrapper stages the build under the asset directory. It reuses the local DEM and Microsoft crop or fetches missing inputs, regenerates both worlds and circuits, and verifies both web exports. Only the double-click launcher starts the local server after the checks succeed.

For the cached-input build, focused checks and recording commands, see [Reproduce on Windows](docs/cuttack-architecture.md#reproduce-on-windows). Run `python -B scripts/site/ssd.py verify --local-files` to recheck the installed assets. The lower-level commands below operate on the current working tree. Run them in the prepared build tree to use its generated map and circuits.

| Command | Result |
| --- | --- |
| `npm run build` | Static portable client and generated assets in `dist/` |
| `npm run single` | Single-file HTML containing only the fictional course, after `npm run fixture` |
| `python scripts/site/project.py` | Package the real portable build, inputs, source and available verification results in `IndoLibre-Phase2.zip` |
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
