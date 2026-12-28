'use client';
// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type { createDrive, Options } from '../lib/world/freeroam-mode';
import type { DriveState, Spawn } from '../lib/world/drive-protocol';
import type { TrialState } from '../lib/world/time-trial';
import { downloadCircuitRequest } from '../lib/circuits/ai-circuit-builder';
import { asset, packed } from '../lib/world/bundled';
import './indolibre.css';

const base = (process.env.NEXT_PUBLIC_BASE_PATH || '').replace(/\/$/, '');
const lite = process.env.NEXT_PUBLIC_PORTABLE === '1' || process.env.NEXT_PUBLIC_CITY_ONLY === '1';
const time = (ms: number | null) =>
  ms === null ? '—' : Math.floor(ms / 60000) + ':' + ((ms % 60000) / 1000).toFixed(3).padStart(6, '0');
const initial: Options = {
  mode: 'roam',
  region: 'cuttack',
  car: 'gt3',
  track: 'cuttack_ring',
  traffic: true,
  google: false,
  cap: 60,
  tilt: false,
  assist: 'casual',
  muted: false,
  timeOfDay: 'noon',
};
const DAYLIGHT = [
  ['morning', 'Morning'], ['noon', 'Noon'], ['golden', 'Golden Hour'], ['night', 'Night'],
] as const;
type World = { id: string; name: string; synthetic: boolean; estimated: boolean;
  buildingProvider?: string;
  satellite?: boolean;
  starts?: { key: string; name: string; pose?: Spawn }[] };
