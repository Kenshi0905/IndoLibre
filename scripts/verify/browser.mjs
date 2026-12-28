// SPDX-License-Identifier: AGPL-3.0-or-later
// Run after npm run build:portable. The default mode strictly requires both real circuits and city.
import assert from 'node:assert/strict';
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer, get } from 'node:http';
import { duplexPair } from 'node:stream';
import { extname, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const { values } = parseArgs({
  options: {
    fixture: { type: 'boolean' },
    barabati: { type: 'boolean' },
    district: { type: 'string' },
    dist: { type: 'string', default: 'dist' },
    report: { type: 'string' },
    screenshots: { type: 'string' },
    chrome: { type: 'string' },
    swiftshader: { type: 'boolean' },
    'visual-preview': { type: 'boolean' },
    'drive-checks': { type: 'boolean' },
    landmark: { type: 'string' },
    'local-files': { type: 'boolean' },
  },
});
const root = resolve(values.dist);
const fixture = !!values.fixture;
assert(!(fixture && values.barabati), '--barabati requires real data and cannot be combined with --fixture.');
function json(name) {
  const file = resolve(root, name);
  assert(existsSync(file), 'Missing ' + file + '. Build the requested assets before running this check.');
  return JSON.parse(readFileSync(file, 'utf8'));
}
const preview = !!values['visual-preview'];
const driveChecks = !!values['drive-checks'];
assert(!driveChecks || (preview && !values.district && !values.barabati && !values.landmark),
  '--drive-checks is for the previous city in --visual-preview only');
assert(!values.district || (preview && !values.barabati && ['badambadi', 'park_approach'].includes(values.district)),
  'District samples require --visual-preview');
const world = fixture ? 'test_district' : values.district ?? (values.barabati ? 'barabati_real' : 'cuttack');
assert(!preview || !fixture, 'A visual preview requires a real city or district build');
assert(!values.landmark || preview, 'Use --visual-preview to inspect an alternative landmark');
const manifest = json('world/' + world + '/world_manifest.json');
assert.equal(manifest.synthetic, fixture);
for (const key of ['estimatedElevation', 'estimatedScenery'])
  assert.equal(manifest[key], false, world + ': ' + key);
if (!fixture) {
  for (const key of ['osm', 'dem'])
    assert.match(manifest.sha256?.[key] ?? '', /^[a-f0-9]{64}$/, world + ': ' + key);
}
if (!preview && world === 'cuttack') {
  const { coverage, buildingMerge, navigation } = manifest;
  assert(coverage?.passed && coverage.region === world && coverage.roadKm >= 500 && coverage.buildings >= 40000,
    'Full Cuttack requires 500 km of roads and 40,000 merged building footprints. Use --visual-preview for diagnostics.');
  assert.equal(buildingMerge?.mergedFootprints, coverage.buildings);
  assert(buildingMerge.externalFootprints > 0 && coverage.greenPolygons > 0 && coverage.waterFeatures > 0);
  assert.match(manifest.sha256.buildings, /^[a-f0-9]{64}$/);
  assert.equal(manifest.sha256.buildings, buildingMerge.sha256);
  assert(navigation?.file === 'navigation.bin' && navigation.edges > 0, 'Missing city navigation index');
}
const courses = fixture ? ['cuttack_ring'] : values.barabati || (preview && !driveChecks) ? [] : ['cuttack_city', 'barabati_gp'];
if (fixture && json('tracks/index.json').some((t) => t.id === 'cuttack_city' && /estimated/i.test(t.name)))
  courses.push('cuttack_city');
for (const id of courses) {
  const { metadata } = json('tracks/' + id + '/track_data.json');
  assert.equal(metadata.id, id);
  assert.equal(metadata.synthetic, id === 'cuttack_ring');
  if (!fixture) {
    for (const key of ['estimatedElevation', 'estimatedScenery', 'estimatedNodeIds'])
      assert.equal(metadata.geodata?.[key], false, id + ': ' + key);
    assert.deepEqual(
      metadata.geodata.sha256,
      manifest.sha256,
      id + ' and the city must use the same source data.',
    );
  }
  const laps = json('tracks/' + id + '/rivals.json');
  assert.equal(laps.track, id);
  for (const key of ['road', 'gt3']) assert(laps[key].lapMs > 0 && laps[key].frames.length > 1);
}
const local = !!values['local-files'];
const report = {
  mode: preview ? 'visual-preview' : fixture ? 'fixture' : values.barabati ? 'barabati' : 'real',
  transport: local ? 'HTTP/1.1 over in-process streams via Playwright' : 'HTTP/1.1 over loopback TCP',
  localResponses: 0,
  world,
  courses,
  runs: [],
  errors: [],
};
report.sources = manifest.sha256;
report.navigation = manifest.navigation;
report.buildingMerge = manifest.buildingMerge;
report.coverage = manifest.coverage;
console.log('Checking', report.mode, 'build:', world, ...courses);

// A fresh port and context avoid stale service workers and HTTP caches. Serve
// real bytes with validators so that revalidation and Cache Storage both work.
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.glb': 'model/gltf-binary',
  '.wav': 'audio/wav',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};
