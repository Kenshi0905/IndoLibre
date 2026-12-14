/**
 * The game's side of the anonymous usage counter (usage.ts): a stretch of driving ends when the player leaves the
 * track, changes circuit, car or kind of session, takes the flag, or the page is hidden or closed. Only sent when the
 * online side says the counter is on.
 */
import { useCallback, useEffect, useRef } from "react";
import type { AssistPreset, VehicleModelId } from "@/types/f1";
import { lapConditionsNow, WET_LAP_WATER_MM } from "@/lib/sim/lap-types";
import type { SimRealism } from "@/lib/sim/sim-realism";
import { pageBuild } from "@/lib/build-id";
import { isInstalledApp } from "@/lib/install-app";
import { browserFamily } from "@/lib/render/browser-advice";
import { APPLE_APP, isStoreBuild } from "@/lib/store-mode";
import { isStandaloneHeadset } from "@/lib/vr/headset";
import { getOnlineConfig, watchOnlineConfig } from "./online-config";
import { takeStretchFrames } from "@/lib/render/frame-stats";
import { sendUsageBatch, UsageBatcher, UsageClock, type PauseUse, type UsageExtras, type UsageMode } from "./usage";
import { coresBand, ramBand, takeUsageStretchExtras, usageChannelOf, usageFramesOf, usageRenderNow } from "./usage-render";
import { USAGE_BUILD_RE } from "./usage-modes";
import { challengeAt, challengeCompound, fitsChallenge } from "./weekly-challenge";

export interface UsageState {
  /** On track (not in the menus or loading) */
  driving: boolean;
  /** The pause menu is open: the clock stops, the stretch goes on */
  paused: boolean;
  trackId: string;
  vehicle: VehicleModelId;
  /** The session's kind: practice, against the AI, or a multiplayer race */
  race: "practice" | "ai" | "mp";
  /** Entered in a scheduled race (an open race), not a room */
  scheduledRace: boolean;
  /** What practice is driven with: on the week's circuit and car, to its rules, it is the challenge's time trial */
  assists: AssistPreset;
  realism: SimRealism;
  /** Water on the racing line (mm): a wet track is not the challenge's */
  lineWaterMm: number;
  /** The player has taken the flag */
  raceOver: boolean;
  /** What the car is driven with (touch: the on-screen controls on a keyboard setting) */
  input: NonNullable<UsageExtras["input"]>;
  /** Player opt-in/out from Settings > Profile and data > Data (defaults to true) */
  enabled?: boolean;
}

/** The kind of screen: standalone VR headsets are `vr`; fine pointer is `desktop`; coarse is `phone` below 600 px else `tablet` */
export function usageDevice(coarse: boolean, shortSidePx: number, standaloneVr = false): NonNullable<UsageExtras["device"]> {
  if (standaloneVr) return "vr";
  if (!coarse) return "desktop";
  return shortSidePx < 600 ? "phone" : "tablet";
}

function deviceNow(): UsageExtras["device"] {
  if (typeof window === "undefined") return undefined;
  if (isStandaloneHeadset()) return "vr";
  if (typeof window.matchMedia !== "function") return undefined;
  return usageDevice(window.matchMedia("(pointer: coarse)").matches, Math.min(window.screen.width, window.screen.height), false);
}

/** Coarse hardware & app channel bands read from the browser environment (never identifying) */
function envExtrasNow(): Pick<UsageExtras, "ram" | "cores" | "channel" | "engine"> {
  if (typeof navigator === "undefined") return {};
  const nav = navigator as Navigator & { deviceMemory?: number; userAgentData?: { brands?: readonly { brand: string }[] } };
  const ram = ramBand(nav.deviceMemory);
  const cores = coresBand(nav.hardwareConcurrency);
  const engine = browserFamily(nav.userAgent ?? "", nav.userAgentData?.brands);
  const channel = usageChannelOf({
    appleApp: APPLE_APP,
    storeBuild: isStoreBuild(),
    installed: isInstalledApp(),
    userAgent: nav.userAgent ?? "",
    hostname: typeof window !== "undefined" ? window.location.hostname : undefined,
  });
  return {
    ...(ram ? { ram } : {}),
    ...(cores ? { cores } : {}),
    channel,
    engine,
  };
}

/** The deployed build: its commit from the page (src/lib/build-id.ts); a local build has none */
function buildNow(): string | undefined {
  const id = pageBuild();
  return USAGE_BUILD_RE.test(id) ? id : undefined;
}

/** What a stretch was driven with, sent beside it (never part of what ends a stretch) */
export function usageExtras(s: Pick<Settled, "input" | "wet" | "assists">, device: UsageExtras["device"], buildId: string | undefined): UsageExtras {
  return { input: s.input, device, weather: s.wet ? "wet" : "dry", assists: s.assists, ...(buildId ? { build: buildId } : {}) };
}

/** The mode of a stretch; a multiplayer race is open or a room's as it was when it started */
export function usageModeOf(race: UsageState["race"], scheduledRace: boolean, onChallenge: boolean): UsageMode {
  if (race === "ai") return "ai_race";
  if (race === "mp") return scheduledRace ? "open_race" : "room_race";
  return onChallenge ? "time_trial" : "practice";
}

