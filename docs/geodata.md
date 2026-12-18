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

## Verified inputs for 14 December 2026

The city uses the [Geofabrik Eastern Zone extract](https://download.geofabrik.de/asia/india/eastern-zone.html) dated 13 December at 21:20:59 UTC. The Barabati region uses a separate crop of that same file. The elevation file is the decompressed [Mapzen Skadi N20E085 tile](https://s3.amazonaws.com/elevation-tiles-prod/skadi/N20/N20E085.hgt.gz). These are hashes of the actual input bytes. A later live download can differ.

| Input | Bytes | SHA-256 |
| --- | ---: | --- |
| `N20E085.hgt` | 25,934,402 | `17cc70b8982c537443fc6181bd6f3ed0de0e81642c46881dcddd12cafc1f9a59` |
| `barabati.osm.json` | 481,954 | `2c39d94e03aab5be6ca64cfbd3d85ccdbbfb003069106a4ea6100cc8c03816a4` |
| `eastern-zone-261213.osm.pbf` | 248,196,791 | `a44d8e757222ceffa4304604604974118ac200e03efa010204bd0eb525aaabef` |
| `cuttack.osm.json` | 2,982,168 | `1a5b93d0c68a994f64a307b097a266ef384a91ebad9f16021d52e9e4d7887d9b` |

The build host had CPython 3.11.9 and Pyosmium 4.4.0. Direct shell downloads and uv were unavailable. The source files were transferred through the browser. The importer cropped the regional PBF locally. The project archive includes the two bounded JSON extracts and HGT file. Reproduction from those files starts at the DEM verification step. For a new download or a new crop, use the following commands first.

```sh
python scripts/world/fetch_dem.py
python scripts/world/fetch_osm_cuttack.py --region barabati --pbf data/eastern-zone-261213.osm.pbf --source-url https://download.geofabrik.de/asia/india/eastern-zone/eastern-zone-latest.osm.pbf
python scripts/world/fetch_osm_cuttack.py --region cuttack --pbf data/eastern-zone-261213.osm.pbf --source-url https://download.geofabrik.de/asia/india/eastern-zone/eastern-zone-latest.osm.pbf
```

```sh
python scripts/world/fetch_dem.py --verify --region cuttack
python scripts/world/fetch_dem.py --verify --region barabati
python scripts/world/road_graph.py --osm data/barabati.osm.json --dem data/N20E085.hgt --region barabati --out public/world/barabati_real/road_graph.json
python scripts/world/build_city_tiles.py --graph public/world/barabati_real/road_graph.json --out public/world/barabati_real
node scripts/world/audit_tiles.mjs public/world/barabati_real --real --json data/barabati.tiles.json
python scripts/world/road_graph.py --osm data/cuttack.osm.json --dem data/N20E085.hgt --region cuttack --out public/world/cuttack/road_graph.json
python scripts/world/build_city_tiles.py --graph public/world/cuttack/road_graph.json --out public/world/cuttack
node scripts/world/audit_tiles.mjs public/world/cuttack --real --json data/cuttack.tiles.json
```

| Region | DEM neighbourhoods | Empty | Void support pixels | Raw support range | Graph nodes | Directed edges | Buildings | Water | Parks and leisure |
| --- | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: |
| Barabati | 8,343 | 0 | 0 | 17 to 37 m | 10,608 | 10,818 | 195 | 39 | 20 |
| Cuttack | 179,389 | 0 | 0 | −34 to 92 m | 100,262 | 102,312 | 1,084 | 250 | 56 |

The elevation audit covered all 4 × 4 interpolation supports in the requested box. Raw grid extrema include water and surface returns. Road surfaces use the graded profiles described below. The city crop contains 5,665 ways, 19 relations and 131 tagged nodes. Mapped coverage determines the scenery. There is no generated building infill. The launch list includes Barabati Stadium, Mahanadi Ring Road and Badambadi.

Eight river polygons retain 33 interior rings. The crop preserves concave building edges and turns clipped islands into bank indentations where necessary. The river line for about 1.385 km of Kathajodi at 20.433–20.445° N, 85.886–85.896° E lacks bank polygons. That reach follows the OSM line and uses a 12 m width where no width is tagged. A metre in the simulation represents a metre in the local projection. Missing widths, roof heights and bridge clearances remain estimates.

| Area | 500 m tiles | GLBs | Compressed GLB bytes | Total bytes with graph and manifest |
| --- | ---: | ---: | ---: | ---: |
| Barabati | 42 | 126 | 15,660,128 | 19,190,847 |
| Cuttack | 682 | 2,046 | 176,945,100 | 211,010,113 |

The [geometry audit](tiles.md) lists the output SHA-256 digests. Both worlds passed the decoded mesh, seam, launch and grade checks. The exports include `world/NOTICE.txt` and machine-readable graphs for both regions. The Credits panel links the graphs and the source code for the transformations.

### Coverage and provenance

| Region | Drivable ways | Building ways | Building relations | Tree points | Tree rows | Green polygons | Woodland |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Barabati | 477 | 195 | 0 | 0 | 0 | 20 | 0 |
| Cuttack | 4,237 | 1,080 | 4 | 0 | 0 | 56 | 2 |

The 56 Cuttack polygons include 24 parks, two woods, 17 pitches, seven recreation grounds, two grass plots, three areas of grassland and one stadium. An independent count of individual tree nodes in the regional PBF confirmed zero within the city bounds. The default build scatters vegetation within mapped park and woodland boundaries. The coordinates of these individual plants are generated. A mapped tree or row takes precedence over generated vegetation. All placements must pass the same road clearance checks.

Both import paths handle building relations, outer shells and courtyards. The city has five courtyard rings. Seventy buildings have level counts, converted at 3.2 m per level. No explicit heights were present. The other 1,014 use building-type defaults. Names, original tags, roof forms and height provenance remain available in the graph. The landmark outline and the buildings inside it have separate identities. For example, the graph contains 21 building centres within Ravenshaw University and only two within the SCB Medical campus.

The importer preserves divided carriageways, link roads, motor access, roundabout direction, reversed one-way geometry, lane counts, surface type, bridge, layer, sidewalk and embankment tags. Inferred width and untagged sidewalk dimensions are simulation parameters. The importer retains eight urban landuse polygons and 60 exclusion zones for optional visual infill.

## Historical road preview near Barabati Stadium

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

The graph compiler excludes private and non-motor roads and normalizes reversed one-way streets. It preserves topological junctions by matching OSM node IDs. Crossings at different heights stay disconnected unless the source ways share a node. Road width uses an explicit measurement first, then lane count times 3.25 m, then a road-class estimate. A lane estimate, default grip or estimated deck height needs local inspection before certifying a racing route. The compiler preserves multipolygon holes, including river islands and courtyards. It does not interpret turn-restriction relations. Roof shapes, landmark names and other tags remain available to downstream builders.

## Elevation and limits

The [Mapzen terrain grid](https://www.mapzen.com/blog/terrain-tile-service/) is a north-first Skadi HGT file with 3,601 samples per axis at one arc-second spacing. SRTM-style orthometric heights are treated as regional game altitudes with no geoid conversion. This approximation affects absolute heights. The WGS84 ECEF to tangent plane conversion itself includes curvature. A cubic B-spline samples valid DEM pixels and skips voids. Empty neighbourhoods fail the build.

Long road segments receive samples every 12 m or less. Grade envelopes smooth high and low outliers along connected roads. A positive layer adds 5.5 m per level and a tagged bridge uses at least one level. A 6% grade envelope spreads the estimated clearance into approach ramps, keeping shared junctions continuous. The estimates can overstate clearance where the source grid already represents the deck. Review bridge spans and tunnels against local survey data, especially at complex interchanges.

## Distribution

Display [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright) alongside the map and retain the [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) notice and applicable database obligations for derived map data. Keep geodata licensing separate from the application's source license. Credit Mapzen Terrain Tiles, USGS for SRTM and GMTED2010, and NOAA for ETOPO1. Review the [full terrain source credits](https://github.com/tilezen/joerd/blob/master/docs/attribution.md) for the selected region before redistributing a world build.

## Satellite layers

The current source build adds two layers to the original 13 December OSM snapshot. These are observations and estimates, without municipal certification. The original ZIP and its screenshots describe the earlier OSM-only build.

| Region | OSM outlines | Added detections | Total |
| --- | ---: | ---: | ---: |
| Cuttack | 1,084 | 23,094 | 24,178 |
| Barabati | 195 | 2,190 | 2,385 |

Barabati overlaps the city. Do not sum the rows. The compiler keeps the original road network, mapped heights, levels, roof tags and terrain. The tile audit checks wall perimeters, roof areas and peaks against the graph and verifies wall collisions. These checks establish agreement with the inputs, not accuracy on the ground.

[Google Research Open Buildings v3](https://sites.research.google/gr/open-buildings/) supplies machine-detected polygons from tile 3a19 under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/). The importer retains complete valid outlines of at least 20 m² and confidence 0.82, projects coordinates into the game frame and excludes overlaps with buffered roads, mapped polygons and higher-priority detections. The confidence threshold is a selection rule, not a measured accuracy rate. Roof outlines may merge adjacent properties or miss buildings. Heights for these detections use one, two or three 3.2 m storeys, with area thresholds of 55 and 180 m². The graph labels them with `heightSource=areaEstimate`. Windows, doors, shutters, balconies and colours are visual approximations.

Ground colours and water screening are adapted from [Zanaga et al. (2022), ESA WorldCover 10 m 2021 v200](https://doi.org/10.5281/zenodo.7254221), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). © ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021). The importer rejects detections centred on permanent water, wetland or mangrove pixels. The terrain samples classes on a 20 m lattice and interpolates colours between vertices. Seasonal riverbanks and later construction may differ. This layer changes neither driving grip nor river collision geometry.

### Reproduction

The CLI automatically attaches the compressed layers in `scripts/world` only for matching region bounds and OSM and DEM digests. Restore the pinned inputs with `python scripts/site/unpack_release.py --map-inputs` before the road graph commands above. This leaves any existing inputs intact. Each manifest records original satellite hashes under `satellite` and a digest of the packaged layer under `sha256.satellite`.

To regenerate a layer, install Shapely 2 and Rasterio 1.4 or newer. Download the [footprints](https://storage.googleapis.com/open-buildings-data/v3/polygons_s2_level_6_gzip_no_header/3a19_buildings.csv.gz) and [land cover](https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_N18E084_Map.tif) into data/. Use the original graphs from the extracted release or a new unaugmented snapshot. Run from the project root.

```sh
python scripts/world/cuttack_layers.py IndoLibre-Cuttack/dist/world/cuttack/road_graph.json data/3a19_buildings.csv.gz data/ESA_WorldCover_10m_2021_v200_N18E084_Map.tif cuttack
python scripts/world/cuttack_layers.py IndoLibre-Cuttack/dist/world/barabati_real/road_graph.json data/3a19_buildings.csv.gz data/ESA_WorldCover_10m_2021_v200_N18E084_Map.tif barabati
```

Rebuild the graphs, tiles and circuits after changing the layers.