function lookup(url, headers) {
  try {
    const path = decodeURIComponent(new URL(url, 'http://localhost/').pathname);
    let file = resolve(root, '.' + (path === '/' ? '/index.html' : path));
    if (!file.startsWith(root + sep)) return { status: 403 };
    // Next static exports emit /play as play.html. Match the host's clean
    // URLs for pages only. Missing assets and unknown routes remain a 404.
    if (!extname(file) && existsSync(file + '.html')) file += '.html';
    const stat = statSync(file);
    if (!stat.isFile()) return { status: 404 };
    const etag = '"' + stat.size + '-' + stat.mtimeMs + '"';
    if (headers['if-none-match'] === etag) return { status: 304, headers: { ETag: etag } };
    return {
      status: 200,
      path: file,
      headers: {
        'Content-Type': types[extname(file)] ?? 'application/octet-stream',
        'Content-Length': String(stat.size),
        ETag: etag,
        'Cache-Control': 'no-cache',
      },
    };
  } catch {
    return { status: 404 };
  }
}
let offline = false;
const server = createServer((req, res) => {
  const { status, path, headers } = lookup(req.url, req.headers);
  res.writeHead(status, headers);
  if (path)
    createReadStream(path)
      .on('error', (e) => res.destroy(e))
      .pipe(res);
  else res.end();
});
if (!local) await new Promise((done, fail) => server.once('error', fail).listen(0, '127.0.0.1', done));
const origin = 'http://127.0.0.1:' + (local ? 4173 : server.address().port);

// Use the same HTTP server (status, headers, body streaming and MIME types)
// on machines without a loopback interface. No external requests are forwarded.
async function serveLocal(route) {
  const req = route.request();
  const url = new URL(req.url());
  if (offline || url.origin !== origin || req.method() !== 'GET') return route.abort('internetdisconnected');
  const response = await new Promise((done, fail) => {
    get(url, {
      headers: { ...req.headers(), connection: 'close' },
      createConnection() {
        const [client, serverStream] = duplexPair();
        server.emit('connection', serverStream);
        return client;
      },
    }, done).once('error', fail);
  });
  const chunks = [];
  for await (const bytes of response) chunks.push(bytes);
  const headers = { ...response.headers };
  delete headers.connection;
  delete headers['transfer-encoding'];
  const body = Buffer.concat(chunks);
  if (headers['content-length']) assert.equal(body.length, Number(headers['content-length']));
  report.localResponses++;
  return route.fulfill({ status: response.statusCode, headers, body });
}
const executablePath =
  values.chrome ??
  process.env.CHROME_PATH ??
  [
    chromium.executablePath(),
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/chromium',
    '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].find(existsSync);

// Inspect the actual WebGL back buffer while it is still valid. Don't enable
// preserveDrawingBuffer (which changes rendering cost) or inspect the HTML HUD instead.
function observeFrames() {
  const sampler = document.createElement('canvas');
  sampler.width = 160;
  sampler.height = 90;
  const ctx = sampler.getContext('2d', { willReadFrequently: true });
  document.addEventListener(
    'indolibre:frame',
    ({ target, detail }) => {
      const { inspectCity, ...frame } = detail;
      window.frameInfo = frame;
      if (frame.pose.tick > 0 && !frame.pose.waiting) window.firstPose ??= frame.pose;
      window.inspectCity = inspectCity;
      if (!window.capture) return;
      const gl = target.getContext('webgl2');
      if (!window.gpuName) {
        const debug = gl.getExtension('WEBGL_debug_renderer_info');
        window.gpuName = gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER);
      }
      ctx.drawImage(target, 0, 0, sampler.width, sampler.height);
      const data = ctx.getImageData(0, 0, sampler.width, sampler.height).data;
      const colors = new Set();
      let hash = 0,
        red = 0,
        green = 0,
        blue = 0,
        upperBand = 0,
        cyan = 0,
        pink = 0;
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i],
          g = data[i + 1],
          b = data[i + 2];
        if (g > r + 60 && b > r + 60) cyan++;
        if (r > g + 60 && b > g + 40) pink++;
        red += r;
        green += g;
        blue += b;
        if (i < data.length / 5) upperBand += r * .2126 + g * .7152 + b * .0722;
        const rgb = (r << 16) | (g << 8) | b;
        colors.add(rgb);
        hash = Math.imul(hash ^ rgb, 16777619);
      }
      const n = data.length / 4;
      window.capture({
        gpu: window.gpuName,
        meanRGB: [red / n, green / n, blue / n],
        luminance: (red * 0.2126 + green * 0.7152 + blue * 0.0722) / n,
        upperBandLuminance: upperBand / (n / 5),
        width: target.width,
        height: target.height,
        webgl2: gl instanceof WebGL2RenderingContext,
        glError: gl.getError(),
        colors: colors.size,
        hash,
        cyan,
        pink,
      });
      window.capture = null;
    },
    true,
  );
}

