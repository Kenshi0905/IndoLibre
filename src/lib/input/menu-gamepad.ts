/**
 * Lightweight Gamepad API polling and POV hat-switch decoding for menus (homepage and in-game).
 * Kept apart from device-input.ts (which re-exports these helpers and registers WebHID / raw
 * gamepad-event enrichers when /play loads) so the homepage never downloads WebHID drivers or
 * simulator wheel tables.
 */

export type HatDirection = "up" | "down" | "left" | "right";

/** Minimal Gamepad shape (the real Gamepad satisfies it; tests pass plain objects) */
export interface PadLike {
  id: string;
  index: number;
  mapping: string;
  connected?: boolean;
  axes: readonly number[];
  buttons: readonly { value: number; pressed: boolean }[];
}

export type PadSourceEnricher = (polled: PadLike[]) => PadLike[];

const padSourceEnrichers: PadSourceEnricher[] = [];

/**
 * Registers a transform over the polled Gamepad list before Android layout normalization and
 * duplicate-ID suffixing. Used by device-input.ts on /play to attach gamepad raw input events
 * and WebHID Bluetooth DualSense / DualShock 4 stand-ins.
 */
export function registerPadSourceEnricher(enricher: PadSourceEnricher): () => void {
  padSourceEnrichers.push(enricher);
  return () => {
    const i = padSourceEnrichers.lastIndexOf(enricher);
    if (i >= 0) padSourceEnrichers.splice(i, 1);
  };
}

/** Optional richer wheel-ID predicate registered by device-input.ts (adds known USB device tables) */
let customWheelIdPredicate: ((id: string) => boolean) | null = null;

export function registerWheelIdPredicate(predicate: ((id: string) => boolean) | null): void {
  customWheelIdPredicate = predicate;
}

const LOGITECH_VENDOR_ID = 0x046d;
/** Logitech HID++ wheels (G920 = 0xc262, G923 for Xbox = 0xc26e) from wheel-support.ts */
const LOGITECH_HIDPP_PRODUCT_IDS: readonly number[] = [0xc262, 0xc26e];

export const WHEEL_ID =
  /wheel|pxn|v99|fanatec|moza|simucube|simagic|thrustmaster|logitech g(2|9)|g29|g920|g923|g pro|t300|t150|t248|tmx|csl|podium|clubsport|asetek|cammus|accuforce|vrs/i;
export const NOT_A_WHEEL_BASE = /pedal|srp|sr-p|handbrake|shifter|hgp|sequential/i;

/** USB ids in a Gamepad.id: Chrome appends "(… Vendor: 046d Product: c29a)", Firefox starts with "046d-c29a-" */
export function padUsbIds(id: string): { vendorId: number; productId: number } | null {
  const m =
    /vendor:\s*([0-9a-f]{4})\b.*?product:\s*([0-9a-f]{4})\b/i.exec(id) ??
    /^([0-9a-f]{4})-([0-9a-f]{4})-/i.exec(id);
  return m ? { vendorId: parseInt(m[1] as string, 16), productId: parseInt(m[2] as string, 16) } : null;
}

/** One of the HID++ Logitech wheels in LOGITECH_HIDPP_WHEELS (G920, G923 for Xbox), by its USB ids */
export function isLogitechHidppPad(id: string): boolean {
  const ids = padUsbIds(id);
  return ids !== null && ids.vendorId === LOGITECH_VENDOR_ID && LOGITECH_HIDPP_PRODUCT_IDS.includes(ids.productId);
}

/** A copy of a pad with its id or mapping changed (the browser's Gamepad is read-only); its rumble motors come along */
function copyPad(p: PadLike, change: Partial<Pick<PadLike, "id" | "mapping">>): PadLike {
  return {
    id: p.id,
    index: p.index,
    mapping: p.mapping,
    connected: p.connected,
    timestamp: (p as { timestamp?: number }).timestamp,
    axes: p.axes,
    buttons: p.buttons,
    vibrationActuator: (p as { vibrationActuator?: unknown }).vibrationActuator,
    ...change,
  } as PadLike;
}

/**
 * True where the browser puts every controller's buttons and sticks where a standard pad has them, the ones it reports
 * without the standard mapping too. Chrome on Android (and the browsers built on it) knows a few controllers by name or
 * USB ids; any other (a handheld's built-in controller like the AYN Odin's, a pad in Xbox 360 mode) it reads through
 * Android's button codes and lays out the same way (A B X Y, the bumpers, the triggers as buttons 6 and 7, Back and
 * Start, the stick clicks, the D-pad as 12 to 15, the sticks on axes 0 to 3), but leaves its mapping empty. Read as it
 * came, such a pad was taken for a wheel: no button page, no rebinding, and first-run setup picked the wheel
 */
