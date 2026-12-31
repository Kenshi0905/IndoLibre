# IndoLibre · CDA, Cuttack

[Open the local garage](http://127.0.0.1:4206/), [browse the street atlas](CDA.html) or [find a named place](Street-Index.html). To bring the server back after a restart, run `Start-CDA.cmd` in this folder, leave the console open and visit the garage link. Ctrl+C stops the server. First follow the [preparation steps](../HANDOFF.md) to unpack the base city. It listens on loopback only.

Choose **Free roam → Cuttack → Starting point**, then **Start driving**. The 13 new locations are at the top of the menu. Use WASD or the arrow keys. C changes the view, Space applies the handbrake, R resets and Esc pauses. For the tested setup choose Medium graphics, the 60 FPS limit, noon and ambient traffic. The first drive takes longer as the renderer prepares the textures, shaders and physics. The screenshots in the atlas are from this mode.

## Coverage

The installed project's CDA perimeter covers approximately **7.81 km²** across 50 intersecting 500 m tiles. This is the polygon in [cda_layout.py](../scripts/world/cda_layout.py). Road alignment, terrain, original building shells and driving physics come from the installed Cuttack world. Its 12 sector labels are approximate visual neighbourhoods. Frame 18 marks the Dr Tonpe plantation using the local designation supplied for this project. The game has no independent sector polygons for 3, 4, 5, 16 and 17. Those numbers have no separately verified panoramas or starts here. The background continues across the entire game perimeter.

The [CDA development report](https://cdacuttack.nic.in/CDA/Upload/Final_CDP_Report.pdf#page=148) provides broader Bidanasi planning context. The [CDA Sector 13 layout](https://cdacuttack.nic.in/CDA/Upload/News/Sector-13_F_G.pdf#page=1) is a separate planning reference. The driving map is an artistic approximation. Dimensions, individual businesses, house colours, trees and landmark locations can differ from the street. The [place register](data/PLACES.md) and [Dr Tonpe boards](../tonpe-km/src/frontages.json) separate named businesses, observed brands and descriptive signs. Current tenants and individual doorways still need field confirmation. Navigation and street names retain the existing city data.

- The 4,083 original CDA frontage locations are accounted for once. Of those, 119 were already consolidated into the Dr Tonpe strip, now represented by 86 detailed elevations. The remaining 3,964 received new Blender geometry, including 2,944 home and 1,020 shop fronts. With the pilot, there are **2,983 house fronts and 1,067 retail fronts**. Multiple units can share a building.
- The 20 frontage libraries have editable gates, railings, overhangs, window bays, grilles, rooftop tanks, stairs, laundry, potted plants, shelves, counters, awnings and shutters. Different sites get different combinations. A 4,096 × 4,096 material atlas holds 272 sign designs. Each of 16 named businesses gets its own slot. The other 256 are reusable category designs. The Dr Tonpe library has its own atlas.
- The additional 17 street objects include the stepped frontage of [Piloo Mody College of Architecture](https://pmca.ac.in/ad) along [way 575913553](https://www.openstreetmap.org/way/575913553) and a parked yellow bus, park shelter, elevated tank, seven sapling guards and six sections of boundary wall. Open western areas have considerably fewer mapped homes. The existing map contributes 221 estimated western blocks, mapped utilities and street props.
- Of the 24,319 vegetation placements in the linked scene, 1,896 are new here, including 800 canopy trees and 1,096 shrubs. Another 377 came from the plantation project. The 3D editor keeps crowns as linked instances. The game uses detailed branches nearby and two lightweight projections from the same models in the distance.
- The [road audit](qa/roads.json) covers 817 ways along 143.28 km. All 78,877 centreline samples and 157,754 near-edge samples are covered. Visible and collision decks match on all 41,654 tested triangles. The overlay removes 1,346 triangles of overlapping or inferred road paint and corrects the tint of 34 mapped concrete triangles in the browser. Most local roads lack lane or material tags. The original drivable mesh remains in place. No explicit width tags were present in this sample. The game adds worn asphalt, stained cement, dusty shoulders, faded paint, kerb patterns, planting beds and contact shading. Newly dressed frontages, vegetation and street furniture are visual scenery. The city’s road and building collision shapes still govern driving.

## Blender

Open [CDA-Cuttack.blend](CDA-Cuttack.blend) with Blender 5.3. Keep [zones](zones/), [assets](assets/), the sibling [Dr Tonpe project](../tonpe-km/) and the installed [base city](../) in place. The master uses 23 relative libraries. Use **Numpad 0** to enter the camera and set the frame to the sector number in the table. Tree bounds in solid view keep the editor responsive. Use rendered view for leaves, lettering and the full materials. The master uses metres with Blender position (X + 5700, −Z − 1600, Y) from game coordinates.

Open a library in `zones` to edit its objects or make a library override. Library numbers identify spatial batches, so they can differ from sector numbers. Individual frontage objects carry an anchor seed and a sector property. Copy your work before regenerating. The generation scripts recreate their outputs and the web meshes come from the build pass. Saving a change in the Blender viewport alone will leave the browser export unchanged.

## Street View observations

These are visual references for the local styles. The browser drives use road positions selected for driving clearance and visibility. The photographs and panorama tiles stay on Google Maps. The generated textures use local material sources, drawn lettering and procedural artwork. [Reference coordinates](qa/references.json) and [six more views along Dr Tonpe Road](../tonpe-km/README.md) are available here.

| Area | Google Street View | Observed details |
| --- | --- | --- |
| 1 | [March 2026](https://www.google.com/maps/@?api=1&map_action=pano&pano=ir2RvmKiUvMFhVbWo3u-3Q&heading=290&pitch=0&fov=94) | Red brick and white cement, tall campus windows and a parked yellow school bus. |
| 2 | [March 2026](https://www.google.com/maps/@?api=1&map_action=pano&pano=DT-xifKiUHRvDMM4nnsQyg&heading=290&pitch=0&fov=94) | IPSAR Road has stained white walls, small salmon and yellow tiles, transformers and dusty verges. |
| 6 | [March 2026](https://www.google.com/maps/@?api=1&map_action=pano&pano=XnNe2-qTnGDD9qv_CmQyrw&heading=290&pitch=0&fov=94) | Blue pinstripes, wraparound balconies, arched openings, faded boards and painted road edges. |
| 7 | [March 2026](https://www.google.com/maps/@?api=1&map_action=pano&pano=YFAK6HI_2pWMEUx2uzGpxg&heading=315&pitch=0&fov=94) | Tight frontages, gold and orange metal gates, window grilles and aqua and yellow paint. |
| 8 | [March 2026](https://www.google.com/maps/@?api=1&map_action=pano&pano=Anin931enDyLHExJ9xmeMg&heading=110&pitch=0&fov=94) | Mature trees, low scalloped walls with red posts, yellow and red Odia lettering. |
| 9 | [January 2025](https://www.google.com/maps/@?api=1&map_action=pano&pano=LTF2fwY5zrNiYXs74louIQ&heading=240&pitch=0&fov=94) | Light grey compound walls, rose-coloured vents and damp masonry. |
| 10 | [March 2026](https://www.google.com/maps/@?api=1&map_action=pano&pano=57ujsCyL0eEfbzUHqJFSwQ&heading=225&pitch=0&fov=94) | Blue stairwell glass, cream and maroon gates and patterned entrance ramps. |
| 11 | [January 2025](https://www.google.com/maps/@?api=1&map_action=pano&pano=LH431A_8Zx1rJ1GHQtwmYQ&heading=310&pitch=0&fov=94) | Mint, teal and lemon houses, red gates, flowering plants and interwoven power lines. |
| 12 | [March 2026](https://www.google.com/maps/@?api=1&map_action=pano&pano=Ck2Lx6z79t4yGFG5J5TcCQ&heading=280&pitch=0&fov=94) | A metal shelter, benches, advertising panels and red paving near Biju Patnaik Park. |
| 13 | [March 2026](https://www.google.com/maps/@?api=1&map_action=pano&pano=58fWGUb4H9ctYveV-ZUhfQ&heading=90&pitch=0&fov=94) | A dry split road, unfinished concrete blocks, staked saplings and a blue water tower. |
| 14 | [March 2026](https://www.google.com/maps/@?api=1&map_action=pano&pano=vs5Uwy75SyVPS5n6E_7ymA&heading=270&pitch=0&fov=94) | Pink compound walls, rounded decorative sections and potted plants on a quiet road. |
| 15 | [March 2026](https://www.google.com/maps/@?api=1&map_action=pano&pano=_7dLWcq0EzTUZbmvW4_gsw&heading=120&pitch=0&fov=94) | Black and white kerbs, checker paving and woody verges along Shelter Road. |
| 18 / Dr Tonpe | [March 2026](https://www.google.com/maps/@?api=1&map_action=pano&pano=DMMchhLnfoHv5KEEoQ9t2A&heading=295&pitch=0&fov=94) | Tall canopy above the road, old metal fencing and pale blue walls at the plantation edge. |

## Performance and checks

The browser reads 461 spatial batches on demand, totalling 5,755,720 triangles and 96.5 MB compressed for the new architecture and landmarks. It decodes up to three batches at once in a separate worker, loads geometry within 223 m, normally shows it within 139 m of its bounds, casts shadows within 48 m and releases geometry beyond 315 m. The plantation strip has its own distance checks. The original physics and traffic run independently. The area uses one shared facade texture, baked short-range occlusion and a lighter skyline beyond the near streets. The first drive uploads the atlas before control passes to the driver.

[The city report](qa/city/report.json) contains frame time percentiles and per-route telemetry links. [The kilometre report](qa/smooth/report.json) covers the continuous plantation drive. These tests use Chromium on the local integrated AMD Radeon, a 1,280 × 720 browser viewport and a 1,024 × 576 internal render at the measured Medium setting. Tests use the actual WebGL submissions and virtual gamepad driving input after warm-up. Screenshots are taken after measurement. Each sector test is nine seconds. The kilometre starts 65 m along [way 90613690](https://www.openstreetmap.org/way/90613690). The project threshold is an average of at least 59 FPS and a 95th percentile frame time of at most 22 ms, with additional budgets for rendering, memory, materials, wheel contact and physics. Other cars, speeds, routes and machines can give different results.

| Drive | Average FPS | Worst 95th percentile | Longest frame | Peak draw calls | Missing tiles |
| --- | ---: | ---: | ---: | ---: | ---: |
| 13 starts, one browser tab | 59.90 | 19.1 ms | 75.7 ms | 141 | 0 |
| Dr Tonpe Road, 1,000 m | 59.69 | 18.7 ms | 44.2 ms | 145 | 0 |

The short runs totalled 7,027 measured frames with two intervals over 33.34 ms. Sector 7 had the longest interruption. The single kilometre drive had one such interval. The first city start took about 13 seconds to warm up on the test system. These timings apply to the recorded routes. The simulator can still stutter during streaming or under load.

## Local tools

See [the contributor handoff](../HANDOFF.md) for prerequisites and rebuild order. The prebuilt overlay uses Node 24 and the verified base runtime.

With the server running, use these commands in this directory. Regenerate the gallery after updating the reports. Run the CPU renders and the browser measurements separately so that the two workloads do not compete for resources.

```powershell
node qa/check.mjs
node qa/drive.mjs --all --out city
node qa/drive.mjs --key cda18 --distance 1000 --no-shots --out smooth
.\Render.ps1
node qa/tour.mjs
node qa/directory.mjs
node qa/gallery-check.mjs
```

[Rebuild.ps1](Rebuild.ps1) runs the full offline generation and verifies the Blender links. Stop the local server before rebuilding and restart it afterwards. The [client overlay](cda.mjs) checks specific hooks against this installed release. It can be rebuilt alone with `node cda.mjs --build`. The browser does not require Blender or a Google Maps key. The [gallery](CDA.html) uses local screenshots, the original road network and separate Cycles renders of selected nearby libraries with different lighting. The renders omit the game car, traffic and HUD.

Retain the original licences and credits including AGPL-3.0-or-later for the project code, OpenStreetMap contributors under ODbL, Microsoft and Google building sources, ESA WorldCover and Mapzen terrain. The driving HUD displays the map credits.
