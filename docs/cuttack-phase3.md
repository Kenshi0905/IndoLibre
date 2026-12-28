# Driving Cuttack in Phase 3

In the garage select **Free roam**, **Cuttack city**, then a starting point. Try **Tinikonia Bagicha Rd · Shops**, drive toward the silver showroom and use **C** for a closer view. The **Buxi Bazaar** approach looks back toward the same frontage. **Woodland road** starts in the southwest, and **Sector 6 · Park approach** starts beside a park. In Settings, choose Medium graphics for a lower load on laptops.

Use WASD or the arrows, Space to apply the handbrake, R to reset and Esc to pause. In free roam the car holds a slope until the first pedal input. Hold the brake at a stop for 200 ms to engage reverse. Use the accelerator at rest to return to first gear. Casual launch assistance affects free roam. Time trials keep their original engine curves and reverse timing.

## What comes from the map

The 920.827 km road network uses the existing OpenStreetMap snapshot and elevation grid. It includes 4,237 drivable ways. Building footprints in the city consist of 1,084 OSM, 43,202 Microsoft and 9,346 Google Open Buildings outlines. The Barabati subset contains 8,763 buildings and overlaps the city. The source geometry and names stay in the map data for provenance. The game gives shops invented signs and uses aliases for selected landmarks. Locality and road names remain geographic.

The additional crop contained 23,094 predictions. The overlap checks rejected 13,726 near other buildings, 17 near paths, four in exclusion areas and one near water. Rebuilds apply the crop only to the matching OSM, DEM, bounds and Microsoft workflow. The two input hashes differ from the collaborator's snapshot, so each additional outline is checked again against this road network. See [geodata](geodata.md) and [building and terrain conventions](cuttack-architecture.md).

Five street-facing elevations use manual cues from [Tinikonia Bagicha Road](https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=20.4726878%2C85.8733002&heading=0), [the surrounding block](https://www.google.com/maps/@?api=1&map_action=map&center=20.47264%2C85.87330&zoom=19&basemap=satellite) and [Sector 6](https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=20.4768331%2C85.8411922&heading=85). The designs use original geometry, coloured cladding, grille patterns, glass display windows and lettering. The package contains no Google Maps imagery. Most other houses use procedural heights, trims, windows and roof details. The visual model does not establish a business location, legal boundary or measured height.

The city has 561 generated retail entrances with signs, 7,145 balconies and 17,018 detailed entrances. Five special façades add eight sign panels. The browser draws the lettering in one texture per occupied near tile. A stable seed preserves the style of each building at tile boundaries. The traffic renderer shares its vehicle meshes, and vegetation uses instancing with a simpler distant model. The worker advances the driving simulation independently at 500 Hz.

The free-roam map has 119,103 trees and 19,875 shrubs. ESA WorldCover and mapped green spaces guide planting. The road clearance audit checks low trunks separately from crowns, allowing branches above the road with at least 5.5 metres of clearance. Some streets remain open. Utility distribution is inferred along suitable streets with 8,121 poles and 6,098 spans. The higher-voltage network follows nine mapped OSM ways with 87 modelled towers and 68 spans. Exact tree, tower, wire and utility positions are estimates. The time-trial circuits use lighter scenery.

## Data and verification

On supported integrated Radeon and Intel graphics, the game applies FXAA in the HDR tone-mapping pass. High limits the internal scene to the pixel count of 1280 × 720 while retaining ambient occlusion, bloom, reflections and shadows. Menus and gauges keep their native resolution. Ultra leaves the scene resolution unrestricted. Medium is the default on this desktop.

[OpenStreetMap contributors](https://www.openstreetmap.org/copyright) and [Google Open Buildings v3](https://sites.research.google/gr/open-buildings/) provide data under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/). [Microsoft Global ML Building Footprints](https://github.com/microsoft/GlobalMLBuildingFootprints) use CDLA Permissive 2.0. © [ESA WorldCover project 2021](https://esa-worldcover.org/en/data-access). Contains modified Copernicus Sentinel data (2021), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Elevation uses the existing Skadi terrain tile. The export contains full credits, source hashes and source code.

The Windows launcher serves the validated portable site in IndoLibre-Assets/build/dist. The original release is retained separately. Reuse the D-drive asset and cache settings from the project handoff. The existing SSD pipeline still uses the command name phase2 and now includes the regional layers when matching input files are present.

From the prepared build directory, these checks use only local assets.

~~~powershell
python -B scripts/site/phase1.py --verify-only --local-files
node --import tsx scripts/verify/fictional-storefronts.ts
node --import tsx scripts/verify/facade-staging.ts
node --import tsx scripts/verify/route-replay.ts
node scripts/verify/study-views.mjs dist qa/approaches
python -B scripts/verify/district_report.py --release
~~~

The release check writes data/verification/status.json and the two browser reports. The sign check compares every generated label with mapped names, brands and operators in both regions. A fictional name can still coincide with a business outside the data.
