/**
 * Evaluates a baked dash's expressions (`DashExpr`, parsed at bake time by formula-parse.ts) the way SimHub's NCalc
 * does: loose comparisons between numbers, numeric strings and booleans, `and` / `or` on truthiness, and `changed()`
 * remembering each call site's last value. Nothing here runs a dash's own script.
 */
import { DashTime, formatValue, type DashValue } from "./dotnet-format";
import type { DashColorScale, DashExpr } from "./types";

export { DashTime, type DashValue };

/** Reads a property by its canonical name (props.ts) */
export type DashPropReader = (name: string) => DashValue;

/** One call site's `changed()` state */
interface ChangedSlot {
  seen: boolean;
  last: DashValue;
  changedAtMs: number;
}

export class DashEvaluator {
  private readonly slots: ChangedSlot[];
  nowMs = 0;

  constructor(
    slotCount: number,
    private readonly read: DashPropReader
  ) {
    this.slots = Array.from({ length: slotCount }, () => ({ seen: false, last: null, changedAtMs: -Infinity }));
  }

  /** Forgets every `changed()` call site's history (a new run) */
  reset(): void {
    for (const s of this.slots) {
      s.seen = false;
      s.last = null;
      s.changedAtMs = -Infinity;
    }
  }

  eval(e: DashExpr): DashValue {
    switch (e[0]) {
      case "n":
      case "s":
      case "b":
        return e[1];
      case "0":
        return null;
      case "p":
        return this.read(e[1]);
      case "!":
        return !truthy(this.eval(e[1]));
      case "neg": {
        const v = toNumber(this.eval(e[1]));
        return v === null ? null : -v;
      }
      case "?":
        return truthy(this.eval(e[1])) ? this.eval(e[2]) : this.eval(e[3]);
      case "op":
        return this.binary(e[1], e[2], e[3]);
      case "chg":
        return this.changed(e[1], e[2], this.eval(e[3]));
      case "f":
        return this.call(e);
    }
  }

  private binary(op: string, ea: DashExpr, eb: DashExpr): DashValue {
    if (op === "and") return truthy(this.eval(ea)) && truthy(this.eval(eb));
    if (op === "or") return truthy(this.eval(ea)) || truthy(this.eval(eb));
    const a = this.eval(ea);
    const b = this.eval(eb);
    switch (op) {
      case "==":
        return looseEquals(a, b);
      case "!=":
        return !looseEquals(a, b);
      case "<":
      case "<=":
      case ">":
      case ">=": {
        const c = compare(a, b);
        if (c === null) return false;
        return op === "<" ? c < 0 : op === "<=" ? c <= 0 : op === ">" ? c > 0 : c >= 0;
      }
      case "+": {
        if ((typeof a === "string" && toNumber(a) === null) || (typeof b === "string" && toNumber(b) === null)) {
          return formatValue(a, undefined) + formatValue(b, undefined);
        }
        return arith(a, b, (x, y) => x + y);
      }
      case "-":
        return arith(a, b, (x, y) => x - y);
      case "*":
        return arith(a, b, (x, y) => x * y);
      case "/":
        return arith(a, b, (x, y) => x / y);
      case "%":
        return arith(a, b, (x, y) => x % y);
    }
    return null;
  }

  private changed(slot: number, ms: number, v: DashValue): boolean {
    const s = this.slots[slot];
    if (!s) return false;
    if (s.seen && !sameValue(s.last, v)) s.changedAtMs = this.nowMs;
    s.seen = true;
    s.last = v;
    return this.nowMs - s.changedAtMs < ms;
  }

