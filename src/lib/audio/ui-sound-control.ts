/**
 * The interface sound's switchboard (docs/DESIGN.md §12): the cues' names, the settings, the master volume, and the calls
 * the menus make (play, prime, unlock). It holds no Web Audio and no set. The engine (ui-sound.ts: the sets, the voices,
 * the context) comes with a dynamic import once the sound is on, so a player who keeps it off never downloads it; the
 * settings screen and the installer import only this. While the engine comes in, the latest cue waits for it and sounds
 * if it comes quickly, and a gesture made meanwhile is handed on.
 */
import { SETTINGS_STORAGE_KEY } from "../settings/interface-settings";

// ---- The vocabulary ----------------------------------------------------------------------------------------------

export const UI_SOUND_EVENTS = [
  "move",
  "confirm",
  "back",
  "refuse",
  "toggleOn",
  "toggleOff",
  "tab",
  "tick",
  "open",
  "close",
  "notify",
  "start",
  "holdProgress",
  "holdDone",
] as const;
export type UiSoundEvent = (typeof UI_SOUND_EVENTS)[number];

export const isUiSoundEvent = (v: unknown): v is UiSoundEvent => typeof v === "string" && (UI_SOUND_EVENTS as readonly string[]).includes(v);

export type UiSoundSetId = "felt" | "desk" | "marimba" | "synth";
/** The sample sets first, the synthesised fallback last */
export const UI_SOUND_SET_IDS = ["felt", "desk", "marimba", "synth"] as const satisfies readonly UiSoundSetId[];

/** The widest pan a control's place on screen gives */
export const MAX_PAN = 0.3;
/** Followed by the mouse, the cursor's move is this much quieter and at most this often */
export const HOVER_DB = -6;
export const HOVER_GAP_MS = 100;

export interface PlayOptions {
  /** 0..1: where a value sits in its range (tick, holdProgress) */
  value?: number;
  /**
   * -1..1: the control's place across the screen. A function is asked only once the cue is sure to play, so a cue the
   * rate limit drops costs no layout read
   */
  pan?: number | (() => number);
  /** dB over the set's level (a hover move is quieter) */
  db?: number;
  /** In place of the event's own gap (a hover move comes less often) */
  gapMs?: number;
  /** Seconds from now (a sequence) */
  delay?: number;
  /** Skip the rate limit (an audition, a sequence) */
  force?: boolean;
}

// ---- Settings ------------------------------------------------------------------------------------------------------

export interface UiSoundSettings {
  /** Interface sound is on. Off: nothing is created, and a context made earlier is closed */
  enabled: boolean;
  /** The interface's own level, 0 to 1, under the master volume */
  volume: number;
  set: UiSoundSetId;
  /** The cursor following the mouse makes its (quieter) move sound too */
  hover: boolean;
}

export const DEFAULT_UI_SOUND_SETTINGS: UiSoundSettings = Object.freeze({
  enabled: false,
  volume: 0.6,
  set: "felt",
  hover: true,
});

let settings: UiSoundSettings | null = null;
const settingsListeners = new Set<() => void>();

const unit = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : d);

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);

function normalise(o: Record<string, unknown>, d: UiSoundSettings): UiSoundSettings {
  return {
    enabled: typeof o.enabled === "boolean" ? o.enabled : d.enabled,
    volume: unit(o.volume, d.volume),
    // A set from an earlier version (glass, showroom ...) falls back to the default
    set: typeof o.set === "string" && (UI_SOUND_SET_IDS as readonly string[]).includes(o.set) ? (o.set as UiSoundSetId) : d.set,
    hover: typeof o.hover === "boolean" ? o.hover : d.hover,
  };
}