type Course = {
  id: string;
  name: string;
  lengthM: number;
  turns: number;
  type: string;
  synthetic?: boolean;
  estimated?: boolean;
};
type Status = 'garage' | 'loading' | 'drive' | 'pause';
type Panel = 'options' | 'route' | 'about' | null;
const arrow = (
  <svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
    <path d="M3 12h17m-7-7 7 7-7 7" />
  </svg>
);
function Badge() {
  return (
    <div className="il-logo">
      <svg aria-hidden width="46" height="28" viewBox="0 0 46 28" fill="currentColor">
        <path d="M12 1h9L10 27H1zm13 0h9l-8 18h18l-3 8H14z" />
      </svg>
      INDOLIBRE
    </div>
  );
}
export default function Home() {
  const stage = useRef<HTMLCanvasElement>(null),
    map = useRef<HTMLCanvasElement>(null),
    credit = useRef<HTMLDivElement>(null);
  const drive = useRef<ReturnType<typeof createDrive> | null>(null);
  const [cfg, set] = useState(initial),
    [status, change] = useState<Status>('garage'),
    [panel, show] = useState<Panel>(null);
  const [err, error] = useState(''),
    [note, notice] = useState(''),
    [ready, mark] = useState(false),
    [hideMap, hide] = useState(false);
  const [worlds, regions] = useState<World[]>([]),
    [tracks, courses] = useState<Course[]>([]);
  const [hud, update] = useState<{ p: DriveState; t?: TrialState; reference?: number }>();
  const [prompt, describe] = useState('4.5 km high-speed loop around the stadium in Barabati with a long main straight');
  const [route, setRoute] = useState(''),
    [width, setWidth] = useState('8.5');
  const world = worlds.find((w) => w.id === cfg.region),
    track = tracks.find((t) => t.id === cfg.track);
  const garage = status === 'garage',
    roam = cfg.mode === 'roam',
    gt = cfg.car === 'gt3';
  // Older portable exports identified their source in the course title.
  const estimated = roam ? world?.estimated : track?.estimated ?? /estimated/i.test(track?.name ?? '');
  const synthetic = roam ? world?.synthetic : track?.synthetic ?? /synthetic/i.test(track?.name ?? '');
  const buildingProvider = !synthetic && !estimated &&
    (roam ? world : worlds.find(w => w.id === 'cuttack'))?.buildingProvider;
  const satellite = (roam ? world : worlds.find(w => w.id === 'cuttack'))?.satellite;
  const microsoft = buildingProvider === 'microsoft';
  useEffect(() => {
    let gone = false;
    const stop = new AbortController();
    const get = async (path: string) => {
      const response = await asset(base + path, stop.signal);
      if (!response.ok) throw Error('Missing ' + path + ' · run the asset build first');
      return response.json();
    };
    (async () => {
      try {
        const [loaded, list, all] = await Promise.all([
          import('../lib/world/freeroam-mode'),
          get('/world/index.json'),
          get('/tracks/index.json'),
        ]);
        if (gone) return;
        const available: Course[] = all.filter((v: Course) => v.type === 'street' && /^[\w-]+$/.test(v.id));
        if (!list?.length || !available.length) throw Error('Build a city and at least one closed course first.');
        regions(list);
        courses(available);
        set((old) => ({
          ...old,
          region: list.find((w: World) => w.id === 'cuttack' && !w.estimated && !w.synthetic)?.id ?? list[0].id,
          track: available.find((t) => t.id === 'cuttack_city')?.id ??
            available.find((t) => t.id !== 'cuttack_ring')?.id ?? available[0].id,
        }));
        const app = (drive.current = loaded.createDrive(stage.current!, map.current!, credit.current!, {
          status: change,
          error,
          notice,
          hideMap: hide,
          hud: (p, t, reference) => update({ p, t, reference }),
        }));
        await app.choose(initial.car);
        if (!gone) mark(true);
      } catch (e) {
        if (!gone) error(e instanceof Error ? e.message : String(e));
      }
    })();
    if (!packed() && 'serviceWorker' in navigator && process.env.NODE_ENV === 'production') {
      navigator.serviceWorker
        .register(base + '/sw.js')
        .then(() => navigator.serviceWorker.ready)
        .then((r) => r.active?.postMessage({ type: 'librecorsa:sync-shell' }))
        .catch(() => {});
    }
    return () => {
      gone = true;
      stop.abort();
      drive.current?.dispose();
      drive.current = null;
    };
  }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.code === 'Escape') show(null);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  const api = drive.current;
  function pick(car: Options['car']) {
    if (!api || car === cfg.car) return;
    error('');
    set({ ...cfg, car });
    mark(false);
    void api
      .choose(car)
      .then(() => mark(true))
      .catch((e) => {
        if (e.name !== 'AbortError') error(e.message);
      });
  }
  function press(key: string) {
    return {
      onPointerDown: (e: PointerEvent<HTMLButtonElement>) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        drive.current?.press(key, true);
      },
      onLostPointerCapture: () => drive.current?.press(key, false),
    };
  }
  function stick(e: PointerEvent<HTMLButtonElement>) {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const r = e.currentTarget.getBoundingClientRect(),
      value = Math.min(1, Math.max(-1, ((e.clientX - r.left) / r.width) * 2.4 - 1.2));
    e.currentTarget.style.setProperty('--shift', value * 38 + '%');
    drive.current?.steer(value);
  }
  const prefs = (
    <div className="il-prefs">
      <fieldset className="il-daylight">
        <legend>Time of day</legend>
        <div>
          {DAYLIGHT.map(([value, label]) => (
            <button
              key={value}
              data-daylight={value}
              aria-pressed={cfg.timeOfDay === value}
              onClick={() => {
                set({ ...cfg, timeOfDay: value });
                api?.setTimeOfDay(value);
              }}
            >
              <span aria-hidden />
              {label}
            </button>
          ))}
        </div>
      </fieldset>
      {garage && (
        <label>
          Assists
          <select
            value={cfg.assist}
            onChange={(e) => set({ ...cfg, assist: e.target.value as Options['assist'] })}
          >
            <option value="casual">Casual</option>
            <option value="standard">Standard</option>
            <option value="full">Full simulation</option>
          </select>
        </label>
      )}
      <label>
        Graphics quality
        <select
          value={cfg.graphics ?? 'auto'}
          onChange={(e) => {
            const graphics = e.target.value === 'auto' ? undefined : e.target.value as Options['graphics'];
            set({ ...cfg, graphics });
            api?.setGraphics(graphics);
          }}
        >
          <option value="auto">Automatic</option>
          <option value="low">Low</option>
          <option value="medium">Medium</option>
          <option value="high">High</option>
          <option value="ultra">Ultra</option>
        </select>
      </label>
      <label>
        Frame limit
        <select
          value={cfg.cap}
          onChange={(e) => {
            const cap = +e.target.value;
            set({ ...cfg, cap });
            api?.setCap(cap);
          }}
        >
          {[30, 60, 90, 120].map((n) => (
            <option key={n} value={n}>
              {n} fps
            </option>
          ))}
        </select>
      </label>
      {roam && (
        <label>
          Ambient traffic
          <input
            type="checkbox"
            checked={cfg.traffic}
            onChange={(e) => {
              set({ ...cfg, traffic: e.target.checked });
              api?.setTraffic(e.target.checked);
            }}
          />
        </label>
      )}
      <label>
        Engine sound
        <input
          type="checkbox"
          checked={!cfg.muted}
          onChange={(e) => {
            set({ ...cfg, muted: !e.target.checked });
            api?.mute(!e.target.checked);
          }}
        />
      </label>
      {garage && (
        <label>
          Steer by tilting
          <input type="checkbox" checked={cfg.tilt} onChange={(e) => set({ ...cfg, tilt: e.target.checked })} />
        </label>
      )}
      {garage && roam && !synthetic && process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY && (
        <label>
          Google skyline · online
          <input
            type="checkbox"
            checked={cfg.google}
            onChange={(e) => set({ ...cfg, google: e.target.checked })}
          />
        </label>
      )}
    </div>
  );
  return (
    <main className="il" translate="no">
      <canvas ref={stage} className="il-stage" aria-label="3D driving simulator" />
      {garage && (
        <div className="il-garage">
          <header>
            <Badge />
            <nav>
              <button onClick={() => show('route')}>Circuit builder</button>
              <button onClick={() => show('options')}>Settings</button>
              <button onClick={() => show('about')}>Credits</button>
            </nav>
          </header>
          <section className="il-selection">
            <div className="il-kicker">
              <i /> ODISHA, INDIA <b>/</b> 01
            </div>
            <h1>
              CUTTACK<span>.</span>
            </h1>
            <div className="il-tabs">
              <button aria-pressed={roam} onClick={() => set({ ...cfg, mode: 'roam' })}>
                Free roam
              </button>
              <button aria-pressed={!roam} onClick={() => set({ ...cfg, mode: 'trial' })}>
                Time trial
              </button>
            </div>
            <label className="il-menu-label">
              {roam ? 'Drive area' : 'Street circuit'}
              {roam ? (
                <select
                  aria-label="Drive area"
                  value={cfg.region}
                  onChange={(e) => set({ ...cfg, region: e.target.value, startAt: undefined })}
                >
                  {worlds.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </select>
              ) : (
                <select
                  aria-label="Street circuit"
                  value={cfg.track}
                  onChange={(e) => set({ ...cfg, track: e.target.value })}
                >
                  {tracks.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} · {(t.lengthM / 1000).toFixed(2)} km
                    </option>
                  ))}
                </select>
              )}
            </label>
            {roam && world?.starts?.length ? (
              <label className="il-menu-label">
                Starting point
                <select aria-label="Starting point" value={cfg.startAt || world.starts[0].key}
                  onChange={(e) => set({ ...cfg, startAt: e.target.value })}>
                  {world.starts.map(({ key, name }) => <option key={key} value={key}>{name}</option>)}
                </select>
              </label>
            ) : null}
            <p className="il-fine">
              {synthetic
                ? 'Synthetic test course · fictional roads'
                : estimated
                  ? 'Historical roads · estimated heights and scenery'
                  : satellite ? 'Mapped streets · Local landmarks' : 'OSM roads · terrain model'}
            </p>
            <div className="il-drive">
              <button
                className="il-go"
                disabled={!ready}
                onClick={() => {
                  update(undefined);
                  const startPose = world?.starts?.find(s => s.key === cfg.startAt)?.pose;
                  void api?.start({ ...cfg, startPose });
                }}
              >
                {ready ? (roam ? 'Start driving' : 'Start trial') : 'Loading garage'} {arrow}
              </button>
              {!lite && (
                <a
                  href={
                    base + '/play?track=' + encodeURIComponent(cfg.track) + '&car=' + (gt ? 'lc-gt3' : 'liana')
                  }
                >
                  AI race ↗
                </a>
              )}
            </div>
          </section>
          <div className="il-cars">
            <button aria-label="Previous car" onClick={() => pick(gt ? 'road' : 'gt3')}>
              ‹
            </button>
            <div>
              <small>{gt ? '02 / 02     GT3' : '01 / 02     ROAD'}</small>
              <strong>{gt ? 'GT3  5.4 V8' : 'Sedan  1.6'}</strong>
              <span>{gt ? 'RWD   /   6-speed sequential' : 'FWD   /   5-speed manual'}</span>
            </div>
            <button aria-label="Next car" onClick={() => pick(gt ? 'road' : 'gt3')}>
              ›
            </button>
          </div>
          <footer>
            <span>20° 27′ 45″ N　 85° 52′ 59″ E</span>
            <a href="https://librecorsa.org">Powered by LibreCorsa</a>
          </footer>
        </div>
      )}
      <div className="il-map" hidden={status !== 'drive' || hideMap}>
        <canvas
          width="400"
          height="400"
          ref={map}
          aria-label="Minimap"
          title={roam ? 'Click a road to set a destination' : 'Circuit map'}
        />
        <small>{roam ? 'Tap to route' : track?.turns + ' turns'}</small>
      </div>
      {status === 'drive' && (
        <>
          <div className="il-top">
            <div>
              <strong>{roam ? world?.name : track?.name}</strong>
              <small>
                {hud?.p.waiting
                  ? 'Waiting for road data · R to reset'
                  : note || (roam ? 'Free roam' : 'Time trial')}
              </small>
            </div>
            <button onClick={() => api?.changeView()}>Camera</button>
            <button onClick={() => api?.pause(true)}>Pause Ⅱ</button>
          </div>
          {hud?.t && (
            <div className="il-timer">
              <small>
                {hud.t.status === 'invalid'
                  ? 'Invalid · ' + hud.t.reason
                  : hud.t.status === 'ready'
                    ? 'Cross the start line'
                    : 'Lap ' + hud.t.lap + ' · Sector ' + hud.t.sector}
              </small>
              <strong>{time(hud.t.elapsedMs)}</strong>
              <small>Best {time(hud.t.bestMs)}</small>
              {hud.reference && <small>AI ghost {time(hud.reference)}</small>}
            </div>
          )}
          <div className="il-dial" data-car={gt ? 'lc-gt3' : 'liana'}>
            <b>{hud?.p.gear === -1 ? 'R' : hud?.p.gear || 'N'}</b>
            <strong>{Math.round(hud?.p.speedKmh || 0)}</strong> km/h
            <div
              role="meter"
              aria-label="Engine RPM"
              aria-valuemin={0}
              aria-valuemax={gt ? 7900 : 6800}
              aria-valuenow={Math.round(hud?.p.rpm ?? 0)}
            >
              <i style={{ width: Math.min(100, (hud?.p.rpm || 0) / (gt ? 79 : 68)) + '%' }} />
            </div>
          </div>
          <div className="il-help">
            <span>WASD / Arrows · Drive</span>
            <span>Hold S at rest · Reverse</span>
            <span>Space · Handbrake</span>
            <span>R · Reset</span>
            <span>C · Camera</span>
            <span>Esc · Pause</span>
          </div>
          <div className="il-touch">
            <button
              className="il-stick"
              aria-label="Steer"
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                stick(e);
              }}
              onPointerMove={stick}
              onLostPointerCapture={(e) => {
                e.currentTarget.style.setProperty('--shift', '0%');
                api?.steer(0);
              }}
            >
              ◀　　　 ▶
            </button>
            <button {...press('KeyS')} title="Hold at rest to reverse">
              {hud?.p.gear === -1 ? 'Reverse' : 'Brake'}
            </button>
            <button className="il-gas" {...press('KeyW')}>
              {hud?.p.gear === -1 ? 'Brake' : 'Gas'}
            </button>
          </div>
        </>
      )}
      {!synthetic && world && (
        <div className="il-osm">
          <a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a>
          <a href="https://opendatacommons.org/licenses/odbl/1-0/">ODbL 1.0</a>
          {microsoft && <a href="https://cdla.dev/permissive-2-0/">Microsoft · CDLA 2.0</a>}
          {satellite && <a href={base + '/world/NOTICE.txt'}>Google Open Buildings · ESA WorldCover</a>}
          {buildingProvider === 'overture' && <a href={base + '/world/NOTICE.txt'}>Overture Maps · Sources</a>}
          {!estimated && (
            <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md">
              DEM · Mapzen Terrain Tiles · USGS · NOAA
            </a>
          )}
        </div>
      )}
      <div className="il-credit" ref={credit} />
      {err && (
        <div role="alert" className="il-error">
          {err}
          <button onClick={() => error('')}>Dismiss</button>
        </div>
      )}
      {(panel || status === 'pause' || status === 'loading') && (
        <div className="il-overlay">
          <section role="dialog" aria-modal="true" aria-label={panel ?? status}>
            {status === 'loading' ? (
              <>
                <h2>Preparing the road</h2>
                <p>{note || 'Loading terrain, colliders and vehicle dynamics…'}</p>
                <button onClick={() => api?.stop()}>Cancel</button>
              </>
            ) : status === 'pause' ? (
              <>
                <h2>Paused</h2>
                {note && <p>{note}</p>}
                {prefs}
                <div className="il-actions">
                  <button className="il-go" onClick={() => api?.pause(false)}>
                    Resume
                  </button>
                  <button onClick={() => api?.reset()}>Reset car</button>
                  <button onClick={() => api?.save()}>Telemetry CSV</button>
                  <button onClick={() => api?.stop()}>Garage</button>
                </div>
              </>
            ) : (
              <>
                <button className="il-x" aria-label="Close" onClick={() => show(null)}>
                  ×
                </button>
                {panel === 'options' ? (
                  <>
                    <h2>Settings</h2>
                    {prefs}
                    <p>Graphics adjust automatically. Physics always runs at 500 Hz.</p>
                    <p>
                      Use WASD, arrow keys, a gamepad or touch. Hold brake at a stop to reverse. Tap the map for
                      directions. C changes the camera, R resets the car and Esc pauses.
                    </p>
                  </>
                ) : panel === 'about' ? (
                  <>
                    <h2>IndoLibre</h2>
                    <p>
                      Independent Cuttack driving project.{' '}
                      <a href="https://librecorsa.org">Powered by LibreCorsa</a> by Alp Yalay and contributors.
                    </p>
                    <p>
                      <a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a>
                      {' · '}<a href="https://opendatacommons.org/licenses/odbl/1-0/">ODbL 1.0</a>.
                      {estimated && <> Historical previews use a road export from{' '}
                        <a href="https://github.com/Almas0596/FLOOD-GIS">FLOOD-GIS</a>. Heights and surrounding
                        buildings are estimates.</>}
                      {synthetic && ' The selected course is fictional.'}
                    </p>
                    {microsoft && (
                      <p>
                        <a href="https://github.com/microsoft/GlobalMLBuildingFootprints">
                          Microsoft Global ML Building Footprints
                        </a>{' '}under{' '}
                        <a href={base + '/world/CDLA-Permissive-2.0.txt'}>CDLA Permissive 2.0</a>.
                        Imagery-derived roofs supplement mapped OSM footprints.
                      </p>
                    )}
                    {satellite && (
                      <p>
                        <a href="https://sites.research.google/gr/open-buildings/">Google Open Buildings v3</a> (ODbL).
                        {' '}© ESA WorldCover project 2021. Contains modified Copernicus Sentinel data (2021),
                        {' '}<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>.
                        Shop signs use mapped names where available. Extra signs are fictional. Most heights and tree positions are estimated.
                      </p>
                    )}
                    {buildingProvider === 'overture' && (
                      <p>Additional building footprints from Overture Maps.{' '}
                        <a href={base + '/world/NOTICE.txt'}>Contributors and licenses</a>
                      </p>
                    )}
                      {!synthetic && !estimated && !packed() && (
                        <p>
                          The derived map database is available under ODbL 1.0.{' '}
                          <a href={base + '/world/' + (roam ? world?.id : 'cuttack') + '/road_graph.json'} download>
                            Download roads, landmarks and terrain
                          </a>
                          {worlds.some(w => w.id === 'cuttack' && !w.estimated) && (
                            <> · <a href={base + '/world/NOTICE.txt'}>Map sources and changes</a></>
                          )}
                        </p>
                      )}
                    <p>
                      Generated vehicle bodies and engine tones by IndoLibre, CC0. Source code under
                      AGPL-3.0-or-later. DEM builds use Mapzen Terrain Tiles, USGS SRTM and GMTED2010, and NOAA
                      ETOPO1.
                    </p>
                    <a
                      href={base + '/source.zip'}
                      download="IndoLibre-Source.zip"
                      onClick={async (e) => {
                        if (!packed()) return;
                        e.preventDefault();
                        const url = URL.createObjectURL(await (await asset('/source.zip')).blob());
                        const a = document.createElement('a');
                        a.href = url;
                        a.download = 'IndoLibre-Source.zip';
                        a.click();
                        setTimeout(() => URL.revokeObjectURL(url), 2000);
                      }}
                    >
                      Download source and notices ↓
                    </a>
                  </>
                ) : (
                  <>
                    <h2>Circuit builder</h2>
                    <p>
                      Describe a route or enter road node IDs in order. Export a request to compile with the local
                      road graph.
                    </p>
                    <label>
                      Route description
                      <textarea value={prompt} onChange={(e) => describe(e.target.value)} />
                    </label>
                    <label>
                      Node IDs, separated by commas
                      <input value={route} placeholder="Optional" onChange={(e) => setRoute(e.target.value)} />
                    </label>
                    <label>
                      Minimum width in metres
                      <input
                        type="number"
                        min="4"
                        max="100"
                        step=".5"
                        value={width}
                        onChange={(e) => setWidth(e.target.value)}
                      />
                    </label>
                    <button
                      className="il-go"
                      onClick={() => {
                        try {
                          downloadCircuitRequest({
                            id: 'my_circuit',
                            prompt,
                            minWidthM: Number(width),
                            waypoints: route
                              .split(',')
                              .map((id) => id.trim())
                              .filter(Boolean),
                          });
                          error('');
                        } catch (e) {
                          error((e as Error).message);
                        }
                      }}
                    >
                      Export request ↓
                    </button>
                    <p>
                      Place the JSON in the repository root and run{' '}
                      <code>npm run circuit -- --request my_circuit.json --light</code>. Rebuild the app to add it
                      to the list.
                    </p>
                  </>
                )}
              </>
            )}
          </section>
        </div>
      )}
    </main>
  );
}
