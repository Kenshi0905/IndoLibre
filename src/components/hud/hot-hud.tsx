"use client";

/**
 * React's side of the Zero-React hot-value HUD (hot-hud-writer.ts).
 *
 * A layout opens a hot layer with `useHotLayer` and draws its moving numbers as `<HotEl>` leaves. Each leaf renders its
 * value the ordinary way, so the layout still works with no writer at all (the HUD test page, a layout the pilot has
 * not reached, server rendering), and registers the same fields with the writer, which from then on keeps the node up
 * to date at the telemetry's rate without a single React render.
 *
 * `LiveSlot` is the other half: the panels that still want React, wrapped so that only their own subtree renders when
 * what they show moves, instead of the whole HUD.
 */
import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useSyncExternalStore } from "react";
import type { CarTelemetry } from "@/types/f1";
import type { LapDeltaTracker } from "@/lib/sim/lap-delta";
import { HotHudWriter, HudLiveDerived, hotText, type HotCtx, type HotField, type HotTelemetrySource, type HotValue } from "./hot-hud-writer";

/** What a layout draws through: the live context it reads during a render, and the writer that keeps it up after */
export interface HotLayer {
  ctx: HotCtx;
  writer: HotHudWriter | null;
}

const HotHudContext = createContext<HotLayer | null>(null);

export const HotHudProvider = HotHudContext.Provider;

const nowMs = (): number => (typeof performance === "undefined" ? Date.now() : performance.now());

/**
 * The hot layer a layout draws with: the HUD's own when it runs one (the numbers then move with no render at all),
 * else one of its own kept from the props it is given, so the layout looks and reads exactly the same either way.
 */
export function useHotLayer(fallback: { t: CarTelemetry; deltaS: number | null; lapInvalid: boolean }): HotLayer {
  const above = useContext(HotHudContext);
  const localRef = useRef<{ layer: HotLayer; derived: HudLiveDerived } | null>(null);
  if (localRef.current === null) {
    const derived = new HudLiveDerived();
    localRef.current = { layer: { writer: null, ctx: { t: fallback.t, deltaS: fallback.deltaS, lapInvalid: fallback.lapInvalid, ersState: "neutral" } }, derived };
  }
  const local = localRef.current;
  if (above === null) {
    // No writer: the readings move with the render, from the telemetry the layout was handed
    local.derived.update(fallback.t, nowMs());
    local.layer.ctx.t = fallback.t;
    local.layer.ctx.deltaS = fallback.deltaS;
    local.layer.ctx.lapInvalid = fallback.lapInvalid;
    local.layer.ctx.ersState = local.derived.ersState;
  }
  const layer = above ?? local.layer;
  // A render that rebuilt a leaf from the held telemetry is put right at once, before the frame is painted
  useLayoutEffect(() => {
    layer.writer?.flush();
  });
  return layer;
}

/** The layer inside a layout: `HotEl` and the readers below it */
export function useHotCtx(): HotLayer {
  const layer = useContext(HotHudContext);
  if (layer === null) throw new Error("a hot HUD leaf was drawn outside its layout's hot layer (useHotLayer)");
  return layer;
}

/** `background-color` → `backgroundColor`, for the style React renders from the same field */
function reactStyleName(property: string): string {
  return property.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
}

type HotElProps = {
  /** The tag to draw ("span" by default); an SVG tag works the same way */
  as?: string;
  /** The values this leaf carries. Fixed by the code: the same fields in the same order on every render */
  fields: readonly HotField[];
  className?: string;
  style?: React.CSSProperties;
  children?: React.ReactNode;
} & Record<string, unknown>;

/**
 * One leaf of the HUD whose values the writer keeps. Everything it holds comes from its fields, so what React draws
 * and what the writer writes can never drift apart.
 *
 * A leaf with a `text` field holds that text and nothing else: the writer sets `textContent`, which would clear any
 * element children. Put an icon beside it, in its own leaf.
 */
export const HotEl: React.FC<HotElProps> = ({ as = "span", fields, className, style, children, ...rest }) => {
  const { ctx, writer } = useHotCtx();
  const fieldsRef = useRef(fields);
  fieldsRef.current = fields;
  const bind = useCallback(
    (node: Element | null) => {
      if (!node || !writer) return;
      return writer.bind(node as unknown as Parameters<HotHudWriter["bind"]>[0], fieldsRef);
    },
    [writer],
  );

  const props: Record<string, unknown> = { ...rest, ref: bind };
  let text: React.ReactNode = children;
  let cls = className;
  let css: React.CSSProperties | undefined = style;
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i];
    const value = field.read(ctx);
    const to = field.to;
    if (to === "text") {
      text = hotText(value);
    } else if (to === "class") {
      cls = hotText(value);
    } else if (to.startsWith("style:")) {
      css = { ...css, [reactStyleName(to.slice(6))]: value === null || value === undefined || value === "" ? undefined : value };
    } else {
      props[to.slice(5)] = value === null || value === undefined ? undefined : value;
    }
  }
  if (cls !== undefined) props.className = cls;
  if (css !== undefined) props.style = css;
  return React.createElement(as, props, text);
};