/** The player's settings record (SETTINGS_STORAGE_KEY), or null */
function readRecord(): Record<string, unknown> | null {
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    const v: unknown = raw ? JSON.parse(raw) : null;
    return isRecord(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * Writes the three into the player's settings record (audio.uiSound, uiSoundSet, uiSoundVolume), the rest of it as it
 * was, as the kit changes them. Only into a record the game has made: the game fills a new one with its defaults
 */
function writeRecord(s: UiSoundSettings): void {
  try {
    const rec = readRecord();
    if (!rec) return;
    const audio = isRecord(rec.audio) ? rec.audio : {};
    if (audio.uiSound === s.enabled && audio.uiSoundSet === s.set && audio.uiSoundVolume === s.volume) return;
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ ...rec, audio: { ...audio, uiSound: s.enabled, uiSoundSet: s.set, uiSoundVolume: s.volume } }));
  } catch {
    // Storage unavailable: for this page only
  }
}

/**
 * From the player's settings (Settings > Audio > Interface sound). The kit's old key (bugesera.uiSound.v1) is carried
 * into them where the game loads its settings (loadPlayerSettings), before anything here reads them
 */
function readSettings(): UiSoundSettings {
  const rec = readRecord();
  const audio = rec && isRecord(rec.audio) ? rec.audio : null;
  return normalise({ enabled: audio?.uiSound, set: audio?.uiSoundSet, volume: audio?.uiSoundVolume }, DEFAULT_UI_SOUND_SETTINGS);
}

const sameSettings = (a: UiSoundSettings, b: UiSoundSettings) =>
  a.enabled === b.enabled && a.volume === b.volume && a.set === b.set && a.hover === b.hover;

/** The interface sound's settings (the same object until they change, for useSyncExternalStore) */
export function getUiSoundSettings(): UiSoundSettings {
  if (settings) return settings;
  if (typeof window === "undefined") return DEFAULT_UI_SOUND_SETTINGS;
  settings = readSettings();
  return settings;
}

/** Changes and saves them into the player's settings (the kit, which has no settings screen of its own) */
export function setUiSoundSettings(patch: Partial<UiSoundSettings>): UiSoundSettings {
  const next = applyUiSoundSettings(patch);
  writeRecord(next);
  return next;
}

/**
 * Changes them for this page without saving: the game's settings hand them over (Settings > Audio saves them with the
 * rest). Switching the sound on brings the engine in; switching it off closes the context and every voice with it
 */
export function applyUiSoundSettings(patch: Partial<UiSoundSettings>): UiSoundSettings {
  const prev = getUiSoundSettings();
  const next = normalise({ ...prev, ...patch }, prev);
  if (sameSettings(prev, next)) return prev;
  settings = next;
  if (!next.enabled) forgetWaiting();
  try {
    engine?.settings(prev, next);
  } catch {
    // The engine's own failure is not the settings'
  }
  if (next.enabled) loadUiSoundEngine();
  for (const fn of settingsListeners) {
    try {
      fn();
    } catch {
      // A listener's own failure is not the sound's
    }
  }
  return next;
}

export function subscribeUiSoundSettings(fn: () => void): () => void {
  settingsListeners.add(fn);
  return () => {
    settingsListeners.delete(fn);
  };
}

// ---- The master volume ---------------------------------------------------------------------------------------------

let masterOverride: { volume: number; muted: boolean } | null = null;
const masterRead = { at: -Infinity, raw: null as string | null, level: 1 };

/**
 * The game's master volume and mute (Settings > Audio), which every sound answers to. The game shell can hand them over
 * as they change; until it does they are read from the saved settings, at most once a second while sounds play.
 */
export function setUiSoundMaster(volume: number, muted: boolean): void {
  masterOverride = { volume: Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 1, muted };
  try {
    engine?.master();
  } catch {
    // Ignore
  }
}

/** The master level now, 0 to 1 (the engine reads it) */
export function masterLevel(): number {
  if (masterOverride) return masterOverride.muted ? 0 : masterOverride.volume;
  const now = Date.now();
  if (now - masterRead.at < 1000) return masterRead.level;
  masterRead.at = now;
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (raw !== masterRead.raw) {
      masterRead.raw = raw;
      const audio = raw ? (JSON.parse(raw) as { audio?: { volume?: unknown; muted?: unknown } }).audio : undefined;
      const volume = typeof audio?.volume === "number" && Number.isFinite(audio.volume) ? Math.min(1, Math.max(0, audio.volume)) : 1;
      masterRead.level = audio?.muted === true ? 0 : volume;
    }
  } catch {
    // Unreadable: as it was
  }
  return masterRead.level;
}