export function browserLaysOutPads(userAgent?: string): boolean {
  const ua = userAgent ?? (typeof navigator === "undefined" ? undefined : navigator.userAgent);
  return typeof ua === "string" && /Android/.test(ua);
}

/** Buttons the browser gives a pad it lays out: the standard pad's 16, a 17th when it has a Home button */
const LAID_OUT_BUTTONS = 16;

/**
 * A pad as the game reads it: where the browser lays every controller out ({@link browserLaysOutPads}), one without the
 * standard mapping is a standard pad, unless it names itself a wheel, pedals, a shifter or a handbrake (sim gear stays
 * as the browser reports it). Any other pad comes back as it is
 */
export function withBrowserLayout(pad: PadLike, laysOut = browserLaysOutPads()): PadLike {
  if (!laysOut || pad.mapping === "standard" || pad.buttons.length < LAID_OUT_BUTTONS) return pad;
  const isWheel = customWheelIdPredicate ? customWheelIdPredicate(pad.id) : WHEEL_ID.test(pad.id) || isLogitechHidppPad(pad.id);
  if (isWheel || NOT_A_WHEEL_BASE.test(pad.id)) return pad;
  return copyPad(pad, { mapping: "standard" });
}

/**
 * The number a device holds among those with its Gamepad.id (1: the plain id), while it stays plugged in, by its slot
 * ({@link padSlot})
 */
const padNumbers = new Map<number, { id: string; n: number }>();
/** Per Gamepad.id and number: what the device that last held it has (its axes and buttons, {@link padShape}) */
const padShapes = new Map<string, Map<number, string>>();
const padShape = (p: PadLike) => `${p.axes.length}/${p.buttons.length}`;

/**
 * The slot a pad's number is kept under: its Gamepad.index, which the browser keeps for as long as the device stays
 * plugged in. A pad whose index an earlier one in the list has too (a WebHID stand-in beside the browser's pads) goes
 * by its place in the list instead
 */
function padSlot(pads: readonly PadLike[], i: number): number {
  const index = pads[i].index;
  for (let j = 0; j < i; j++) if (pads[j].index === index) return 1000 + i;
  return index;
}

/** Forgets which device holds which number (for unit tests) */
export function resetPadNamesForTests(): void {
  padNumbers.clear();
  padShapes.clear();
}

/**
 * Gives every pad its number among the devices sharing its Gamepad.id. A device keeps the number it has for as long as
 * it stays plugged in: one that shows up later, whatever its slot, takes a free number and never another's (#432: a
 * base that is two gamepads under one id lost its steering to the second, when a button made the browser show that one
 * in a lower slot). Devices seen for the first time take theirs in slot order, the lowest free first; when all of an
 * id were gone and come back (a USB reset, another order), each takes the number last held by a device with its axes
 * and buttons, where that tells them apart. Returns true when any pad's number is past 1.
 */
function numberPads(pads: readonly PadLike[]): boolean {
  for (const [slot, held] of padNumbers) {
    let still = false;
    for (let i = 0; i < pads.length; i++) {
      if (pads[i].id === held.id && padSlot(pads, i) === slot) {
        still = true;
        break;
      }
    }
    if (!still) padNumbers.delete(slot);
  }
  let fresh: number[] | null = null;
  let suffixed = false;
  for (let i = 0; i < pads.length; i++) {
    const held = padNumbers.get(padSlot(pads, i));
    if (!held) (fresh ??= []).push(i);
    else if (held.n > 1) suffixed = true;
  }
  if (!fresh) return suffixed;
  const taken = (id: string, n: number) => {
    for (const held of padNumbers.values()) if (held.id === id && held.n === n) return true;
    return false;
  };
  const give = (i: number, n: number) => {
    const p = pads[i];
    padNumbers.set(padSlot(pads, i), { id: p.id, n });
    let shapes = padShapes.get(p.id);
    if (!shapes) padShapes.set(p.id, (shapes = new Map()));
    shapes.set(n, padShape(p));
    if (n > 1) suffixed = true;
  };
  // First the ones a remembered number fits, so that no other device takes it...
  const rest: number[] = [];
  for (const i of fresh) {
    const p = pads[i];
    let fits = 0;
    const shape = padShape(p);
    for (const [n, was] of padShapes.get(p.id) ?? []) {
      if (was === shape && !taken(p.id, n) && (fits === 0 || n < fits)) fits = n;
    }
    if (fits > 0) give(i, fits);
    else rest.push(i);
  }
  // ...then the others, in slot order, the lowest free number each
  for (const i of rest) {
    let n = 1;
    while (taken(pads[i].id, n)) n++;
    give(i, n);
  }
  return suffixed;
}

