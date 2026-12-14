import type { CarTelemetry, DnfReason, RaceStatus, TireCompound } from "@/types/f1";
import { COMPOUNDS } from "@/components/ui/badges/compounds";
import { formatDelta as kitFormatDelta } from "@/components/ui/badges/DeltaBadge";
import { tokenColor, type ColorToken } from "@/components/ui/token-color";
import { currentUnits } from "@/lib/settings/ui-prefs";
import { t as tr } from "@/i18n/runtime";
import { perLanguage } from "@/lib/per-language";
import { CLASS_CODE, type CarClassCode } from "@/components/ui/badges/class-colors";
import { vehicleClassOf } from "@/lib/cars/vehicle-class";
import type { UnitSettings } from "@/lib/settings/player-settings";
import {
  PRESSURE_LABEL,
  SPEED_LABEL,
  TEMPERATURE_LABEL,
  pressureDecimals,
  pressureIn,
  speedIn,
  temperatureDeltaIn,
  temperatureIn,
} from "@/lib/settings/units";

/**
 * Shared formatting and colour rules of the in-race HUD. Colours are CSS variables, so they work in `style` and in
 * SVG attributes and follow the colour-blind palette (palette.css); canvas drawing uses `tokenColor()` instead.
 * A colour that says how something is going (gain, loss, best, caution, cold / ideal / hot) takes a semantic one;
 * the raw hues are for identity (a compound, a flag, a rev light band, the player's volt).
 */

/* Raw hues: identity, not state */
export const HUD_VOLT = "var(--color-lc-volt)";
export const HUD_RED = "var(--color-lc-crimson)";
export const HUD_GREEN = "var(--color-lc-green)";
export const HUD_PURPLE = "var(--color-lc-purple)";
export const HUD_YELLOW = "var(--color-lc-amber)";
export const HUD_CYAN = "var(--color-lc-cyan)";
/** The road-car class colour (`CLASS_COLORS`) */
export const HUD_ROAD = "var(--color-lc-amber)";
/** The prototype class colour (`CLASS_COLORS`) */
export const HUD_PROTO = "var(--color-lc-purple)";
/** The classic GT and touring class colour (`CLASS_COLORS`) */
export const HUD_CLASSIC = "var(--color-lc-lemon)";

/** The class tag a car wears on the HUD, from its vehicle model's class; any other "gt3" id is a GT, the rest open-wheel */
export function hudClassCode(carId: string | undefined): CarClassCode {
  const cls = carId ? vehicleClassOf(carId) : null;
  if (cls) return CLASS_CODE[cls];
  return carId?.includes("gt3") ? "gt3" : "openWheel";
}

export const HUD_VOID = "var(--color-lc-void)";
export const HUD_CARBON = "var(--color-lc-carbon)";
export const HUD_TITANIUM = "var(--color-lc-titanium)";
export const HUD_BORDER = "var(--color-lc-line)";
export const HUD_SLATE = "var(--color-lc-slate)";
export const HUD_WHITE = "var(--color-lc-chalk)";
/** Sector 3 on the circuit map (sector 1 cyan, sector 2 volt) */
export const HUD_PINK = "var(--color-lc-pink)";
/** The shift point: every style lights its rev lights and gear this colour from `atShiftPoint` (the SHIFT badge too) */
export const HUD_SHIFT = "var(--color-lc-cyan)";

/* Semantic: what the colour means (palette.css swaps these for colour-blind players) */
export const HUD_GAIN = "var(--color-lc-gain)";
export const HUD_LOSS = "var(--color-lc-loss)";
export const HUD_BEST = "var(--color-lc-best)";
export const HUD_CAUTION = "var(--color-lc-caution)";
export const HUD_INFO = "var(--color-lc-info)";
export const HUD_COLD = "var(--color-lc-cold)";
export const HUD_IDEAL = "var(--color-lc-ideal)";
export const HUD_HOT = "var(--color-lc-hot)";
export const HUD_THROTTLE = "var(--lc-sem-throttle)";
export const HUD_BRAKE = "var(--lc-sem-brake)";

