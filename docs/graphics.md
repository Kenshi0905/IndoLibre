# Free-roam rendering

LibreCorsa's circuit path retains its own graphics settings, WebGL and WebGPU renderers, and shader pipelines. The separate free-roam WebGL view feeds the same frame pacer, quality governor, pressure monitor, GPU classification and preset functions from `src/lib/render/`. It draws the visual tiles and car directly. A quality plan alone does not implement the circuit renderer's postprocessing effects.

## Light and surfaces

Garage Settings and Pause share four lighting presets. Morning, Noon and Golden Hour use distinct sun elevations and azimuths. Night lights up the window masks, streetlights, headlights and tail lamps. The Cuttack-aligned LibreCorsa atmosphere handles directional sunlight, horizon haze and clouds on capable hardware. A less expensive analytic sky covers startup and constrained WebGL2 contexts. The four presets are representative lighting conditions, independent of the local clock.

Road UVs carry the lateral lane coordinate and distance along the source way. The surface shader uses both to place wheel wear and vary roughness. Asphalt grain, soil, grass, concrete and water use shared repeatable textures. Water reflects light through a rippled normal map. The base texture set takes 576 KiB, or about 768 KiB with mipmaps. Vegetation instances use the source positions in the scene extras, with a separate tint and scale per plant. The scene releases shared resources when the last user unloads.

The vehicle finish adds clearcoat, shaded wheel arches and a ground shadow with four tyre contact patches. The rear shelf, window surrounds, lower bumpers and light housings were adjusted without moving the wheel centres. These are visual changes.

Run `node scripts/verify/browser.mjs --dist dist --local-files --report data/verification/dist.json --screenshots data/verification/dist` after the portable build. For the Next.js export substitute `out` for `dist`. The four captures use the same camera and mapped park approach. Reports distinguish real hardware cadence from a replay of slow and fast frame samples through the governor. Timing on one computer does not establish mobile performance.

## Frame budget

Poll inputs and service the collider ring independently of drawing. Call `WorldQuality.frame(nowMs, driving)` on every animation frame. Its return value controls only the draw. Apply `plan.pixelRatio` to the renderer when it changes and pass the visual budget below to the streamer. To help distinguish CPU from GPU bottlenecks, record drawn-frame CPU work with `reportWork(nowMs, workMs)`. An optional third argument to `frame` accepts a GPU timing measurement in milliseconds.

The native governor ignores the first 20 seconds of driving. At normal CPU pressure it steps after three consecutive one-second windows whose 90th-percentile frame interval exceeds 130% of budget. It gives each change five seconds to settle. Desktop recovery and mobile down-only behavior come from the same governor. The pinned upstream version can react faster under serious or critical CPU pressure and defers desktop resolution drops during its initial 45-second grace period. Its 85% and 70% steps respect the resolution floor. A 30, 60, 90 or 120 fps cap never sets a simulation interval.

| Change | Visual result |
| --- | --- |
| Native far-car step | Halve decorative traffic |
| Native scenery step | Reduce the distant ring from three tiles to two and draw fewer props |
| First city step | Use simplified adjacent visuals and trim traffic and props further |
| Second city step | Keep radius one, hide decorative traffic and retain only sparse props |

These steps leave the current tile and eight neighboring collider positions eligible regardless of visual detail. CPU-bound frames can take the city steps ahead of resolution changes. A sustained recovery unwinds steps in reverse order on desktop. Only list active render passes in `effects`, so the governor skips absent mirrors, reflections, MSAA and shadows. The scale choice and quality plan stay local to this view.

On a visible WebGL context loss, prevent the default event, call `contextLost()` and suspend rendering until restoration. A replacement view should pass its live context as `gl`. Upstream GPU loss memory and hardware classification trigger a gentler initial plan on affected devices.

## Decorative traffic

`createTraffic` takes the local graph and a Three.js scene. It seeds up to 18 vehicles within 410 m of the player using a spatial index, honors one-way streets and offsets travel to the left. The seed, body choice and speed depend on the road sample. At a junction each vehicle follows the straightest legal continuation. Actors retire at dead ends. Three instanced meshes cover the hatchback, sedan and auto-rickshaw.

Traffic is visual only. The silhouettes fade near the camera, have no collision response and do not participate in races. Pass zero density to hide them, pass the current origin with every update and call `dispose()` when leaving the view.

## Offline coverage

In production, once the service worker controls a page, previously visited same-origin world files share LibreCorsa's existing LRU with cars and tracks. Its budget is the smaller of 1 GiB and half the reported origin quota. Serve mutable files with ETag or Last-Modified. Avoid query strings and no-store for local assets. Unvisited and evicted tiles still need the local static files or a reachable server. A complete local export can be served on loopback without internet access.

Run the deterministic checks with Node 24 and the project dependencies installed.

```sh
node --import tsx --test tests/graphics.test.ts tests/traffic.test.ts
node --import tsx scripts/verify/verify-asset-cache.ts
```

The cache tests use an in-memory browser and server stand-in. They cover the manifest, road graph, both visual levels, collider, quota eviction and cross-origin bypass.

## Optional online skyline

Leave `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` unset for local-only operation. To enable the optional integration, configure a browser key restricted by HTTP referrer and Map Tiles API permissions before building. The key is public in the browser bundle. Set usage limits at the provider and review coverage, billing, applicable regional terms and your product's disclosures before deployment.

`createGoogleBackdrop` requires an explicit opt-in, a non-synthetic world, an online browser, a key and a camera reaching beyond 750 m. It dynamically imports `3d-tiles-renderer`, uses the Google Cloud authentication plugin and loads Draco from Google's versioned CDN as needed. The selection camera and material clipping plane start 750 m ahead. An inverse WGS84 frame aligns Earth-fixed tiles to the shared Cuttack anchor. Every draw updates that frame with the current floating origin.

The renderer requests tiles with no-store, keeps a session working set in memory, avoids sibling preloading and disposes the layer on disconnect or teardown. No Google tile enters the local compiler, service worker cache, world graph, collider registry or repository. The renderer cannot guarantee that a provider has imagery at a given location.

Keep the compact skyline credit, dynamic provider credits, terms and privacy links visible. Place the independent foreground attribution elsewhere. Disable the OSM minimap while displaying Google's backdrop. Check the [Map Tiles API display and overlay policy](https://developers.google.com/maps/documentation/tile/policies), [Google Maps Platform terms](https://cloud.google.com/maps-platform/terms) and [service-specific terms](https://cloud.google.com/maps-platform/terms/maps-service-terms) for your deployment. The provider's content is outside the project's source license.
