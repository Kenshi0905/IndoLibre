/**
 * Max visible cars (Settings > Graphics): with a big field (an online race of up to 24 cars, a full AI grid) only the
 * cars nearest the camera are drawn, and the rest skip their per-frame visual work (sim/visual-fx.ts). Their physics,
 * netcode, timing, radar, HUD and collisions carry on: only the drawing stops.
 *
 * Kept free of three and the DOM so the rules can be checked on their own (scripts/verify/verify-max-visible-cars.ts).
 *
 * Which cars:
 * - Always drawn, and not limited: the car the camera follows (a replay's focus), every car within ALWAYS_NEAR_PLAYER_M
 *   of the player's car (wider than the proximity radar's 30 m, so a car on the radar is always on screen too), and
 *   every car within ALWAYS_NEAR_CAMERA_M of the camera (a trackside or replay camera far from the player)
 * - The rest, nearest the camera first, up to the limit (the always-drawn cars count toward it). Straight-line distance,
 *   not the car's direction from the camera: the mirrors and the reflection probe see the cars behind too, and it is
 *   steady from frame to frame where a test against the view would flip as the camera turns
 *
 * No popping at the cut:
 * - a car drawn now ranks as if KEEP_BIAS nearer, so a car that is not drawn has to be clearly nearer to take its place
 * - a car keeps its state at least HOLD_S after it changed (the always-drawn rules still win at once)
 * - a car that comes back is posed the same frame it is drawn again (visual-fx.ts), never from where it was hidden
 */

/** The choices: 0 is every car. "auto" follows the graphics preset (`autoMaxVisibleCars`) */
export type MaxVisibleCarsChoice = 0 | 20 | 12 | 8 | 4;
export const MAX_VISIBLE_CARS_CHOICES: readonly MaxVisibleCarsChoice[] = [0, 20, 12, 8, 4];
export type MaxVisibleCarsSetting = "auto" | MaxVisibleCarsChoice;

/** The proximity radar's reach (drive-session.ts: every car within 30 m of the player's) */
export const RADAR_REACH_M = 30;
/** Cars this close to the player's car are always drawn: past the radar's reach, by a car length of margin */
export const ALWAYS_NEAR_PLAYER_M = 35;
/** Cars this close to the camera are always drawn (a trackside or replay camera away from the player's car) */
export const ALWAYS_NEAR_CAMERA_M = 25;
/** A car drawn now ranks as if this share of its distance away: one not drawn must be 20 % nearer to take its place */
export const KEEP_BIAS = 0.8;
/** Shortest time a car stays drawn or hidden once it changed (s) */
export const HOLD_S = 0.6;

export type GraphicsPresetName = "low" | "medium" | "high" | "ultra";

/**
 * The limit "auto" stands for on a preset (0: every car): High and Ultra draw every car; Medium and Low 12 on a desktop
 * and 8 on a phone or tablet (a mobile-class GPU and CPU).
 *
 * Measured 8 Dec 2026 (Monaco, headless Chromium on an M4 Max, the page's CPU per frame). With 23 AI cars: Medium
 * 12.0 ms with every car, 10.2 ms at 8 and 10.1 ms at 4; at a 4x CPU slowdown (a phone's CPU, the page's thread only)
 * Medium about 56 ms against 48 and 46 ms, Low 38.5 ms against 32.9 and 32.7 ms; the bunched pack right after the start
 * 17.2 ms against 15.4 and 15.3 ms. Draw calls barely move (the far cars were already one instanced draw a model): the
 * gain is the hidden cars' per-frame work, about 0.12 ms a car on the desktop. With the offline race's 11 AI cars, Low
 * at 4x: 33.3 ms against 32.9 ms at 8, within the noise. So the limit pays in big fields (online races of up to 24
 * cars), 4 buys nothing over 8, and auto never goes below 8; on a desktop it keeps 12, which an offline race never
 * reaches
 */
export function autoMaxVisibleCars(quality: GraphicsPresetName, touch: boolean): MaxVisibleCarsChoice {
  if (quality === "high" || quality === "ultra") return 0;
  return touch ? 8 : 12;
}

export function resolveMaxVisibleCars(setting: MaxVisibleCarsSetting, quality: GraphicsPresetName, touch: boolean): MaxVisibleCarsChoice {
  return setting === "auto" ? autoMaxVisibleCars(quality, touch) : setting;
}

/** A saved choice: "auto", one of the numbers, else `fallback` */
export function parseMaxVisibleCars(v: unknown, fallback: MaxVisibleCarsSetting): MaxVisibleCarsSetting {
  if (v === "auto") return v;
  return MAX_VISIBLE_CARS_CHOICES.includes(v as MaxVisibleCarsChoice) ? (v as MaxVisibleCarsChoice) : fallback;
}

/** One car this frame, as the selector reads and writes it */
export interface VisibleCarSlot {
  /** Distance to the camera (m); the player's car stands in when there is no camera yet */
  camDistM: number;
  /** Distance to the player's car (m), Infinity when it isn't driven (a replay, the menus) */
  playerDistM: number;
  /** The camera follows it (a replay's focus): always drawn */
  followed: boolean;
  /** Drawn: last frame's answer going in, this frame's coming out */
  drawn: boolean;
  /** When it last changed (s, the caller's clock); -Infinity when it never did */
  changedAtS: number;
}

/** Whether a car is drawn whatever the limit */
export function alwaysDrawn(car: Pick<VisibleCarSlot, "camDistM" | "playerDistM" | "followed">): boolean {
  return car.followed || car.playerDistM <= ALWAYS_NEAR_PLAYER_M || car.camDistM <= ALWAYS_NEAR_CAMERA_M;
}

/**
 * Picks this frame's drawn cars in place (`drawn`, `changedAtS`), at `nowS`, for a limit of `limit` (0: every car).
 * `order` is scratch the caller keeps (no allocation per frame). Returns how many are drawn
 */
export function selectVisibleCars(cars: VisibleCarSlot[], limit: number, nowS: number, order: number[] = []): number {
  const n = cars.length;
  if (limit <= 0 || n <= limit) {
    for (const c of cars) setDrawn(c, true, nowS);
    return n;
  }
  // The always-drawn cars first, then the rest nearest first (a drawn car ranked nearer by KEEP_BIAS)
  let always = 0;
  order.length = 0;
  for (let i = 0; i < n; i++) {
    if (alwaysDrawn(cars[i])) always++;
    else order.push(i);
  }
  const key = (i: number) => cars[i].camDistM * (cars[i].drawn ? KEEP_BIAS : 1);
  order.sort((a, b) => key(a) - key(b));
  const slots = Math.max(0, limit - always);
  let drawnCount = 0;
  for (let i = 0; i < n; i++) {
    const c = cars[i];
    if (alwaysDrawn(c)) {
      setDrawn(c, true, nowS);
      drawnCount++;
    }
  }
  for (let r = 0; r < order.length; r++) {
    const c = cars[order[r]];
    const want = r < slots;
    // A car that changed lately keeps its state a little longer (no flicker when two cars trade places at the cut)
    if (want !== c.drawn && nowS - c.changedAtS < HOLD_S) {
      if (c.drawn) drawnCount++;
      continue;
    }
    setDrawn(c, want, nowS);
    if (want) drawnCount++;
  }
  return drawnCount;
}

function setDrawn(c: VisibleCarSlot, drawn: boolean, nowS: number): void {
  if (c.drawn === drawn) return;
  c.drawn = drawn;
  c.changedAtS = nowS;
}