/**
 * Connected Gamepad API devices. Two identical devices (two of the same pedal set or button box) report the same
 * Gamepad.id, and bindings and calibration are keyed by id: the second and later ones get " #2", " #3" … appended
 * (in slot order when first seen together, and each keeps its own while it stays plugged in: {@link numberPads}), so
 * each can be bound on its own. A lone device keeps its plain id, as saved bindings expect.
 */
export function connectedPads(): PadLike[] {
  if (typeof navigator === "undefined" || typeof navigator.getGamepads !== "function") return [];
  const slots = navigator.getGamepads();
  let attached = 0;
  for (const p of slots) if (p && p.connected !== false) attached++;
  // Nothing plugged in: no device holds a number any more
  if (attached === 0 && padNumbers.size > 0) padNumbers.clear();
  // Keyboard, mouse or touch: this runs every frame, and with nothing plugged in it stops early before
  // allocating intermediate lists, closures, or duplicate-id maps
  if (attached === 0 && padSourceEnrichers.length === 0) return [];
  let pads: PadLike[] = [];
  if (attached > 0) {
    for (const p of slots) {
      if (p && p.connected !== false) pads.push(p);
    }
  }
  for (const enrich of padSourceEnrichers) pads = enrich(pads);
  if (pads.length === 0) {
    if (padNumbers.size > 0) padNumbers.clear();
    return [];
  }
  const laysOut = browserLaysOutPads();
  const suffixed = numberPads(pads);
  if (!laysOut && !suffixed) return pads;
  // (the numbers first: a renamed copy keeps its index, which padSlot reads)
  const numbers = suffixed ? pads.map((_, i) => padNumbers.get(padSlot(pads, i))?.n ?? 1) : null;
  for (let i = 0; i < pads.length; i++) {
    const p = laysOut ? withBrowserLayout(pads[i], true) : pads[i];
    const n = numbers?.[i] ?? 1;
    pads[i] = n === 1 ? p : copyPad(p, { id: `${p.id} #${n}` });
  }
  return pads;
}

/**
 * 8-way POV hat-switch decoding for Chrome / Edge non-standard HID wheels (Logitech G920, G29, G27, Thrustmaster…).
 * Chromium normalizes a HID Hat Switch (Usage 0x39, logical 0..7, null 8 or 15) onto `2*k/7 - 1` (`-1..+1`) for the
 * 8 compass positions (0=N, 1=NE, 2=E, 3=SE, 4=S, 5=SW, 6=W, 7=NW) and outside `[-1, 1]` (`+1.2857` or `+3.2857`)
 * when centred/released.
 */
const HAT_DIRECTIONS_BY_STEP: readonly (readonly HatDirection[])[] = [
  ["up"],
  ["up", "right"],
  ["right"],
  ["down", "right"],
  ["down"],
  ["down", "left"],
  ["left"],
  ["up", "left"],
];

/** True when a raw Gamepad axis value is outside `[-1.1, 1.1]` — the released/null sentinel of a Chromium POV hat switch */
export function isHatRestValue(v: number | undefined): boolean {
  return typeof v === "number" && Number.isFinite(v) && Math.abs(v) > 1.1;
}

/** Active cardinal directions (0, 1, or 2 for diagonals) for a POV hat-switch axis value */
export function decodeHatDirections(v: number | undefined): readonly HatDirection[] {
  if (typeof v !== "number" || !Number.isFinite(v) || Math.abs(v) > 1.05) return [];
  const pos = (v + 1) * 3.5;
  const step = Math.round(pos);
  // Chromium puts an 8-way hat exactly on the grid: a value between its steps is another kind of hat (4-way, in degrees),
  // which binds by its own positions instead (AxisPressBinding), never as the nearest 8-way direction
  if (step < 0 || step > 7 || Math.abs(pos - step) > 0.1) return [];
  return HAT_DIRECTIONS_BY_STEP[step] ?? [];
}

/** Single cardinal direction for clean button capture (ignores diagonals so one press binds one direction) */
export function decodeHatCardinal(v: number | undefined): HatDirection | null {
  const dirs = decodeHatDirections(v);
  return dirs.length === 1 ? dirs[0] : null;
}

/** Hat-switch axes observed resting outside `[-1.1, 1.1]` per `pad.id`, remembered while a direction is held */
const observedHatAxes = new Map<string, Set<number>>();

/** What was seen on a pad's last two axes: both at rest (0) together, and any value other than −1, 0 or +1 */
const splitHats = new Map<string, { axes: number; rested: boolean; ruledOut: boolean }>();
/** browserSplitsHats() as the tests set it (null: from the user agent) */
let splitHatsForTests: boolean | null = null;

