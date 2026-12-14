/**
 * A SimHub dashboard (.simhubdash / .djson) baked for the game (scripts/dash/bake-simhub-dash.ts): the screens kept,
 * every item lowered to a handful of kinds the renderer draws, and every binding parsed into an expression tree at bake
 * time, so the hosted file is data only (nothing in it is ever run as script).
 */

/**
 * An expression, as a JSON tuple:
 *   ["n", 1.5] number, ["s", "x"] string, ["b", true] boolean, ["0"] null
 *   ["p", "DataCorePlugin.GameData.NewData.Rpms"] a property (canonical name, `props.ts`)
 *   ["op", "+", a, b] binary operator (+ - * / % == != < <= > >= and or)
 *   ["!", a] logical not, ["neg", a] unary minus
 *   ["?", cond, a, b] if(cond, a, b); a JS if / else-if chain is folded into these, its fall-through `null`
 *   ["f", name, ...args] a function (isnull, timespantoseconds, replace, format, abs, round, min, max)
 *   ["chg", slot, ms, a] changed(ms, a): true while `a` changed in the last `ms`; `slot` keeps its state
 */
export type DashExpr =
  | ["n", number]
  | ["s", string]
  | ["b", boolean]
  | ["0"]
  | ["p", string]
  | ["op", DashBinaryOp, DashExpr, DashExpr]
  | ["!", DashExpr]
  | ["neg", DashExpr]
  | ["?", DashExpr, DashExpr, DashExpr]
  | ["f", DashFunction, ...DashExpr[]]
  | ["chg", number, number, DashExpr];

export type DashBinaryOp = "+" | "-" | "*" | "/" | "%" | "==" | "!=" | "<" | "<=" | ">" | ">=" | "and" | "or";

export const DASH_FUNCTIONS = ["isnull", "timespantoseconds", "replace", "format", "abs", "round", "min", "max"] as const;
export type DashFunction = (typeof DASH_FUNCTIONS)[number];

/** A colour scale (SimHub binding mode 4): the value picks a colour between the stops, interpolated */
export interface DashColorScale {
  start: [number, string];
  middle?: [number, string];
  end: [number, string];
}

/** One bound property of an item */
export interface DashBinding {
  expr: DashExpr;
  /** .NET format string for a text (numbers: custom numeric format; times: TimeSpan custom format) */
  format?: string;
  /** Mode 4: the value is mapped through this colour scale */
  colors?: DashColorScale;
}

export type DashBindable = "text" | "visible" | "textColor" | "background" | "value" | "blink";

/** A box's border, drawn inside it: colour and width of each side */
export interface DashBorder {
  color: string;
  t: number;
  r: number;
  b: number;
  l: number;
}

interface DashItemBase {
  /** Position and size in dash pixels (the dash's design size, `BakedDash.width` x `height`) */
  x: number;
  y: number;
  w: number;
  h: number;
  visible: boolean;
  /** 0..1 */
  opacity?: number;
  bind?: Partial<Record<DashBindable, DashBinding>>;
  /** Blinks (on and off every `blinkMs`) while `blink` is true */
  blink?: boolean;
  blinkMs?: number;
}

export interface DashLayer extends DashItemBase {
  kind: "layer";
  children: DashItem[];
}

/** Text in a box; `background` fills the box (corner radius `radius`) */
export interface DashText extends DashItemBase {
  kind: "text";
  text: string;
  /** Font family as the dash names it, mapped to a shipped font by `BakedDash.fonts` */
  font: string;
  size: number;
  weight: number;
  italic: boolean;
  color: string;
  background: string;
  /** 0 left, 1 centre, 2 right */
  hAlign: 0 | 1 | 2;
  /** 0 top, 1 centre, 2 bottom */
  vAlign: 0 | 1 | 2;
  radius?: number;
  border?: DashBorder;
  /** Shown when the bound text is null (a built-in item's NoDataText) */
  noData?: string;
}

export interface DashRect extends DashItemBase {
  kind: "rect";
  background: string;
  radius?: number;
  border?: DashBorder;
}

/** A bar filled from `min` to `max` by `value`: horizontal (`vertical` false) from the left, vertical from the bottom */
export interface DashGauge extends DashItemBase {
  kind: "gauge";
  min: number;
  max: number;
  value: number;
  vertical: boolean;
  color: string;
  background: string;
  /** An image the bar reveals instead of a flat colour (`images` key) */
  image?: string;
}

export interface DashImage extends DashItemBase {
  kind: "image";
  /** `images` key */
  image: string;
  background?: string;
}

export type DashItem = DashLayer | DashText | DashRect | DashGauge | DashImage;

export interface DashScreen {
  name: string;
  background: string;
  items: DashItem[];
}

/** A font face the dash draws with: the family the dash names, the shipped file and its free family name */
export interface DashFontFace {
  /** Family as the dash names it (Segoe UI, Arial) */
  source: string;
  weight: number;
  italic: boolean;
  /** The free font drawn instead and its file (relative to the dash file) */
  family: string;
  file: string;
}

export interface BakedDash {
  format: 1;
  id: string;
  title: string;
  /** The dash's author, from its metadata; null when it names none */
  author: string | null;
  width: number;
  height: number;
  background: string;
  screens: DashScreen[];
  /** The screen shown (SimHub's main preview screen) */
  defaultScreen: number;
  fonts: DashFontFace[];
  /** Images by key: file relative to the dash file */
  images: Record<string, { file: string; w: number; h: number }>;
  /** How many `changed()` slots the bindings use */
  slots: number;
}
