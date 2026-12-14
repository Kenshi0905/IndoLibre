import * as THREE from "three";
import type { CarTelemetry } from "@/types/f1";
import { SteeringWheelDisplay, type WheelScreenSpec } from "./steering-display";
import { AcDigitalItems, type AcDigitalItem } from "./ac-digital-items";
import {
  createLmdhWheelScreen,
  LMDH_WHEEL_HIDE_MATERIALS,
  LMDH_WHEEL_SCREEN_MATERIAL,
  type LiveWheelScreen,
} from "./gt3-dash-display";
import { LazyDashScreen } from "./simhub-dash/lazy-screen";
import { cabinBacklight } from "./cabin-backlight";

/** One shift light: its node under `STEER`, the rpm it comes on at and its colour (0..1 RGB) */
interface RevLed {
  node: string;
  rpm: number;
  color: [number, number, number];
}

/** The CAR node's `revLeds` extras (scripts/cars/port_ac_car.py, from the mod's digital_instruments.ini) */
interface RevLedTable {
  leds: RevLed[];
  /** Past this rpm every lit LED blinks at `blinkHz` */
  blinkRpm?: number;
  blinkHz?: number;
}

/**
 * The node `root` holds under a GLB node name: three's loader strips reserved characters from `name` ("ren_wheel.008"
 * -> "ren_wheel008") and keeps the GLB's own in `userData.name`, so a name from the extras is matched there first
 */
function nodeByGlbName(root: THREE.Object3D, name: string): THREE.Object3D | undefined {
  let found: THREE.Object3D | undefined;
  root.traverse((o) => {
    if (!found && o.userData?.name === name) found = o;
  });
  return found ?? root.getObjectByName(name);
}

/** How bright a lit LED glows over its bulb texture in daylight (dimmed at night with the cabin's screens) */
const LED_INTENSITY = 2.4;

/**
 * Wheels whose screen is not an `INT_DISPLAY` mesh, by car: where the screen is, whether it uses a custom prototype
 * page, and the materials of the still pictures printed over it that the live page replaces (hidden)
 */
interface PortedWheelScreenConfig extends WheelScreenSpec {
  hide?: readonly string[];
  kind?: "lmdh";
}

const WHEEL_SCREENS: Readonly<Record<string, PortedWheelScreenConfig>> = {
  // The LC-LMDH body's wheel: a 102 x 66 mm screen (1.54 : 1) running the Bosch/Cosworth prototype dash page,
  // with a still green / amber / red bar down the right edge that the live page replaces
  "lc-lmdh": {
    material: LMDH_WHEEL_SCREEN_MATERIAL,
    kind: "lmdh",
    hide: LMDH_WHEEL_HIDE_MATERIALS,
  },
};

/**
 * Cars whose dash screen (on the body, not the wheel) shows a baked SimHub dash (simhub-dash/), by car: the dash and
 * the screen mesh's material. Without the hosted dash the model's own picture of the screen stays
 */
const BODY_DASHES: Readonly<Record<string, { url: string; material: string }>> = {
  // The BMW M6 GT3's dash LCD (the mod's INT_LCD), Ignacio Prieto's dash for the car
  "bmw-m6-gt3": { url: "/cars/bmw-m6-gt3/dash/dash.json", material: "lcd_017" },
};

/**
 * The live steering wheel of a ported car: its screen (the `INT_DISPLAY` mesh under `STEER`, drawn by
 * `SteeringWheelDisplay` with the car's own LED range, or a dedicated prototype page for `lc-lmdh`) and its shift
 * lights (the `STEER` children the CAR node's `revLeds` extras list, which the rig puts on `STEER`: each lit in its
 * colour from its rpm, all blinking past `blinkRpm`), and the texts an Assetto Corsa car's digital_instruments.ini
 * writes in its LCD windows (the `digitalItems` extras, `AcDigitalItems`), and a baked dash on the car's dash screen where
 * `BODY_DASHES` has one. The rig shares the GLB template's materials
 * between cars, so each LED gets its own material copy; `dispose` puts the template's back.
 */
export class PortedWheelDash {
  readonly found: boolean;
  private readonly screen: LiveWheelScreen | null = null;
  private readonly hiddenOverlays: { mesh: THREE.Object3D; visible: boolean }[] = [];
  private readonly leds: { led: RevLed; meshes: THREE.Mesh[]; originals: THREE.Material[]; mat: THREE.MeshStandardMaterial }[] = [];
  private readonly blinkRpm: number = Infinity;
  private readonly blinkHz: number = 5;
  /** The texts the mod's digital_instruments.ini writes in the wheel's LCD windows (the CAR node's `digitalItems`) */
  private readonly items: AcDigitalItems | null = null;
  /** The baked dash on the body's dash screen (`BODY_DASHES`) */
  private readonly bodyDash: LazyDashScreen | null = null;

