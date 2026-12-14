/**
 * Car screens that show a baked SimHub dash (display.ts) once it has loaded:
 *   - `LazyDashScreen`: a dash on a car's own screen mesh (the BMW M6 GT3's dash LCD); until the dash loads, and on a
 *     copy without the hosted dash, the model's own picture of a screen stays
 *   - `F1WheelScreen`: the LC26's and LC25's wheel screen (`INT_DISPLAY`), either the game's own page
 *     (`SteeringWheelDisplay`) or a dash the player picked in the settings, switched live
 */
import type * as THREE from "three";
import type { CarTelemetry } from "@/types/f1";
import { isTouchDevice } from "@/lib/input/touch-input";
import { SteeringWheelDisplay } from "../steering-display";
import { findScreenMesh, loadBakedDash, SimhubDashScreen, type DashExtra } from "./display";
import { F1_WHEEL_DASH_URLS, type F1WheelScreenChoice } from "./choices";

export interface DashScreenSpec {
  /** dash.json, site path */
  url: string;
  /** The screen mesh's material */
  material: string;
  /** Where the car's shift lights start and its shift point (rpm) */
  revRange: readonly [number, number];
  /** Rev limit (rpm) */
  maxRpm: number;
  glow?: number;
}

export class LazyDashScreen {
  private screen: SimhubDashScreen | null = null;
  private disposed = false;

  constructor(root: THREE.Object3D, spec: DashScreenSpec) {
    void loadBakedDash(spec.url).then((loaded) => {
      if (this.disposed || !loaded) return;
      const mesh = findScreenMesh(root, spec.material);
      if (!mesh) return;
      this.screen = SimhubDashScreen.create(mesh, loaded, {
        revRange: spec.revRange,
        maxRpm: spec.maxRpm,
        phone: isTouchDevice(),
        glow: spec.glow,
      });
    });
  }

  /** The dash on screen, once loaded */
  get live(): SimhubDashScreen | null {
    return this.screen;
  }

  update(t: CarTelemetry, nowMs: number, extra?: DashExtra): void {
    this.screen?.update(t, nowMs, extra);
  }

  dispose(): void {
    this.disposed = true;
    this.screen?.dispose();
    this.screen = null;
  }
}

const F1_SCREEN_MATERIAL = "INT_DISPLAY";

export class F1WheelScreen {
  private standard: SteeringWheelDisplay | null;
  private dash: SimhubDashScreen | null = null;
  private choice: F1WheelScreenChoice = "standard";
  private disposed = false;
  /** The last picked page's swap (a baked dash's load), for `ready` */
  private pending: Promise<void> = Promise.resolve();

  constructor(
    private readonly steerBase: THREE.Object3D,
    private readonly opts: { revRange: readonly [number, number]; maxRpm: number }
  ) {
    this.standard = new SteeringWheelDisplay(steerBase);
  }

  /** The wheel has a screen */
  get found(): boolean {
    return this.dash !== null || this.standard?.found === true;
  }

  /** The dash on screen, when a baked one is */
  get live(): SimhubDashScreen | null {
    return this.dash;
  }

  /**
   * Resolves once the picked page is on the screen (a baked dash loaded and swapped in, or given up on), at most
   * `timeoutMs` later: the loading's warm-up waits for it, so the dash's screen material is compiled with the rest
   * rather than by its first draw after Drive
   */
  ready(timeoutMs = 4000): Promise<void> {
    return Promise.race([this.pending, new Promise<void>((resolve) => window.setTimeout(resolve, timeoutMs))]);
  }

  /** Shows the page the player picked; a baked dash takes over once it has loaded (the game's page until then) */
  setChoice(choice: F1WheelScreenChoice): void {
    if (choice === this.choice || this.disposed) return;
    this.choice = choice;
    if (choice === "standard") {
      this.dash?.dispose();
      this.dash = null;
      this.standard ??= new SteeringWheelDisplay(this.steerBase);
      this.pending = Promise.resolve();
      return;
    }
    this.pending = loadBakedDash(F1_WHEEL_DASH_URLS[choice])
      .then((loaded) => {
        if (this.disposed || this.choice !== choice || !loaded || this.dash) return;
        // The game's page lets go of the screen (its own material and geometry back) before the dash takes it
        this.standard?.dispose();
        this.standard = null;
        const mesh = findScreenMesh(this.steerBase, F1_SCREEN_MATERIAL);
        this.dash = mesh
          ? SimhubDashScreen.create(mesh, loaded, { revRange: this.opts.revRange, maxRpm: this.opts.maxRpm, phone: isTouchDevice() })
          : null;
        if (!this.dash) this.standard = new SteeringWheelDisplay(this.steerBase);
      })
      .catch((e: unknown) => {
        // A dash that fails to go on: the game's page comes back, and `ready` still resolves for the warm-up
        console.warn(`[dash] ${choice}: ${e instanceof Error ? e.message : String(e)}`);
        if (!this.disposed && !this.dash) this.standard ??= new SteeringWheelDisplay(this.steerBase);
      });
  }

  update(t: CarTelemetry, nowMs: number, extra?: { deltaMs?: number | null; presetNotice?: { name: string; seq: number } | null }): void {
    if (this.dash) this.dash.update(t, nowMs, extra);
    else this.standard?.update(t, nowMs, extra);
  }

  dispose(): void {
    this.disposed = true;
    this.dash?.dispose();
    this.dash = null;
    this.standard?.dispose();
    this.standard = null;
  }
}
