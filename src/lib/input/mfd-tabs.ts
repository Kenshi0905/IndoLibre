/*
 * The MFD's tabs, as the F1 games work theirs (pure: no DOM, checked by scripts/verify/verify-mfd-tabs.ts).
 *
 * - Three tabs: Car (this car's own dials), Pit (the next stop) and Info (read-only sheets: Relative, Standings, Tyres,
 *   and Energy on a car with a battery or with fuel use on). Without pit stops in the session there is no Pit tab.
 * - The MFD button (pad B, key I by default) opens the MFD and walks the tabs; held, it closes the MFD (key O by default and
 *   L3 too).
 * - One meaning per D-pad direction on every tab: up / down pick a row, left / right change it. On Info the sheet is
 *   the row's value, so left / right switch sheets, and up / down scroll the standings.
 * - A press on a closed MFD only opens it: it never changes a setting.
 */
import type { LiveTunerPatch, LiveTunerState, PitStrategyState, TireCompound } from "@/types/f1";

export type MfdTab = "car" | "pit" | "info";
export type MfdSheet = "rel" | "stnd" | "tyre" | "energy" | "radar";
export type MfdPress = "up" | "down" | "left" | "right" | "page" | "toggle";

/** A dial on the Car tab. `rare` ones sit under "Less often", after the ones a driver turns every few laps */
export type CarDialId =
  | "bias"
  | "tc"
  | "abs"
  | "ers"
  | "drive"
  | "deploy"
  | "map"
  | "tcCut"
  | "tcSlip"
  | "regen"
  | "diffEntry"
  | "diffMid"
  | "diffExit"
  | "mps";

export interface CarDial {
  id: CarDialId;
  rare: boolean;
}

/** F1 deploy modes, harvest to attack (`LiveTunerState.ersMode`) */
export const ERS_MODES = ["CHR", "LIC", "BAL", "RAC", "PSH"] as const;
export type ErsMode = (typeof ERS_MODES)[number];

/** Brake bias range the dial steps through (% front) and its step */
export const BIAS_MIN = 47;
export const BIAS_MAX = 75;
export const BIAS_STEP = 0.5;

/**
 * The dials this car has, in the order the Car tab lists them: brake bias, traction control, ABS where the class
 * allows it (or the Assisted preset keeps it on), the car's power dial (F1 deploy modes, a hybrid's or an electric
 * car's own drive modes, a prototype's motor deploy), the engine map; then the rare ones (the differential dials only
 * where the car has them in the cockpit). `presets`: MPS presets exist
 */
export function carDials(tuner: LiveTunerState, presets = 0): CarDial[] {
  const driveModes = tuner.driveModes?.length ?? 0;
  const list: CarDial[] = [{ id: "bias", rare: false }, { id: "tc", rare: false }];
  if (tuner.absAllowed || tuner.absLevel > 0) list.push({ id: "abs", rare: false });
  if (tuner.hasErs) list.push({ id: "ers", rare: false });
  else if (driveModes > 1) list.push({ id: "drive", rare: false });
  if (tuner.motorDeployKw !== null && tuner.motorDeployStepsKw.length > 1) list.push({ id: "deploy", rare: false });
  list.push({ id: "map", rare: false });
  list.push({ id: "tcCut", rare: true });
  if (tuner.hasTcSlipAngle) list.push({ id: "tcSlip", rare: true });
  if (tuner.regenKw !== null && tuner.regenStepsKw.length > 1) list.push({ id: "regen", rare: true });
  if (tuner.hasCockpitDiff) list.push({ id: "diffEntry", rare: true }, { id: "diffMid", rare: true }, { id: "diffExit", rare: true });
  if (presets > 0) list.push({ id: "mps", rare: true });
  return list;
}

const stepIn = (steps: readonly number[], v: number | null, dir: -1 | 1): number | null => {
  if (!steps.length || v === null) return null;
  let at = 0;
  for (let i = 1; i < steps.length; i++) if (Math.abs(steps[i] - v) < Math.abs(steps[at] - v)) at = i;
  const next = steps[Math.max(0, Math.min(steps.length - 1, at + dir))];
  return next === steps[at] ? null : next;
};

const lvl = (v: number, dir: -1 | 1, min: number, max: number): number | null => {
  const n = Math.max(min, Math.min(max, v + dir));
  return n === v ? null : n;
};

/**
 * Left (−1) or right (+1) on a dial: the patch for the car, or null at the end of its range. Every dial stops at its
 * ends (it never wraps from the softest setting to the hardest). The MPS row is not a dial: the panel applies presets
 */
