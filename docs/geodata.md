# From map data to the regional graph

## Phase 3 additions on 28 December 2026

The [expanded city](cuttack-phase3.md) retains the Phase 2 inputs below. The additional Google Open Buildings and ESA WorldCover crops in `scripts/world/*.layers.json.gz` come from the December 18 integration. The loader checks the crop digest, bounds, origin, local OSM digest and elevation grid before performing a fresh spatial join. The final counts are in `data/cuttack.tiles.json` and `data/barabati.tiles.json`.

Reproduce the overhead line crop from the same dated local PBF with `python -B scripts/world/crop_power.py --pbf ../data/eastern-zone-261213.osm.pbf --out qa/power-recreated.json` in a prepared SSD build with a qa directory. Its SHA-256 is `30082dbe6ae0c10e1e1550fbae692c4164766481b9bdaa1fd942c833264f82e5`. The short distribution lines come from the street generator. Only the long spans use this extract.

## Cuttack release inputs

Run `npm run phase2:ssd` at the repository root to work under `INDOLIBRE_ASSETS_DIR`. Paths in the audit below are relative to its `build` directory. The installed Eastern Zone PBF covers the full 20.420-20.515° N, 85.800-85.945° E box. Pass `--pbf PATH` to select a different snapshot. The release path uses Pyosmium, requires an inventoried crop and rejects partial source responses. It reads the original PBF a second time with a separate GEOS-based intersection check. Overpass is available for exploration. The historical FLOOD-GIS export is excluded from the release path.

### 15 December 2026 source audit

| File | SHA-256 |
| --- | --- |
| `data/eastern-zone-261213.osm.pbf` | `a44d8e757222ceffa4304604604974118ac200e03efa010204bd0eb525aaabef` |
| `data/N20E085.hgt` | `17cc70b8982c537443fc6181bd6f3ed0de0e81642c46881dcddd12cafc1f9a59` |
| `data/cuttack.osm.json` | `ae69bbe83402cb093fd47133687f80590bee2b2f93979924c86b02c5aa69f02e` |
| `data/barabati.osm.json` | `bb04a21f43656f851ed661b329d5444e199ba233f1d06380403b748e6cb28ca3` |
| `cuttack.base.json` before external buildings, in the build directory | `e2e1f91064230e525357bc3507291782db37c908d8da0af02235c682c2859e08` |
| Microsoft `dataset-links.csv` | `b3e3e9966cdfd3e3cef4aeed43a36c6d144e96d537501506a669ded68b127612` |
| Microsoft `India-123311030.csv.gz` | `15ce8543a906bd7d12a32e3f16b49e0293f2631449359c61818ecb5be72dec68` |
| `data/cuttack.buildings.geojsonl` | `0e70e796c9cf42f0fdc0fb242e03a74bc01e223350e2916c3c0d562f718d574a` |
| `public/world/barabati_real/road_graph.json` | `eab49bde2f3ca87868ca37889e0f29b68701601faa1404a967d90428a7a66889` |
| `public/world/cuttack/road_graph.json` | `dcfd3fab065873297dfc4a68113f27246bdf21c56d226431121ae4e8792fd19d` |

The independent source audit accounted for all 4,377 intersecting highway ways. The 4,237 drivable ways span 920.827297 km, including 3,220 residential ways, 158 service ways and 73 living streets. There are 113 bridge ways and eight roundabouts. The other 140 ways have access restrictions or a non-driving classification. The largest per-way length discrepancy was 9.4 mm. The PBF contains 1,080 building ways, four building relations, 253 water features, 56 green areas and zero individually tagged tree nodes or rows. Trees generated inside mapped polygons are modeled vegetation. The raw source cannot establish every physical street, roof or tree.

The earlier crop omitted barriers and most businesses. The updated crop contains 371 tagged nodes, 5,676 ways and 19 relations. It provides 360 points of interest, up from 183, and 66 barrier records including 63 gates. Only directly mapped point locations contribute a storefront location. Polygon bounding-box centers carry a separate label. The graph also preserves 12 urban parcels and 63 exclusion zones.

