# City tiles

## Build a world

Start with [the geodata pipeline](geodata.md). Keep the road graph beside the manifest so the free-roam minimap, routing and road geometry share the same revision. The Python generator uses the standard library. Production compression requires Node 24 and the project's `meshoptimizer` dependency.

For a self-contained development course, run the following from the repository root. The fictional roads, heights and scenery are isolated from the city build.

```sh
python scripts/world/road_graph.py --fixture --out public/world/test_district/road_graph.json
python scripts/world/build_city_tiles.py --graph public/world/test_district/road_graph.json --out public/world/test_district
```

For the local Barabati preview, use the archived road input described in [geodata.md](geodata.md). Check the data-source and attribution notes there before distributing map assets.

```sh
python scripts/world/road_graph.py --osm data/cuttack-roads.geojson --region barabati --flat-preview --out public/world/barabati/road_graph.json
python scripts/world/build_city_tiles.py --graph public/world/barabati/road_graph.json --out public/world/barabati --infill
```

This preview uses the road export, reconstructed junctions and a constant 36 m input height with modeled bridge transitions. The manifest reports `synthetic: false` for the road layout, `estimatedElevation: true` and `estimatedScenery: true`. The optional `--infill` switch draws deterministic trees and blocks set back from the road on a roads-only graph. Those proxy buildings have no collision walls. For the normal city build, use an OSM extract with features, supply a real DEM at graph compilation and omit `--infill`.

The wider local preview uses the same source and limitations as Barabati. These commands keep both earlier regions intact.

```sh
python scripts/world/road_graph.py --osm data/cuttack-roads.geojson --region cuttack --flat-preview --out public/world/cuttack_legacy/road_graph.json
python scripts/world/build_city_tiles.py --graph public/world/cuttack_legacy/road_graph.json --out public/world/cuttack_legacy --infill
```

For local inspection, `--no-compress` skips the Node pass. The default encoder processes up to 32 tiles at a time and checks each compressed accessor by decoding it and comparing its bytes to the source. It preserves positions, indices and the order of line segments. Textures stay embedded PNGs and retain their own byte ranges.

## Runtime contract

Coordinates are metres, with +X east, +Y up and +Z south. The tile covering a point has integer indices `floor(x/500)` and `floor(z/500)`. Its key is `tile_<x>_<z>`. All files contain tile-local vertex positions, including negative-index tiles. Place the scene and worker tile at `(500*x, 0, 500*z)` before applying any visual origin offset. The manifest stores spawn heading clockwise from north in radians and preserves graph attribution.

| File | Geometry | Runtime use |
| --- | --- | --- |
| `visual_lod0.glb` | Road ribbons, lane markings, kerbs, bridge parapets, terrain, building facades and roofs, water, parks, trees and lighting props | Near draw ring |
| `visual_lod1.glb` | Coarser terrain stitched to the near boundary, a reduced skyline palette, roads and large features | Far draw ring |
| `collider.glb` | Structural roadway, separately tagged road and terrain contact layers, surveyed footprint walls and bridge barriers where available | Near worker ring |

The builder bins geometry by bounds, clips faces to the tile square and interpolates elevation and texture coordinates at cuts. Ordinary bends share a bisector. Lane stripes follow distance along a way. A global 20 m DEM lattice keeps edge samples consistent between adjacent tiles. The compiler lowers terrain beneath at-grade roads and leaves overpass terrain available for lower roads. At more complex intersections, strips overlap at a common node height. Review very tight bends and grade-separated crossings before racing.

The hidden `Track_Collider_Road` band extends 1.6 m beyond the road edges. Surface layers retain `surface` and `grip`. Terrain-only tiles supply a grass-tagged structural layer. `Track_Collider_Wall` is emitted where the source has collision geometry. In the portable circuit worker, `circuitChunks()` splits the separate single-GLB course into these same tile coordinates and keeps empty neighbours available within the 4 m vehicle footprint. It leaves the original circuit scene and buffers intact.

Facade materials use a generated four-by-four bay texture and emissive mask. The `nightEmissive` material metadata carries separate day and night intensities. Roof profiles approximate the source shape. Lighting and tree geometry use four stable `Prop_<n>_` groups for runtime density selection. Water is visual. There is no buoyancy model or automatic surveying of shorelines.

## Offline checks

```sh
python -m unittest discover -s tests -p test_tiles.py -v
node --import tsx --test tests/circuit-chunks.test.ts tests/barabati.test.ts tests/physics-fixture.test.ts
```

| Checked region | Tiles | GLBs | GLBs on disk |
| --- | ---: | ---: | ---: |
| Synthetic course | 16 | 48 | 1.76 MB |
| Barabati road preview | 42 | 126 | 12.12 MB |
| Cuttack historical road preview | 682 | 2,046 | 129.87 MB |

The historical preview takes 152.43 MB including the graph and manifest. The tile count includes terrain-only areas where the archive has no roads. GPU memory, loading latency and frame pacing depend on the browser and device.