export function dialStep(tuner: LiveTunerState, id: CarDialId, dir: -1 | 1): LiveTunerPatch | null {
  switch (id) {
    case "bias": {
      const n = Number(Math.max(BIAS_MIN, Math.min(BIAS_MAX, tuner.brakeBiasPct + dir * BIAS_STEP)).toFixed(1));
      return n === tuner.brakeBiasPct ? null : { brakeBiasPct: n };
    }
    case "tc": {
      const n = lvl(tuner.tcLevel, dir, 0, 12);
      return n === null ? null : { tcLevel: n };
    }
    case "abs": {
      const n = lvl(tuner.absLevel, dir, 0, 12);
      return n === null ? null : { absLevel: n };
    }
    case "tcCut": {
      const n = lvl(tuner.tc2Level, dir, 1, 12);
      return n === null ? null : { tc2Level: n };
    }
    case "tcSlip": {
      const n = lvl(tuner.tcSlipAngleLevel, dir, 0, 12);
      return n === null ? null : { tcSlipAngleLevel: n };
    }
    case "diffEntry": {
      const n = lvl(tuner.diffEntry, dir, 1, 12);
      return n === null ? null : { diffEntry: n };
    }
    case "diffMid": {
      const n = lvl(tuner.diffMid, dir, 1, 12);
      return n === null ? null : { diffMid: n };
    }
    case "diffExit": {
      const n = lvl(tuner.diffExit, dir, 1, 12);
      return n === null ? null : { diffExit: n };
    }
    case "map": {
      const n = lvl(tuner.engineMap, dir, 1, 5);
      return n === null ? null : { engineMap: n };
    }
    case "ers": {
      const at = Math.max(0, ERS_MODES.indexOf(tuner.ersMode as ErsMode));
      const n = Math.max(0, Math.min(ERS_MODES.length - 1, at + dir));
      return n === at ? null : { ersMode: ERS_MODES[n] };
    }
    case "drive": {
      const count = tuner.driveModes?.length ?? 0;
      if (count < 2) return null;
      const at = Math.max(0, Math.min(count - 1, tuner.driveMode ?? 0));
      const n = Math.max(0, Math.min(count - 1, at + dir));
      return n === at ? null : { driveMode: n };
    }
    case "deploy": {
      const n = stepIn(tuner.motorDeployStepsKw, tuner.motorDeployKw, dir);
      return n === null ? null : { motorDeployKw: n };
    }
    case "regen": {
      const n = stepIn(tuner.regenStepsKw, tuner.regenKw, dir);
      return n === null ? null : { regenKw: n };
    }
    case "mps":
      return null;
  }
}

/** Where a dial sits in its range, 0..1, and how many segments its bar draws */
export function dialFill(tuner: LiveTunerState, id: CarDialId): { frac: number; segments: number } {
  const of = (v: number, min: number, max: number, segments: number) => ({ frac: Math.max(0, Math.min(1, (v - min) / (max - min))), segments });
  const inSteps = (steps: readonly number[], v: number | null) => {
    if (steps.length < 2 || v === null) return { frac: 0, segments: Math.max(1, steps.length) };
    const at = steps.reduce((best, s, i) => (Math.abs(s - v) < Math.abs(steps[best] - v) ? i : best), 0);
    return { frac: (at + 1) / steps.length, segments: steps.length };
  };
  switch (id) {
    case "bias":
      return of(tuner.brakeBiasPct, BIAS_MIN, BIAS_MAX, 14);
    case "tc":
      return of(tuner.tcLevel, 0, 12, 12);
    case "abs":
      return of(tuner.absLevel, 0, 12, 12);
    case "tcCut":
      return of(tuner.tc2Level, 0, 12, 12);
    case "tcSlip":
      return of(tuner.tcSlipAngleLevel, 0, 12, 12);
    case "diffEntry":
      return of(tuner.diffEntry, 0, 12, 12);
    case "diffMid":
      return of(tuner.diffMid, 0, 12, 12);
    case "diffExit":
      return of(tuner.diffExit, 0, 12, 12);
    case "map":
      return of(tuner.engineMap, 0, 5, 5);
    case "ers":
      return { frac: (Math.max(0, ERS_MODES.indexOf(tuner.ersMode as ErsMode)) + 1) / ERS_MODES.length, segments: ERS_MODES.length };
    case "drive": {
      const count = Math.max(1, tuner.driveModes?.length ?? 1);
      return { frac: (Math.max(0, Math.min(count - 1, tuner.driveMode ?? 0)) + 1) / count, segments: count };
    }
    case "deploy":
      return inSteps(tuner.motorDeployStepsKw, tuner.motorDeployKw);
    case "regen":
      return inSteps(tuner.regenStepsKw, tuner.regenKw);
    case "mps":
      return { frac: 0, segments: 0 };
  }
}

/* ── Pit ──────────────────────────────────────────────────────────────────── */

