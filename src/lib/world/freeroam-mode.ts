// SPDX-License-Identifier: AGPL-3.0-or-later
import { Frustum, InstancedMesh, Matrix4, Mesh, Sphere, Vector3 } from 'three';
import type { DriveCommand, DriveEvent, DriveState, Assist, Spawn } from './drive-protocol';
import { DriveInput } from './drive-input';
import { base, json, glb, surfaces, loadTile, sendTile, dispose } from './scene-assets';
import { TileStreamer, type Manifest } from './tile-streamer';
import { circuitChunks } from './circuit-chunks';
import { showCircuitColliders } from './collider-debug';
import { WorldQuality } from './quality';
import { createWebGLGpuTimer, type GpuFrameTime } from '../render/gpu-layer';
import { unproject } from './geo-projection';
import type { GraphicsQuality } from '../render/adaptive-quality';
import { WorldRenderer } from './renderer';
import type { TimeOfDay } from './city-sky';
import { TimeTrial, type TrialState } from './time-trial';
import { NavigatorMap, type Graph } from './navigation';
import { loadRoadIndex } from './road-index';
import { facadeRanges } from './building-spans';
import { createTraffic } from './traffic';
import { createGoogleBackdrop, type GoogleBackdrop } from './google-3d-tiles';
import { EngineAudio } from './engine-audio';
import { embeddedDriver } from './bundled';
import { createRival, type Rival } from './rival';

export type Mode = 'roam' | 'trial';
export type Car = 'road' | 'gt3';
export interface Options {
  car: Car;
  mode: Mode;
  assist: Assist;
  cap: number;
  graphics?: GraphicsQuality;
  traffic: boolean;
  google: boolean;
  region: string;
  startAt?: string;
  startPose?: Spawn;
  track: string;
  tilt: boolean;
  muted: boolean;
  timeOfDay: TimeOfDay;
}
type Track = ConstructorParameters<typeof TimeTrial>[0] & {
  spawnGrid: { position: number[]; forward: number[] }[];
};
type Status = 'garage' | 'loading' | 'drive' | 'pause';
export interface UiEvents {
  status: (s: Status) => void;
  error: (s: string) => void;
  notice: (s: string) => void;
  hud: (p: DriveState, t?: TrialState, reference?: number) => void;
  hideMap: (p: boolean) => void;
}
const keyCar = (c: Car) => (c === 'road' ? 'liana' : 'lc-gt3');
const abort = (e: unknown) => e instanceof Error && e.name === 'AbortError';
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A screenshot probe, requested once per view. Check nearby geometry in the
 * camera frustum, rather than counting all the tiles behind the driver too.
 * This is a geometric test, so it does not infer occlusion from vertex counts. */
