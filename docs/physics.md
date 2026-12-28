# Free roam physics and local time trials

## What runs in the worker

The road car uses LibreCorsa’s `SUZUKI_LIANA_SIM_PROFILE`. The V8 uses `LC_GT3_SIM_PROFILE`. Both run through the native `F12026CarSim` adapter around `VehiclePhysics`. The sources listed in [the physics inventory](librecorsa-physics-files.json) come from [LibreCorsa at 0bdfa57](https://github.com/librecorsa/librecorsa/tree/0bdfa57556955762ab7c17e377fd7f44c5199a3a). The inventory covers the worker’s runtime dependencies. Hydrate the complete upstream tree before type checking the full application.

`DriveSession` advances one 2 ms control tick at a time. Each tick integrates four 0.5 ms physics substeps. A dedicated worker supplies elapsed time from its own monotonic clock. Camera updates, quality settings, throttled displays and render FPS caps never change the integration step. A stall exceeding 100 ms drops excess backlog. Pausing or waiting for coverage does not accrue simulation time.

The car adapter expects a circuit reference for lap timing, grid placement and emergency recovery. Free roam gives it a short local reference with lap progress frozen, plus an updated recovery pose while all four wheels are grounded. After factory initialization, the worker binds the real colliders and places the car on them before the first driven tick. Free roam runs no autopilot and sends no lap results upstream. Native circuit sessions retain the single-GLB collider path and the upstream race controller.

## Collider lifecycle

1. Tile geometry is expressed in local metres. The message carries its absolute corner in metres, so tile `-1,0` has origin `(-500,0)`. The world axes are east, up and south.
2. Transfer each de-indexed XYZ triangle buffer once. A `RoadLayer` can mark a hidden structural road or a tagged layer for classification and grip. Grass serves as fallback terrain. Walls are a separate array.
3. `SpatialChunkColliderRegistry` builds one native `TrackColliderQuery` and `TrackWallQuery` per populated tile. These use LibreCorsa’s compressed sparse row spatial grids and its detailed triangle and wall tests. Dynamic membership is implemented through the engine’s existing `GroundQuery` and `WallQuery` interfaces, preserving the upstream source. A failed build cannot evict the previous valid tile.
4. Most contact patches batch all probes through the native optimized path. Seam patches query each probe individually. At an exact seam, select the highest valid surface at or below the probe. During placement a temporary ceiling 2 m above the requested elevation avoids jumping onto an overhead deck.
5. Wall indices point into a single world-space segment array, rebuilt only when tile membership changes. Wall candidates still come from each tile’s native index. Unloading a tile releases its geometry and offsets together.
6. A missing tile inside a 4 m margin around the centre of gravity freezes motion. Empty boundary tiles are therefore meaningful. At the outer edge of a finite export, reset to a covered position. The render origin can move independently while physics stays in absolute double-precision coordinates.

## Driving

The input protocol accepts a steering value from −1 to 1, positive right, plus throttle, brake and optional handbrake in the range 0 to 1. Keyboard, pad and wheel sources use the matching upstream steering paths. The client forwards keyboard and touch changes immediately and suppresses duplicate control messages. Pausing stops the worker timer and clears the pedals and any incomplete request for reverse.

Hold brake at rest for 200 ms in free roam or 350 ms in a trial to select reverse. Pressing the accelerator while backing brakes the vehicle, then selects drive near rest. Reverse lights, brake lights and engine sound follow the selected gear. The worker maps Casual, Standard and Full simulation to the upstream assisted, semi-pro and pro presets. The garage starts on Casual. The worker defaults to Standard if no preset is supplied.

Free roam uses a faster keyboard ramp. For easier launches, **Casual free roam** adds up to 42% low-speed torque on the Liana and 16% on the LC-GT3, tapering to zero extra torque at 5,000 rpm. This is a gameplay assist. Select Standard or Full simulation for the original engine tables. All time trials keep their original engines and steering settings.

Snapshots provide the wheelbase midpoint, a quaternion for a model facing local −Z, clockwise heading from north in radians, rack command, wheel rotation, absolute speed, engine rpm, gear and the simulation tick. Live snapshots also include individual wheel spins, steering angles and tyre contact heights in RF, LF, RR, LR order. The supplied GLBs face +Z and receive a half-turn when loaded.

## Local time trials

`TimeTrial` uses the closed circuit’s own `track_data.json` samples and ordered checkpoint distances. If a file omits checkpoints, it generates at least three intermediate timing gates with at most 200 m between gates. The clock starts on a forward start-line crossing and interpolates its tick fraction. It also accepts a stationary start directly on the line. Checkpoints must be passed in order before the next forward crossing can record a time.

The timer projects the reported pose onto 3D centreline segments. A lap is invalidated by leaving the sampled road width, travelling on a different deck, moving significantly backwards, skipping a gate, making an implausible position jump or losing more than 250 ticks of observations. A new forward crossing starts another attempt. Call `reset()` after manually relocating the vehicle. Construct a new timer on a car or track change. Times remain local to the current timer instance. This shortcut detector is for practice, with no leaderboard or anti-cheat guarantee. Sprints and AI racing use the full engine’s event flow.

## Recorded AI opponents

Run `npm run rivals -- cuttack_city cuttack_ring` after generating or changing the courses. Each named directory must contain its track JSON and native GLB. The generator loads both into LibreCorsa, selects the road car and GT3 in turn, and runs each native autopilot from rest 11.6 m before the line. The pace multiplier starts at 0.78. If a run fails, the generator tries 0.68 and 0.58. It disables automatic recovery, checks the timed lap against the same checkpoint logic as the player, and rejects recorded wall contacts, invalid attempts and unstable poses. Results are published together in the course’s `rivals.json` only after both drivers finish.

The portable player loads the selected car’s non-contact ghost, tinted cyan. Its clock starts when the player crosses the line. Keyframes are spaced about 80 ms apart. Positions are interpolated in world space before subtracting the floating origin. Chassis rotation uses quaternion interpolation, and unwrapped wheel spin prevents jumps through a full revolution. The ghost disappears on an invalid lap or once its time is up. It cannot respond to overtakes. Use native race sessions for interactive AI.

## Checks

Run with Node 24 and the project dependencies installed.

```sh
node --import tsx --test tests/physics.test.ts tests/circuit-chunks.test.ts tests/time-trial.test.ts tests/physics-fixture.test.ts tests/rival.test.ts
```

The fixture suite runs when the synthetic world and circuit have been generated. It loads meshopt geometry through Three.js, launches both cars through the start line under full physics, checks a centreline replay against the timing gates, and drives through the world’s four-tile origin. The replay checks gate logic only. It does not establish that an AI driver can complete a lap.

When `public/world/barabati/world_manifest.json` exists, the suite also checks the Ring Road spawn on the historical road extract, whose elevation is estimated. Two Node worker threads run the actual worker entry using a browser message transport shim. The test verifies ownership transfer of all nine collider buffers, forward motion and ground contact for both profiles. Set `INDOLIBRE_TEST_WORKER=dist/_next/static/drive.js` to run this test against the built portable worker instead.