/** The Pit tab's rows, top to bottom */
export type PitRow = "plan" | "box" | "tyres" | "repair";
export const PIT_ROWS: readonly PitRow[] = ["plan", "box", "tyres", "repair"];

/** A stop plan: the tyres the crew fits and whether it repairs. Picking a plan sets both at once */
export interface PitPlan {
  compound: TireCompound;
  repair: boolean;
}
export const PIT_PLAN_COUNT = 3;

const WET: ReadonlySet<TireCompound> = new Set(["intermediate", "wet"]);

/**
 * Three plans from the compounds the crew has (softest first): A the hardest dry tyre, B the one before it (the
 * medium on most cars), C the intermediate (else the wet, else the softest), each with the damage repaired
 */
export function defaultPitPlans(compounds: readonly TireCompound[]): PitPlan[] {
  const dry = compounds.filter((c) => !WET.has(c));
  const wet = compounds.filter((c) => WET.has(c));
  const a = dry[dry.length - 1] ?? compounds[0] ?? "medium";
  const b = dry[Math.max(0, dry.length - 2)] ?? a;
  const c = wet[0] ?? dry[0] ?? a;
  return [
    { compound: a, repair: true },
    { compound: b, repair: true },
    { compound: c, repair: true },
  ];
}

/** Stored plans made to fit this car: a compound it lacks becomes its nearest one; missing plans come from the defaults */
export function fitPitPlans(stored: readonly PitPlan[] | null, compounds: readonly TireCompound[]): PitPlan[] {
  const base = defaultPitPlans(compounds);
  if (!stored) return base;
  return base.map((d, i) => {
    const s = stored[i];
    if (!s) return d;
    return { compound: compounds.includes(s.compound) ? s.compound : d.compound, repair: Boolean(s.repair) };
  });
}

/** The plan the strategy matches, or −1 (a custom stop) */
export function matchingPlan(plans: readonly PitPlan[], s: PitStrategyState): number {
  return plans.findIndex((p) => p.compound === s.nextCompound && p.repair === s.repairDamage);
}

/**
 * Left (−1) / right (+1) on a Pit row: the strategy patch, and the plans when they change. On Plan the next or previous
 * plan is applied (from a custom stop, right is plan A and left plan C). Tyres step through the compounds without
 * wrapping; repair and the box call are on with right and off with left, so a held button never flickers them.
 * Changing the tyres or the repair while a plan is picked changes that plan too.
 */
export function pitStep(
  row: PitRow,
  dir: -1 | 1,
  s: PitStrategyState,
  plans: readonly PitPlan[],
  compounds: readonly TireCompound[]
): { patch: Partial<PitStrategyState> | null; plans: PitPlan[] | null } {
  const at = matchingPlan(plans, s);
  if (row === "plan") {
    const next = at < 0 ? (dir > 0 ? 0 : plans.length - 1) : Math.max(0, Math.min(plans.length - 1, at + dir));
    if (next === at) return { patch: null, plans: null };
    const p = plans[next];
    return { patch: { nextCompound: p.compound, repairDamage: p.repair }, plans: null };
  }
  if (row === "box") return { patch: s.boxRequested === dir > 0 ? null : { boxRequested: dir > 0 }, plans: null };
  let patch: Partial<PitStrategyState> | null = null;
  let edited: PitPlan | null = null;
  if (row === "tyres") {
    const i = Math.max(0, compounds.indexOf(s.nextCompound));
    const c = compounds[Math.max(0, Math.min(compounds.length - 1, i + dir))];
    if (c !== s.nextCompound) {
      patch = { nextCompound: c };
      edited = at >= 0 ? { ...plans[at], compound: c } : null;
    }
  } else if (s.repairDamage !== dir > 0) {
    patch = { repairDamage: dir > 0 };
    edited = at >= 0 ? { ...plans[at], repair: dir > 0 } : null;
  }
  if (!patch) return { patch: null, plans: null };
  return { patch, plans: edited ? plans.map((p, i) => (i === at ? edited : p)) : null };
}

/* ── Navigation ───────────────────────────────────────────────────────────── */

export interface MfdNav {
  folded: boolean;
  tab: MfdTab;
  /** The cursor's row on Car and on Pit (each tab keeps its own) */
  carRow: number;
  pitRow: number;
  sheet: MfdSheet;
  /** Standings: lines scrolled from the window that centres the player */
  scroll: number;
}

/** What the session offers: the tabs and sheets there are and how long the lists are */
export interface MfdContext {
  pit: boolean;
  sheets: readonly MfdSheet[];
  carRows: number;
  /** Standings: how far the list scrolls each way (0 when it fits) */
  scrollMin: number;
  scrollMax: number;
}