/**
 * A part of a layout that still renders, because what moves there is its shape and not a value: an arrow that turns
 * round, a badge that changes tone, a chip that comes and goes. It renders when `keys` moves, never on a commit that
 * left them alone — and with no writer it simply renders with its layout, as everything did before.
 */
export const HotSlot: React.FC<{ keys: (c: HotCtx) => readonly unknown[]; children: (c: HotCtx) => React.ReactNode }> = ({ keys, children }) => {
  const { ctx, writer } = useHotCtx();
  const keysRef = useRef(keys);
  keysRef.current = keys;
  const [, render] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!writer) return;
    return writer.watch(keysRef, render);
  }, [writer]);
  return <>{children(ctx)}</>;
};

/** A leaf that carries one piece of text and nothing else */
export const HotText: React.FC<{ read: (c: HotCtx) => HotValue; as?: string; className?: string } & Record<string, unknown>> = ({ read, ...rest }) => {
  const fields = useMemo(() => [{ to: "text", read }] as const, [read]);
  return <HotEl fields={fields} {...rest} />;
};

/* ------------------------------------------------------------------------------------------------------------------ */
/* The panels that still render: each one watching only what it shows                                                   */
/* ------------------------------------------------------------------------------------------------------------------ */

/**
 * What a panel shows, as plain values: it renders again when one of them moves. `null` means "everything it shows
 * moves" — the panel renders on every commit, as the whole HUD used to.
 */
export type HotKeys = (t: CarTelemetry) => readonly unknown[] | null;

/** Everything this panel shows moves: render on every commit */
export const LIVE_KEYS: HotKeys = () => null;

const noSubscribe = () => () => {};

/** Whether a panel's own readings moved: the rule behind `LiveSlot` */
export function keysMoved(prev: readonly unknown[] | null, next: readonly unknown[] | null): boolean {
  if (next === null || prev === null) return true;
  if (prev.length !== next.length) return true;
  for (let i = 0; i < next.length; i++) if (!Object.is(prev[i], next[i])) return true;
  return false;
}

/**
 * The newest telemetry, with this component rendering again only when `keys` moves. With no store it is the telemetry
 * handed in, and the component renders with its parent as before.
 */
export function useGatedTelemetry(source: HotTelemetrySource | null | undefined, fallback: CarTelemetry, keys: HotKeys): CarTelemetry {
  const keysRef = useRef(keys);
  keysRef.current = keys;
  const gate = useRef<{ seen: CarTelemetry | null; prev: readonly unknown[] | null; version: number }>({ seen: null, prev: null, version: 0 });
  const subscribe = source?.subscribe ?? noSubscribe;
  const getVersion = useCallback(() => {
    if (!source) return 0;
    const t = source.getSnapshot();
    const g = gate.current;
    if (t === g.seen) return g.version;
    g.seen = t;
    const next = keysRef.current(t);
    if (keysMoved(g.prev, next)) {
      g.prev = next === null ? null : next.slice();
      g.version++;
    }
    return g.version;
  }, [source]);
  const serverVersion = useCallback(() => 0, []);
  useSyncExternalStore(subscribe, getVersion, serverVersion);
  return source ? source.getSnapshot() : fallback;
}

/**
 * A panel that still renders, watching only what it shows. With no store (`source` null) it draws from the telemetry
 * handed in and renders with its parent, exactly as it did before the hot layer.
 */
export const LiveSlot: React.FC<{
  source: HotTelemetrySource | null | undefined;
  fallback: CarTelemetry;
  keys: HotKeys;
  children: (t: CarTelemetry) => React.ReactNode;
}> = ({ source, fallback, keys, children }) => {
  const t = useGatedTelemetry(source, fallback, keys);
  return <>{children(t)}</>;
};

/** The newest telemetry, rendering this component on every commit: for a panel whose whole readout moves */
export function useLiveTelemetry(source: HotTelemetrySource | null | undefined, fallback: CarTelemetry): CarTelemetry {
  return useGatedTelemetry(source, fallback, LIVE_KEYS);
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* The HUD's own writer                                                                                                 */
/* ------------------------------------------------------------------------------------------------------------------ */

/**
 * The HUD's hot layer: a writer on the telemetry store while `active`, sharing the HUD's lap-delta tracker. `null`
 * while the layout in front of the player is not one of the piloted ones, so every other layout keeps exactly the
 * render it had before.
 */
export function useHotHud(source: HotTelemetrySource | null | undefined, active: boolean, tracker: LapDeltaTracker | null, fallback: CarTelemetry): HotLayer | null {
  const ref = useRef<HotLayer | null>(null);
  const on = active && Boolean(source);
  if (on && ref.current === null) {
    const writer = new HotHudWriter(fallback);
    ref.current = { writer, ctx: writer.ctx };
  }
  const layer = ref.current;
  const writer = layer?.writer ?? null;
  useLayoutEffect(() => {
    if (!writer) return;
    writer.derived.useTracker(tracker);
  }, [writer, tracker]);
  useLayoutEffect(() => {
    if (!writer) return;
    writer.attach(on ? (source ?? null) : null);
    return () => writer.attach(null);
  }, [writer, source, on]);
  useLayoutEffect(
    () => () => {
      writer?.dispose();
    },
    [writer],
  );
  return on ? layer : null;
}