type Settled = Omit<UsageState, "lineWaterMm"> & { wet: boolean };

/** True when practice so driven is the weekly challenge (the test its board uses) */
export function onChallenge(s: Pick<Settled, "trackId" | "vehicle" | "assists" | "realism" | "wet">): boolean {
  // The tyre and a fixed-setup week's setup are taken as the challenge's: the counter asks which mode was driven, not
  // whether a lap would count
  const conditions = lapConditionsNow({ assists: s.assists, compound: challengeCompound(s.vehicle), lineWaterMm: s.wet ? WET_LAP_WATER_MM : 0, realism: s.realism, vehicle: s.vehicle, trackId: s.trackId, fixedSetup: true });
  return fitsChallenge({ trackId: s.trackId, vehicle: s.vehicle, conditions }, challengeAt(Date.now()));
}

/** The counter's switch as last read; read again with each new stretch (the config keeps its answer a while) */
let usageOn = false;

/** The clock of the counter mounted now (the game has one) */
let activeClock: UsageClock | null = null;

/** A lap the player completed (not the autopilot): counted in the stretch under way, sent with it when it ends */
export function countUsageLap(): void {
  activeClock?.lap();
}

/** A use of the pause menu (an action, a tab, a quick setting): noted in the stretch under way, sent with it */
export function notePauseUse(use: PauseUse): void {
  activeClock?.pauseUse(use);
}

export function useUsageCounter(state: UsageState): void {
  const stateRef = useRef<Settled | null>(null);
  const clockRef = useRef<UsageClock | null>(null);
  /** The extras as they were while last driving: a stretch often ends after the player has left the track */
  const extrasRef = useRef<UsageExtras>({});
  /** Whether the multiplayer race under way is a scheduled one, as it was at its start (a lost entry changes nothing) */
  const scheduledRef = useRef<boolean | null>(null);

  const apply = useCallback(() => {
    const clock = clockRef.current;
    const s = stateRef.current;
    if (!clock || !s) return;
    if (s.enabled === false) {
      clock.discard();
      return;
    }
    scheduledRef.current = s.race === "mp" ? (scheduledRef.current ?? s.scheduledRace) : null;
    const visible = typeof document === "undefined" || document.visibilityState !== "hidden";
    if (!s.driving || !visible) {
      clock.set(null, false);
      return;
    }
    void getOnlineConfig().then((config) => {
      usageOn = config.usage;
    });
    const mode = usageModeOf(s.race, scheduledRef.current ?? false, s.race === "practice" && onChallenge(s));
    clock.set({ trackId: s.trackId, vehicle: s.vehicle, mode }, !s.paused, s.raceOver ? "flag" : "");
    // After the clock: a stretch this change ended is reported with what it was driven with, not what comes next
    extrasRef.current = usageExtras(s, deviceNow(), buildNow());
  }, []);

  useEffect(() => {
    const batcher = new UsageBatcher((lines) => sendUsageBatch(lines));
    // The renderer as the session left it, and the stretch's own frames (counted afresh for each stretch, reported or
    // not), their band also with the kind of screen
    const clock = new UsageClock(
      (line) => {
        if (usageOn && stateRef.current?.enabled !== false) {
          const render = usageRenderNow();
          batcher.add({
            ...line,
            ...extrasRef.current,
            ...envExtrasNow(),
            ...render,
            ...takeUsageStretchExtras(true),
            ...usageFramesOf(takeStretchFrames(), extrasRef.current.device, render.quality),
          });
        }
      },
      undefined,
      () => {
        void takeStretchFrames();
        void takeUsageStretchExtras(false);
      },
    );
    clockRef.current = clock;
    activeClock = clock;
    // The switch as the server has it, followed: a server out of reach when the stretch began still gets its report
    // once it answers (a change of state in between reads it again as well)
    const unwatch = watchOnlineConfig((online) => {
      usageOn = online.config.usage;
    });
    // Hidden or closed ends the stretch and flushes any buffered batch; back on the page starts a new one
    const onPageHide = () => {
      clock.end();
      batcher.flush();
    };
    const onVisibility = () => {
      apply();
      if (document.visibilityState === "hidden") batcher.flush();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", apply);
    apply();
    return () => {
      unwatch();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", apply);
      clock.end();
      batcher.flush();
      clockRef.current = null;
      if (activeClock === clock) activeClock = null;
    };
  }, [apply]);

  // Only what can change the stretch reaches the effect (the water only as wet or dry)
  const { driving, paused, trackId, vehicle, race, scheduledRace, assists, realism, raceOver, input, enabled = true } = state;
  const wet = state.lineWaterMm >= WET_LAP_WATER_MM;
  useEffect(() => {
    stateRef.current = { driving, paused, trackId, vehicle, race, scheduledRace, assists, realism, wet, raceOver, input, enabled };
    apply();
  }, [apply, driving, paused, trackId, vehicle, race, scheduledRace, assists, realism, wet, raceOver, input, enabled]);
}