/** Clears remembered hat-switch axes (for unit tests) */
export function resetObservedHatAxesForTests(): void {
  observedHatAxes.clear();
  splitHats.clear();
}

/**
 * Returns the POV hat-switch axis indices on a non-standard pad: any axis currently at a hat rest sentinel (`|v| > 1.1`)
 * or previously observed at one on this device. Standard-mapping controllers expose D-pad as buttons 12..15 instead.
 */
export function hatAxesOf(pad: Pick<PadLike, "id" | "mapping" | "axes">): number[] {
  if (pad.mapping === "standard") return [];
  let known = observedHatAxes.get(pad.id);
  for (let i = 0; i < pad.axes.length; i++) {
    if (isHatRestValue(pad.axes[i])) {
      if (!known) {
        known = new Set<number>();
        observedHatAxes.set(pad.id, known);
      }
      known.add(i);
    }
  }
  return known ? [...known].filter((i) => i < pad.axes.length) : [];
}

/**
 * True where the browser reads a hat switch as two axes: Chrome and Firefox on Linux and ChromeOS, which take a wheel's
 * axes from the kernel (ABS_HAT0X and ABS_HAT0Y, each −1, 0 or +1, resting at 0). They sort after the other axes, so
 * they are the last two
 */
export function browserSplitsHats(userAgent = typeof navigator === "undefined" ? "" : navigator.userAgent): boolean {
  return /Linux|CrOS/.test(userAgent) && !/Android/.test(userAgent);
}

/** Makes splitHatAxisOf act as on Linux (true), Windows / macOS (false) or as the user agent says (null), for tests */
export function setSplitHatsForTests(splits: boolean | null): void {
  splitHatsForTests = splits;
  splitHats.clear();
}

const SPLIT_HAT_EPS = 0.01;
const splitHatStep = (v: number | undefined): -1 | 0 | 1 | null =>
  typeof v !== "number" || !Number.isFinite(v)
    ? null
    : Math.abs(v) < SPLIT_HAT_EPS
      ? 0
      : Math.abs(v - 1) < SPLIT_HAT_EPS
        ? 1
        : Math.abs(v + 1) < SPLIT_HAT_EPS
          ? -1
          : null;

/**
 * The X axis of a hat the browser reads as two axes (browserSplitsHats), or undefined: the last two axes of a
 * non-standard pad, once both were seen at 0 together and as long as neither has read anything but −1, 0 or +1 (a pedal
 * or a stick passes through other values)
 */
export function splitHatAxisOf(
  pad: Pick<PadLike, "id" | "mapping" | "axes">,
  splits = splitHatsForTests ?? browserSplitsHats(),
): number | undefined {
  if (!splits || pad.mapping === "standard" || pad.axes.length < 3) return undefined;
  const x = pad.axes.length - 2;
  let seen = splitHats.get(pad.id);
  if (!seen || seen.axes !== pad.axes.length) {
    seen = { axes: pad.axes.length, rested: false, ruledOut: false };
    splitHats.set(pad.id, seen);
  }
  const sx = splitHatStep(pad.axes[x]);
  const sy = splitHatStep(pad.axes[x + 1]);
  if (sx === null || sy === null) seen.ruledOut = true;
  else if (sx === 0 && sy === 0) seen.rested = true;
  return seen.rested && !seen.ruledOut ? x : undefined;
}

/** Directions held on a two-axis hat with its X at `axis` (Y negative is up, as the kernel reports it) */
export function splitHatDirections(axes: readonly number[], axis: number): HatDirection[] {
  const sx = splitHatStep(axes[axis]);
  const sy = splitHatStep(axes[axis + 1]);
  const out: HatDirection[] = [];
  if (sy === -1) out.push("up");
  if (sy === 1) out.push("down");
  if (sx === -1) out.push("left");
  if (sx === 1) out.push("right");
  return out;
}

/** True when a non-standard pad has a D-pad hat switch the browser shows, on one axis or two */
export function hasHatSwitch(pad: Pick<PadLike, "id" | "mapping" | "axes">): boolean {
  return hatAxesOf(pad).length > 0 || splitHatAxisOf(pad) !== undefined;
}

/** Active POV hat-switch directions across all detected hat axes on a non-standard pad */
export function padHatDirections(pad: Pick<PadLike, "id" | "mapping" | "axes">): Set<HatDirection> {
  const out = new Set<HatDirection>();
  for (const axis of hatAxesOf(pad)) {
    for (const dir of decodeHatDirections(pad.axes[axis])) out.add(dir);
  }
  const split = splitHatAxisOf(pad);
  if (split !== undefined) for (const dir of splitHatDirections(pad.axes, split)) out.add(dir);
  return out;
}
