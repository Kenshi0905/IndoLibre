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
| `visual_lod1.glb` | Coarser terrain stitched to the near boundary, all surveyed facades and roofs, reduced generated vegetation, roads and green surfaces | Far draw ring |
| `collider.glb` | Structural roadway, separately tagged road and terrain contact layers, surveyed footprint walls and bridge barriers where available | Near worker ring |

The builder bins geometry by bounds, clips faces to the tile square and interpolates elevation and texture coordinates at cuts. Ordinary bends share a bisector. Lane stripes follow distance along a way. A global 20 m DEM lattice keeps edge samples consistent between adjacent tiles. The compiler lowers terrain beneath at-grade roads and leaves overpass terrain available for lower roads. At more complex intersections, strips overlap at a common node height. Review very tight bends and grade-separated crossings before racing.

The hidden `Track_Collider_Road` band extends 1.6 m beyond the road edges. Surface layers retain `surface` and `grip`. Terrain-only tiles supply a grass-tagged structural layer. `Track_Collider_Wall` is emitted where the source has collision geometry. In the portable circuit worker, `circuitChunks()` splits the separate single-GLB course into these same tile coordinates and keeps empty neighbours available within the 4 m vehicle footprint. It leaves the original circuit scene and buffers intact.

Facade materials use a generated four-by-four bay texture and emissive mask. The `nightEmissive` material metadata carries separate day and night intensities. Roof profiles approximate the source shape. Lighting uses four stable `Prop_<n>_` groups. Trees and shrubs use deterministic instance batches with pinned point trees. Water is visual. There is no buoyancy model or automatic surveying of shorelines.

## Measured Cuttack visual build

The [December 2026 inputs](geodata.md) produce `public/world/barabati_real/` and `public/world/cuttack/`. Each manifest has `synthetic`, `estimatedElevation` and `estimatedScenery` set to `false`. Counts include terrain-only cells. Byte totals exclude the input extracts, cars and separate race circuits.

| Area | 500 m tiles | GLBs | Compressed GLB bytes | Total bytes with graph and manifest |
| --- | ---: | ---: | ---: | ---: |
| Barabati | 42 | 126 | 15,660,128 | 19,190,847 |
| Cuttack | 682 | 2,046 | 176,945,100 | 211,010,113 |

| File or file set | SHA-256 |
| --- | --- |
| Barabati graph | `d52a356019b0e8708ba4a0ac91895ef2e804a1a91c29bd197155a6695012c284` |
| Barabati manifest | `86a56d0ac0c031e1a57b2aafdb1795347934f4f0b688034305cb3145b7302560` |
| Barabati GLB inventory | `fa6ed6288498fc89fe4156938b07030b7a9f4fb42e5a42ebb384293f7ad510ff` |
| Cuttack graph | `a026c8427a673a29e75118cfef4faabe83002a868d8699da4ce607434e40ac34` |
| Cuttack manifest | `709d8351d24c0230ad761b55dde35617c00e07b044afe79933d14957843c65b8` |
| Cuttack GLB inventory | `9ab3dfb608a17ba62e73205840083f733d9c1ef31e8fe86fe2a0293cd5e5a3f0` |

The GLB inventory digest sorts tile IDs lexically. For each ID in order, append the relative path, a null byte, the lowercase SHA-256 of the file and a newline for LOD0, LOD1 and collider in that order. Hash the resulting UTF-8 bytes with SHA-256. The individual graph and manifest hashes use unmodified file bytes.

| Per-file maximum | Barabati bytes | Cuttack bytes | Budget in bytes |
| --- | ---: | ---: | ---: |
| Detailed visual | 555,620 | 1,032,268 | 2,097,152 |
| Distant visual | 144,124 | 169,348 | 262,144 |
| Collider | 97,156 | 178,940 | 1,048,576 |