/**
 * Where a HUD plate over the live canvas gives up its backdrop blur. The road behind it is a 60 fps canvas, so a blurred
 * plate makes the compositor re-sample and re-blur that region every single frame even when the plate's own text has not
 * moved. It goes wherever the player drives by touch:
 *
 *  - `pointer-coarse` — a phone or a tablet, which is exactly the test the touch controls themselves use for a touch
 *    screen (`isTouchDevice`, `(pointer: coarse)`);
 *  - `data-touch-drive` on <html> (`TOUCH_DRIVE_ATTR`, set by TouchControls) — the touch controls forced on from the
 *    settings on a mouse-driven screen, where a third-party layout keeps its own look rather than giving way to the
 *    Phone HUD.
 *
 * Desktop driving with a mouse, a pad or a wheel keeps the blur, and so does every menu, the pause menu, the race
 * results and the modals, none of which use this.
 *
 * Legibility: the blur never changed the plate's contrast over an evenly lit backdrop, only softened the bright detail
 * in it, so the void goes 84 % -> 88 % where it comes off. Over the worst backdrop there is — a white sky or kerb filling
 * the plate — that puts the HUD's smallest text, the 9 px slate label (`HUD_LBL`), at 5.07:1 where 84 % left it at
 * 4.43:1, so every HUD token clears WCAG AA (4.5:1) with the blur gone. The Phone HUD is excluded: its plates are
 * deliberately thinner at 74 % so a notice over the road ahead lets more of it through (#333).
 */
export const HUD_GLASS_FLAT =
  "pointer-coarse:backdrop-blur-none in-data-[touch-drive]:backdrop-blur-none pointer-coarse:not-in-data-[phone-hud]:bg-lc-void/88 in-data-[touch-drive]:not-in-data-[phone-hud]:bg-lc-void/88";

/** HUD telemetry plate: void at 84 %, a crisp white/10 hairline, light blur; each panel adds its radius and padding. Under the
 * phone HUD (data-phone-hud on <html>) the blur goes: it re-blurs the race every frame, and PhoneHud's own panels have none.
 * There the plate is PhoneHud's 74 % too, so a notice over the road ahead lets more of it through (#333). Touch driving on
 * any other layout drops the blur the same way, a touch heavier instead (`HUD_GLASS_FLAT`) */
export const HUD_GLASS = `border border-white/10 bg-lc-void/84 shadow-lc-pop backdrop-blur-[8px] in-data-[phone-hud]:bg-lc-void/74 in-data-[phone-hud]:backdrop-blur-none ${HUD_GLASS_FLAT}`;
/** Inset well inside a HUD sheet (tyre cards, light pods, elevation box) */
export const HUD_WELL = "border border-lc-titanium bg-lc-well";
/** The HUD's field label (`lc-hud-lbl`: mono 700, 9 px, 0.18em, caps, slate) */
export const HUD_LBL = "lc-hud-lbl";

/** Text built from the messages once per language, for code the HUD runs every frame (src/lib/per-language.ts) */
export { perLanguage };

/** m:ss.mmm (h:mm:ss.mmm from an hour on), or dashes when there is no time yet (or it is not a finite number) */
export function formatLapTime(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms <= 0) return "-:--.---";
  const whole = Math.floor(ms);
  const totalSec = Math.floor(whole / 1000);
  const totalMin = Math.floor(totalSec / 60);
  const hours = Math.floor(totalMin / 60);
  const secs = totalSec % 60;
  const millis = whole % 1000;
  const rest = `${secs.toString().padStart(2, "0")}.${millis.toString().padStart(3, "0")}`;
  return hours > 0 ? `${hours}:${(totalMin % 60).toString().padStart(2, "0")}:${rest}` : `${totalMin}:${rest}`;
}

/**
 * The running lap's clock as the HUD shows it (ms). On the out-lap, from the grid or the pit lane to the line, the
 * sim's timer already runs but no lap is being timed until the car crosses the line: the clock holds at zero there, so
 * a car waiting on the grid shows no seconds ticking. Display only: the timing itself stays the sim's.
 */
