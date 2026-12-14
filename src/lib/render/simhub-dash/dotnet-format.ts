/**
 * The .NET formatting a SimHub dash's texts are written in: custom numeric format strings ("0.0", "+0.00;-0.00",
 * "P 0", "0 LAP"), the standard ones (F2, N0, D3, P1), and TimeSpan custom formats ("mm\:ss\.fff", "ss\.fff").
 * SimHub runs on .NET Framework: numbers round half away from zero, a negative number rounding to zero shows no sign,
 * and the default text of a number is its shortest form within 15 significant digits.
 */

/** A .NET TimeSpan, in seconds */
export class DashTime {
  constructor(readonly seconds: number) {}
}

export type DashValue = number | string | boolean | null | DashTime;

/** Rounds half away from zero to `dp` decimals */
function roundAway(v: number, dp: number): number {
  const f = 10 ** dp;
  const r = Math.round(Math.abs(v) * f + 1e-9) / f;
  return v < 0 ? -r : r;
}

/** .NET Framework's default number text ("G15"): 56 -> "56", 0.1 + 0.2 -> "0.3" */
export function defaultNumberText(v: number): string {
  if (Number.isNaN(v)) return "NaN";
  if (!Number.isFinite(v)) return v > 0 ? "Infinity" : "-Infinity";
  if (v === 0) return "0";
  const p = Number(v.toPrecision(15));
  if (Math.abs(p) >= 1e15 || Math.abs(p) < 1e-5) {
    const [m, e] = p.toExponential().split("e");
    const exp = parseInt(e, 10);
    return `${m.toUpperCase()}E${exp < 0 ? "-" : "+"}${String(Math.abs(exp)).padStart(2, "0")}`;
  }
  return String(p);
}