// Measure the interval between actual drawn frames. No screenshots, WebGL
// readbacks, synthetic timestamps or polling during the sampling window.
async function framePacing(page, duration = 3000) {
  const stats = await page.evaluate((duration) => new Promise((done, fail) => {
    const intervals = [], plans = [];
    const warm = performance.now() + 600;
    let first, prev, startPose, held = 0;
    const deadline = setTimeout(() => {
      document.removeEventListener('indolibre:frame', frame, true);
      fail(Error('Rendered frame sampling timed out'));
    }, duration + 10000);
    function frame({ detail: { pose, quality, draws } }) {
      const t = performance.now();
      if (t < warm) return;
      if (!startPose) {
        startPose = pose;
        first = t;
      } else {
        intervals.push(t - prev);
      }
      prev = t;
      if (pose.waiting) held++;
      const { tileRadius, lodBias, propDensity, shadows, pixelRatio, reflections, bloom, msaa } = quality;
      const previous = plans.at(-1);
      if (!previous || previous.tileRadius !== tileRadius || previous.lodBias !== lodBias ||
          previous.reflections !== reflections || previous.bloom !== bloom || previous.msaa !== msaa ||
          previous.propDensity !== propDensity || previous.pixelRatio !== pixelRatio || previous.shadows !== shadows) {
        plans.push({ atMs: t - first, tileRadius, lodBias, propDensity, shadows, pixelRatio, reflections, bloom, msaa, draws });
      }
      if (t - first < duration) return;
      clearTimeout(deadline);
      document.removeEventListener('indolibre:frame', frame, true);
      intervals.sort((a, b) => a - b);
      const percentile = p => +intervals[Math.ceil(p * intervals.length) - 1].toFixed(2);
      done({
        intervals: intervals.length,
        durationMs: +(t - first).toFixed(1),
        fps: +(intervals.length * 1000 / (t - first)).toFixed(2),
        p50Ms: percentile(.50),
        p90Ms: percentile(.90),
        p95Ms: percentile(.95),
        p99Ms: percentile(.99),
        maxMs: percentile(1),
        over50Ms: intervals.filter(v => v > 50).length,
        over100Ms: intervals.filter(v => v > 100).length,
        distanceM: Math.hypot(pose.x - startPose.x, pose.z - startPose.z),
        ticks: pose.tick - startPose.tick,
        waiting: held,
        plans,
      });
    }
    document.addEventListener('indolibre:frame', frame, true);
  }), duration);
  assert(stats.intervals > 1 && stats.ticks > 0 && !stats.waiting, JSON.stringify(stats));
  assert(stats.plans.every(p => p.tileRadius >= 1 && p.pixelRatio > 0 && p.draws > 1), JSON.stringify(stats.plans));
  console.log('Rendered', stats.fps, 'fps, p95', stats.p95Ms, 'ms, max', stats.maxMs, 'ms');
  stats.hardware = !values.swiftshader && !!report.gpu &&
    !/swiftshader|software|llvmpipe|basic render|softpipe|\bwarp\b|^WebKit WebGL$/i.test(report.gpu);
  // Software GL remains useful for correctness, but cannot establish a
  // hardware frame budget. Require sustained 30 fps and p95 <= 50 ms on GPU.
  stats.pacingPass = stats.fps >= 30 && stats.p95Ms <= 50;
  return stats;
}
async function pixels(page) {
  const data = await page.evaluate(
    () =>
      new Promise((done, fail) => {
        const timer = setTimeout(() => fail(Error('No rendered frame after 15s')), 15000);
        window.capture = (info) => {
          clearTimeout(timer);
          done(info);
        };
      }),
  );
  assert(
    data.webgl2 && data.glError === 0 && data.width > 0 && data.height > 0 && data.colors > 64,
    JSON.stringify(data),
  );
  return data;
}
async function credits(page, synthetic) {
  const badge = page.locator('.il-osm');
  if (synthetic) return assert.equal(await badge.count(), 0);
  const text = await badge.innerText();
  assert.match(text, /© OpenStreetMap contributors/);
  assert.match(text, /ODbL 1\.0/);
  if (!fixture) assert.match(text, /DEM.*Mapzen Terrain Tiles.*USGS.*NOAA/);
  assert(
    await badge.evaluate((el) =>
      [...el.querySelectorAll('a')].every((a) => {
        const b = a.getBoundingClientRect();
        return b.width && b.height && document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2) === a;
      }),
    ),
    'Attribution is clipped or obscured',
  );
  return text;
}
async function drive(page, area, car, trial) {
  console.log('Starting', trial ? 'trial' : 'roam', area, car);
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button(trial ? 'Time trial' : 'Free roam').click();
  await page.getByRole('combobox', { name: trial ? 'Street circuit' : 'Drive area' }).selectOption(area);
  const current = (await page.locator('.il-cars strong').innerText()).includes('GT3') ? 'lc-gt3' : 'liana';
  if (current !== car) await button('Next car').click();
  await page.evaluate(() => {
    window.frameInfo = null;
  });
  await button(trial ? 'Start trial' : 'Start driving').click();
  await page.waitForFunction(
    ([area, car, trial]) => {
      const f = window.frameInfo;
      if (!f || f.area !== area || f.car !== car || f.pose.waiting || f.pose.tick < 10) return false;
      if (trial)
        return (
          f.overlay?.road.draws &&
          f.overlay?.wall.draws &&
          document.querySelector('.il-timer')?.textContent.includes('AI ghost')
        );
      const colliders = f.tiles.filter((p) => p.endsWith('/collider'));
      return colliders.filter((id) => f.tiles.some((key) => key.startsWith(id.split('/')[0] + '/lod'))).length > 1;
    },
    [area, car, trial],
  );
  const attribution = await credits(page, area === 'test_district' || area === 'cuttack_ring');
  if (world === 'cuttack' && manifest.buildingMerge?.provider === 'microsoft') {
    assert.match(attribution, /Microsoft/);
    assert.match(attribution, /CDLA/);
  }
  const before = await pixels(page);
  report.gpu = before.gpu;
  // Wait for the actual launch neighborhood and sky shaders before attempting
  // to drive straight. The worker can otherwise outpace a cold shader compile.
  if (!trial) {
    await page.keyboard.down('Space');
    await page.waitForFunction(() => {
      const f = window.frameInfo;
      return f.stream.pending === 0 && f.stream.wanted === f.tiles.length &&
        (!f.lighting.hdrAvailable || !f.quality.reflections || f.lighting.environment === 'pmrem');
    });
    await page.keyboard.up('Space');
  }
  const start = await page.evaluate(() => window.frameInfo.pose);
  assert.equal(start.lostContactTicks, 0, 'Lost wheel contact before starting the drive');
  assert.equal(start.nonRoadTicks, 0, 'Launch is not on the drivable surface');
  console.log('Drive start at tick', start.tick, 'speed', start.speedKmh.toFixed(1));
  const meter = page.getByRole('meter', { name: 'Engine RPM' });
  const idle = Number(await meter.getAttribute('aria-valuenow'));
  let hud;
  await page.keyboard.down('w');
  try {
    const moving = await page.waitForFunction(
      ([idle, start]) => {
        const p = window.frameInfo.pose;
        const rpm = Number(document.querySelector('[role=meter]')?.getAttribute('aria-valuenow'));
        const speedKmh = Number(document.querySelector('.il-dial strong')?.textContent);
        return (
          !p.waiting &&
          p.speedKmh > 5 &&
          Math.hypot(p.x - start.x, p.z - start.z) > 1 &&
          speedKmh > 5 &&
          rpm > idle + 50 && { rpm, speedKmh }
        );
      },
      [idle, start],
      { timeout: 15000 },
    );
    hud = await moving.jsonValue();
    await moving.dispose();
  } finally {
    await page.keyboard.up('w');
  }
  console.log('Accelerated to',hud.speedKmh,'km/h at',hud.rpm,'RPM');
  const after = await pixels(page);
  assert.notEqual(before.hash, after.hash, 'Driving did not change rendered pixels');
  const pacing = !trial && world === 'cuttack' ? await framePacing(page) : undefined;
  if (pacing) assert(pacing.distanceM > 1, 'Frame samples must include a moving car');
  if (values.screenshots) {
    mkdirSync(values.screenshots, { recursive: true });
    await page.screenshot({ path: resolve(values.screenshots, area + '-' + car + '.png') });
  }
  const { pose, tiles, stream, memory, overlay, quality, draws, origin } = await page.evaluate(() => window.frameInfo);
  assert(draws > 1 && quality.tileRadius >= 1 && quality.pixelRatio > 0);
  assert(origin.errorM < 1e-6 && Math.hypot(pose.x - origin.x, pose.z - origin.z) < 2000, JSON.stringify(origin));
  assert.equal(pose.groundedWheels, 4);
  assert.equal(pose.lostContactTicks, 0);
  assert.equal(pose.nonRoadTicks, 0);
  assert.equal(await page.locator('.il-dial').getAttribute('data-car'), car);
  if (trial) {
    for (const layer of [overlay.road, overlay.wall]) {
      assert(layer.triangles > 0 && layer.draws > 0 && layer.samples > 0);
      assert(Number.isFinite(layer.maxErrorM) && layer.maxErrorM < 0.1, JSON.stringify(layer));
    }
    assert(before.cyan > 20 && before.pink > 5, 'Road and wall overlay colors missing: ' + JSON.stringify(before));
  }
  const run = {
    area,
    car,
    hud,
    origin,
    speedKmh: pose.speedKmh,
    rpm: pose.rpm,
    idle,
    tick: pose.tick,
    groundedWheels: pose.groundedWheels,
    lostContactTicks: pose.lostContactTicks,
    nonRoadTicks: pose.nonRoadTicks,
    mounted: tiles?.length,
    stream,
    memory,
    tileRadius: quality.tileRadius,
    overlay,
    draws,
    pacing,
    before,
    after,
    attribution,
  };
  report.runs.push(run);
  console.log('Verified', area, car, Math.round(pose.speedKmh), 'km/h,', Math.round(pose.rpm), 'rpm');
  await page.keyboard.press('Escape');
  await button('Garage').click();
}

