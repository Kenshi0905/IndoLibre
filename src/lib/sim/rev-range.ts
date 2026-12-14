/**
 * Where each car's rev lights sit: the dash, the HUD styles and the wheel's shift cue all call the shift at the same
 * rpm.
 */
import { LC26_ENGINE } from "./lc26-data";

/** The shift beep sounds this far short of the car's rev limiter (rpm) */
export const SHIFT_BEEP_BELOW_LIMITER_RPM = 150;

/**
 * The 2026 Formula car's lights: the first at 10,500 rpm, where the fuel energy flow reaches its 3000 MJ/h cap
 * (FIA 2026 PU regulations, art. 5.4.3 / 5.4.4) [regulation], all lit at the shift beep, 150 rpm short of the
 * LC26's limiter. Its auto box upshifts at 12,200 rpm with 14 of 15 lit.
 */
const F1_REV_RANGE: [number, number] = [10_500, LC26_ENGINE.limiterRpm - SHIFT_BEEP_BELOW_LIMITER_RPM];

/**
 * Rev-light range per car: first LED and all-lit rpm (the Formula cars by default; the GT3's 7500 rpm shift point,
 * the Liana's 6500, the 496R's dash LEDs from 8000 to 9400)
 */
export function revRangeFor(carId: string | undefined): [number, number] {
  // 2025 F1 V6: fuel-flow cap starts at 10,500 rpm, auto upshift at 11,850, all 15 lights at 12,050 (< 13,000 limiter)
  if (carId === "lc25") return [10_200, 12_050];
  if (carId === "liana") return [5200, 6500];
  if (carId === "mtr-496r") return [8000, 9400];
  // The C12R's dash has a rev bar, not shift lights: up to its 7500 rpm shift point [spec ai.ini GEARS UP]
  if (carId === "zonda-c12r") return [6300, 7500];
  // The JS P4's steering-wheel LEDs, the first at 6300 rpm, all lit at 6830 [spec digital_instruments.ini]
  if (carId === "ligier-jsp4") return [6300, 6830];
  // The R8's wheel and dash LEDs, the first at 8100 rpm, all lit at 9300 [spec digital_instruments.ini]
  if (carId === "audi-r8-hit") return [8100, 9300];
  // The Oreca's wheel LEDs, the first at 5900 rpm, all lit at 8700 [spec digital_instruments.ini]
  if (carId === "oreca-07") return [5900, 8700];
  // The 680's wheel LEDs, the first at 3100 rpm, all lit at 7600 [spec digital_instruments.ini]
  if (carId === "vanwall-680") return [3100, 7600];
  // The LC-LMDH's lights come on late, as the 963's do, the first at 89 % of the limiter [963], up to the engine speed
  // its regulated power curve is set on (the lights' last stage) [claim]
  if (carId === "lc-lmdh") return [7350, 8100];
  // The classic Nissans up to their shift lights or shift points [spec digital_instruments.ini, drivetrain.ini]
  if (carId === "nissan-r33-jgtc") return [5000, 6700];
  if (carId === "nissan-r32-jtcc") return [6300, 7500];
  // The M1's shift lamp: its LED series from 7500 rpm, full at 8400 [spec digital_instruments.ini]
  if (carId === "bmw-m1-procar") return [7500, 8400];
  // The Scirocco has no shift light: up to its 7000 rpm shift point [derived]
  if (carId === "vw-scirocco-gtx") return [5800, 7000];
  // The Chaparrals have no shift light: up to their 6700 rpm shift point [spec drivetrain.ini AUTO_SHIFTER UP]
  if (carId === "chaparral-2d" || carId === "chaparral-2d-67") return [5600, 6700];
  // The 934 has no shift light: up to its 7200 rpm shift point [spec drivetrain.ini AUTO_SHIFTER UP]
  if (carId === "porsche-934-rsr") return [6000, 7200];
  // The Copa Montana's five dash LEDs: four green from 4900 rpm, amber at 5800, blinking from 5950 [spec
  // digital_instruments.ini LED_0–4]
  if (carId === "copa-montana") return [4900, 5800];
  // The F2007's four wheel LEDs: 17,500, 18,000, 18,500 and 18,700 rpm, under its 18,800 rpm up-shift and 19,000 rpm
  // limiter [spec digital_instruments.ini LED_0–3, drivetrain.ini AUTO_SHIFTER UP]
  if (carId === "f1-2007") return [17_500, 18_700];
  // The LC-GT3's lights from 6400 rpm, where its regulated power plateau starts, all lit at its 7800 rpm up-shift
  // under the 8000 rpm limiter [design]
  if (carId === "lc-gt3") return [6400, 7800];
  // The M6's eight wheel LEDs: green from 4900 rpm, 200 rpm apart, blinking from 6500 [spec extension LED_RPM_0–7]
  if (carId === "bmw-m6-gt3") return [4900, 6500];
  // The MX-5's data has no shift lights: up to its 7250 rpm up-shift [spec drivetrain.ini AUTO_SHIFTER UP], from 1000 below [est]
  if (carId === "mx5-gt4") return [6250, 7250];
  // The Vantage GTE's wheel LEDs, the first at 6700 rpm, all eight lit at 7450, flashing from 7500 [spec digital_instruments.ini]
  if (carId === "aston-vantage-gte") return [6700, 7450];
  // The RSR's shift lights run from 6500 rpm to its limiter light at 8600 [spec digital_instruments.ini]
  if (carId === "porsche-911-rsr") return [6500, 8600];
  // The 488's six wheel LEDs, the first at 5250 rpm, all lit at its 6500 rpm up-shift [spec digital_instruments.ini
  // LED_0–5, drivetrain.ini AUTO_SHIFTER UP]
  if (carId === "ferrari-488-gte") return [5250, 6500];
  // The GT-R's six wheel LEDs: green from 5000 rpm, red from 6500, the last at 7500, past its 7250 rpm limiter, so it
  // shows full at 7000 [spec digital_instruments.ini LED_0–5]
  if (carId === "nissan-gtr-gt1") return [5000, 7000];
  // The CAT04 has no shift light: up to its 11 600 rpm shift point [spec drivetrain.ini AUTO_SHIFTER UP]
  if (carId === "cat04") return [10_000, 11_600];
  // A kart has no shift light and one gear: the lights climb to just under its 16 000 rpm limiter [est]
  if (carId === "ka100") return [12_500, 15_800];
  // The GT3 up to its 7250 rpm up-shift under the endurance trim's 7450 rpm limiter
  return carId === "amg-gt3" ? [5900, 7250] : [...F1_REV_RANGE];
}

/** A rev light's colour band: the HUD and the car's own wheel paint the same LED in the same band */
export type RevLedBand = "green" | "yellow" | "red" | "shift";

/** The band of LED `i` of `count` (15 lights: 5 green, 5 yellow, 3 red, 2 shift) */
export function revLedBand(i: number, count: number): RevLedBand {
  if (i < count / 3) return "green";
  if (i < (2 * count) / 3) return "yellow";
  if (i < (13 * count) / 15) return "red";
  return "shift";
}

/**
 * How many of `count` rev lights are lit at `rpm`, and whether the car is at its shift point (every light on): one
 * reading for the HUD, the car's wheel and the pad's lights, so they never disagree on where the shift is
 */
export function revLeds(rpm: number, [start, full]: readonly [number, number], count: number): { lit: number; atShift: boolean } {
  const r = Number.isFinite(rpm) ? rpm : 0;
  const lit = Math.max(0, Math.min(count, Math.round(((r - start) / (full - start)) * count)));
  return { lit, atShift: r >= full };
}
