# IndoLibre

Drive a compact sedan or a V8 GT3 in Cuttack, Odisha. The portable client runs native LibreCorsa vehicle physics in a dedicated worker. It supports free roam, checkpoint time trials and recorded AI reference laps.

**[Powered by LibreCorsa](https://librecorsa.org)** · [Pinned upstream source](https://github.com/librecorsa/librecorsa/tree/0bdfa57556955762ab7c17e377fd7f44c5199a3a) · [Architecture](docs/cuttack-architecture.md)

## Start the local preview

If you downloaded **IndoLibre-Local.html**, open that file directly in a current WebGL2 browser. It contains the Barabati area, the synthetic district, both cars, both circuits and the source offer. The full historical road network is in **IndoLibre-Project.zip**.

Extract the project archive before running it. From the extracted directory, use Python 3 to serve the prebuilt site.

```sh
python -m http.server 4173 --bind 127.0.0.1 --directory dist
```

Open [127.0.0.1:4173](http://127.0.0.1:4173/). On Windows, `py -3` also works in place of `python`. No Node installation or API key is needed to drive the prebuilt site. Use **Free roam → Cuttack · historical roads** for the larger map. Click **Time trial** for an 8.231 km city loop or a 4.490 km synthetic course. Cross the line to start the clock. The turquoise car replays an AI driver's lap.

| Action | Controls |
| --- | --- |
| Drive | WASD, arrow keys, gamepad left stick and triggers, or the touch stick and pedals |
| Reverse | Hold the brake at a stop |
| Handbrake | Space |
| Change view | C or Camera |
| Reset | R |
| Plan a route | Click or tap a destination on the free-roam map |
| Pause, export telemetry or leave | Esc or Pause |

## Scope of the preview

The [historical road layer](https://github.com/Almas0596/FLOOD-GIS/blob/4cefa2a6e42a0ba9352267ae1b8cf4e28db41c30/data/roads_3.js) gives the streets their geographic alignment. Its junctions, road widths, elevations, bridge profiles and surroundings include estimates. The full historical region has 682 tiles, including terrain-only cells. The smaller Barabati crop has 42. The 16-tile test district is entirely fictional. This is a development build, unsuitable for navigation.

The archive has OSM identifiers and no separate license statement for its exported layer. **Keep the historical builds for local evaluation.** For public deployment, start from a clean source directory, supply current OpenStreetMap data and elevation, and check the resulting map and attribution. Do not upload the bundled historical site as a public release.

The portable client has a non-contact AI ghost. The upstream interactive race UI, live AI field, wheel feedback, alternate renderer and broader settings are part of the optional Next.js integration. That client and the Google backdrop have not been exercised here.

## Build from source

Use Node 24, npm and Python 3.14 via uv. Python 3.11 also runs the standard-library tools. The tested portable build used Node 24.7, Python 3.11.9, Three.js 0.170.0, React 19.3.1 and meshoptimizer 1.3.0 from the available packages. The full upstream dependency set in `package.json` targets Three.js 0.187.0. No lockfile was generated offline.

```sh
npm install
# From the project ZIP, copy the prebuilt assets into ignored development directories once.
python scripts/site/restore.py
npm run dev
```

For a fresh source-only checkout, replace the restore step with `npm run fixture`. The fixture task builds the cars, the fictional district and the street circuit. It runs the native optimizers and verification laps, which can take several minutes. To regenerate the historical previews locally, run `npm run legacy`. For the real OSM + DEM pipeline, run `npm run city` and follow [Geodata](docs/geodata.md). The city task reuses supplied `data/cuttack.osm.json` and `data/N20E085.hgt` when present. Build or select a closed course separately.

| Command | Result |
| --- | --- |
| `npm run build` | Static portable client and generated assets in `dist/` |
| `npm run single` | Single-file HTML containing only the fictional course, after `npm run fixture` |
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

The procedural planner accepts distance, road names, route cues, ordered IDs or GPS waypoints. It is deterministic and requires no model account. Specify `--graph` to force a particular graph. Requests may legitimately fail width, straight length, connectivity or lap checks. The compiler restores a previous circuit on failure. See [Circuits](docs/circuits.md) for the exact route used in the preview and how to verify an export.

## Credits and release

IndoLibre changes dated 14 December 2026 are licensed under [AGPL-3.0-or-later](LICENSE). Retain the [additional terms](ADDITIONAL-TERMS.md), [upstream credits](CREDITS.md), [trademark policy](TRADEMARK.md), [third-party notices](THIRD_PARTY_NOTICES.md) and [portable dependency licenses](docs/portable-notices.md). The generated car shells and synthesized engine loops are original CC0 placeholders. See [the car workflow](docs/cars.md). The car physics and engine source remain under their applicable upstream terms.

[© OpenStreetMap contributors](https://www.openstreetmap.org/copyright) · [ODbL](https://opendatacommons.org/licenses/odbl/1-0/). Keep map and asset licenses distinct from the source license. The build creates `source.zip` and links it in Credits. Keep that offer current when changing or serving the software. Never put secrets in public build variables or the source archive.
