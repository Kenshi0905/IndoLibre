# From map data to the regional graph

Run these commands at the repository root with Python 3.14 managed by uv. The JSON and elevation paths also run with stock Python 3.11 or newer. Keep downloaded inputs in `data/`. Use separate output directories for different regions or fixtures.

## Cuttack

```sh
uv run --python 3.14 scripts/world/fetch_osm_cuttack.py
uv run --python 3.14 scripts/world/fetch_dem.py
uv run --python 3.14 scripts/world/road_graph.py --osm data/cuttack.osm.json --dem data/N20E085.hgt --out public/world/cuttack/road_graph.json
```

The first command posts a bounded query to [Overpass](https://wiki.openstreetmap.org/wiki/Overpass_API/Overpass_QL) for roads, buildings, parks, water, embankments and trees. It rejects a service timeout even if the server returns partial JSON with an HTTP 200 status. Use `--endpoint` for another Overpass instance. Use `--date 2026-01-01T00:00:00Z` for a historical snapshot on an instance supporting history. Save the source files for reproducible builds. The graph records their SHA-256 digests. The DEM fetcher accepts a previous uncompressed digest via `--sha256`.

For a local Odisha extract, skip the Overpass download. [Pyosmium](https://docs.osmcode.org/pyosmium/latest/reference/File-Processing/) constructs area rings and resolves node references before clipping. A state-sized PBF needs enough memory for a node cache. A pre-cropped extract with complete ways and multipolygons is faster.

```sh
uv run --python 3.14 --with osmium scripts/world/road_graph.py --osm data/odisha.osm.pbf --dem data/N20E085.hgt --out public/world/cuttack/road_graph.json
```

The regional origin is fixed at latitude 20.4625°, longitude 85.8830°, altitude 36 m. Cuttack spans 20.420–20.515° N and 85.800–85.945° E. To compile the southern extent independently, add `--region bhubaneswar` to both the OSM fetch and the graph build, use `--osm data/bhubaneswar.osm.json` and point `--out` at `public/world/bhubaneswar/road_graph.json`. Both use the same N20E085 elevation tile and WGS84 tangent plane. Clip points have local identifiers. Joining the two routing graphs in a future release will require merging common boundary points on the same OSM way.

## Local road preview near Barabati Stadium

Use `--region barabati` on the Overpass fetch and graph commands for a smaller extract between 20.465–20.487° N and 85.854–85.882° E. For a reproducible test without a live Overpass query, the following commands fetch a pinned historical road export, reconstruct junctions and explicitly opt into an estimated flat elevation preview.

```sh
python scripts/world/fetch_osm_cuttack.py --archived-roads
python scripts/world/road_graph.py --osm data/cuttack-roads.geojson --region barabati --flat-preview --out data/barabati/road_graph.json
python scripts/world/build_city_tiles.py --graph data/barabati/road_graph.json --out data/barabati
```

Source material is the [Cuttack roads layer exported by Almas0596/FLOOD-GIS](https://github.com/Almas0596/FLOOD-GIS/blob/4cefa2a6e42a0ba9352267ae1b8cf4e28db41c30/data/roads_3.js). The loader reads its GeoJSON payload without evaluating JavaScript and checks the normalized SHA-256 digest. All 2,978 features contain an `osm_id` field. The [original map](https://github.com/Almas0596/FLOOD-GIS/blob/4cefa2a6e42a0ba9352267ae1b8cf4e28db41c30/index.html) credits [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright) for its basemap. The exported road layer has no separate license statement. Use this snapshot for local checks and obtain a current OSM extract under the [Open Database License](https://opendatacommons.org/licenses/odbl/1-0/) before distributing the map.

The Barabati clip contains 298 source ways and 7,618 resampled edges. The road archive lacks original node IDs, building footprints and terrain. Matching exact source coordinates recovers junctions approximately and sets `estimatedNodeIds`. The optional `--flat-preview` mode sets `estimatedElevation`, uses 36 m for ground input and retains estimated bridge ramps. Use `--dem data/N20E085.hgt` in its place to sample measured terrain. The `synthetic` flag describes the road layout only.

## Offline test course

```sh
python scripts/world/road_graph.py --fixture --out data/fixture/road_graph.json
python -m unittest discover -s tests -p test_geodata.py -v
```

The deterministic test circuit is fictional. The names exercise prompt matching. It has a 4.50 km loop, a 12 m carriageway, 60 m corner radii and four dead-end side roads. Node `1` is at the origin and the first edge points east. The graph sets `synthetic: true`. Never label this course as a reconstruction.

## Graph version 1

| Field | Meaning |
| --- | --- |
| `origin` | Anchor in degrees and metres. Distances in the graph are metres. |
| `nodes` | Map keyed by string OSM IDs, generated sample IDs or boundary IDs. Each node has `x, y, z, lat, lon`. Axes are east, up, south. |
| `edges` | Each edge links `a` to `b`, reversible unless `oneway` is true. Attributes include `way, name, highway, width, lanes, surface, osmSurface, grip, layer, bridge`. |
| `features` | Buildings, water, parks, trees and embankments. Each keeps its source tags, name, id, estimated height and projected point triples. Polygon closure is implicit. |
| `terrain` | A row-major grid. At column i, row j the position is `(x + i * step, heights[j * cols + i], z + j * step)`. |
| `sources, attribution, sha256, bounds` | Provenance for real builds. Bounds are in Overpass order, south, west, north, east. |

The graph compiler excludes private and non-motor roads and normalizes reversed one-way streets. It preserves topological junctions by matching OSM node IDs. Crossings at different heights stay disconnected unless the source ways share a node. Road width uses an explicit measurement first, then lane count times 3.25 m, then a road-class estimate. A lane estimate, default grip or estimated deck height needs local inspection before certifying a racing route. Turn restrictions and multipolygon holes are currently omitted. Roof shapes, landmark names and other tags remain available to downstream builders.

## Elevation and limits

The [Mapzen terrain grid](https://www.mapzen.com/blog/terrain-tile-service/) is a north-first Skadi HGT file with 3,601 samples per axis at one arc-second spacing. SRTM-style orthometric heights are treated as regional game altitudes with no geoid conversion. This approximation affects absolute heights. The WGS84 ECEF to tangent plane conversion itself includes curvature. A cubic B-spline samples valid DEM pixels and skips voids. Empty neighbourhoods fail the build.

Long road segments receive samples every 12 m or less. Grade envelopes smooth high and low outliers along connected roads. A positive layer adds 5.5 m per level and a tagged bridge uses at least one level. A 6.5% grade envelope spreads the estimated clearance into approach ramps, keeping shared junctions continuous. The estimates can overstate clearance where the source grid already represents the deck. Review bridge spans and tunnels against local survey data, especially at complex interchanges.

## Distribution

Display [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright) alongside the map and retain the [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) notice and applicable database obligations for derived map data. Keep geodata licensing separate from the application's source license. Credit Mapzen Terrain Tiles, USGS for SRTM and GMTED2010, and NOAA for ETOPO1. Review the [full terrain source credits](https://github.com/tilezen/joerd/blob/master/docs/attribution.md) for the selected region before redistributing a world build.