export function lapClockMs(t: Pick<CarTelemetry, "currentLapTimeMs" | "outLap">): number {
  return t.outLap ? 0 : t.currentLapTimeMs;
}

/** `lapClockMs` as m:ss.mmm, "0:00.000" while it holds on the out-lap */
export function formatLapClock(t: Pick<CarTelemetry, "currentLapTimeMs" | "outLap">): string {
  const ms = lapClockMs(t);
  return ms > 0 ? formatLapTime(ms) : "0:00.000";
}

/**
 * Authoritative lap number shown on HUD counters (always >= 1):
 * - During any race (AI or multiplayer), uses `race.lap` so the lap-timer box, timing tower, dash, and pause menu
 *   always agree and never inherit stale practice laps or drift by 1 across the start line.
 * - Outside a race (practice / qualifying / time trial), uses `lapCount` relative to the current session baseline.
 */
export function displayLapNumber(t: Pick<CarTelemetry, "lapCount" | "race">, lapBase = 0): number {
  if (t.race) return Math.max(1, t.race.lap);
  return Math.max(1, t.lapCount - lapBase);
}

/**
 * A sector of the running lap that is done and has a time: before the current sector, timed above zero, and never on
 * the out-lap (the car starts on the grid in the last sector, and a restart keeps the last run's times). A sector that
 * is not done is drawn as one to come: neutral, without a time or a mark.
 */
export function sectorDone(t: Pick<CarTelemetry, "currentSector" | "sectorTimesMs" | "outLap">, index: number): boolean {
  return !t.outLap && index + 1 < t.currentSector && t.sectorTimesMs[index] > 0;
}

const sessionWords = perLanguage(() => ({
  qualifying: tr("hud.hudFormat.session.qualifying"),
  timeTrial: tr("hud.hudFormat.session.timeTrial"),
  practice: tr("hud.hudFormat.session.practice"),
}));

/** What a session outside a race is called on the HUD: qualifying, the weekly challenge's time trial, or practice */
export function sessionWord(t: Pick<CarTelemetry, "qualifying" | "timeTrial">): string {
  const w = sessionWords();
  return t.qualifying ? w.qualifying : t.timeTrial ? w.timeTrial : w.practice;
}

/** ss.mmm for sector times */
export function formatSectorTime(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms <= 0) return "--.---";
  return (ms / 1000).toFixed(3);
}

/** The placeholder of a time that does not exist yet (no reference lap, no gap) */
export const NO_TIME = "--.---";

/** Signed delta in seconds, the kit's one spelling: "−0.234" / "+1.020" / "±0.000" */
export function formatDelta(seconds: number): string {
  if (!Number.isFinite(seconds)) return NO_TIME;
  return kitFormatDelta(seconds);
}

/** The largest live delta a readout spells out (s); beyond it the readout holds */
const DELTA_FIT_MAX_S = 999.9;

/**
 * Decimals for a delta that keeps the width of an ordinary one: `digits` under 10 s, one fewer for each further whole
 * digit (the rounding counted, so 9.9996 is already "10.00"), never fewer than one
 */
export function deltaDigits(seconds: number, digits = 3): number {
  const a = Math.min(DELTA_FIT_MAX_S, Math.abs(seconds));
  let d = digits;
  for (let limit = 10; d > 1 && a >= limit - 0.5 * 10 ** -d; limit *= 10) d--;
  return d;
}

/**
 * A live delta as wide as "+0.000" however far off the lap is: "+41.84", "+123.4" (held at ±999.9), so a box sized
 * for an ordinary delta fits every one. `digits` is the most decimals it shows.
 */
export function formatDeltaFit(seconds: number, digits = 3): string {
  if (!Number.isFinite(seconds)) return NO_TIME;
  const s = Math.max(-DELTA_FIT_MAX_S, Math.min(DELTA_FIT_MAX_S, seconds));
  return kitFormatDelta(s, deltaDigits(s, digits));
}

/** "T4" for each corner number, built once per language: the maps' captions read it every frame */
const cornerShorts = perLanguage(() => new Map<number, string>());

/**
 * The corner the car is in, for a map's caption: its number ("T4") and its own name with any leading "Turn 4" and
 * separator taken off ("West Hill Hairpin"), or no name where the data has only the number. Off a corner (turn 0) it
 * is null.
 */