function groupThousands(int: string): string {
  return int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function standardNumber(v: number, letter: string, precision: number | null): string | null {
  const neg = v < 0;
  const a = Math.abs(v);
  switch (letter.toUpperCase()) {
    case "F": {
      const s = roundAway(a, precision ?? 2).toFixed(precision ?? 2);
      return (neg && Number(s) !== 0 ? "-" : "") + s;
    }
    case "N": {
      const s = roundAway(a, precision ?? 2).toFixed(precision ?? 2);
      const [i, f] = s.split(".");
      return (neg && Number(s) !== 0 ? "-" : "") + groupThousands(i) + (f ? `.${f}` : "");
    }
    case "D": {
      if (!Number.isInteger(v)) return null;
      return (neg ? "-" : "") + String(a).padStart(precision ?? 0, "0");
    }
    case "P": {
      const s = roundAway(a * 100, precision ?? 2).toFixed(precision ?? 2);
      return (neg && Number(s) !== 0 ? "-" : "") + `${groupThousands(s.split(".")[0])}${s.includes(".") ? `.${s.split(".")[1]}` : ""} %`;
    }
    case "G":
      return precision ? String(Number(v.toPrecision(precision))) : defaultNumberText(v);
    default:
      return null;
  }
}

type NumTok = { k: "lit"; v: string } | { k: "0" } | { k: "#" } | { k: "." } | { k: "," } | { k: "%" };

function numberTokens(section: string): NumTok[] {
  const out: NumTok[] = [];
  for (let i = 0; i < section.length; i++) {
    const c = section[i];
    if (c === "\\" && i + 1 < section.length) {
      out.push({ k: "lit", v: section[++i] });
    } else if (c === "'" || c === '"') {
      const end = section.indexOf(c, i + 1);
      const stop = end < 0 ? section.length : end;
      out.push({ k: "lit", v: section.slice(i + 1, stop) });
      i = stop;
    } else if (c === "0" || c === "#" || c === "." || c === "," || c === "%") {
      out.push({ k: c });
    } else {
      out.push({ k: "lit", v: c });
    }
  }
  return out;
}

/** Splits a custom format on its unquoted, unescaped ';' */
function sections(fmt: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;
  for (let i = 0; i < fmt.length; i++) {
    const c = fmt[i];
    if (quote) {
      if (c === quote) quote = null;
      cur += c;
    } else if (c === "\\" && i + 1 < fmt.length) {
      cur += c + fmt[++i];
    } else if (c === "'" || c === '"') {
      quote = c;
      cur += c;
    } else if (c === ";") {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  out.push(cur);
  return out;
}

function customNumber(v: number, fmt: string): string {
  const secs = sections(fmt);
  let section = secs[0];
  let sign = "";
  let value = v;
  if (v < 0 && secs.length >= 2 && secs[1] !== "") {
    section = secs[1];
    value = -v;
  } else if (v < 0) {
    sign = "-";
    value = -v;
  } else if (v === 0 && secs.length >= 3 && secs[2] !== "") {
    section = secs[2];
  }
  const toks = numberTokens(section);
  if (toks.some((t) => t.k === "%")) value *= 100;
  const dot = toks.findIndex((t) => t.k === ".");
  const intToks = dot < 0 ? toks : toks.slice(0, dot);
  const fracToks = dot < 0 ? [] : toks.slice(dot + 1);
  const fracPlaces = fracToks.filter((t) => t.k === "0" || t.k === "#");
  const maxDp = fracPlaces.length;
  let minDp = 0;
  fracPlaces.forEach((t, i) => {
    if (t.k === "0") minDp = i + 1;
  });
  const intPlaces = intToks.filter((t) => t.k === "0" || t.k === "#");
  const firstZero = intPlaces.findIndex((t) => t.k === "0");
  const minInt = firstZero < 0 ? 0 : intPlaces.length - firstZero;
  const grouping = intToks.some((t, i) => t.k === "," && intToks.slice(0, i).some((x) => x.k === "0" || x.k === "#"));

  const rounded = roundAway(value, maxDp);
  if (rounded === 0) sign = "";
  const [intRaw, fracRaw = ""] = rounded.toFixed(maxDp).split(".");
  let frac = fracRaw;
  while (frac.length > minDp && frac.endsWith("0")) frac = frac.slice(0, -1);
  let intDigits = intRaw === "0" ? "" : intRaw;
  if (intDigits.length < minInt) intDigits = intDigits.padStart(minInt, "0");
  if (grouping) intDigits = groupThousands(intDigits);

  // Integer digits fill the integer placeholders from the right; the digits beyond them all go at the first one
  const placeCount = intPlaces.length;
  const digitsAt = (idx: number): string => {
    if (idx === 0 && intDigits.length > placeCount) return intDigits.slice(0, intDigits.length - placeCount + 1);
    const pos = intDigits.length - placeCount + idx;
    return pos >= 0 ? intDigits[pos] : "";
  };
  let out = "";
  let placeIdx = 0;
  for (const t of intToks) {
    if (t.k === "lit") out += t.v;
    else if (t.k === "%") out += "%";
    else if (t.k === "0" || t.k === "#") out += digitsAt(placeIdx++);
  }
  if (placeCount === 0) out = intDigits + out;
  if (dot >= 0) {
    if (frac.length > 0) out += ".";
    let fi = 0;
    for (const t of fracToks) {
      if (t.k === "lit") out += t.v;
      else if (t.k === "%") out += "%";
      else if (t.k === "0" || t.k === "#") out += frac[fi++] ?? "";
    }
  }
  return sign + out;
}

/** A number in a .NET format string (standard or custom); "" falls back to the default text */
export function formatNumber(v: number, fmt: string): string {
  if (!fmt) return defaultNumberText(v);
  if (!Number.isFinite(v)) return defaultNumberText(v);
  const std = /^([A-Za-z])(\d{0,2})$/.exec(fmt);
  if (std) {
    const s = standardNumber(v, std[1], std[2] ? parseInt(std[2], 10) : null);
    if (s !== null) return s;
  }
  return customNumber(v, fmt);
}

/** .NET TimeSpan.ToString() with no format: [-][d.]hh:mm:ss[.fffffff] */
function defaultTimeText(t: DashTime): string {
  const neg = t.seconds < 0;
  const ticks = Math.round(Math.abs(t.seconds) * 1e7);
  const frac = ticks % 1e7;
  const total = Math.floor(ticks / 1e7);
  const d = Math.floor(total / 86400);
  const h = Math.floor(total / 3600) % 24;
  const m = Math.floor(total / 60) % 60;
  const s = total % 60;
  const p2 = (n: number) => String(n).padStart(2, "0");
  return `${neg ? "-" : ""}${d ? `${d}.` : ""}${p2(h)}:${p2(m)}:${p2(s)}${frac ? `.${String(frac).padStart(7, "0")}` : ""}`;
}

/** A TimeSpan in a .NET custom TimeSpan format ("mm\:ss\.fff"); "" or "c" gives the default text */
export function formatTime(t: DashTime, fmt: string): string {
  if (!fmt || fmt === "c" || fmt === "t" || fmt === "T") return defaultTimeText(t);
  const ticks = Math.floor(Math.abs(t.seconds) * 1e7 + 1e-6);
  const fracTicks = ticks % 1e7;
  const total = Math.floor(ticks / 1e7);
  const parts = {
    d: Math.floor(total / 86400),
    h: Math.floor(total / 3600) % 24,
    m: Math.floor(total / 60) % 60,
    s: total % 60,
  };
  let out = "";
  for (let i = 0; i < fmt.length; ) {
    const c = fmt[i];
    if (c === "\\" && i + 1 < fmt.length) {
      out += fmt[i + 1];
      i += 2;
      continue;
    }
    if (c === "'" || c === '"') {
      const end = fmt.indexOf(c, i + 1);
      const stop = end < 0 ? fmt.length : end;
      out += fmt.slice(i + 1, stop);
      i = stop + 1;
      continue;
    }
    let n = 1;
    while (fmt[i + n] === c) n++;
    if (c === "d") out += String(parts.d).padStart(n, "0");
    else if (c === "h") out += String(parts.h).padStart(Math.min(n, 2), "0");
    else if (c === "m") out += String(parts.m).padStart(Math.min(n, 2), "0");
    else if (c === "s") out += String(parts.s).padStart(Math.min(n, 2), "0");
    else if (c === "f") out += String(fracTicks).padStart(7, "0").slice(0, Math.min(n, 7));
    else if (c === "F") out += String(fracTicks).padStart(7, "0").slice(0, Math.min(n, 7)).replace(/0+$/, "");
    else out += c.repeat(n);
    i += n;
  }
  return out;
}

/** A value as a dash text shows it, in `fmt` when it is a number or a time (strings ignore the format, as in .NET) */
export function formatValue(v: DashValue, fmt: string | undefined): string {
  if (v === null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "boolean") return v ? "True" : "False";
  if (v instanceof DashTime) return formatTime(v, fmt ?? "");
  return formatNumber(v, fmt ?? "");
}
