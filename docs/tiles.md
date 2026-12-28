# City tiles

## Phase 2 geometry audit, 15 December 2026

The two regional manifests describe overlapping extracts. Cuttack is the full driving area. Barabati is a smaller standalone region. The totals below use the repaired near meshes. The [architecture guide](cuttack-architecture.md) explains the runtime, recording conditions and limits of this evidence.

| Region | 500 m tiles | GLBs | GLB bytes | Total bytes | Distinct footprints |
| --- | ---: | ---: | ---: | ---: | ---: |
| Cuttack | 682 | 2,046 | 185,211,412 | 234,538,873 | 44,286 |
| Barabati | 42 | 126 | 19,787,052 | 25,923,412 | 8,079 |

Each total includes the GLBs, attributed road graph, navigation index and manifest. Terrain-only cells count as tiles. Vehicles, textures loaded separately by the renderer, source extracts and time-trial circuits are outside these totals.

The following QA paths are relative to `INDOLIBRE_ASSETS_DIR`. Open `qa/geography-cuttack.json` and `qa/geography-barabati_real.json` for the decoded inventories. The [input audit](geodata.md) records the source and road graph digests. Check both the manifest and the GLB inventory when comparing exports. The shoulder repair left both regional manifests unchanged.

| Region | Manifest SHA-256 | SHA-256 of GLBs in audit order |
| --- | --- | --- |
| Cuttack | `4231d965c4801625b41e9ef6a217352ebde27f5dc8ad2256cbec699363f980c3` | `def703654ebbcdf80e1d1ccc9492c906dcba79b41baadfa0aa8cc6f8b1197b69` |
| Barabati | `b7d9e6a0636974e3003a12105200a41b85ccb88c9630dec64ba117c67bfaea2a` | `e9f9615e447c0d18a49d432b12ec3085d4f88ad650de240a19c39ca8db78d772` |

The auditor sorts tile IDs lexically. For each ID it processes LOD0, LOD1 and collider files in that order. For each file it appends the relative path, a null byte, the lowercase SHA-256 of the file and a newline. The final digest hashes those UTF-8 bytes. The manifest digest uses the original file bytes.

### Geometry repairs

Blender's first import dropped 393 repeated shoulder triangles on the near stadium tile and 666 on the near Buxi tile. The source index buffers contained exactly that many repeated triples. The subsequent repair targeted the high-detail visual layer only.

| Region | Changed LOD0 tiles | Repeated faces removed | Triangles with repaired UVs |
| --- | ---: | ---: | ---: |
| Cuttack | 441 | 126,125 | 4,424 |
| Barabati | 41 | 14,130 | 542 |

The audit in `qa/geometry-repair/changes.json` lists the previous and revised file hashes. All 482 revised files matched the hashes in the installed build. The separate `qa/blender-assets.json` import then passed on the stadium near, far and collider files, the Buxi near file and both cars. Blender checks only those samples and cannot evaluate the browser's projected materials, atmospheric effects or lighting.

### File budgets and streaming

| Per-file maximum | Cuttack bytes | Barabati bytes | Budget in bytes |
| --- | ---: | ---: | ---: |
| `visual_lod0.glb` | 961,256 | 671,092 | 2,097,152 |
| `visual_lod1.glb` | 151,800 | 146,552 | 262,144 |
| `collider.glb` | 193,988 | 131,496 | 1,048,576 |

Both audits reported zero excess files and zero budget overruns. The largest city file is `tile_-9_-3/visual_lod0.glb`. The city has 7,416,934 near visual triangles, 1,810,491 distant visual triangles and 2,388,210 collider triangles across all tiles. The streamer selects one visual level for each requested tile and colliders within one tile of the car.

| Visual radius | LOD bias | Peak Cuttack bytes | Peak Barabati bytes |
| ---: | ---: | ---: | ---: |
| 1 | 1 | 8,659,022 | 6,564,626 |
| 2 | 1 | 9,953,736 | 8,025,506 |
| 2 | 0 | 14,967,510 | 11,896,670 |
| 3 | 0 | 16,580,980 | 12,725,078 |

These are peak sums of decoded mesh payloads across all possible streaming centres. Bias 1 still promotes adjacent tiles within 100 m of an edge, including the four tiles meeting at a corner. Actual memory use also includes textures, worker buffers, shader programs, temporary overlap during a level change, driver allocations and JavaScript objects.

## Decoded coverage

| Region | Adjacent tile pairs | Launch probes | Road midpoints | Bridge midpoints | Seam sides | Levelled junctions |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Cuttack | 1,311 | 65 | 99,877 | 2,411 | 4,676 | 5,046 |
| Barabati | 71 | 25 | 10,845 | 18 | 476 | 568 |

The terrain clearance check covers all 102,288 Cuttack and 10,863 Barabati road and bridge midpoints at **each** visual level. Minimum gaps measured 0.1404 m and 0.1414 m respectively. The solver permits a nominal 6% maximum grade and the audit allows millimetre rounding. Both regions had zero grade violations, off-plane junction approaches, invalid polygons or rejected polygon IDs.