export function cornerLabel(turnNumber: number, turnName: string | undefined): { short: string; name: string | null; full: string } | null {
  if (!(turnNumber > 0)) return null;
  const shorts = cornerShorts();
  let short = shorts.get(turnNumber);
  if (short === undefined) {
    short = tr("hud.hudFormat.cornerShort", { turn: turnNumber });
    shorts.set(turnNumber, short);
  }
  const raw = (turnName ?? "").trim();
  // "Turn 4" and a dash, a colon or a dot before the name, "T4 West Hill", or "Turn 4" alone
  const m = raw.match(/^(?:turn|t)\s*(\d+)\b\s*(?:[\u2014\u2013\-:\u00b7|,.]\s*)?(.*)$/i);
  const name = (m && Number(m[1]) === turnNumber ? m[2] : raw).trim() || null;
  return { short, name, full: name ? `${short} · ${name}` : short };
}

/**
 * A gap between two cars in seconds, one rule for the tower, the MFD tables and the dash: one decimal, or three
 * (`precise`) under ten seconds where a tenth hides the fight; minutes and seconds (1:43) from a hundred, where the
 * field spreads out on a long lap. No sign: the column says which way.
 */
export function formatGap(seconds: number, precise = false): string {
  const s = Math.abs(seconds);
  if (!Number.isFinite(s)) return NO_TIME;
  if (s >= 100) {
    const whole = Math.floor(s);
    return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
  }
  return s.toFixed(precise && s < 10 ? 3 : 1);
}

/* Units: every speed, temperature and pressure the HUD prints goes through these (stored values stay metric) */

/** A speed in km/h as a whole number in the player's unit */
export const formatSpeed = (kmh: number, u: UnitSettings = currentUnits()): string => String(Math.round(speedIn(kmh, u.speed)));
/** "km/h" or "mph" */
export const speedUnit = (u: UnitSettings = currentUnits()): string => SPEED_LABEL[u.speed];
/** A temperature in °C as "92°", or "92°C" / "198°F" with `unit` */
export const formatTemp = (celsius: number, u: UnitSettings = currentUnits(), unit = false): string =>
  `${Math.round(temperatureIn(celsius, u.temperature))}${unit ? TEMPERATURE_LABEL[u.temperature] : "°"}`;