// ---- The engine ----------------------------------------------------------------------------------------------------

/** What the kit and the checks read */
export interface UiSoundDebug {
  /** The engine's module: not asked for (the sound has not been on), coming in, in, or failed to come */
  engine: "off" | "loading" | "ready" | "failed";
  context: string;
  sleeping: boolean;
  voices: number;
  nodes: number;
  chainBuilt: boolean;
  bank: string;
  bankFiles: number;
  bankBytes: number;
  recent: UiSoundEvent[];
  played: number;
  limited: number;
  dropped: number;
  stolen: number;
  peakVoices: number;
  contexts: number;
}

/** The engine's side (ui-sound.ts hands it over as its module loads) */
export interface UiSoundEngine {
  play(event: UiSoundEvent, opts: PlayOptions): boolean;
  prime(): void;
  unlock(): void;
  steal(event: UiSoundEvent, withinS: number): void;
  /** The settings changed (off closes everything; another set brings its takes) */
  settings(prev: UiSoundSettings, next: UiSoundSettings): void;
  /** The master volume changed */
  master(): void;
  /** Everything closed: the voices, the takes and the context (the last installer went) */
  release(): void;
  debug(): Omit<UiSoundDebug, "engine">;
}

/** A cue asked for while the engine comes in sounds if it came within this */
const ENGINE_WAIT_MS = 1200;
/** An engine that did not come is not asked for again sooner than this */
const ENGINE_RETRY_MS = 30_000;

let engine: UiSoundEngine | null = null;
let engineState: UiSoundDebug["engine"] = "off";
let engineFailedAt = -Infinity;
/** While it comes in: the latest cue, and the gesture that came */
let waiting: { event: UiSoundEvent; opts: PlayOptions; at: number } | null = null;
let gesture: "none" | "prime" | "unlock" = "none";
let droppedWaiting = 0;

/**
 * A context made inside a gesture while the engine was still coming in: WebKit lets audio start only in a gesture, and
 * the import resolves after it, so the context is made here, in the gesture, and the engine takes it as its own
 */
let early: AudioContext | null = null;

function makeEarlyContext(): void {
  if (early || engine || typeof window === "undefined") return;
  // Where the browser reports it, a key that is no gesture (Escape) makes none: it would only stay suspended
  const ua = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation;
  if (ua && !ua.hasBeenActive) return;
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return;
  try {
    early = new AudioCtx({ latencyHint: "interactive" });
    void Promise.resolve(early.resume()).catch(() => {});
  } catch {
    early = null;
  }
}

/** The engine takes the context made in a gesture before it came (once) */
export function takeEarlyUiSoundContext(): AudioContext | null {
  const c = early;
  early = null;
  return c && c.state !== "closed" ? c : null;
}

function forgetWaiting(): void {
  if (waiting) droppedWaiting++;
  waiting = null;
  gesture = "none";
  const c = early;
  early = null;
  if (c) {
    try {
      void Promise.resolve(c.close()).catch(() => {});
    } catch {
      // Ignore
    }
  }
}

/** The engine's module calls this as it loads (the kit imports it directly; the game brings it in with loadUiSoundEngine) */
export function registerUiSoundEngine(e: UiSoundEngine): void {
  engine = e;
  engineState = "ready";
  const w = waiting;
  const g = gesture;
  waiting = null;
  gesture = "none";
  if (!getUiSoundSettings().enabled) return;
  try {
    if (g === "unlock") e.unlock();
    else if (g === "prime") e.prime();
    if (w) {
      if (performance.now() - w.at <= ENGINE_WAIT_MS) e.play(w.event, w.opts);
      else droppedWaiting++;
    }
  } catch {
    // Never into the input path
  }
}