The city audit tested 6,418 water samples across both visual levels on 75 tiles along the Mahanadi, Kathajodi and Birupa. Sample spacing was at most 10 m. The largest height discrepancy against the model was below 0.005 mm. This is a consistency check against the generated surface. Water levels and shoreline geometry remain approximate.

### Building and prop placement

Every retained footprint had references in both visual layers and the collider. This checks whether the building was emitted. It cannot establish how much of each wall a driver sees. Parts of the ground floor can be hidden where the DEM, pavement and building base disagree. See `qa/terrain-building-check.json` and the [driving observations](cuttack-architecture.md#remaining-limits).

| Region | Lights | Lamp candidates rejected | Modelled trees | Shrubs | Prop vertices checked | Canopy disks across both LODs | Road intrusions |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Cuttack | 16,698 | 1,054 | 5,193 | 1,501 | 985,300 | 10,161 | 0 |
| Barabati | 1,713 | 120 | 1,944 | 541 | 121,188 | 3,728 | 0 |

Placement uses an absolute-coordinate spatial index before clipping. The clearance checks consider the reach of lamp arms and lenses, canopy disks, junctions and a 1.5 m road shoulder. The city test used 218,753 structural road triangles and the Barabati test used 23,282. The measured zero applies to the tested prop classes. It does not cover every building setback or pavement transition.

The OSM crop lacked individual tree points and rows. The compiler generated all trees and shrubs inside mapped polygons. Each visual level retains all building outlines. The city near level includes 139 modelled shopfronts and 7,971 balconies. Building appearance comes from tags, district context, parcel usage, nearby points of interest or dimensions. The compiler used no proxy buildings in either region.

## Runtime contract

Coordinates are metres with +X east, +Y up and +Z south. The tile covering a point has indices `floor(x/500)` and `floor(z/500)`. Its key is `tile_<x>_<z>`. All files contain tile-local positions, including negative-index tiles. Place the scene and worker tile at `(500*x, 0, 500*z)` before applying a visual origin offset. Spawn heading is clockwise from north in radians.

| File | Contents | Consumer |
| --- | --- | --- |
| `world_manifest.json` | Origin, launch points, flags, attribution, graph digest, navigation descriptor and relative tile paths | Region loader |
| `road_graph.json` | Attributed geometry and feature data, way identifiers, elevations and tags | Compiler, route QA and source inspection |
| `navigation.bin` | Projected nodes, directions and widths | Minimap and visual traffic |
| `visual_lod0.glb` | Road ribbons, lane markings, kerbs, bridges, terrain, buildings, water, plants and lighting props | Near draw ring |
| `visual_lod1.glb` | Coarser terrain stitched to the near boundary, building outlines and roofs, reduced vegetation, roads and green surfaces | Far draw ring |
| `collider.glb` | Structural roads, surface and terrain contact layers, walls and bridge barriers where available | Near worker ring |

The 2,430,324-byte city navigation index covers 100,238 nodes and 102,288 edges. Barabati uses 258,204 bytes for 10,653 nodes and 10,863 edges. The browser validates the binary structure and checks the digest when Web Crypto is available.

The builder clips faces to the tile square, interpolating elevation and texture coordinates at cuts. A global 20 m DEM lattice keeps edge samples consistent. The compiler lowers terrain under at-grade roads and preserves lower roads beneath overpasses. It keeps detailed triangles under road ribbons in the far visual. Overlapping intersection strips share a node height.

The hidden `Track_Collider_Road` band extends 1.6 m beyond the road edges. Surface layers retain `surface` and `grip`. Terrain-only tiles supply a grass-tagged structural layer. The worker uses `Track_Collider_Wall` where available. The portable circuit worker splits its separate course GLB into the same tile coordinates, including empty neighbours within the 4 m vehicle margin.

Per-mesh `buildingRanges` map source indices to triangles. A stable per-building seed carries appearance across tile cuts and distance changes. `scene.extras.vegetation` stores positions, sizes, species groups and stable seeds. Lighting uses four `Prop_<n>_` groups. Water is visual and has no buoyancy model.

## Verify a local installation

Use the [Windows build instructions](cuttack-architecture.md#reproduce-on-windows) for full regeneration. Run the following from the checkout in PowerShell to inspect already generated tiles. These commands print fresh reports without replacing release evidence.

```powershell
$env:INDOLIBRE_ASSETS_DIR = 'D:\IndoLibre\IndoLibre-Assets'
$worlds = Join-Path $env:INDOLIBRE_ASSETS_DIR 'build\public\world'
node scripts/world/audit_tiles.mjs "$worlds\barabati_real" --real
node scripts/world/audit_tiles.mjs "$worlds\cuttack" --real
node --import tsx scripts/verify/facade-staging.ts --world "$worlds\cuttack"
```

The normal pipeline uses Node 24 and Meshopt compression. For a new snapshot, rerun the source inventory, decoded geometry checks and worker replays. Uncompressed development tiles, the synthetic fixture, the historical road-only preview and the [optional infill experiment](cuttack-infill-audit.json) are separate from the verified geography.