  /**
   * The dash of the ported body under `root`, once its GLB has loaded (null until then); `found` is false for a car
   * whose wheel has neither a screen nor shift lights
   */
  static from(root: THREE.Object3D, revRange: readonly [number, number], carId?: string, maxRpm?: number): PortedWheelDash | null {
    // The rig moves the model's STEER node onto the body, with the CAR node's revLeds extras on it
    const steer = root.getObjectByName("STEER");
    if (!steer) return null;
    const table = (steer.userData?.revLeds as RevLedTable | undefined) ?? null;
    const bodyDash = carId === undefined ? undefined : BODY_DASHES[carId];
    return new PortedWheelDash(
      steer,
      table,
      revRange,
      carId === undefined ? undefined : WHEEL_SCREENS[carId],
      bodyDash && new LazyDashScreen(root, { ...bodyDash, revRange, maxRpm: maxRpm ?? revRange[1] })
    );
  }

  private constructor(
    steer: THREE.Object3D,
    table: RevLedTable | null,
    revRange: readonly [number, number],
    spec?: PortedWheelScreenConfig,
    bodyDash?: LazyDashScreen
  ) {
    this.bodyDash = bodyDash ?? null;
    if (spec?.kind === "lmdh") {
      this.screen = createLmdhWheelScreen(steer, revRange);
    } else {
      const screen = new SteeringWheelDisplay(steer, revRange, spec);
      this.screen = screen.found ? screen : null;
    }
    if (spec?.hide?.length) {
      const hide = new Set(spec.hide);
      steer.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh || Array.isArray(m.material) || !hide.has(m.material.name)) return;
        this.hiddenOverlays.push({ mesh: m, visible: m.visible });
        m.visible = false;
      });
    }
    if (this.screen) {
      // Hide leftover AC LCD overlay quads (e.g. MTRacing 496R's STEER_wheel_lcd) that sit in front of INT_DISPLAY
      steer.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh || Array.isArray(m.material)) return;
        if (m.material.name === "wheel_lcd") {
          this.hiddenOverlays.push({ mesh: m, visible: m.visible });
          m.visible = false;
        }
      });
    }
    if (table) {
      this.blinkRpm = table.blinkRpm ?? Infinity;
      this.blinkHz = table.blinkHz ?? 5;
      for (const led of table.leds) {
        // On the wheel, or on the body beside it (a dash's lights)
        const node = nodeByGlbName(steer, led.node) ?? (steer.parent ? nodeByGlbName(steer.parent, led.node) : undefined);
        if (!node) continue;
        const meshes: THREE.Mesh[] = [];
        node.traverse((o) => {
          const m = o as THREE.Mesh;
          if (m.isMesh && !Array.isArray(m.material)) meshes.push(m);
        });
        const base = meshes[0]?.material as THREE.MeshStandardMaterial | undefined;
        if (!base?.isMeshStandardMaterial) continue;
        const mat = base.clone();
        mat.emissive.setRGB(led.color[0], led.color[1], led.color[2]);
        mat.emissiveIntensity = 0;
        mat.emissiveMap = null;
        const originals = meshes.map((m) => m.material as THREE.Material);
        for (const m of meshes) m.material = mat;
        this.leds.push({ led, meshes, originals, mat });
      }
    }
    const items = steer.userData?.digitalItems as AcDigitalItem[] | undefined;
    if (items?.length) {
      const live = new AcDigitalItems(steer, items);
      this.items = live.found ? live : null;
    }
    this.found = this.screen !== null || this.leds.length > 0 || this.items !== null || this.bodyDash !== null;
  }

  update(t: CarTelemetry, nowMs: number, extra?: { deltaMs?: number | null; presetNotice?: { name: string; seq: number } | null }): void {
    this.screen?.update(t, nowMs, extra);
    this.items?.update(t, nowMs, extra);
    this.bodyDash?.update(t, nowMs, extra);
    const rpm = Number.isFinite(t.rpm) ? t.rpm : 0;
    const blinkOff = rpm >= this.blinkRpm && Math.floor((nowMs / 1000) * this.blinkHz * 2) % 2 === 1;
    const glow = LED_INTENSITY * cabinBacklight();
    for (const { led, mat } of this.leds) mat.emissiveIntensity = rpm >= led.rpm && !blinkOff ? glow : 0;
  }

  dispose(): void {
    this.screen?.dispose();
    this.items?.dispose();
    this.bodyDash?.dispose();
    for (const h of this.hiddenOverlays) h.mesh.visible = h.visible;
    this.hiddenOverlays.length = 0;
    for (const { meshes, originals, mat } of this.leds) {
      meshes.forEach((m, i) => (m.material = originals[i]));
      mat.dispose();
    }
    this.leds.length = 0;
  }
}
