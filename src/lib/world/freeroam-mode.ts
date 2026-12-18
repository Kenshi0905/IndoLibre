// SPDX-License-Identifier: AGPL-3.0-or-later
import { Frustum, InstancedMesh, Matrix4, Mesh, Vector3 } from 'three';
import type { DriveCommand, DriveEvent, DriveState, Assist, Spawn } from './drive-protocol';
import { base, json, glb, surfaces, loadTile, sendTile, dispose } from './scene-assets';
import { TileStreamer, type Manifest } from './tile-streamer';
import { circuitChunks } from './circuit-chunks';
import { showCircuitColliders } from './collider-debug';
import { WorldQuality } from './quality';
import { WorldRenderer } from './renderer';
import type { TimeOfDay } from './city-sky';
import { TimeTrial, type TrialState } from './time-trial';
import { NavigatorMap, type Graph } from './navigation';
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
  traffic: boolean;
  google: boolean;
  region: string;
  startAt?: string;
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
  const result = { trees: 0, shrubs: 0, facades: 0, greenSurfaces: 0, lamps: 0 };
  const greenKinds = new Set<string>();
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
    const key = /^Facade_/.test(obj.name) ? 'facades'
      : /^Prop_\d+_Light/.test(obj.name) ? 'lamps'
      : /^(Green_|Park)/.test(obj.name) ? 'greenSurfaces'
      : null;
    if (!key || !frustum.intersectsObject(obj)) return;
    const vertices = obj.geometry.getAttribute('position');
    for (let i = 0; i < vertices.count; ++i) {
      point.fromBufferAttribute(vertices, i).applyMatrix4(obj.matrixWorld);
      if (inView()) {
        result[key]++;
        if (key === 'greenSurfaces') greenKinds.add(obj.name);
        break;
      }
    }
  });
  return { ...result, greenKinds: [...greenKinds] };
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
  const audio = new EngineAudio();
  const quality = new WorldQuality({ touch, gl: view.renderer.getContext(), capFps: 60, effects: ['shadows'] });
  const lifetime = new AbortController(),
    listen = { signal: lifetime.signal };
  const keys = new Set<string>(),
    buttons = new Set<string>();
  let status: Status = 'garage',
    options: Options,
    worker: Worker | undefined;
  let cityStream: TileStreamer | undefined, navigation: NavigatorMap | undefined, trial: TimeTrial | undefined;
  let traffic: ReturnType<typeof createTraffic> | undefined,
    backdrop: GoogleBackdrop | null = null;
  let rival: Rival | undefined;
  let pending: AbortController | undefined, pose: DriveState | undefined, lap: TrialState | undefined;
  let anim = 0,
    angle = 0,
    steering = 0,
    camera = 0,
    previous = -1,
    lastHud = -Infinity,
    lastLog = -Infinity,
    unavailable = false;
  let currentModel: Promise<void> | undefined, selected: Car | undefined;
  let log: string[] = [];
  const transition = (s: Status) => {
    status = s;
    ui.status(s);
    quality.interrupt();
  };
  function send(command: DriveCommand) {
    worker?.postMessage(command);
  }
  function clearKeys() {
    keys.clear();
    buttons.clear();
    steering = 0;
  }
  function pause(yes: boolean) {
    if (status !== 'drive' && status !== 'pause') return;
    if (!yes && unavailable) return;
    clearKeys();
    send({ type: 'pause', paused: yes });
    audio.mute(yes || options.muted);
    transition(yes ? 'pause' : 'drive');
  }
  function stop() {
    pending?.abort();
    pending = undefined;
    rival?.dispose();
    rival = undefined;
    cityStream?.dispose();
    cityStream = undefined;
    worker?.terminate();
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
    navigation = undefined;
    ui.notice('');
    transition('garage');
  }
  function fail(e: unknown) {
    if (abort(e) || lifetime.signal.aborted) return;
    stop();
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
    view.setTimeOfDay(options.timeOfDay);
    camera = 0;
    quality.setCap(options.cap);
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
      const w = (worker = newWorker());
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
        if (!pose.waiting && status === 'loading') {
          ui.notice('');
          view.mode(true);
          transition('drive');
          if (document.hidden) pause(true);
        }
      };
      let spawn: Spawn;
      if (config.mode === 'roam') {
        const folder = base + '/world/' + config.region + '/';
        const [manifest, graph] = await Promise.all([
          json<Manifest & { landmarks?: Record<string, Spawn> }>(folder + 'world_manifest.json', signal),
          json<Graph>(folder + 'road_graph.json', signal),
        ]);
        signal.throwIfAborted();
        spawn = manifest.spawn;
        const startAt = landmark || config.startAt;
        if (startAt) {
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
        if (!backdrop) navigation = new NavigatorMap(map, graph);
        traffic = createTraffic(view.scene, graph);
        cityStream = new TileStreamer(
          manifest,
          loadTile(w, view.world, view.props, folder),
          (e, j) => {
            if (j.kind === 'collider' && status === 'loading')
              queueMicrotask(() => {
                if (!signal.aborted) fail(e);
              });
            else ui.notice('Retrying ' + j.id + ' …');
          },
          touch ? 3 : 6,
        );
        cityStream.update(spawn, quality.plan.tileRadius, quality.plan.lodBias);
      } else {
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
      log = ['tick,x_m,y_m,z_m,speed_kmh,rpm,gear,steer,throttle,brake'];
      lastLog = -Infinity;
      send({ type: 'init', spawn, car: options.car, assist: options.assist, mode: options.mode });
      setTimeout(() => {
        if (!signal.aborted && status === 'loading')
          fail('No collider coverage at this spawn. Check the world build.');
      }, 18000);
    } catch (e) {
      if (!signal.aborted) fail(e);
    }
  }
  function controls() {
    const held = (...codes: string[]) => Number(codes.some((k) => keys.has(k) || buttons.has(k)));
    let pad: Gamepad | null | undefined;
    try {
      pad = navigator.getGamepads?.()?.find(Boolean);
    } catch {
      /* Some embedded pages deny gamepad access. */
    }
    const axis = pad?.axes[0] ?? 0;
    const key = held('KeyD', 'ArrowRight') - held('KeyA', 'ArrowLeft');
    const analog = steering || (options.tilt ? angle : 0) || (Math.abs(axis) > 0.09 ? axis : 0);
    const throttle = Math.max(held('KeyW', 'ArrowUp'), pad?.buttons[7]?.value ?? 0);
    const brake = (view.brake = Math.max(held('KeyS', 'ArrowDown'), pad?.buttons[6]?.value ?? 0));
    send({
      type: 'controls',
      source: key || !analog ? 'keyboard' : 'pad',
      steer: key || analog,
      throttle,
      brake,
      handbrake: held('Space'),
    });
    if (pose) {
      audio.update(pose.rpm, throttle);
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
    if (unavailable || document.hidden) return;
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
    view.frame(t, quality.plan, pose, camera);
    quality.reportWork(t, performance.now() - startMs);
    // Synchronous readback is possible before WebGL discards its back buffer.
    // The verifier observes rendered frames, never controls or advances physics.
    if (diagnostics && status === 'drive' && pose) {
      canvas.dispatchEvent(new CustomEvent('indolibre:frame', { detail: {
        pose: { ...pose }, car: keyCar(options.car),
        area: options.mode === 'roam' ? options.region : options.track,
        inspectCity: landmark && options.mode === 'roam' ? () => inspectCity(view) : undefined,
        quality: { ...quality.plan }, draws: view.renderer.info.render.calls, origin: view.placement(pose),
        lighting: view.lightingReport(),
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
        if (!keys.has(e.code)) {
          keys.add(e.code);
          controls();
        }
      }
      if (e.repeat) return;
      if (e.code === 'KeyR') reset();
      if (e.code === 'KeyC') camera = (camera + 1) % 3;
    },
    listen,
  );
  window.addEventListener('keyup', (e) => {
    if (keys.delete(e.code) && status === 'drive') controls();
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
      steering = value;
    },
    press(key: string, down: boolean) {
      if (down) buttons.add(key);
      else buttons.delete(key);
      if (status === 'drive') controls();
    },
    setTraffic(on: boolean) {
      if (options) options.traffic = on;
    },
    setCap(n: number) {
      quality.setCap(n);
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
      stop();
      view.dispose();
    },
  };
}
