/**
 * A baked SimHub dash (types.ts) live on a car's screen mesh: the dash's page drawn on a canvas and shown as the
 * emissive map of a copy of the screen's material, on a copy of its geometry with planar UVs (the screen mesh is
 * reused, so no draw call is added). The page keeps its proportions on a screen of another shape, with the dash's
 * background around it.
 *
 * Cost: the bindings run at most 30 times a second on a desktop and 15 on a phone (touch device); the canvas is
 * redrawn and the texture uploaded only when what the page shows has changed (`DashScreenRenderer.evaluate`'s hash).
 * The canvas is at most 1024 px wide on a desktop, 512 on a phone.
 */
import * as THREE from "three";
import type { CarTelemetry } from "@/types/f1";
import { withBasePath } from "@/lib/base-path";
import { HOSTED_CONTENT } from "@/lib/hosted-content";
import { planarUvGeometry } from "../planar-uv";
import { backlit } from "../cabin-backlight";
import { DashEvaluator } from "./evaluate";
import { dashFrame, readDashProp, FUEL_KG_PER_L, type DashFrame } from "./props";
import { DashScreenRenderer, type DashImages } from "./renderer";
import type { BakedDash } from "./types";

export interface LoadedDash {
  dash: BakedDash;
  images: DashImages;
}

const loads = new Map<string, Promise<LoadedDash | null>>();

/**
 * Loads a baked dash (its dash.json URL, site path), its fonts and its images, once per URL. Null when the dash is not
 * on this copy of the site (hosted content missing): the caller keeps the car's own screen. The dashes are other
 * authors' add-ons to a car, so they follow `HOSTED_CONTENT` (hosted-content.ts), not the car list: a build that lists
 * only some hosted cars (the App Store's) never loads one
 */