// Run the lighting comparison at a separate survey point. Default spawn,
// service-worker checks, street circuit and keyboard drives remain independent.
async function verifyStreetscape(page, landmark, hours) {
  assert(Object.hasOwn(manifest.landmarks ?? {}, landmark), 'Missing audited launch for ' + landmark);
  const spawn = manifest.landmarks[landmark];
  const inner = Object.entries(manifest.tiles).filter(([, tile]) =>
    Math.abs(tile.x - Math.floor(spawn.x / 500)) <= 1 &&
    Math.abs(tile.z - Math.floor(spawn.z / 500)) <= 1).map(([id]) => id);
  assert(inner.length >= (world === 'cuttack' ? 9 : 4), 'Missing spawn neighborhood: ' + landmark);
  const route = '/?diagnostics=1&landmark=' + encodeURIComponent(landmark);
  const viewport = { width: 1920, height: 1080 };
  const shots = {};
  const survey = { landmark, spawn, route, viewport, shots };
  if (hours) report.landmarks[landmark] = survey;
  else report.streetscape = survey;
  await page.setViewportSize(viewport);
  await page.goto(origin + route);
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('Start driving').waitFor();
  await button('Free roam').click();
  await page.getByRole('combobox', { name: 'Drive area' }).selectOption(world);
  await button('Start driving').click();
  await page.waitForFunction(() => window.frameInfo?.pose.tick > 0);
  // The park approach has a real DEM slope. Use the same handbrake control
  // as a player so the lighting comparison stays at the original location.
  await page.keyboard.down('Space');
  await page.waitForFunction(([world, inner]) => {
    const f = window.frameInfo;
    if (f?.area !== world || f.pose.waiting || f.pose.tick < 500) return false;
    return inner.every(id => f.tiles.includes(id + '/collider') &&
      ['lod0','lod1','lod2'].some(kind => f.tiles.includes(id + '/' + kind))) &&
      f.stream.pending === 0 && f.tiles.length === f.stream.wanted;
  }, [world, inner]);
  report.gpu = (await pixels(page)).gpu;
  await page.waitForFunction(() => {
    const lighting = window.frameInfo.lighting;
    return (lighting.skyQuality ?? lighting.preset) === 'low' ||
      (!lighting.hdrAvailable || lighting.physical) && lighting.clouds;
  });
  const start = await page.evaluate(() => ({ pose: window.firstPose, lighting: window.frameInfo.lighting }));
  assert(Math.hypot(start.pose.x - spawn.x, start.pose.z - spawn.z) < 2,
    'The streetscape comparison did not launch at the selected OSM point');
  assert.equal(start.lighting?.timeOfDay, 'noon');
  survey.attribution = await credits(page, false);
  survey.preset = start.lighting.hdrAvailable ? 'high' : 'auto';
  const choices = [
    ['morning', 'Morning'], ['noon', 'Noon'], ['golden', 'Golden Hour'], ['night', 'Night'],
  ].filter(([id]) => !hours || hours.includes(id));
  for (const [id, label] of choices) {
    console.log('Inspecting', label, 'at', landmark);
    await page.keyboard.press('Escape');
    await page.keyboard.up('Space');
    if (id === choices[0][0]) {
      const settings = page.getByRole('combobox', { name: 'Graphics quality' });
      await settings.selectOption(survey.preset);
      assert.equal(await settings.inputValue(), survey.preset);
    }
    const panel = page.getByRole('group', { name: 'Time of day' });
    const option = panel.getByRole('button', { name: label, exact: true });
    await option.click();
    assert.equal(await option.getAttribute('aria-pressed'), 'true');
    assert.equal(await panel.locator('[aria-pressed=true]').count(), 1);
    // Use the player's normal reset for identical launch points even when
    // loading the first batch of physical-sky tables took several seconds.
    const previousTick = await page.evaluate(() => window.frameInfo.pose.tick);
    await button('Reset car').click();
    await page.keyboard.down('Space');
    await page.waitForFunction(([id, previousTick]) => {
      const f = window.frameInfo;
      return f.lighting?.timeOfDay === id && !f.pose.waiting && f.pose.tick > previousTick + 50 &&
        f.stream.pending === 0 && f.tiles.length === f.stream.wanted &&
        (f.lighting.environment !== 'pmrem' || f.lighting.environmentTime === id);
    }, [id, previousTick]);
    if (survey.preset === 'high' && id === choices[0][0]) {
      const hd = await page.evaluate(() => window.frameInfo.lighting);
      assert.equal(hd.preset, 'high');
      assert(hd.physical && hd.hdr && hd.bloom && hd.shadowSize > 0 && hd.environment === 'pmrem',
        'High preset did not render HDR, bloom, shadows and PMREM: ' + JSON.stringify(hd));
      survey.high = hd;
    }
    await page.mouse.move(1, 1);
    const pacing = await framePacing(page);
    await page.waitForFunction(() => {
      const { stream, tiles } = window.frameInfo;
      return stream.pending === 0 && stream.retry === 0 && tiles.length === stream.wanted;
    });
    const image = await pixels(page);
    report.gpu = image.gpu;
    const { frame, geometry } = await page.evaluate(() => ({
      frame: window.frameInfo, geometry: window.inspectCity(),
    }));
    const { pose, lighting, origin: offset, car, stream, memory, tiles, quality } = frame;
    const prefix = hours || values.landmark || values.barabati || values.district ? landmark.replaceAll('_', '-') : 'cuttack';
    const file = prefix + '-' + label.toLowerCase().replace(' ', '-') + '.png';
    const lod0 = tiles.filter(t => t.endsWith('/lod0')).length;
    const lod1 = tiles.filter(t => t.endsWith('/lod1')).length;
    const lod2 = tiles.filter(t => t.endsWith('/lod2')).length;
    shots[id] = { file, image, car, lighting, geometry, pacing, memory, quality, stream, lod0, lod1, lod2,
      position: { x: pose.x, y: pose.y, z: pose.z }, tick: pose.tick,
      groundedWheels: pose.groundedWheels, lostContactTicks: pose.lostContactTicks,
      nonRoadTicks: pose.nonRoadTicks, rebaseErrorM: offset.errorM };
    if (values.screenshots) {
      mkdirSync(values.screenshots, { recursive: true });
      const png = await page.screenshot({ path: resolve(values.screenshots, file) });
      assert.equal(png.readUInt32BE(16), viewport.width);
      assert.equal(png.readUInt32BE(20), viewport.height);
      const { createHash } = await import('node:crypto');
      shots[id].pngSha256 = createHash('sha256').update(png).digest('hex');
    }
    assert.equal(stream.pending, 0);
    assert.equal(stream.retry, 0);
    assert(lod0 > 0 && lod0 + lod1 + lod2 >= inner.length);
    assert(tiles.includes('tile_' + Math.floor(pose.x / 500) + '_' + Math.floor(pose.z / 500) + '/lod0'));
    assert(geometry.roads > 0, 'No street surfaces in the camera frustum at ' + landmark);
    assert(lighting.fogDensity > 0 && lighting.toneMapping === 'ACES');
    if (lighting.environment === 'pmrem') assert.equal(lighting.environmentTime, id);
    if (lighting.hdr) {
      assert.equal(lighting.bloom, quality.bloom);
      if (quality.reflections) assert.equal(lighting.environment, 'pmrem');
    }
    assert.equal(pose.groundedWheels, 4);
    assert.equal(pose.lostContactTicks, 0);
    assert.equal(pose.nonRoadTicks, 0);
    assert(Math.hypot(pose.x - spawn.x, pose.z - spawn.z) < 2, 'Vehicle rolled away from comparison site');
    assert(offset.errorM < 1e-6);
    assert.equal(lighting.timeOfDay, id);
    assert(Number.isFinite(lighting.sunElevation));
    assert.equal(typeof lighting.clouds, 'boolean');
    if ((lighting.skyQuality ?? lighting.preset) !== 'low') {
      assert((!lighting.hdrAvailable || lighting.physical) && lighting.clouds,
        'Atmosphere or cloud layer did not render on ' + lighting.preset);
    }
  }
  // Keep all four screenshots if the selected survey location or its
  // lighting is wrong. A visually blank map must not pass on frame count.
  const { noon, golden, night } = shots;
  if (landmark === 'green_corridor')
    assert(noon.geometry.trees > 0 && noon.geometry.greenSurfaces > 0 && noon.geometry.facades > 0,
      'The survey view must frame instanced trees, green ground and real facades: ' + JSON.stringify(noon.geometry));
  if (landmark === 'badambadi' && manifest.buildingMerge)
    assert(noon.geometry.buildings > 0 && noon.geometry.nearbyBuildings >= 10,
      'Central Cuttack is missing mapped buildings: ' + JSON.stringify(noon.geometry));
  assert.equal(new Set(Object.values(shots).map(s => s.image.hash)).size, choices.length);
  if (noon && night) {
    assert.equal(noon.lighting.headlights, false);
    assert.equal(night.lighting.headlights, true);
    assert(night.lighting.windows > 0 && night.lighting.lamps > 0, 'Missing emissive windows or streetlights');
    assert(night.image.luminance < noon.image.luminance * .8, 'Night scene stayed too bright');
    assert(night.image.upperBandLuminance < noon.image.upperBandLuminance * .7, 'Night sky stayed too bright');
  }
  if (noon && golden && night) {
    assert(noon.lighting.sunElevation > golden.lighting.sunElevation &&
      golden.lighting.sunElevation > night.lighting.sunElevation, 'Sun elevation did not follow the selected time');
    const warmth = s => s.image.meanRGB[0] - s.image.meanRGB[2];
    assert(warmth(golden) > warmth(noon) + 3, 'Golden Hour did not warm the rendered scene');
  }
  await page.keyboard.press('Escape');
  await page.keyboard.up('Space');
  await button('Garage').click();
}