function inspectCity(view: WorldRenderer) {
  const camera = view.camera;
  const matrix = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  const frustum = new Frustum().setFromProjectionMatrix(matrix);
  const point = new Vector3();
  const inView = () => point.distanceToSquared(camera.position) < 180 ** 2 && frustum.containsPoint(point);
  const result = {
    trees: 0, shrubs: 0, cdaFences: 0, facades: 0, greenSurfaces: 0, lamps: 0, roads: 0, water: 0, landUse: 0,
    bridgeParts: 0, markingBatches: 0, landmarks: 0, marketFronts: 0, marketProps: 0, cdaHomes: 0, cdaBlocks:0,
  };
  const greenKinds = new Set<string>(), landmarkKinds = new Set<string>();
  const nearby = new Set<number | string>(), visible = new Set<number | string>();
  const bounds = new Sphere(), radius = new Sphere(camera.position, 180);
  view.world.traverseVisible((obj) => {
    if (!(obj instanceof Mesh)) return;
    if (obj instanceof InstancedMesh && obj.userData.vegetationKind) {
      const key = obj.userData.vegetationKind === 'shrub' ? 'shrubs' : 'trees';
      for (let i = 0; i < obj.count; ++i) {
        obj.getMatrixAt(i, matrix);
        point.setFromMatrixPosition(matrix).applyMatrix4(obj.matrixWorld);
        if (inView()) result[key]++;
      }
      return;
    }
    if (!obj.geometry.boundingSphere) obj.geometry.computeBoundingSphere();
    if (!bounds.copy(obj.geometry.boundingSphere!).applyMatrix4(obj.matrixWorld).intersectsSphere(radius)) return;
    const vertices = obj.geometry.getAttribute('position');
    if (obj.name==='Bazaar_Fronts') {
      const {frontEnd,fenceStart,homeStart,blockStart,propStart}=obj.userData;
      for (const [key,begin,end] of [
        ['marketFronts',0,frontEnd],['cdaFences',fenceStart,homeStart],['cdaHomes',homeStart,blockStart],
        ['cdaBlocks',blockStart,propStart],['marketProps',propStart,vertices.count],
      ] as const) {
        for (let i=begin;i<end;i+=4) {
          point.fromBufferAttribute(vertices,i).applyMatrix4(obj.matrixWorld);
          if (inView()) { result[key]++; break; }
        }
      }
    }
    // Distinct graph features, not material batches. One footprint can cross
    // a tile boundary and be present in two or more loaded GLBs.
    if (/^Facade_/.test(obj.name)) {
      const index = obj.geometry.index;
      for (const { id, start, end } of facadeRanges(obj.userData, (index?.count ?? vertices.count) / 3)) {
        if (visible.has(id)) continue;
        for (let j = start; j < end; ++j) {
          point.fromBufferAttribute(vertices, index ? index.getX(j) : j).applyMatrix4(obj.matrixWorld);
          if (!radius.containsPoint(point)) continue;
          nearby.add(id);
          if (frustum.containsPoint(point)) {
            visible.add(id);
            break;
          }
        }
      }
    }
    if (!frustum.intersectsSphere(bounds)) return;
    const ranges: [string, number, number][] = obj.userData.sourceRanges ?? [[obj.name, 0, vertices.count]];
    for (const [name, start, end] of ranges) {
      const key = /^Facade_/.test(name) ? 'facades'
        : /^Prop_\d+_Light/.test(name) ? 'lamps'
        : /^(Green_|Park)/.test(name) ? 'greenSurfaces'
        : /^Track_Surface_(Road|Gravel|Grass)/.test(name) ? 'roads'
        : /^Water/.test(name) ? 'water'
        : /^Land_/.test(name) ? 'landUse'
        : /^Bridge_/.test(name) ? 'bridgeParts'
        : /^Landmark_/.test(name) ? 'landmarks'
        : /^(Lane_Dashes|Edge_Stripe|Zebra)/.test(name) ? 'markingBatches'
        : null;
      if (!key) continue;
      for (let i = start; i < end; ++i) {
        point.fromBufferAttribute(vertices, i).applyMatrix4(obj.matrixWorld);
        if (inView()) {
          result[key]++;
          if (key === 'greenSurfaces') greenKinds.add(name);
          if (key === 'landmarks') landmarkKinds.add(name);
          break;
        }
      }
    }
  });
  return { ...result, greenKinds: [...greenKinds], landmarkKinds: [...landmarkKinds],
    buildings: visible.size, nearbyBuildings: nearby.size };
}

function newWorker() {
  if (process.env.NEXT_PUBLIC_PORTABLE === '1')
    return embeddedDriver() ?? new Worker(base + '/_next/static/drive.js', { type: 'module' });
  return new Worker(new URL('./drive-worker.ts', import.meta.url), { type: 'module' });
}