  private call(e: Extract<DashExpr, ["f", ...unknown[]]>): DashValue {
    const [, name, ...args] = e;
    switch (name) {
      case "isnull": {
        const v = this.eval(args[0]);
        if (args.length < 2) return v === null;
        return v === null ? this.eval(args[1]) : v;
      }
      case "timespantoseconds": {
        const v = this.eval(args[0]);
        if (v instanceof DashTime) return v.seconds;
        return toNumber(v) ?? 0;
      }
      case "replace": {
        const s = formatValue(this.eval(args[0]), undefined);
        const from = formatValue(this.eval(args[1]), undefined);
        const to = formatValue(this.eval(args[2]), undefined);
        return from ? s.split(from).join(to) : s;
      }
      case "format": {
        const v = this.eval(args[0]);
        const fmt = formatValue(this.eval(args[1]), undefined);
        return formatValue(v, fmt);
      }
      case "abs": {
        const v = toNumber(this.eval(args[0]));
        return v === null ? null : Math.abs(v);
      }
      case "round": {
        const v = toNumber(this.eval(args[0]));
        const dp = args[1] ? (toNumber(this.eval(args[1])) ?? 0) : 0;
        if (v === null) return null;
        const f = 10 ** dp;
        return (Math.sign(v) * Math.round(Math.abs(v) * f)) / f;
      }
      case "min":
      case "max": {
        const a = toNumber(this.eval(args[0]));
        const b = toNumber(this.eval(args[1]));
        if (a === null || b === null) return null;
        return name === "min" ? Math.min(a, b) : Math.max(a, b);
      }
    }
    return null;
  }
}

/** A value as a number: booleans 1 / 0, times in seconds, numeric strings parsed; null when it is none */
export function toNumber(v: DashValue): number | null {
  if (v === null) return null;
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (v instanceof DashTime) return v.seconds;
  const s = v.trim();
  if (s === "") return null;
  const n = Number(s);
  return Number.isNaN(n) ? null : n;
}

/** A value as a visibility or condition: true, a non-zero number, "true" / a non-zero numeric string */
export function truthy(v: DashValue): boolean {
  if (v === null) return false;
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0 && !Number.isNaN(v);
  if (v instanceof DashTime) return v.seconds !== 0;
  const s = v.trim().toLowerCase();
  if (s === "true") return true;
  if (s === "false" || s === "") return false;
  const n = Number(s);
  return !Number.isNaN(n) && n !== 0;
}

function sameValue(a: DashValue, b: DashValue): boolean {
  if (a instanceof DashTime && b instanceof DashTime) return a.seconds === b.seconds;
  return a === b;
}

function looseEquals(a: DashValue, b: DashValue): boolean {
  if (a === null || b === null) return a === b;
  if (typeof a === "string" && typeof b === "string") return a === b;
  const x = toNumber(a);
  const y = toNumber(b);
  if (x !== null && y !== null) return x === y;
  return formatValue(a, undefined) === formatValue(b, undefined);
}

function compare(a: DashValue, b: DashValue): number | null {
  if (a === null || b === null) return null;
  const x = toNumber(a);
  const y = toNumber(b);
  if (x !== null && y !== null) return x < y ? -1 : x > y ? 1 : 0;
  const s = formatValue(a, undefined);
  const t = formatValue(b, undefined);
  return s < t ? -1 : s > t ? 1 : 0;
}

function arith(a: DashValue, b: DashValue, f: (x: number, y: number) => number): DashValue {
  const x = toNumber(a);
  const y = toNumber(b);
  if (x === null || y === null) return null;
  return f(x, y);
}

/** #AARRGGBB (SimHub) or #RRGGBB to [a, r, g, b] 0..255 */
export function parseArgb(c: string): [number, number, number, number] {
  const h = c.replace("#", "");
  if (h.length === 8) return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), parseInt(h.slice(6, 8), 16)];
  if (h.length === 6) return [255, parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  return [0, 0, 0, 0];
}

/** A SimHub colour as a CSS colour */
export function cssColor(c: string): string {
  const [a, r, g, b] = parseArgb(c);
  return a === 255 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${(a / 255).toFixed(3)})`;
}

/** The colour a value picks on a colour scale: interpolated between the stops, held past the ends */
export function scaleColor(scale: DashColorScale, v: DashValue): string {
  const n = toNumber(v);
  const stops = scale.middle ? [scale.start, scale.middle, scale.end] : [scale.start, scale.end];
  if (n === null) return stops[0][1];
  if (n <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    const [v1, c1] = stops[i];
    const [v0, c0] = stops[i - 1];
    if (n <= v1) {
      const k = v1 === v0 ? 1 : (n - v0) / (v1 - v0);
      const a = parseArgb(c0);
      const b = parseArgb(c1);
      const mix = a.map((x, j) => Math.round(x + (b[j] - x) * k));
      return `#${mix.map((x) => x.toString(16).padStart(2, "0")).join("")}`;
    }
  }
  return stops[stops.length - 1][1];
}