/** What a press asks of the car or the crew, beyond moving round the MFD */
export type MfdEffect = { kind: "dial"; row: number; dir: -1 | 1 } | { kind: "pit"; row: PitRow; dir: -1 | 1 } | null;

export function mfdTabs(pit: boolean): MfdTab[] {
  return pit ? ["car", "pit", "info"] : ["car", "info"];
}

/** At rest: open on Info, the Relative sheet, the cursors on the first rows */
export function restingNav(folded = false): MfdNav {
  return { folded, tab: "info", carRow: 0, pitRow: 0, sheet: "rel", scroll: 0 };
}

/** A nav made to fit the session (a Pit tab gone, a sheet this car lacks, a shorter list) */
export function fitNav(nav: MfdNav, ctx: MfdContext): MfdNav {
  const tabs = mfdTabs(ctx.pit);
  const tab = tabs.includes(nav.tab) ? nav.tab : "info";
  const sheet = ctx.sheets.includes(nav.sheet) ? nav.sheet : ctx.sheets[0] ?? "rel";
  const carRow = Math.max(0, Math.min(Math.max(0, ctx.carRows - 1), nav.carRow));
  const pitRow = Math.max(0, Math.min(PIT_ROWS.length - 1, nav.pitRow));
  const scroll = Math.max(ctx.scrollMin, Math.min(ctx.scrollMax, nav.scroll));
  if (tab === nav.tab && sheet === nav.sheet && carRow === nav.carRow && pitRow === nav.pitRow && scroll === nav.scroll) return nav;
  return { ...nav, tab, sheet, carRow, pitRow, scroll };
}

/**
 * One press. `toggle` opens or closes (the MFD button held, key O by default, L3); any other press on a closed MFD only
 * opens it.
 * `page` walks the tabs (Car, Pit, Info, round again)
 */
export function mfdPress(navIn: MfdNav, press: MfdPress, ctx: MfdContext): { nav: MfdNav; effect: MfdEffect } {
  const nav = fitNav(navIn, ctx);
  if (press === "toggle") return { nav: { ...nav, folded: !nav.folded }, effect: null };
  if (nav.folded) return { nav: { ...nav, folded: false }, effect: null };
  if (press === "page") {
    const tabs = mfdTabs(ctx.pit);
    return { nav: { ...nav, tab: tabs[(tabs.indexOf(nav.tab) + 1) % tabs.length] }, effect: null };
  }
  const vertical = press === "up" || press === "down";
  const dir: -1 | 1 = press === "down" || press === "right" ? 1 : -1;
  if (nav.tab === "info") {
    if (!vertical) {
      const list = ctx.sheets;
      const at = Math.max(0, list.indexOf(nav.sheet));
      return { nav: { ...nav, sheet: list[(at + dir + list.length) % list.length], scroll: 0 }, effect: null };
    }
    if (nav.sheet !== "stnd") return { nav, effect: null };
    const scroll = Math.max(ctx.scrollMin, Math.min(ctx.scrollMax, nav.scroll + dir));
    return { nav: scroll === nav.scroll ? nav : { ...nav, scroll }, effect: null };
  }
  if (nav.tab === "car") {
    if (vertical) {
      const carRow = Math.max(0, Math.min(Math.max(0, ctx.carRows - 1), nav.carRow + dir));
      return { nav: carRow === nav.carRow ? nav : { ...nav, carRow }, effect: null };
    }
    return { nav, effect: ctx.carRows > 0 ? { kind: "dial", row: nav.carRow, dir } : null };
  }
  if (vertical) {
    const pitRow = Math.max(0, Math.min(PIT_ROWS.length - 1, nav.pitRow + dir));
    return { nav: pitRow === nav.pitRow ? nav : { ...nav, pitRow }, effect: null };
  }
  return { nav, effect: { kind: "pit", row: PIT_ROWS[nav.pitRow], dir } };
}

/** Standings: lines shown under the leader, who stays pinned on top */
export const STANDINGS_ROWS = 7;

/**
 * The standings' window under the pinned leader: from `start` (an index into the field), centred on the player and
 * moved by `scroll` lines; `min` / `max` are how far the scroll goes each way (0 / 0 when the field fits)
 */
export function standingsWindow(count: number, me: number, scroll: number, rows = STANDINGS_ROWS): { start: number; min: number; max: number } {
  const last = Math.max(1, count - rows);
  if (count <= rows + 1) return { start: 1, min: 0, max: 0 };
  const base = Math.max(1, Math.min(last, me - Math.floor(rows / 2)));
  const min = 1 - base;
  const max = last - base;
  return { start: base + Math.max(min, Math.min(max, scroll)), min, max };
}

/** Typical crew time for a tyre change (s): most stops are clean (pit-stop.ts `tyreChangeS`) */
export const TYPICAL_TYRE_CHANGE_S = 2.6;