// Replay fixed frame intervals in a separate instance of the same governor
// in Chromium. Hardware throughput is nondeterministic, so don't require a fast
// machine to naturally miss its frame target. Never patch RAF or worker clocks.
async function verifyQuality(page) {
  const { outputFiles } = await build({
    entryPoints: ['src/lib/world/quality.ts'],
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'QualityProbe',
    platform: 'browser',
  });
  await page.addScriptTag({ content: outputFiles[0].text });
  const result = await page.evaluate(() => {
    const q = new window.QualityProbe.WorldQuality({ touch: false, weakGpu: false, effects: ['shadows'] });
    for (let t = 0; t < 2000; t += 16) q.frame(t, false);
    const initial = q.plan.tileRadius;
    for (let t = 2000; t < 100000; t += 40) q.frame(t, true, 2);
    const overloaded = q.plan.tileRadius;
    for (let t = 100000; t < 260000; t += 16) q.frame(t, true, 2);
    return { initial, overloaded, recovered: q.plan.tileRadius };
  });
  assert(result.overloaded < result.initial && result.recovered === result.initial, JSON.stringify(result));
  return result;
}
async function verifyCache(page, context) {
  const spawn = manifest.spawn;
  const tile = manifest.tiles['tile_' + Math.floor(spawn.x / 500) + '_' + Math.floor(spawn.z / 500)];
  const required = [
    '/world/' + world + '/world_manifest.json',
    '/world/' + world + '/' + tile.collider,
    '/world/' + world + '/' + tile.lod0,
    ...(manifest.navigation ? ['/world/' + world + '/' + manifest.navigation.file] : []),
    ...(!fixture ? ['/surface/cuttack/asphalt-albedo.webp', '/surface/cuttack/asphalt-nre.webp'] : []),
    '/cars/liana/model/liana.glb',
    '/cars/lc-gt3/model/lc-gt3.glb',
    ...courses.map((id) => '/tracks/' + id + '/rivals.json'),
  ];
  await page.evaluate(async (paths) => {
    const cache = await caches.open('librecorsa-files-v1');
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const hits = await Promise.all(paths.map((p) => cache.match(p)));
      if ((await caches.match('/__librecorsa-shell-complete')) && hits.every(Boolean)) return;
      await new Promise((done) => setTimeout(done, 100));
    }
    throw Error('Missing shell or assets in Cache Storage');
  }, required);
  if (local) await context.unrouteAll({ behavior: 'wait' });
  const fromWorker = new Set();
  const served = (response) => {
    if (response.fromServiceWorker()) fromWorker.add(new URL(response.url()).pathname);
  };
  page.on('response', served);
  offline = true;
  await context.setOffline(true);
  try {
    const responses = await page.evaluate(
      async (paths) =>
        Promise.all(
          paths.map(async (p) => {
            const res = await fetch(p);
            const bytes = await res.arrayBuffer();
            const hash = await crypto.subtle.digest('SHA-256', bytes);
            return {
              path: p,
              ok: res.ok,
              sha256: [...new Uint8Array(hash)].map((n) => n.toString(16).padStart(2, '0')).join(''),
            };
          }),
        ),
      required,
    );
    const { createHash } = await import('node:crypto');
    for (const item of responses) {
      assert(item.ok, 'Offline fetch failed for ' + item.path);
      assert(fromWorker.has(item.path), 'Missing service worker response for ' + item.path);
      assert.equal(
        item.sha256,
        createHash('sha256')
          .update(readFileSync(root + item.path))
          .digest('hex'),
        item.path,
      );
    }
    return responses;
  } finally {
    page.off('response', served);
    offline = false;
    await context.setOffline(false);
  }
}