/** The engine did not come a moment ago and is not asked for again yet: a context made for it now would wait for nothing */
const engineResting = (): boolean => engineState === "failed" && performance.now() - engineFailedAt < ENGINE_RETRY_MS;

/** Brings the engine in, once the sound is on; nothing while it is off, there already, or coming */
export function loadUiSoundEngine(): void {
  if (engine || engineState === "loading" || typeof window === "undefined" || !getUiSoundSettings().enabled) return;
  if (engineResting()) return;
  engineState = "loading";
  import("./ui-sound").then(
    () => {
      // The module hands itself over as it loads (registerUiSoundEngine)
      if (engine) return;
      engineState = "failed";
      engineFailedAt = performance.now();
      forgetWaiting();
    },
    (err: unknown) => {
      engineState = "failed";
      engineFailedAt = performance.now();
      forgetWaiting();
      console.warn("[ui-sound] the interface sound did not load; the menus stay silent", err);
    },
  );
}

/**
 * Plays one cue of the chosen set. Cheap and safe from any handler: does nothing with the sound off, before the page
 * has had a gesture, or too soon after the same cue; never throws. True when it was scheduled (a cue that waits for the
 * engine, its context or its set's files is not, yet).
 */
export function playUiSound(event: UiSoundEvent, opts: PlayOptions = {}): boolean {
  try {
    if (!getUiSoundSettings().enabled || !isUiSoundEvent(event)) return false;
    if (engine) return engine.play(event, opts);
    if (waiting) droppedWaiting++;
    waiting = { event, opts, at: performance.now() };
    loadUiSoundEngine();
  } catch {
    // Never into the input path
  }
  return false;
}

/**
 * Call inside a user gesture (a key, click or tap; the installer does it on every one): makes the context the first
 * time, once the sound is on, and wakes it if the idle rule put it to sleep. Creates no node.
 */
export function primeUiSound(): void {
  try {
    if (!getUiSoundSettings().enabled) return;
    if (engine) return engine.prime();
    if (gesture === "none") gesture = "prime";
    // Not while a failed engine rests (offline, a stale chunk after a deploy): the context would stay open, unused
    if (!engineResting()) makeEarlyContext();
    loadUiSoundEngine();
  } catch {
    // Never into the input path
  }
}

/** The same from a control that turns the sound on (Settings, the kit): the press that does it is the gesture */
export function unlockUiSound(): void {
  try {
    if (engine) return engine.unlock();
    if (!getUiSoundSettings().enabled) return;
    gesture = "unlock";
    if (!engineResting()) makeEarlyContext();
    loadUiSoundEngine();
  } catch {
    // Never into the input path
  }
}

/** Fades the voices of `event` that started less than `withinS` ago (a cue that turned out to be another) */
export function stealUiSound(event: UiSoundEvent, withinS: number): void {
  try {
    engine?.steal(event, withinS);
  } catch {
    // Ignore
  }
}

/** Closes everything the sound holds (the last installer went); the next cue starts it again */
export function releaseUiSound(): void {
  forgetWaiting();
  try {
    engine?.release();
  } catch {
    // Ignore
  }
}

/** What the kit and the checks read: the engine's state, then the context's, the voices and nodes alive, and counts */
export function uiSoundDebug(): UiSoundDebug {
  const idle: Omit<UiSoundDebug, "engine"> = {
    context: "none",
    sleeping: false,
    voices: 0,
    nodes: 0,
    chainBuilt: false,
    bank: "none",
    bankFiles: 0,
    bankBytes: 0,
    recent: [],
    played: 0,
    limited: 0,
    dropped: 0,
    stolen: 0,
    peakVoices: 0,
    contexts: 0,
  };
  const d = engine ? engine.debug() : idle;
  return { engine: engineState, ...d, dropped: d.dropped + droppedWaiting };
}