export function loadBakedDash(url: string): Promise<LoadedDash | null> {
  if (!HOSTED_CONTENT) return Promise.resolve(null);
  let p = loads.get(url);
  if (!p) {
    p = loadOnce(url).catch((e: unknown) => {
      console.warn(`[dash] ${url}: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    });
    loads.set(url, p);
  }
  return p;
}

async function loadOnce(url: string): Promise<LoadedDash | null> {
  if (typeof document === "undefined") return null;
  const res = await fetch(withBasePath(url));
  if (!res.ok) return null;
  const dash = (await res.json()) as BakedDash;
  if (dash.format !== 1 || !Array.isArray(dash.screens) || !dash.screens.length) return null;
  const base = new URL(withBasePath(url), window.location.href);
  await Promise.all(
    dash.fonts.map(async (f) => {
      try {
        const face = new FontFace(f.family, `url(${withBasePath(f.file)})`, { weight: String(f.weight), style: f.italic ? "italic" : "normal" });
        document.fonts.add(await face.load());
      } catch {
        // A font that fails to load draws in the browser's sans-serif
      }
    })
  );
  const images = new Map<string, CanvasImageSource>();
  await Promise.all(
    Object.entries(dash.images).map(async ([key, im]) => {
      const r = await fetch(new URL(im.file, base));
      if (!r.ok) return;
      images.set(key, await createImageBitmap(await r.blob()));
    })
  );
  return { dash, images };
}

/** What the session passes each frame besides the telemetry */
export interface DashExtra {
  deltaMs?: number | null;
}

export interface SimhubDashOptions {
  /** Where the car's shift lights start and its shift point (rpm) */
  revRange: readonly [number, number];
  /** Rev limit (rpm) */
  maxRpm: number;
  /** A phone (touch device): 15 Hz and a smaller canvas */
  phone: boolean;
  /** The screen shown (an index into the baked screens); default the dash's own */
  screen?: number;
  /** How bright the page glows */
  glow?: number;
  /** Borrowing a generic material (not a dedicated screen material): darken its base so sunlight never washes it out */
  darkenBase?: boolean;
}

const DESKTOP_HZ = 30;
const PHONE_HZ = 15;
const DESKTOP_MAX_W = 1024;
const PHONE_MAX_W = 512;
/** Canvas pixels of the dash's background around the page, so the clamped texture edge is the background */
const MARGIN = 2;

/** Tracks fuel used per lap for `DataCorePlugin.Computed.Fuel_LitersPerLap` */
class FuelPerLap {
  private lap = -1;
  private fuelAtStart = 0;
  private run = -1;
  perLapL: number | null = null;

  observe(t: CarTelemetry): void {
    const run = t.runId ?? 0;
    if (run !== this.run) {
      this.run = run;
      this.lap = t.lapCount;
      this.fuelAtStart = t.fuelKg;
      this.perLapL = null;
      return;
    }
    if (t.lapCount !== this.lap) {
      const used = this.fuelAtStart - t.fuelKg;
      // A refuel or a reset reads as no measurement
      if (t.lapCount === this.lap + 1 && used > 0) this.perLapL = used / FUEL_KG_PER_L;
      this.lap = t.lapCount;
      this.fuelAtStart = t.fuelKg;
    }
  }
}

export class SimhubDashScreen {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly texture: THREE.CanvasTexture;
  private readonly material: THREE.MeshStandardMaterial;
  /** Lets the screen's glow go from the cabin's backlight (cabin-backlight.ts) */
  private readonly unlit: () => void;
  private readonly geometry: THREE.BufferGeometry;
  private readonly originalMaterial: THREE.Material | THREE.Material[];
  private readonly originalGeometry: THREE.BufferGeometry;
  private readonly renderer: DashScreenRenderer;
  private readonly evaluator: DashEvaluator;
  private readonly fuel = new FuelPerLap();
  private readonly intervalMs: number;
  private frame: DashFrame | null = null;
  private lastTickMs = -Infinity;
  private shownHash = -1;
  private run = -1;
  /** Redraws, texture uploads, the time spent evaluating + drawing and the canvas width (px), for the perf check */
  readonly stats = { ticks: 0, uploads: 0, evalMs: 0, drawMs: 0, width: 0 };

  /** A dash on `mesh`; null when the mesh has no usable surface or there is no 2D canvas */
  static create(mesh: THREE.Mesh, loaded: LoadedDash, opts: SimhubDashOptions): SimhubDashScreen | null {
    if (typeof document === "undefined" || Array.isArray(mesh.material)) return null;
    const { dash } = loaded;
    const scale = Math.min(1, (opts.phone ? PHONE_MAX_W : DESKTOP_MAX_W) / dash.width);
    const cw = Math.round(dash.width * scale) + 2 * MARGIN;
    const ch = Math.round(dash.height * scale) + 2 * MARGIN;
    const geometry = planarUvGeometry(mesh.geometry, {
      flipX: true,
      map: (u, v, w, h) => {
        // Fit the page in the screen keeping its proportions; outside it the texture's clamped edge (background)
        const k = w / h / (dash.width / dash.height);
        const pu = k > 1 ? 0.5 + (u - 0.5) * k : u;
        const pv = k < 1 ? 0.5 + (v - 0.5) / k : v;
        return [(MARGIN + pu * (cw - 2 * MARGIN)) / cw, (MARGIN + pv * (ch - 2 * MARGIN)) / ch];
      },
    });
    if (!geometry) return null;
    const canvas = document.createElement("canvas");
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) {
      geometry.dispose();
      return null;
    }
    return new SimhubDashScreen(mesh, loaded, opts, canvas, ctx, geometry, scale);
  }

  private constructor(
    private readonly mesh: THREE.Mesh,
    private readonly loaded: LoadedDash,
    private readonly opts: SimhubDashOptions,
    canvas: HTMLCanvasElement,
    ctx: CanvasRenderingContext2D,
    geometry: THREE.BufferGeometry,
    private readonly scale: number
  ) {
    this.canvas = canvas;
    this.stats.width = canvas.width;
    this.ctx = ctx;
    this.geometry = geometry;
    this.intervalMs = 1000 / (opts.phone ? PHONE_HZ : DESKTOP_HZ);
    const { dash } = loaded;
    const screen = opts.screen ?? dash.defaultScreen;
    this.renderer = new DashScreenRenderer(dash, Math.min(dash.screens.length - 1, Math.max(0, screen)));
    this.evaluator = new DashEvaluator(dash.slots, (name) => (this.frame ? readDashProp(this.frame, name) : null));

    // As the steering-wheel screens: a linear-format upload (the sRGB decode happens in the shader), no mipmaps
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.NoColorSpace;
    texture.generateMipmaps = false;
    texture.minFilter = THREE.LinearFilter;
    texture.premultiplyAlpha = true;
    texture.anisotropy = 4;
    this.texture = texture;

    this.originalMaterial = mesh.material;
    this.originalGeometry = mesh.geometry;
    const base = mesh.material as THREE.Material;
    const material = (base as THREE.MeshStandardMaterial).isMeshStandardMaterial
      ? (base as THREE.MeshStandardMaterial).clone()
      : new THREE.MeshStandardMaterial();
    if (opts.darkenBase || material.map) {
      material.name = "wheel_display";
      material.map = null;
      material.color.setRGB(0.02, 0.02, 0.025);
      material.roughness = 0.18;
      material.metalness = 0;
    }
    material.emissive.set(0xffffff);
    material.emissiveMap = texture;
    material.defines = { ...material.defines, DECODE_VIDEO_TEXTURE_EMISSIVE: "" };
    material.needsUpdate = true;
    this.material = material;
    // Its glow in daylight, dimmed at night with the cabin's other screens
    this.unlit = backlit(material, opts.glow ?? 1.6);
    mesh.geometry = geometry;
    mesh.material = material;
    this.paint();
    exposeStats(dash.id, this.stats);
  }

  /** The dash the screen shows */
  get dash(): BakedDash {
    return this.loaded.dash;
  }

  update(t: CarTelemetry, nowMs: number, extra?: DashExtra): void {
    if (nowMs - this.lastTickMs < this.intervalMs && nowMs >= this.lastTickMs) return;
    this.lastTickMs = nowMs;
    const run = t.runId ?? 0;
    if (run !== this.run) {
      this.run = run;
      this.evaluator.reset();
    }
    this.fuel.observe(t);
    this.frame = dashFrame(t, {
      deltaMs: extra?.deltaMs ?? null,
      revRange: this.opts.revRange,
      maxRpm: this.opts.maxRpm,
      fuelPerLapL: this.fuel.perLapL,
      nowMs,
    });
    const t0 = performance.now();
    const hash = this.renderer.evaluate(this.evaluator, nowMs);
    const t1 = performance.now();
    this.stats.ticks++;
    this.stats.evalMs += t1 - t0;
    if (hash === this.shownHash) return;
    this.shownHash = hash;
    this.paint();
    this.stats.drawMs += performance.now() - t1;
  }

  /** Draws the page as last evaluated and flags the texture for upload */
  private paint(): void {
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(this.scale, 0, 0, this.scale, MARGIN, MARGIN);
    if (this.stats.ticks === 0) this.renderer.evaluate(null, 0);
    this.renderer.draw(ctx, this.loaded.images);
    this.texture.needsUpdate = true;
    this.stats.uploads++;
  }

  dispose(): void {
    this.mesh.geometry = this.originalGeometry;
    this.mesh.material = this.originalMaterial;
    this.unlit();
    this.geometry.dispose();
    this.material.dispose();
    this.texture.dispose();
  }
}

/** `?perf=1`: each live dash's counters on `window.__lcDashStats` (by dash id), for the perf check */
function exposeStats(id: string, stats: SimhubDashScreen["stats"]): void {
  if (typeof window === "undefined" || new URLSearchParams(window.location.search).get("perf") !== "1") return;
  const w = window as unknown as { __lcDashStats?: Record<string, SimhubDashScreen["stats"]> };
  (w.__lcDashStats ??= {})[id] = stats;
}

/** The first mesh under `root` drawn in `materialName` (a single-material mesh) */
export function findScreenMesh(root: THREE.Object3D, materialName: string): THREE.Mesh | null {
  let found: THREE.Mesh | null = null;
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!found && m.isMesh && !Array.isArray(m.material) && m.material.name === materialName) found = m;
  });
  return found;
}