let browser, page;
try {
  browser = await chromium.launch({
    headless: true,
    executablePath,
    // Exercise the device's native graphics stack when available. Software
    // rasterization remains an explicit compatibility path for GPU-less CI.
    args: values.swiftshader ? ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] : [],
  });
  report.chromium = browser.version();
  const context = await browser.newContext({ viewport: { width: 960, height: 600 }, serviceWorkers: 'allow' });
  // On hosts that block loopback sockets, route only local build resources
  // over Playwright's pipe. The same service worker and dedicated physics
  // workers run in Chromium. Refuse to serve anything during offline replay.
  if (local) await context.route('**/*', serveLocal);
  const error = (msg) => {
    report.errors.push(msg);
    console.error(msg);
  };
  context.on('response', (res) => {
    if (res.status() >= 400) error(res.status() + ' ' + res.url());
  });
  context.on('requestfailed', (req) => {
    const reason = req.failure()?.errorText;
    if (reason !== 'net::ERR_ABORTED') error(reason + ' ' + req.url());
  });
  context.on('console', (msg) => {
    if (msg.type() === 'error' ||
      (msg.type() === 'warning' && /GL_INVALID|failed to (?:compile|link)|shader error|context lost/i.test(msg.text())))
      error(msg.text());
  });
  page = await context.newPage();
  page.setDefaultTimeout(45000);
  page.on('pageerror', (e) => error(e.stack ?? e.message));
  page.on('crash', () => error('Renderer crashed'));
  await page.addInitScript(observeFrames);
  await page.goto(origin + '/?colliders=1&diagnostics=1');
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  await page.reload();
  await page.locator('.il-go:enabled').waitFor();
  if (!preview || driveChecks) {
    for (const car of ['liana', 'lc-gt3']) await drive(page, world, car, false);
    for (const [i, course] of courses.entries()) await drive(page, course, i % 2 ? 'liana' : 'lc-gt3', true);
  }
  if (values.district) {
    await verifyStreetscape(page, values.landmark ?? (values.district === 'badambadi' ? 'badambadi' : 'green_corridor'));
  } else if (values.barabati && preview) {
    await verifyStreetscape(page, values.landmark ?? 'barabati_stadium');
  } else if (world === 'cuttack' && !driveChecks) {
    await verifyStreetscape(page, values.landmark ?? 'green_corridor');
    if (!values.landmark) {
      report.landmarks = {};
      await verifyStreetscape(page, 'barabati_stadium', ['noon']);
      await verifyStreetscape(page, 'mahanadi_ring_road', ['golden']);
      await verifyStreetscape(page, 'badambadi', ['noon', 'night']);
    }
  }
  report.qualityReplay = await verifyQuality(page);
  report.offline = preview && !driveChecks ? [] : await verifyCache(page, context);
  if (local) assert(report.localResponses > 0);
  assert.deepEqual(report.errors, []);
  const surveys = [report.streetscape, ...Object.values(report.landmarks ?? {})].filter(Boolean);
  const timings = [...report.runs, ...surveys.flatMap(s => Object.values(s.shots))].map(s => s.pacing).filter(Boolean);
  report.timedHardwareWindows = timings.filter(s => s.hardware).length;
  for (const timing of timings) {
    if (timing.hardware)
      assert(timing.pacingPass, 'GPU pacing fell below 30 fps or exceeded 50 ms p95: ' + JSON.stringify(timing));
  }
  console.log(
    'PASS',
    report.mode,
    report.runs.length,
    'drives, 0 browser errors,',
    report.offline.length,
    'offline hashes',
    report.qualityReplay,
  );
  if (preview) report.previewPassed = true;
  else report.passed = true;
} catch (e) {
  report.passed = false;
  report.errors.push(e.message);
  if (page && !page.isClosed())
    console.error(
      await page
        .evaluate(() => ({
          alert: document.querySelector('[role=alert]')?.textContent,
          status: document.querySelector('.il-top')?.textContent,
          dialog: document.querySelector('[role=dialog]')?.textContent,
          frame: window.frameInfo,
        }))
        .catch(() => 'Page not available'),
    );
  throw e;
} finally {
  await browser?.close();
  if (server.listening) server.close();
  if (values.report) writeFileSync(values.report, JSON.stringify(report, null, 2) + '\n');
}