export function createDrive(
  canvas: HTMLCanvasElement,
  map: HTMLCanvasElement,
  credits: HTMLElement,
  ui: UiEvents,
) {
  const touch = matchMedia('(pointer:coarse)').matches;
  const query = new URLSearchParams(location.search);
  const diagnostics = query.get('diagnostics') === '1';
  const landmark = diagnostics && query.get('landmark');
  let overlay: ReturnType<typeof showCircuitColliders> | undefined;
  const view = new WorldRenderer(canvas, touch);
  let gpu = diagnostics ? createWebGLGpuTimer(view.renderer) : null;
  const audio = new EngineAudio();
  let compactSkyline = false;
  const makeQuality = (quality?: GraphicsQuality, capFps = 60) => new WorldQuality({
    touch, gl: view.renderer.getContext(), sharedMemory:view.sharedMemory, compactSkyline,
    quality, capFps, effects: ['shadows', 'reflections', 'msaa'],
  });
  let quality = makeQuality();
  const lifetime = new AbortController(),
    listen = { signal: lifetime.signal };
  const input = new DriveInput(send);
  let status: Status = 'garage',
    options: Options,
    worker: Worker | undefined;
  let cityStream: TileStreamer | undefined, navigation: NavigatorMap | undefined, trial: TimeTrial | undefined;
  // One decoded road index per renderer. Reuse it and the raster atlas
  // between starts in the same release. Never cache tiles or the spawn.
  let roads: { key: string; graph: Graph; atlas?: NavigatorMap } | undefined;
  let traffic: ReturnType<typeof createTraffic> | undefined,
    backdrop: GoogleBackdrop | null = null;
  let rival: Rival | undefined;
  let pending: AbortController | undefined, pose: DriveState | undefined, lap: TrialState | undefined;
  let anim = 0,
    angle = 0,
    camera = 0,
    previous = -1,
    lastHud = -Infinity,
    lastLog = -Infinity,
    unavailable = false;
  let currentModel: Promise<void> | undefined, selected: Car | undefined;
  let log: string[] = [];
  let warmup: { draws: number; triangles: number; cpuMs: number } | undefined;
  const transition = (s: Status) => {
    status = s;
    ui.status(s);
    quality.interrupt();
  };
  function send(command: DriveCommand) {
    worker?.postMessage(command);
  }
  function clearKeys() {
    input.clear();
    view.brake = 0;
  }
  function pause(yes: boolean) {
    if (status !== 'drive' && status !== 'pause') return;
    if (!yes && unavailable) return;
    clearKeys();
    send({ type: 'pause', paused: yes });
    audio.mute(yes || options.muted);
    transition(yes ? 'pause' : 'drive');
  }
  let parked: Worker | undefined;
  let recycled = false;
  function stop(reuse = true) {
    pending?.abort();
    pending = undefined;
    rival?.dispose();
    rival = undefined;
    cityStream?.dispose();
    cityStream = undefined;
    parked?.terminate();
    parked = undefined;
    recycled = false;
    if (reuse && worker && !lifetime.signal.aborted && (status === 'drive' || status === 'pause')) {
      const idle = parked = worker;
      // Acknowledge only after all messages from the old session have
      // drained. Rapid restarts fall back to an independent worker.
      idle.onmessage = event => {
        if (parked === idle && event.data.type === 'retired') recycled = true;
      };
      idle.onerror = () => {
        idle.terminate();
        if (parked === idle) parked = undefined;
      };
      idle.postMessage({ type: 'retire' });
    } else worker?.terminate();
    worker = undefined;
    audio.dispose();
    clearKeys();
    traffic?.dispose();
    traffic = undefined;
    backdrop?.dispose();
    backdrop = null;
    ui.hideMap(false);
    dispose(view.world);
    view.world.clear();
    view.scene.add(view.world);
    view.props.clear();
    view.mode(false);
    pose = undefined;
    trial = undefined;
    overlay = undefined;
    lap = undefined;
    navigation?.clearTarget();
    navigation = undefined;
    if (!reuse || lifetime.signal.aborted) roads = undefined;
    ui.notice('');
    transition('garage');
  }
  function fail(e: unknown) {
    if (abort(e) || lifetime.signal.aborted) return;
    stop(false);
    ui.error(message(e));
  }
  function reset() {
    trial?.reset();
    lap = undefined;
    clearKeys();
    send({ type: 'reset' });
    pause(false);
  }
  function choose(car: Car) {
    if (car !== selected) {
      selected = car;
      currentModel = view.setCar(keyCar(car));
      void currentModel.catch((e) => {
        if (!abort(e)) {
          selected = undefined;
          ui.error(message(e));
        }
      });
    }
    return currentModel!;
  }
  async function start(config: Options) {
    if (status !== 'garage' || unavailable) return;
    const token = (pending = new AbortController()),
      signal = token.signal;
    options = { ...config };
    compactSkyline = false;
    view.setTimeOfDay(options.timeOfDay);
    camera = 0;
    quality = makeQuality(options.graphics, options.cap);
    ui.error('');
    transition('loading');
    clearKeys();
    audio.mute(options.muted);
    void audio.start(base, keyCar(options.car));
    if (config.tilt) {
      const orientation = window.DeviceOrientationEvent as typeof DeviceOrientationEvent & {
        requestPermission?: () => Promise<string>;
      };
      try {
        if (orientation?.requestPermission && (await orientation.requestPermission()) !== 'granted')
          options.tilt = false;
      } catch {
        options.tilt = false;
      }
    }
    try {
      await choose(options.car);
      signal.throwIfAborted();
      const sky = view.prepareSky(quality.plan, signal);
      // Launch may be cancelled while the map is loading.
      void sky.catch(() => {});
      let warming = false;
      warmup = undefined;
      if (!recycled) parked?.terminate();
      const w = worker = recycled && parked ? parked : newWorker();
      parked = undefined;
      recycled = false;
      w.onerror = (event) => {
        if (!signal.aborted) fail(event.message || 'Unable to start the physics worker.');
      };
      w.onmessage = ({ data }: MessageEvent<DriveEvent>) => {
        if (signal.aborted) return;
        if (data.type === 'error') {
          fail(data.message);
          return;
        }
        pose = data;
        lap = trial?.update(data);
        if (!pose.waiting && status === 'loading' && !warming) {
          // Build the reflection probe, first cloud volume and shaders
          // during loading. Report the warm-up pass separately from driving.
          warming = true;
          // A cold shader cache can take seconds. Keep both cars still,
          // without wasting simulation ticks or starting the trial clock.
          send({ type: 'pause', paused: true });
          try {
            const start = performance.now();
            view.mode(true);
            view.rebase(pose);
            view.frame(start, quality.plan, pose, camera);
            const { calls: draws, triangles } = view.renderer.info.render;
            warmup = { draws, triangles, cpuMs: performance.now() - start };
            void view.compileCity().then(() => requestAnimationFrame(() => {
              if (signal.aborted) return;
              ui.notice('');
              send({ type: 'pause', paused: false });
              transition('drive');
              if (document.hidden) pause(true);
            }), e => { if (!signal.aborted) fail(e); });
          } catch (e) { fail(e); }
        }
      };
      let spawn: Spawn;
      if (config.mode === 'roam') {
        const folder = base + '/world/' + config.region + '/';
        const manifest = await json<Manifest & { landmarks?: Record<string, Spawn> }>(
          folder + 'world_manifest.json', signal);
        signal.throwIfAborted();
        spawn = manifest.spawn;
        if (Object.values(manifest.tiles).some(tile => tile.lod2 && tile.lod2 !== tile.lod1)) {
          compactSkyline = true;
          quality = makeQuality(options.graphics, options.cap);
        }
        const startAt = landmark || config.startAt;
        if (!landmark && config.startPose) spawn = config.startPose;
        else if (startAt) {
          if (!manifest.landmarks || !Object.hasOwn(manifest.landmarks, startAt))
            throw Error('Unknown starting point: ' + startAt);
          spawn = manifest.landmarks[startAt];
        }
        if (config.google && !manifest.synthetic) {
          const layer = await createGoogleBackdrop({
            enabled: true,
            synthetic: false,
            renderer: view.renderer,
            camera: view.camera,
            scene: view.scene,
            attribution: credits,
          }).catch(() => null);
          if (signal.aborted) {
            layer?.dispose();
            return;
          }
          backdrop = layer;
          ui.hideMap(!!backdrop);
        }
        cityStream = new TileStreamer(
          manifest,
          loadTile(w, view.world, view.props, folder, manifest.synthetic ? undefined : signal, manifest.roadGraphSha256),
          (e, j) => {
            if (j.priority <= 3 && status === 'loading')
              queueMicrotask(() => {
                if (!signal.aborted) fail(e);
              });
            else ui.notice('Retrying ' + j.id + ' …');
          },
          touch ? 3 : 6,
          diagnostics,
        );
        cityStream.update(spawn, quality.plan.tileRadius, quality.plan.lodBias);
        const timeout = setTimeout(() => {
          if (!signal.aborted) fail('Timed out loading the starting streets and navigation data.');
        }, 60000);
        try {
          const key = manifest.navigation?.sha256 && folder + manifest.navigation.sha256;
          if (!key || roads?.key !== key) roads = undefined;
          const [graph] = await Promise.all([
            roads ? roads.graph : manifest.navigation ? loadRoadIndex(folder, manifest.navigation, signal)
              : json<Graph>(folder + 'road_graph.json', signal),
            cityStream.waitForSpawn(signal),
          ]);
          signal.throwIfAborted();
          if (key) roads ??= { key, graph };
          if (!backdrop) {
            navigation = roads?.atlas ?? new NavigatorMap(map, graph);
            if (roads) roads.atlas = navigation;
          }
          traffic = createTraffic(view.scene, graph);
        } finally {
          clearTimeout(timeout);
        }
      } else {
        roads = undefined;
        const folder = base + '/tracks/' + config.track + '/';
        const data = await json<Track>(folder + 'track_data.json', signal);
        trial = new TimeTrial(data);
        const root = await glb(folder + config.track + '.glb', signal);
        view.world.add(root);
        const recorded = await createRival(view.scene, folder, options.car, signal).catch(() => undefined);
        signal.throwIfAborted();
        rival = recorded;
        const chunks = circuitChunks(root);
        surfaces(root);
        if (query.get('colliders') === '1') overlay = showCircuitColliders(root, chunks);
        for (const tile of chunks) sendTile(w, tile);
        const {
          position: [x, y, z],
          forward: f,
        } = data.spawnGrid[0];
        spawn = { x, y, z, heading: Math.atan2(f[0], -f[2]) };
        const graph: Graph = { nodes: {}, edges: [] };
        data.samples.forEach(({ p, w }, i) => {
          graph.nodes[i] = { x: p[0], y: p[1], z: p[2] };
          graph.edges.push({
            a: String(i),
            b: String((i + 1) % data.samples.length),
            oneway: true,
            width: w,
            name: '',
          });
        });
        navigation = new NavigatorMap(map, graph);
      }
      await sky;
      signal.throwIfAborted();
      log = ['tick,x_m,y_m,z_m,speed_kmh,rpm,gear,steer,throttle,brake'];
      lastLog = -Infinity;
      send({ type: 'init', spawn, car: options.car, mode: options.mode, assist: options.assist, diagnostics });
      setTimeout(() => {
        if (!signal.aborted && status === 'loading' && !warming)
          fail('No collider coverage at this spawn. Check the world build.');
      }, 18000);
    } catch (e) {
      if (!signal.aborted) fail(e);
    }
  }
  function controls() {
    let pad: Gamepad | null | undefined;
    try {
      pad = navigator.getGamepads?.()?.find(Boolean);
    } catch {
      /* Some embedded pages deny gamepad access. */
    }
    const command = input.update(options.tilt ? angle : 0, pad);
    if (pose) {
      // S is the accelerator in reverse, W is the service brake.
      const throttle = pose.gear < 0 ? command.brake : command.throttle;
      const brake = view.brake = pose.gear < 0 ? command.throttle : command.brake;
      audio.update(pose.rpm, throttle, pose.speedKmh);
      if (!pose.waiting && pose.tick - lastLog >= 25 && log.length < 72001) {
        lastLog = pose.tick;
        log.push(
          [pose.tick, pose.x, pose.y, pose.z, pose.speedKmh, pose.rpm, pose.gear, pose.steer, throttle, brake]
            .map((x) => +x.toFixed(4))
            .join(','),
        );
      }
    }
  }
  function frame(t: number) {
    anim = requestAnimationFrame(frame);
    if (unavailable || document.hidden || status === 'loading') return;
    if (status === 'drive') controls();
    const { tileRadius, lodBias, trafficDensity } = quality.plan;
    if (pose) cityStream?.update(pose, tileRadius, lodBias);
    if (status === 'pause' || !quality.frame(t, status === 'drive' && !pose?.waiting)) return;
    if (status === 'garage' && t - previous < 32) return;
    previous = t;
    const startMs = performance.now();
    if (status === 'drive' && pose) {
      view.rebase(pose);
      traffic?.update(pose.tick * 2, pose, view.origin.offset, options.traffic ? trafficDensity : 0);
      backdrop?.update(view.origin.offset);
      rival?.update(lap?.status === 'running' ? lap.elapsedMs : 0, view.origin.offset);
      if (t - lastHud >= 50) {
        lastHud = t;
        navigation?.draw(pose);
        ui.hud(pose, lap, rival?.lapMs);
      }
    }
    const measuring = diagnostics && status === 'drive' && pose;
    if (measuring) gpu?.beginFrame();
    view.frame(t, quality.plan, pose, camera);
    if (measuring) gpu?.endFrame(true);
    const cpuMs = performance.now() - startMs;
    quality.reportWork(t, cpuMs);
    // Synchronous readback is possible before WebGL discards its back buffer.
    // The verifier observes rendered frames, never controls or advances physics.
    if (diagnostics && status === 'drive' && pose) {
      const gpuFrames: GpuFrameTime[] = [];
      gpu?.drain(frame => gpuFrames.push(frame));
      canvas.dispatchEvent(new CustomEvent('indolibre:frame', { detail: {
        pose: { ...pose }, car: keyCar(options.car),
        geo: unproject(pose), atMs: performance.now(), cpuMs, camera,
        gpuSource: gpu?.source ?? null, gpuFrames, tileLoads: cityStream?.takeTimings(),
        area: options.mode === 'roam' ? options.region : options.track,
        inspectCity: options.mode === 'roam' ? () => inspectCity(view) : undefined,
        inspectMaterials: () => view.inspectMaterials(),
        quality: { ...quality.plan, pixelRatio: view.renderer.getPixelRatio() },
        draws: view.renderer.info.render.calls, origin: view.placement(pose), warmup,
        lighting: view.lightingReport(),
        stream: cityStream?.progress(),
        memory: { ...view.renderer.info.memory, triangles: view.renderer.info.render.triangles },
        tiles: cityStream?.mounted(), overlay: overlay && {
          road: { ...overlay.road }, wall: { ...overlay.wall },
        },
      }}));
    }
  }
  window.addEventListener(
    'keydown',
    (e) => {
      if (status === 'garage' || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.code === 'Escape' && !e.repeat) {
        if (status === 'loading') stop();
        else pause(status === 'drive');
        return;
      }
      if (status !== 'drive') return;
      if (
        ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(
          e.code,
        )
      ) {
        e.preventDefault();
        if (!e.repeat && input.press(e.code, true)) controls();
      }
      if (e.repeat) return;
      if (e.code === 'KeyR') reset();
      if (e.code === 'KeyC') camera = (camera + 1) % 3;
    },
    listen,
  );
  // A GPU upload can delay the next draw. Release the pedal in the fixed-step
  // worker as soon as the keyboard event arrives, even between frames.
  window.addEventListener('keyup', (e) => {
    if (input.press(e.code, false) && status === 'drive') controls();
  }, listen);
  window.addEventListener(
    'deviceorientation',
    (e) => {
      const rot = screen.orientation?.angle ?? 0;
      const tilt = rot === 90 ? e.beta : rot === 270 ? -(e.beta ?? 0) : e.gamma;
      angle = Math.max(-1, Math.min(1, (tilt ?? 0) / 27));
    },
    listen,
  );
  window.addEventListener('blur', () => pause(true), listen);
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.hidden) pause(true);
    },
    listen,
  );
  canvas.addEventListener(
    'webglcontextlost',
    (e) => {
      e.preventDefault();
      gpu?.dispose();
      gpu = null;
      quality.contextLost();
      unavailable = true;
      pause(true);
      ui.notice('Restoring graphics …');
    },
    listen,
  );
  canvas.addEventListener(
    'webglcontextrestored',
    () => {
      unavailable = false;
      if (diagnostics) gpu = createWebGLGpuTimer(view.renderer);
      quality.interrupt();
      ui.notice('');
    },
    listen,
  );
  map.addEventListener(
    'click',
    (e) => {
      if (!pose || !navigation || options.mode !== 'roam') return;
      const rect = map.getBoundingClientRect();
      ui.notice(
        navigation.setTarget((e.clientX - rect.left) / rect.width, (e.clientY - rect.top) / rect.height, pose)
          ? ''
          : 'No connected route to that road',
      );
    },
    listen,
  );
  anim = requestAnimationFrame(frame);
  return {
    choose,
    start,
    pause,
    stop,
    reset,
    changeView() {
      camera = (camera + 1) % 3;
    },
    steer(value: number) {
      if (status !== 'drive') return;
      input.steer(value);
      controls();
    },
    press(key: string, down: boolean) {
      if (status === 'drive' && input.press(key, down, true)) controls();
    },
    setTraffic(on: boolean) {
      if (options) options.traffic = on;
    },
    setCap(n: number) {
      if (options) options.cap = n;
      quality.setCap(n);
    },
    setGraphics(graphics?: GraphicsQuality) {
      if (status !== 'pause') return;
      options.graphics = graphics;
      quality = makeQuality(graphics, options.cap);
      if (!unavailable && pose) view.frame(performance.now(), quality.plan, pose, camera);
    },
    setTimeOfDay(time: TimeOfDay) {
      if (options) options.timeOfDay = time;
      view.setTimeOfDay(time);
      // Refresh once behind the pause menu. The worker stays paused.
      if (!unavailable && status === 'pause' && pose) view.frame(performance.now(), quality.plan, pose, camera);
    },
    mute(on: boolean) {
      if (options) options.muted = on;
      audio.mute(on || status === 'pause');
    },
    save() {
      const url = URL.createObjectURL(new Blob([log.join('\n') + '\n'], { type: 'text/csv' }));
      const anchor = document.createElement('a');
      anchor.download = 'indolibre-session.csv';
      anchor.href = url;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    },
    dispose() {
      lifetime.abort();
      cancelAnimationFrame(anim);
      gpu?.dispose();
      stop();
      view.dispose();
    },
  };
}