The largest city file is `tile_-13_-5/visual_lod0.glb`. No tile crossed its budget. The distant meshes total 24,095,000 bytes, so the build required no additional simplification. The following estimates sum decoded mesh payloads for each possible streaming centre. They exclude textures, driver allocations, worker copies and JavaScript overhead and cannot predict a device's total RAM or VRAM use.

| Radius | LOD bias | Peak Barabati bytes | Peak Cuttack bytes |
| ---: | ---: | ---: | ---: |
| 1 | 1 | 2,670,844 | 4,718,102 |
| 2 | 1 | 3,669,472 | 5,761,244 |
| 2 | 0 | 9,357,182 | 15,149,214 |
| 3 | 0 | 10,047,966 | 16,725,550 |

### Decoded geometry checks

```sh
node scripts/world/audit_tiles.mjs public/world/barabati_real --real --json data/barabati.tiles.json
node scripts/world/audit_tiles.mjs public/world/cuttack --real --json data/cuttack.tiles.json
```

| Area | Adjacent tile pairs | Launch probes | Road midpoints | Bridge midpoints | Seam sides | Levelled junctions |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Barabati | 71 | 20 | 10,798 | 20 | 476 | 568 |
| Cuttack | 1,311 | 50 | 99,897 | 2,415 | 4,676 | 5,046 |

Both audits passed with zero invalid or rejected polygons, missing road coverage, degenerate collider faces or grade violations after millimetre rounding. The city audit also checked 6,418 points across both visual levels on 75 tiles along Mahanadi, Kathajodi and Birupa. Samples are at most 10 m apart. The largest measured water surface error was below 0.005 mm. These checks test generated mesh consistency with mapped geometry. See [the worker and driving results](cuttack-architecture.md) for the physics and browser tests.

### Vegetation and prop clearance

| Region | Lights placed | Unsafe or occupied lamp sites rejected | Generated trees | Shrubs | LOD0 prop vertices checked | Canopy disks in both LODs | Road intersections |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Barabati | 1,808 | 25 | 2,111 | 579 | 79,620 | 4,036 | 0 |
| Cuttack | 17,395 | 357 | 5,421 | 1,535 | 766,128 | 10,547 | 0 |

Placement uses an absolute-coordinate spatial index before clipping. Every lamp includes the reach of its arm and lens. Every tree includes the crown radius. The exclusion covers the actual road collider, all asphalt strips with a 1.5 m shoulder, bevels and junctions. Both verges and lamp bases continue down to the cut terrain. A post can move to the other side of the road or farther out, then gets dropped if both sites are unsafe. Explicit tree coordinates stay fixed. Incompatible points are counted and rejected.

`scene.extras.vegetation` stores local XYZ, height, radius, species group, stable seed, source ID and an optional pinned bit. Instance roots follow the local terrain triangles. Both LODs retain all mapped building outlines. Per-mesh `buildingRanges` link each source ID to the triangles actually written. The auditor decodes them to verify areas, elevations, facade lengths and collision walls. It checks all 218,788 structural road triangles and 5,046 junctions in the full city. Standalone grass fallback cells are excluded from the road footprint.

For an optional visual experiment only, add `--smart-infill` to `build_city_tiles.py` with a separate output directory. The smallest containing mapped urban parcel must be empty of buildings. A separately mapped empty lot can qualify inside a larger residential district. Even then, the complete proxy must stay 120 m from surveyed buildings and clear of roads, existing features, tree sites and protected areas. The proxies have no wall colliders. A build that emits proxies sets `estimatedScenery`. The verified release has zero proxy buildings.

The [separate infill audit](cuttack-infill-audit.json) checked 136 optional footprints on three empty lots in the 13 December extract. The closest was 129.396 m from a mapped building. The audit also compared the footprints with 140 private, restricted or nonmotor ways outside the driving graph. No footprint overlapped any of those buffers. This result applies to this snapshot only. Recheck the omitted ways when importing new data.

## Historical fixture checks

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