The 3,601 × 3,601 DEM passed all 179,389 interpolation neighborhoods with no void pixels in their support. The compiler samples the DEM with cubic B-splines and reserves level areas where roads meet. Abrupt transitions between a flat junction and a 6% grade caused wheel unloading. The compiler now ramps the allowed grade over 24 m of connected road and smooths the remaining grade changes in four passes. Short bridge approaches retain the full 6% allowance when needed to meet deck clearance. In the city graph the number of edges touching a split junction pad with a grade above 2% fell from 10,310 to 28.

The minimum modeled clearance across 57 crossings rose from 0.933 m before deck correction to 5.5 m after adjusting 393 nodes. The graph has 100,238 nodes and 102,288 edges. These deck elevations and the smoothing between sampled heights are engineering estimates.

Four 21-second stress runs replayed the same 45 Hz control samples against both graphs, verified by their input hashes in `stress-before.json` and `stress-after.json`. At 500 Hz the Buxi Bazaar approach previously lost wheel contact for 9 ticks in the Liana and 200 in the GT3. The CDA approach lost 104 and 468 ticks, respectively. All four revised runs recorded zero lost-contact ticks and stayed on the road for all 10,500 ticks per run.

### Supplementary buildings

The [Microsoft Global ML Building Footprints](https://github.com/microsoft/GlobalMLBuildingFootprints) catalogue dated 12 November 2026 lists one intersecting tile, India quadkey `123311030`. The importer checked all 166,864 records in the 13,103,896-byte gzip stream and kept 47,270 candidates in the city box. The crop and its metadata are bound by SHA-256. The outlines are image-derived estimates licensed under [CDLA Permissive 2.0](CDLA-Permissive-2.0.txt). Microsoft supplied no heights or confidence scores for this crop, so all 43,202 retained Microsoft outlines use type-based heights.

| City merge step | Footprints |
| --- | ---: |
| Microsoft candidates | 47,270 |
| Removed for OSM overlap | 429 |
| Removed for water overlap | 71 |
| Removed for road overlap or splitting | 3,568 |
| Retained Microsoft outlines, including 5,186 trimmed at road edges | 43,202 |
| Retained OSM footprints | 1,084 |
| **Distinct city footprints** | **44,286** |

The cache in `data/buildings/2026-11-12/` holds the original catalogue and compressed tile. The first command below reconstructs the crop from those files. Omit `--offline` to allow downloads on a fresh checkout.

```sh
python scripts/world/fetch_buildings.py --offline --out data/phase2/cuttack.buildings.geojsonl
npm run phase2 -- --buildings data/phase2/cuttack.buildings.geojsonl --local-files
```

Alternatively pass `--buildings PATH --provider microsoft` for a local tile. For Overture use `--provider overture`, a local GeoJSON, GeoJSONL or GeoParquet file, and `--snapshot DATE`. Include each applicable `--license SPDX-ID` if the records omit licensing information. Install PyArrow for GeoParquet. Source input digests, contributors, licenses, and crop digests travel with the graph.

The merger repairs polygons, clips to the study area and gives OSM precedence at 30% intersection over union or 60% containment of the smaller outline. It rejects predictions if road clipping splits a footprint or removes more than 25% of its area. See `buildingMerge.stats` for each region. The independent city gate counted 920.827297 km of roads in 469 half-kilometre cells and 44,286 unique buildings in 432 cells. Both exceed the required minima of 500 km and 40,000 buildings. Barabati is a subset with 195 OSM and 7,884 Microsoft buildings. These counts measure the selected sources and cannot guarantee that every physical structure is mapped.

The overlap test compares the two source outlines before trimming road edges. Four retained Microsoft outlines in tile `123311030` have a post-trim overlap of 30.01–32.55% IoU with OSM (record numbers 2305, 110650, 114163 and 146779). In the original PBF, OSM ways `576147241` and `576147326` overlap by about 62% IoU. One is a named two-story school administration building and the other has three recorded levels without a name. Both source outlines remain. A footprint count measures distinct geometries and cannot establish the exact number of physical structures.

### Coverage by tile

Run the following in the build tree containing the compiled Cuttack region. The report checks the graph hash, source digests, release gates and each GLB header. It reconciles actual near-detail vegetation instances with the manifest and identifies where the merger rejected 4,068 candidates across 295 tiles.

```powershell
python scripts/world/tile_coverage.py public/world/cuttack --out "$env:INDOLIBRE_ASSETS_DIR\qa"
```

`coverage.json` records road length split exactly at each 500 m boundary, non-drivable length, unique building counts by provider, points of interest, rejection reasons, vegetation, triangle counts and GLB sizes. `coverage.svg` shows north-up maps of four measurements. Road occupancy in the original gate uses segment midpoints. The atlas splits length for better spatial resolution. Buildings are counted once by the mean of their exterior vertices. A rejected candidate belongs to the cell containing its footprint centroid. A blank cell means only that the selected data contains no such record.

### Optional Overture snapshot

The 15 December build uses OSM, Microsoft and the Mapzen grid. This host could not resolve the Overture STAC, S3, Azure or PyPI hostnames. The following path was exercised with local fixtures and a simulated download interruption. A live six-layer release remains unverified.

Use the [official CLI](https://github.com/OvertureMaps/overturemaps-py/blob/main/docs/cli.md) via `uvx` or an installed `overturemaps` command. The local compiler needs the project's `pbf`, `buildings` and `parquet` extras. From a shell with the asset and temporary directories set, run the following commands. Replace `RELEASE` with the version printed by the first command.

```powershell
python scripts/world/overture.py fetch
npm run phase2:ssd -- --overture-dir "$env:INDOLIBRE_ASSETS_DIR\data\overture\RELEASE" --local-files
```

The downloader requests only the Cuttack bounding box. It checks the release before and after each new layer, records row counts and SHA-256 digests and resumes verified files. `--format geojson` is available for installations without PyArrow. The six-layer inventory must be complete for both regions. The compiler uses these sources as follows.

* Buildings replace the external Microsoft crop for that run. OSM remains the preferred source for overlaps. Specific class, subtype, roof form, height and floor count pass through when available. Fully underground structures are excluded from above-ground geometry.
* Transportation segments join to public OSM ways by explicit source ID. Unmatched IDs remain in `unmatchedOvertureRoads` for review. They cannot add drivable length without verified access and connections.
* Water, land use and land cover fill mapped polygon gaps in that order after clipping and repair. The inventory tracks OSM and Overture green and water counts separately. Only known surface classes are rendered. A barren area does not imply river sand.
* Places from selected CDLA or CC0 providers contribute category and location information. The importer excludes unrecognized providers and Foursquare records. The graph records source names, counts, licensing links and the inventory hash.

Review [Overture's attribution and source notices](https://docs.overturemaps.org/attribution/) for the selected snapshot before distribution. Land-cover data includes ESA WorldCover and modified Copernicus Sentinel data. Keep the ODbL, CC BY, CDLA and CC0 notices applicable to each layer.

## Verified inputs for 14 December 2026

The city uses the [Geofabrik Eastern Zone extract](https://download.geofabrik.de/asia/india/eastern-zone.html) dated 13 December at 21:20:59 UTC. The Barabati region uses a separate crop of that same file. The elevation file is the decompressed [Mapzen Skadi N20E085 tile](https://s3.amazonaws.com/elevation-tiles-prod/skadi/N20/N20E085.hgt.gz). These are hashes of the actual input bytes. A later live download can differ.

| Input | Bytes | SHA-256 |
| --- | ---: | --- |
| `N20E085.hgt` | 25,934,402 | `17cc70b8982c537443fc6181bd6f3ed0de0e81642c46881dcddd12cafc1f9a59` |
| `barabati.osm.json` | 481,954 | `2c39d94e03aab5be6ca64cfbd3d85ccdbbfb003069106a4ea6100cc8c03816a4` |
| `eastern-zone-261213.osm.pbf` | 248,196,791 | `a44d8e757222ceffa4304604604974118ac200e03efa010204bd0eb525aaabef` |
| `cuttack.osm.json` | 2,982,168 | `1a5b93d0c68a994f64a307b097a266ef384a91ebad9f16021d52e9e4d7887d9b` |

This table describes the previous release. Its JSON crops predate inventory checks. Use the current importer above for a new build and keep the historical inputs separate.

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