/** A temperature difference in °C, signed ("+4°") */
export const formatTempDelta = (celsius: number, u: UnitSettings = currentUnits()): string => {
  const v = Math.round(temperatureDeltaIn(celsius, u.temperature));
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v)}°`;
};
const PSI_PER_BAR = 14.5037738;
/** A tyre pressure from the telemetry (psi gauge) in the player's unit, without the unit */
export const formatPressurePsi = (psi: number, u: UnitSettings = currentUnits()): string =>
  pressureIn(psi / PSI_PER_BAR, u.pressure).toFixed(pressureDecimals(u.pressure));
/** A pressure difference (psi) in the player's unit, signed */
export const formatPressureDeltaPsi = (psi: number, u: UnitSettings = currentUnits()): string => {
  const text = Math.abs(pressureIn(psi / PSI_PER_BAR, u.pressure)).toFixed(pressureDecimals(u.pressure));
  if (Number(text) === 0) return text;
  return `${psi > 0 ? "+" : "−"}${text}`;
};
/** "bar" or "psi" */
export const pressureUnit = (u: UnitSettings = currentUnits()): string => PRESSURE_LABEL[u.pressure];

/**
 * How a completed sector (or lap) went: `best` the session's best (purple), `pb` a personal best that is not the
 * session's (green), `slower` (amber). On your own the session is yours, so a personal best is the session best;
 * in a race nobody else's sector times are known, so a sector at your best is a personal best.
 */
export type LapMark = "best" | "pb" | "slower";

export function lapMark(ms: number, best: number | null | undefined, solo = true): LapMark {
  if (best && ms > best + 0.5) return "slower";
  return solo ? "best" : "pb";
}

/** The colour of each `LapMark` */
export const LAP_MARK_COLOR: Record<LapMark, string> = { best: HUD_BEST, pb: HUD_GAIN, slower: HUD_CAUTION };
const lapMarkWords = perLanguage(() => ({
  best: tr("hud.hudFormat.lapMark.best"),
  pb: tr("hud.hudFormat.lapMark.pb"),
  slower: tr("hud.hudFormat.lapMark.slower"),
}));
/** The word of each `LapMark`, for the spoken name and the tooltip */
export const LAP_MARK_WORD: Record<LapMark, string> = {
  get best() {
    return lapMarkWords().best;
  },
  get pb() {
    return lapMarkWords().pb;
  },
  get slower() {
    return lapMarkWords().slower;
  },
};

/** Colour of a completed sector (or lap) time against the best (see `lapMark`) */
export function sectorTimeColor(ms: number, best: number | null | undefined, solo = true): string {
  return LAP_MARK_COLOR[lapMark(ms, best, solo)];
}

export { revRangeFor } from "@/lib/sim/rev-range";

/** At or past the shift point (the top of `revRangeFor`): every style lights its rev lights and gear from here */
export const atShiftPoint = (rpm: number, revFull: number): boolean => rpm >= revFull;

/**
 * Driver aids intervening right now, one reading for every panel: the live tuner cutting more than 2 % of the pedal,
 * or the car's own aid flag (the 6-DOF car reports both, and they agree)
 */
export function aidsActive(t: Pick<CarTelemetry, "liveTuner" | "f12026">): { tc: boolean; abs: boolean } {
  const tuner = t.liveTuner;
  return {
    tc: (tuner?.tcCutFraction ?? 0) > 0.02 || Boolean(t.f12026?.tcActive),
    abs: (tuner?.absCutPerWheel ?? []).some((c) => c > 0.02) || Boolean(t.f12026?.absActive),
  };
}

/**
 * Where a race stands, one reading for every panel:
 * - `finished`: the player has taken the chequered flag (phase "finished"). The start lights' flag banner and the
 *   fuel-to-the-flag maths follow this: the player's own race is over, even while others are still running.
 * - `classified`: the classification is out (results present, provisional until `resultsFinal`). The results card
 *   follows this, since it needs the rows to show.
 */
export function raceState(race: RaceStatus | undefined): { finished: boolean; classified: boolean } {
  return { finished: race?.phase === "finished", classified: Boolean(race?.results) };
}

/** How the player's own race ended: at the flag, or out of it (retired, disqualified) */
export interface PlayerFinishState {
  /** The player's race is over (the flag, or out) */
  finished: boolean;
  /** Out of the race: retired or disqualified, not at the flag */
  out: boolean;
  dq: boolean;
  dnfReason: DnfReason | undefined;
}

/**
 * How the player's race ended, for every banner, flag row and header that would otherwise say Finished: the
 * classification once there is one, before it the standings (a retirement is in them at once) and the car's own
 * terminal damage
 */
export function playerFinishState(race: RaceStatus | undefined): PlayerFinishState {
  const result = race?.results?.find((r) => r.isPlayer);
  const standing = race?.standings?.find((e) => e.isPlayer);
  const dq = Boolean(result?.dq || standing?.dq);
  // A car that took the flag and was wrecked after it (on the slowing-down lap) still finished
  const atFlag = !dq && Boolean(result ? !result.dnf && result.finishTimeS !== null : standing?.finished && !standing.retired);
  const out = !atFlag && (dq || Boolean(result?.dnf || standing?.retired || race?.damage?.terminal));
  return {
    finished: race?.phase === "finished",
    out,
    dq,
    dnfReason: out ? (result?.dnfReason ?? standing?.dnfReason ?? (dq ? "track_limits" : undefined)) : undefined,
  };
}

const outWords = perLanguage(() => ({ retired: tr("hud.flagRow.retired"), disqualified: tr("hud.flagRow.disqualified") }));

/** The flag row's word once the player's race is over and they are out of it (Retired, Disqualified); null at the flag */
export function playerOutWord(race: RaceStatus | undefined): string | null {
  const f = playerFinishState(race);
  if (!f.finished || !f.out) return null;
  return f.dq ? outWords().disqualified : outWords().retired;
}

/** Human-readable cause of a DNF or disqualification, or null when the car finished (or no specific cause is known) */
export function dnfReasonLabel(reason: DnfReason | undefined, dq?: boolean): string | null {
  const key = reason ?? (dq ? "track_limits" : undefined);
  return key ? tr(`hud.raceResults.dnfReasons.${key}`) : null;
}

/** A tyre condition (graining, blistering, flat spot, dirt) is flagged on the HUD from this level (0..1) */
export const TYRE_CONDITION_SHOW = 0.12;

/** Tyre compound colours (the kit's one compound table, `COMPOUNDS`), for the parts that are not a `CompoundGlyph` */
export const COMPOUND_COLORS: Record<TireCompound, string> = {
  supersoft: `var(--color-lc-${COMPOUNDS.supersoft.color})`,
  soft: `var(--color-lc-${COMPOUNDS.soft.color})`,
  medium: `var(--color-lc-${COMPOUNDS.medium.color})`,
  hard: `var(--color-lc-${COMPOUNDS.hard.color})`,
  intermediate: `var(--color-lc-${COMPOUNDS.intermediate.color})`,
  wet: `var(--color-lc-${COMPOUNDS.wet.color})`,
};

type Rgb = [number, number, number];
const rgbCache = new Map<string, Rgb>();
/** A token as RGB, read where it is drawn so the palette is followed (tokenColor is cached; so is the parse) */
const rgbOf = (token: ColorToken): Rgb => {
  const hex = tokenColor(token);
  let rgb = rgbCache.get(hex);
  if (!rgb) {
    const n = Number.parseInt(hex.slice(1), 16);
    rgb = [n >> 16, (n >> 8) & 255, n & 255];
    rgbCache.set(hex, rgb);
  }
  return rgb;
};
const scaleRgb = (a: Rgb, k: number): Rgb => [a[0] * k, a[1] * k, a[2] * k];
const mixRgb = (a: Rgb, b: Rgb, u: number) => {
  const k = Math.max(0, Math.min(1, u));
  return `rgb(${Math.round(a[0] + (b[0] - a[0]) * k)}, ${Math.round(a[1] + (b[1] - a[1]) * k)}, ${Math.round(a[2] + (b[2] - a[2]) * k)})`;
};

/**
 * Continuous tread colour against the compound's working window: cold well below it, blending to ideal across the
 * last 25 °C, ideal inside it, caution 10 °C over and hot 20 °C over (85–105 °C → hot past 115 °C by default).
 * The semantic cold / ideal / caution / hot tokens, so the colour-blind palette applies.
 */
export function tyreHeatColor(tempC: number, window: readonly [number, number] = [85, 105]): string {
  const [lo, hi] = window;
  const cold = rgbOf("cold");
  const ideal = rgbOf("ideal");
  if (tempC < lo - 25) return mixRgb(scaleRgb(cold, 0.55), cold, (tempC - (lo - 45)) / 20);
  if (tempC < lo) return mixRgb(cold, ideal, (tempC - (lo - 25)) / 25);
  if (tempC <= hi) return mixRgb(ideal, ideal, 0);
  const caution = rgbOf("caution");
  if (tempC <= hi + 10) return mixRgb(ideal, caution, (tempC - hi) / 10);
  return mixRgb(caution, rgbOf("hot"), (tempC - hi - 10) / 10);
}

/** Brake disc temperature: dim cold below 200 °C, cold to ideal up to 450, ideal to 850, then on to hot */
export function brakeGlowColor(tempC: number): string {
  const cold = rgbOf("cold");
  const ideal = rgbOf("ideal");
  if (tempC < 200) return mixRgb(scaleRgb(cold, 0.3), scaleRgb(cold, 0.6), tempC / 200);
  if (tempC < 450) return mixRgb(scaleRgb(cold, 0.6), ideal, (tempC - 200) / 250);
  if (tempC < 850) return mixRgb(ideal, ideal, 0);
  return mixRgb(ideal, rgbOf("hot"), (tempC - 850) / 150);
}
