/**
 * Interface sound: short cues the menus make as the player moves, confirms, goes back, switches a tab or opens a panel
 * (docs/DESIGN.md §12), with Web Audio and no dependencies.
 *
 * Two kinds of set share the cues, the rate limits and the output chain. The sample sets (Felt piano, Desk, Marimba)
 * play short files rendered with Earshot from public-domain recordings (public/audio/ui/<set>/, made by
 * scripts/audio/earshot_ui_sounds.py): fetched and decoded the first time the sound is on and a gesture has come, only
 * for the chosen set, each play a different take a touch off in pitch and level. The Synth set is the fallback with no
 * files, synthesised on the spot from the data below.
 *
 * In the Synth set each cue is an instrument played in a room, not a beep. A note is built from layers:
 *   (a) a soft body (sine or triangle) with a slightly detuned twin on the other side for width and warmth,
 *   (b) a top that decays fast: glassy inharmonic partials, a tine's FM bark, or a bar's modes,
 *   (c) a breath of band-passed noise on the attack, and for the felted sets a low thock,
 * and how hard it is struck (velocity) sets both its level and its brightness. It keeps to one chord (E maj9), so any
 * run of cues makes harmony, and a value walks that chord.
 *
 *   voices ┬→ dry bus → gentle saturation ─┬→ DC high-pass → Warmth low-pass → limiter → interface level → out
 *          └→ room send → pre-delay → convolution room (a generated impulse) → high-cut → room level ┘
 *
 * Costs nothing until asked: no context and no node exist before the first sound is wanted, and with the sound off
 * nothing is ever made. The context is created only after the page has had a user gesture (the autoplay rules), is
 * suspended once the last voice has rung out for IDLE_SUSPEND_MS, and is closed when the sound is switched off. Every
 * voice stops and disconnects itself when it ends. A cue the browser does not let sound yet is dropped, never queued
 * (bar one held for a context that is starting: it sounds if the start takes under DEFER_MAX_MS). Nothing here throws.
 *
 * The menus never import this module: they call ui-sound-control.ts (the cue names, the settings, play / prime /
 * unlock), which brings it in with a dynamic import once the sound is on, and it hands itself over as it loads
 * (registerUiSoundEngine, at the end). The kit imports it directly, for its board and journeys.
 *
 * The same voices, with the same round robin, repeat dip and tail ducking, render into an OfflineAudioContext
 * (renderUiSound, renderUiSequence), which is how the sets are measured.
 */
import { withBasePath } from "../base-path";
import {
  getUiSoundSettings,
  isUiSoundEvent,
  masterLevel,
  registerUiSoundEngine,
  takeEarlyUiSoundContext,
  UI_SOUND_EVENTS,
  type PlayOptions,
  type UiSoundDebug,
  type UiSoundEvent,
  type UiSoundSetId,
  type UiSoundSettings,
} from "./ui-sound-control";

// The switchboard's side, here too for the kit, which imports the engine itself (ui-sound-control.ts: the menus' calls
// and the settings, which bring this module in with a dynamic import once the sound is on)
export {
  applyUiSoundSettings,
  DEFAULT_UI_SOUND_SETTINGS,
  getUiSoundSettings,
  HOVER_DB,
  HOVER_GAP_MS,
  isUiSoundEvent,
  MAX_PAN,
  playUiSound,
  primeUiSound,
  setUiSoundMaster,
  setUiSoundSettings,
  stealUiSound,
  subscribeUiSoundSettings,
  UI_SOUND_EVENTS,
  UI_SOUND_SET_IDS,
  uiSoundDebug,
  unlockUiSound,
} from "./ui-sound-control";
export type { PlayOptions, UiSoundDebug, UiSoundEvent, UiSoundSetId, UiSoundSettings } from "./ui-sound-control";

// ---- The vocabulary ----------------------------------------------------------------------------------------------

/** When each one plays (the kit's sound board, docs/DESIGN.md §12) */
export const UI_SOUND_WHEN: Record<UiSoundEvent, string> = {
  move: "The cursor moves to another control (arrows, D-pad, Tab; quieter when it follows the mouse)",
  confirm: "A button, link, option or chosen value is pressed",
  back: "Esc, Backspace or B steps back a level",
  refuse: "A press on something that cannot be used now",
  toggleOn: "A switch or check box turns on",
  toggleOff: "A switch or check box turns off",
  tab: "Another tab or category is chosen (LB / RB, Q / E, a click)",
  tick: "A slider or stepper moves a notch; its note follows the value up the set's chord",
  open: "A dialog or panel opens",
  close: "A dialog or panel closes",
  notify: "A toast appears",
  start: "The screen's main action: Drive, Start race",
  holdProgress: "A hold-to-confirm press fills a step; its note rises",
  holdDone: "A hold-to-confirm press completes",
};

// ---- Pitch -----------------------------------------------------------------------------------------------------------

/** Every note is given in semitones from D4 */
const ROOT_HZ = 293.6648;
export const noteHz = (semitones: number): number => ROOT_HZ * 2 ** (semitones / 12);

/** The note a value 0..1 lands on along a walk of notes (a slider dragged plays a run up the chord) */
export function walkNote(value: number, walk: readonly number[]): number {
  if (!walk.length) return 0;
  const v = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
  return walk[Math.round(v * (walk.length - 1))];
}

// ---- Instruments and recipes (data) --------------------------------------------------------------------------------

/** How a set's notes are made. Times in s, levels linear, at full velocity */
export interface Instrument {
  /** (a) The body. Its fall to -60 dB is `t60` at A4, longer for lower notes: t60 × (440 / pitch) ^ slope */
  body: { wave: "sine" | "triangle"; gain: number; attack: number; t60: number; slope: number };
  /** A twin of the body `cents` off, on the other side of the stereo field: warmth and width */
  chorus?: { cents: number; gain: number; width: number };
  /** (b) FM on the body: a tine's bark. Depth `index` × pitch, falling to a twentieth over `decay` */
  fm?: { ratio: number; index: number; decay: number };
  /** (b) Partials over the pitch, inharmonic for glass or a bar; their own fall */
  partials?: readonly { ratio: number; gain: number; t60: number }[];
  /** (c) Breath: band-passed noise on the attack, centred on `ratio` × the pitch (kept within 500 Hz to 6 kHz) */
  breath?: { gain: number; ratio: number; q: number; attack: number; t60: number };
  /** (c) Felt: a low-passed noise thock under the strike */
  felt?: { gain: number; hz: number; t60: number };
  /** A slow tremolo on notes that ring at least `minT60` */
  tremolo?: { hz: number; depth: number; minT60: number };
  /** How much a soft note darkens: the top and breath scale by velocity ^ bright */
  bright: number;
}

/** A note of the set's instrument */
export interface Note {
  /** Semitones from D4; in a recipe that follows a value, from the value's note */
  n: number;
  /** s after the sound's start (humanising adds a few ms to all but the first) */
  at?: number;
  /** 0..1, how hard it is struck (default 0.6) */
  vel?: number;
  /** A slower rise for a swell, s */
  attack?: number;
  /** Its own fall to -60 dB, s (default the instrument's for its pitch) */
  t60?: number;
  /** -1..1 in the stereo field (default spread by the recipe's width) */
  pan?: number;
}

/** A raw layer, for what is not a note: a swell of air, a thud */
export interface ToneLayer {
  kind: "tone";
  /** Semitones from D4 */
  note: number;
  at?: number;
  wave?: "sine" | "triangle";
  gain: number;
  attack: number;
  t60: number;
  /** A pitch glide: semitones over `time` s */
  glide?: { semis: number; time: number };
}

export interface NoiseLayer {
  kind: "noise";
  at?: number;
  gain: number;
  attack: number;
  t60: number;
  filter: "bandpass" | "lowpass" | "highpass";
  hz: number;
  q: number;
  /** The filter moves to this over the layer's rise and most of its fall */
  sweepTo?: number;
}

export type SoundLayer = ToneLayer | NoiseLayer;

export interface SoundRecipe {
  notes: readonly Note[];
  layers?: readonly SoundLayer[];
  /** The sound's level, dB over the notes as written */
  db: number;
  /** Sent to the room, 0 to 1 (scaled by the set's Space) */
  room: number;
  /** The set's instrument changed for this sound (a muted cursor tap, glass on a felted set's confirm) */
  voice?: Partial<Instrument>;
  /** Spread of the notes across the stereo field, 0 to 1 */
  width?: number;
  /** Humanising per play: later notes up to `ms` late, velocity and pitch (cents) either way */
  human?: { ms?: number; vel?: number; cents?: number };
  /** Round robin: each play takes the next (a step up or down the chord, a velocity factor, a few cents) */
  variants?: readonly { dn?: number; vel?: number; cents?: number }[];
  /** The notes ride on a value 0..1 along this walk (semitones from D4) */
  follow?: readonly number[];
}

interface SetBase {
  label: string;
  /** One line for the picker */
  description: string;
  /** What it is made of and its key (the kit's small print) */
  detail: string;
  /** Sent to the shared room, 0 to 1 (the synth sets it per sound) */
  room?: number;
  /** The shared chain's Warmth for this set: 0 clear (16 kHz) to 1 dark (3 kHz), and its touch of saturation */
  warmth: number;
}

/** Synthesised in the browser from the recipes below: no files */
export interface SynthSet extends SetBase {
  kind: "synth";
  instrument: Instrument;
  sounds: Record<UiSoundEvent, SoundRecipe>;
  /** How much of the room is heard, 0 dry to 1 roomy */
  space: number;
}

/**
 * Recorded-sounding files, rendered with Earshot (scripts/audio/earshot_ui_sounds.py): <dir>/manifest.json lists each
 * cue's takes, <dir>/<take>.ogg (Opus) and .mp3. Fetched and decoded the first time the sound is on and a gesture has
 * come, only for the chosen set
 */
export interface SampleSet extends SetBase {
  kind: "samples";
  /** Under the site's base path */
  dir: string;
  room: number;
  /** A value 0..1 moves the take along these semitones (playback rate): a slider dragged climbs the key */
  walk: Partial<Record<UiSoundEvent, readonly number[]>>;
}

export type UiSoundSet = SynthSet | SampleSet;

/*
 * Notes in semitones from D4: E3 -10, G3 -7, A3 -5, B3 -3, D4 0, E4 2, F#4 4, G4 5, G#4 6, A4 7, B4 9, C#5 11, D5 12,
 * D#5 13, E5 14, F#5 16, G#5 18, A5 19, B5 21. `db` places each cue on the ladder, judged by K-weighted loudness of the
 * render through the chain at full level with the set's Space and Warmth (the scratch harness): move under tick,
 * under the switches, under confirm and back, under start.
 */

// Synth (tuned as "Showroom"): E maj9 (E G# B D# F#). Soft glass over a warm body, breath on the attack, a deep room
const SHOWROOM_WALK = [2, 4, 6, 9, 13, 14, 16, 18, 21] as const;
const SHOWROOM_GLASS: Instrument = {
  body: { wave: "sine", gain: 1, attack: 0.006, t60: 0.9, slope: 0.5 },
  chorus: { cents: 6, gain: 0.32, width: 0.5 },
  fm: { ratio: 1, index: 0.3, decay: 0.03 },
  partials: [
    { ratio: 2.76, gain: 0.45, t60: 0.35 },
    { ratio: 5.4, gain: 0.2, t60: 0.15 },
    { ratio: 8.93, gain: 0.08, t60: 0.06 },
  ],
  breath: { gain: 0.5, ratio: 3, q: 1.1, attack: 0.005, t60: 0.07 },
  felt: { gain: 0.5, hz: 600, t60: 0.025 },
  bright: 1.2,
};

const SHOWROOM: Record<UiSoundEvent, SoundRecipe> = {
  move: {
    notes: [{ n: 9, vel: 0.32, t60: 0.18 }],
    voice: {
      partials: [
        { ratio: 2.76, gain: 0.25, t60: 0.07 },
        { ratio: 5.4, gain: 0.08, t60: 0.035 },
      ],
      breath: { gain: 1.3, ratio: 4, q: 0.9, attack: 0.004, t60: 0.06 },
      felt: { gain: 2, hz: 700, t60: 0.018 },
      chorus: { cents: 5, gain: 0.2, width: 0.3 },
    },
    variants: [{}, { vel: 0.85, cents: -4 }, { dn: -3, vel: 0.95 }, { vel: 1.1, cents: 3 }],
    human: { vel: 0.05, cents: 3 },
    db: -18.9,
    room: 0.1,
  },
  tick: {
    notes: [{ n: 0, vel: 0.38, t60: 0.26 }],
    follow: SHOWROOM_WALK,
    voice: { breath: { gain: 0.8, ratio: 4, q: 1, attack: 0.004, t60: 0.05 } },
    human: { vel: 0.04, cents: 2 },
    db: -18.9,
    room: 0.14,
  },
  confirm: {
    notes: [
      { n: 6, vel: 0.5, t60: 0.7 },
      { n: 9, at: 0.06, vel: 0.58, t60: 0.85 },
      { n: 16, at: 0.075, vel: 0.5, t60: 0.95 },
      { n: -10, at: 0.06, vel: 0.32, t60: 0.8 },
    ],
    width: 0.5,
    human: { ms: 8, vel: 0.05, cents: 3 },
    db: -21.9,
    room: 0.42,
  },
  back: {
    notes: [
      { n: 13, vel: 0.42, t60: 0.55 },
      { n: 9, at: 0.06, vel: 0.44, t60: 0.65 },
      { n: 2, at: 0.075, vel: 0.4, t60: 0.75 },
    ],
    width: 0.45,
    human: { ms: 8, vel: 0.05, cents: 3 },
    db: -19.9,
    room: 0.38,
  },
  refuse: {
    notes: [
      { n: -10, vel: 0.45, t60: 0.14 },
      { n: -10, at: 0.1, vel: 0.32, t60: 0.12 },
    ],
    voice: {
      body: { wave: "triangle", gain: 1, attack: 0.004, t60: 0.2, slope: 0 },
      partials: [],
      fm: undefined,
      chorus: undefined,
      breath: { gain: 1.2, ratio: 3, q: 0.8, attack: 0.004, t60: 0.06 },
      felt: { gain: 2.5, hz: 380, t60: 0.05 },
    },
    human: { ms: 6, vel: 0.04 },
    db: -10.8,
    room: 0.12,
  },
  toggleOn: {
    notes: [
      { n: 9, vel: 0.42, t60: 0.4 },
      { n: 16, at: 0.05, vel: 0.46, t60: 0.5 },
    ],
    width: 0.35,
    human: { ms: 5, vel: 0.04, cents: 3 },
    db: -20.9,
    room: 0.28,
  },
  toggleOff: {
    notes: [
      { n: 16, vel: 0.36, t60: 0.35 },
      { n: 9, at: 0.05, vel: 0.4, t60: 0.45 },
    ],
    width: 0.35,
    human: { ms: 5, vel: 0.04, cents: 3 },
    db: -20,
    room: 0.26,
  },
  tab: {
    notes: [
      { n: 4, vel: 0.4, attack: 0.03, t60: 0.6 },
      { n: 13, at: 0.025, vel: 0.3, attack: 0.04, t60: 0.6 },
    ],
    layers: [{ kind: "noise", gain: 0.5, attack: 0.05, t60: 0.22, filter: "bandpass", hz: 1300, q: 1.1, sweepTo: 3400 }],
    width: 0.5,
    human: { ms: 6, vel: 0.04, cents: 3 },
    db: -22.1,
    room: 0.36,
  },
  open: {
    notes: [
      { n: 2, vel: 0.42, attack: 0.09, t60: 0.8 },
      { n: 9, at: 0.03, vel: 0.38, attack: 0.1, t60: 0.8 },
      { n: 16, at: 0.07, vel: 0.34, attack: 0.08, t60: 0.8 },
      { n: 18, at: 0.15, vel: 0.3, t60: 0.7 },
    ],
    layers: [{ kind: "noise", gain: 0.6, attack: 0.12, t60: 0.45, filter: "bandpass", hz: 500, q: 0.9, sweepTo: 2800 }],
    width: 0.6,
    human: { ms: 8, vel: 0.04, cents: 3 },
    db: -23,
    room: 0.5,
  },
  close: {
    notes: [
      { n: 13, vel: 0.34, attack: 0.02, t60: 0.45 },
      { n: 9, at: 0.05, vel: 0.34, attack: 0.03, t60: 0.55 },
      { n: 2, at: 0.1, vel: 0.38, attack: 0.04, t60: 0.65 },
    ],
    layers: [{ kind: "noise", gain: 0.55, attack: 0.03, t60: 0.38, filter: "bandpass", hz: 2600, q: 0.9, sweepTo: 500 }],
    width: 0.55,
    human: { ms: 8, vel: 0.04, cents: 3 },
    db: -21,
    room: 0.46,
  },
  notify: {
    notes: [
      { n: 18, vel: 0.46, t60: 0.7 },
      { n: 21, at: 0.11, vel: 0.44, t60: 0.9 },
      { n: 9, at: 0.11, vel: 0.28, t60: 0.8 },
    ],
    width: 0.5,
    human: { ms: 6, vel: 0.04, cents: 3 },
    db: -23.2,
    room: 0.48,
  },
  start: {
    notes: [
      { n: -10, vel: 0.42, t60: 1.4 },
      { n: 2, vel: 0.46, t60: 1.0 },
      { n: 6, at: 0.075, vel: 0.5, t60: 1.0 },
      { n: 9, at: 0.15, vel: 0.55, t60: 1.1 },
      { n: 13, at: 0.225, vel: 0.58, t60: 1.2 },
      { n: 16, at: 0.3, vel: 0.62, t60: 1.5 },
      { n: 21, at: 0.32, vel: 0.36, t60: 1.4 },
    ],
    layers: [{ kind: "noise", gain: 0.25, attack: 0.18, t60: 0.5, filter: "highpass", hz: 4200, q: 0.7 }],
    width: 0.6,
    human: { ms: 8, vel: 0.04, cents: 3 },
    db: -22,
    room: 0.58,
  },
  holdProgress: {
    notes: [{ n: 0, vel: 0.36, t60: 0.3 }],
    follow: [2, 4, 6, 9, 13, 14],
    human: { vel: 0.03, cents: 2 },
    db: -19.1,
    room: 0.18,
  },
  holdDone: {
    notes: [
      { n: -10, vel: 0.36, t60: 1.2 },
      { n: 2, vel: 0.46, t60: 1.0 },
      { n: 9, at: 0.016, vel: 0.5, t60: 1.1 },
      { n: 13, at: 0.032, vel: 0.5, t60: 1.1 },
      { n: 18, at: 0.05, vel: 0.46, t60: 1.3 },
    ],
    width: 0.6,
    human: { ms: 6, vel: 0.04, cents: 3 },
    db: -23,
    room: 0.55,
  },
};

export const UI_SOUND_SETS: Record<UiSoundSetId, UiSoundSet> = {
  felt: {
    kind: "samples",
    label: "Felt piano",
    description: "A real upright piano played softly, close and warm, in a small room. Recorded notes, rendered with Earshot.",
    detail: "Earshot figures on a felt piano learned from public-domain recordings, in E major",
    dir: "/audio/ui/felt",
    room: 0.12,
    warmth: 0.15,
    walk: { tick: [-3, -1, 0, 2, 4], holdProgress: [-3, 0, 2, 4] },
  },
  desk: {
    kind: "samples",
    label: "Desk",
    description: "Real things a hand does: a fingertip on wood, a trackpad's click, rocker switches, a key, a page, a drawer.",
    detail: "Earshot takes of hand actions learned from public-domain recordings, no notes",
    dir: "/audio/ui/desk",
    room: 0.05,
    warmth: 0.2,
    walk: { tick: [-2, -1, 0, 1, 2], holdProgress: [-1, 0, 1, 2] },
  },
  marimba: {
    kind: "samples",
    label: "Marimba",
    description: "A real marimba played softly with soft mallets: woody, round and short, in a small room.",
    detail: "Earshot figures on a marimba learned from public-domain recordings, in E major",
    dir: "/audio/ui/marimba",
    room: 0.1,
    warmth: 0.15,
    walk: { tick: [-3, -1, 0, 2, 4], holdProgress: [-3, 0, 2, 4] },
  },
  synth: {
    kind: "synth",
    label: "Synth",
    description: "The fallback made in the browser with no files: soft glass bells over a warm body, in a deep room.",
    detail: "Synthesised in E maj9 (E G# B D# F#)",
    instrument: SHOWROOM_GLASS,
    sounds: SHOWROOM,
    space: 0.6,
    warmth: 0.5,
  },
};

/**
 * How often each event may sound and how many of it may ring at once (the oldest is faded when one more comes). A held
 * arrow key repeats at the system's rate (some 30 a second), a held D-pad every 110 ms: `move` keeps up with the pad and
 * thins out the keys; one that comes too soon is dropped.
 */
const POLICY: Record<UiSoundEvent, { gapMs: number; maxSame: number }> = {
  move: { gapMs: 80, maxSame: 2 },
  tick: { gapMs: 35, maxSame: 3 },
  holdProgress: { gapMs: 40, maxSame: 2 },
  confirm: { gapMs: 80, maxSame: 2 },
  back: { gapMs: 80, maxSame: 2 },
  refuse: { gapMs: 150, maxSame: 1 },
  toggleOn: { gapMs: 60, maxSame: 2 },
  toggleOff: { gapMs: 60, maxSame: 2 },
  tab: { gapMs: 70, maxSame: 2 },
  open: { gapMs: 120, maxSame: 1 },
  close: { gapMs: 120, maxSame: 1 },
  notify: { gapMs: 250, maxSame: 2 },
  start: { gapMs: 250, maxSame: 1 },
  holdDone: { gapMs: 250, maxSame: 1 },
};
/**
 * A new cursor move, tick or hold step cuts the tail of the one before over this time constant (s), so a held key
 * stays a clear run of taps and never smears into mud
 */
const DUCK_TAU: Partial<Record<UiSoundEvent, number>> = { move: 0.03, tick: 0.045, holdProgress: 0.045 };
/** Ringing at once, all events together; past it the oldest goes */
const MAX_VOICES = 10;
/** A run of quick repeats (a held arrow, a dragged slider) sinks by this much per repeat, to at most REPEAT_DIP_MAX_DB */
const REPEAT_DIP_DB = 0.75;
const REPEAT_DIP_MAX_DB = 4;
/** Repeats closer than this count as a run */
const REPEAT_RUN_MS = 160;
/** A cue starts this far ahead of the context's clock, so its rise is never cut by the render quantum */
const LEAD_S = 0.008;
/** The context is suspended once nothing has sounded for this long */
const IDLE_SUSPEND_MS = 8000;
/** A cue asked for while the context starts or wakes sounds if that takes less than this, else it is dropped */
const DEFER_MAX_MS = 250;
/** Or, the first time, while the chosen set's files come in (local or cached, well under this) */
const DEFER_BANK_MS = 1200;
/** A set whose files did not come is not asked for again sooner than this */
const BANK_RETRY_MS = 30_000;

// ---- Settings (ui-sound-control.ts keeps them; the engine answers their changes) -------------------------------------

/** The settings changed: off closes everything; another set brings its takes, and Synth, which has none, lets the last go */
function onSettings(prev: UiSoundSettings, next: UiSoundSettings): void {
  if (!next.enabled) return shutdown();
  applyLevel();
  if (next.set !== prev.set) {
    if (UI_SOUND_SETS[next.set].kind !== "samples") dropBank();
    else if (ctx) bankFor(ctx, next.set);
  }
}

// ---- The chain (shared by the live engine and the offline renders) -----------------------------------------------

interface Chain {
  /** Voices in (dry) */
  input: GainNode;
  /** Voices in (to the room) */
  room: GainNode;
  /** The interface level */
  level: GainNode;
  /** The room's return (the set's Space) */
  wet: GainNode;
  /** The room itself (its impulse may come a moment after the chain: see fillRoomSoon) */
  verb: ConvolverNode;
  /** Warmth: the low-pass over everything, and the drive into the saturation and back out */
  warm: BiquadFilterNode;
  drive: GainNode;
  makeup: GainNode;
  nodes: AudioNode[];
  noise: AudioBuffer | null;
}

/** The room's return for a Space: none at 0, as tuned at 0.6, +6.6 dB at 1 */
const wetGain = (space: number) => Math.pow(Math.max(0, space) / 0.6, 1.5);
/** Warmth's low-pass: 16 kHz at 0, about 7 kHz at the default 0.5, 3 kHz at 1 */
const warmHz = (warmth: number) => 16000 * Math.pow(3000 / 16000, Math.min(1, Math.max(0, warmth)));
/** Warmth's drive into the saturation: 1 (barely) to 2.5 (a little colour on the peaks) */
const driveFor = (warmth: number) => 1 + 1.5 * Math.min(1, Math.max(0, warmth));
/** A set's room and warmth: the synth's own; the sample sets bring their room, so only theirs is sent to ours */
const toneOf = (set: UiSoundSet) => ({ space: set.kind === "synth" ? set.space : 0.6, warmth: set.warmth });
/** The saturation's input range: its curve covers ±SAT_RANGE */
const SAT_RANGE = 4;

function buildChain(c: BaseAudioContext, level: number, tone: { space: number; warmth: number }, roomNow = true): Chain {
  const input = c.createGain();
  // Gentle saturation on the dry notes only (the room is not driven): an odd tanh, so no offset, unity for quiet signals
  const drive = c.createGain();
  const shaper = c.createWaveShaper();
  shaper.curve = saturationCurve();
  shaper.oversample = "2x";
  const makeup = c.createGain();
  const d = driveFor(tone.warmth);
  drive.gain.value = d / SAT_RANGE;
  makeup.gain.value = SAT_RANGE / d;
  const sum = c.createGain();
  // No offset: a high-pass far under the lowest note (E3, 165 Hz)
  const dc = c.createBiquadFilter();
  dc.type = "highpass";
  dc.frequency.value = 25;
  dc.Q.value = 0.5;
  const warm = c.createBiquadFilter();
  warm.type = "lowpass";
  warm.frequency.value = warmHz(tone.warmth);
  warm.Q.value = 0.6;
  // A safety limiter for overlaps only: a soft knee above -6 dBFS that every cue alone stays under, so the level ladder
  // stays as tuned. A waveshaper rather than a DynamicsCompressor: Chrome's compressor starts cold and swallows the
  // first short cues after it is built, and adds its own make-up gain
  const limiter = c.createWaveShaper();
  limiter.curve = softLimitCurve();
  limiter.oversample = "none";
  const out = c.createGain();
  out.gain.value = level;
  input.connect(drive);
  drive.connect(shaper);
  shaper.connect(makeup);
  makeup.connect(sum);
  sum.connect(dc);
  dc.connect(warm);
  warm.connect(limiter);
  limiter.connect(out);
  out.connect(c.destination);

  // The room: a pre-delay, then a generated stereo impulse (diffuse, dark, about 2 s), its top cut again, at Space's level
  const room = c.createGain();
  const predelay = c.createDelay(0.1);
  predelay.delayTime.value = 0.02;
  const verb = c.createConvolver();
  verb.normalize = false;
  if (roomNow) verb.buffer = roomImpulse(c);
  const cut = c.createBiquadFilter();
  cut.type = "lowpass";
  cut.frequency.value = 5200;
  cut.Q.value = 0.5;
  const wet = c.createGain();
  wet.gain.value = wetGain(tone.space);
  room.connect(predelay);
  predelay.connect(verb);
  verb.connect(cut);
  cut.connect(wet);
  wet.connect(sum);
  const nodes: AudioNode[] = [input, drive, shaper, makeup, sum, dc, warm, limiter, out, room, predelay, verb, cut, wet];
  return { input, room, level: out, wet, verb, warm, drive, makeup, nodes, noise: null };
}

/** tanh over ±SAT_RANGE, scaled into ±1: with the drive before and the make-up after, quiet notes pass unchanged */
let satCurve: Float32Array<ArrayBuffer> | null = null;
function saturationCurve(): Float32Array<ArrayBuffer> {
  if (satCurve) return satCurve;
  const n = 4097;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  for (let i = 0; i < n; i++) {
    const x = ((i / (n - 1)) * 2 - 1) * SAT_RANGE;
    curve[i] = Math.tanh(x) / SAT_RANGE;
  }
  satCurve = curve;
  return curve;
}

/** Straight through up to half scale (-6 dBFS), then a tanh knee that never passes 0.95; odd, so it adds no DC */
let limitCurve: Float32Array<ArrayBuffer> | null = null;
function softLimitCurve(): Float32Array<ArrayBuffer> {
  if (limitCurve) return limitCurve;
  const n = 4097;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  const knee = 0.5;
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    const a = Math.abs(x);
    const y = a <= knee ? a : knee + (0.95 - knee) * Math.tanh((a - knee) / (0.95 - knee));
    curve[i] = Math.sign(x) * y;
  }
  limitCurve = curve;
  return curve;
}

/**
 * The room's impulse, made once per sample rate from a fixed seed: a few early reflections, then a diffuse tail of
 * decorrelated noise on each side that rises over 6 ms and falls, its highs faster than its lows (two bands: the lows
 * ring 2.1 s to -60 dB, the highs 0.6 s), so the room is dark and smooth. Scaled to unit energy per side.
 */
const ROOM_S = 2.2;
const impulses = new Map<number, [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>]>();
function roomImpulse(c: BaseAudioContext): AudioBuffer {
  const sr = c.sampleRate;
  let data = impulses.get(sr);
  if (!data) {
    const n = Math.ceil(ROOM_S * sr);
    const rng = mulberry32(0x900d);
    const sides: Float32Array<ArrayBuffer>[] = [];
    // Per-sample decay factors, so the loop is a few multiplies a sample (it runs once, on the first cue)
    const aLow = 1 - Math.exp((-2 * Math.PI * 1400) / sr);
    const kLow = 10 ** (-3 / (2.1 * sr));
    const kHigh = 10 ** (-3 / (0.6 * sr));
    const riseN = Math.round(0.006 * sr);
    for (let ch = 0; ch < 2; ch++) {
      const out = new Float32Array(new ArrayBuffer(n * 4));
      let low = 0;
      let gLow = 2.2;
      let gHigh = 0.5;
      for (let i = 0; i < n; i++) {
        const w = rng() * 2 - 1;
        low += aLow * (w - low);
        out[i] = (i < riseN ? i / riseN : 1) * (low * gLow + (w - low) * gHigh);
        gLow *= kLow;
        gHigh *= kHigh;
      }
      // Early reflections: a handful of taps in the first 50 ms, different on each side
      const taps = ch === 0 ? [0.007, 0.013, 0.021, 0.031, 0.043] : [0.009, 0.016, 0.024, 0.035, 0.047];
      taps.forEach((s, k) => {
        const i = Math.round(s * sr);
        if (i < n) out[i] += (k % 2 ? -1 : 1) * 0.5 * 0.8 ** k;
      });
      let energy = 0;
      for (let i = 0; i < n; i++) energy += out[i] * out[i];
      const scale = 1 / Math.sqrt(energy || 1);
      for (let i = 0; i < n; i++) out[i] *= scale;
      sides.push(out);
    }
    data = [sides[0], sides[1]];
    impulses.set(sr, data);
  }
  const buf = c.createBuffer(2, data[0].length, sr);
  buf.copyToChannel(data[0], 0);
  buf.copyToChannel(data[1], 1);
  return buf;
}

/** A second of white noise, zero mean, made once per context from a fixed seed */
function noiseBuffer(c: BaseAudioContext, chain: Chain): AudioBuffer {
  if (chain.noise) return chain.noise;
  const buf = c.createBuffer(1, c.sampleRate, c.sampleRate);
  const data = buf.getChannelData(0);
  const rng = mulberry32(0x5eed);
  let sum = 0;
  for (let i = 0; i < data.length; i++) {
    data[i] = rng() * 2 - 1;
    sum += data[i];
  }
  const mean = sum / data.length;
  for (let i = 0; i < data.length; i++) data[i] -= mean;
  chain.noise = buf;
  return buf;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const dbToGain = (db: number) => 10 ** (db / 20);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** A click-free envelope: a linear rise, an exponential fall of 60 dB, then a few ms down to true zero */
function envelope(p: AudioParam, t: number, attack: number, t60: number, peak: number): number {
  const rise = Math.max(0.001, attack);
  const fall = Math.max(0.005, t60);
  p.setValueAtTime(0, t);
  p.linearRampToValueAtTime(peak, t + rise);
  p.exponentialRampToValueAtTime(Math.max(1e-6, peak * 0.001), t + rise + fall);
  p.linearRampToValueAtTime(0, t + rise + fall + 0.004);
  return t + rise + fall + 0.004;
}

export interface VoiceOptions {
  /** 0..1, for a sound that follows a value */
  value?: number;
  /** -1..1 */
  pan?: number;
  /** dB over the recipe's level */
  db?: number;
  rng?: () => number;
  /** Nothing to the room (the measurement reads the notes alone) */
  dry?: boolean;
  /** Which of the recipe's round-robin variants (counted up by the performer) */
  variant?: number;
}

interface Built {
  out: GainNode;
  nodes: AudioNode[];
  sources: AudioScheduledSourceNode[];
  end: number;
}

interface Bag {
  nodes: AudioNode[];
  sources: AudioScheduledSourceNode[];
}

function panner(c: BaseAudioContext, pan: number, into: AudioNode, bag: Bag): AudioNode {
  if (pan === 0 || typeof c.createStereoPanner !== "function") return into;
  const p = c.createStereoPanner();
  p.pan.value = clamp(pan, -1, 1);
  p.connect(into);
  bag.nodes.push(p);
  return p;
}

function osc(c: BaseAudioContext, type: OscillatorType, hz: number, at: number, stop: number, into: AudioNode, bag: Bag): OscillatorNode {
  const o = c.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(hz, at);
  o.connect(into);
  o.start(at);
  o.stop(stop);
  bag.nodes.push(o);
  bag.sources.push(o);
  return o;
}

function noise(c: BaseAudioContext, chain: Chain, rng: () => number, at: number, stop: number, filter: BiquadFilterNode, bag: Bag): void {
  const src = c.createBufferSource();
  src.buffer = noiseBuffer(c, chain);
  src.loop = true;
  src.connect(filter);
  src.start(at, rng() * 0.9);
  src.stop(stop);
  bag.nodes.push(src, filter);
  bag.sources.push(src);
}

/** One note of an instrument, into `into`; returns when it has fallen silent */
function buildNote(
  c: BaseAudioContext,
  chain: Chain,
  inst: Instrument,
  hz: number,
  at: number,
  vel: number,
  opts: { attack?: number; t60?: number; pan: number; rng: () => number },
  into: AudioNode,
  bag: Bag,
): number {
  const v = clamp(vel, 0.02, 1);
  const bright = Math.pow(v, inst.bright);
  const body = inst.body;
  const t60 = opts.t60 ?? body.t60 * Math.pow(440 / hz, body.slope);
  const attack = Math.max(0.001, opts.attack ?? body.attack);
  const end = at + attack + t60 + 0.004 + 0.006;
  const nyquist = c.sampleRate * 0.45;

  // The note's level, then its tremolo, then its place in the field
  const level = c.createGain();
  level.gain.value = 0.25 + 0.75 * v;
  bag.nodes.push(level);
  let head: AudioNode = panner(c, opts.pan, into, bag);
  if (inst.tremolo && t60 >= inst.tremolo.minT60) {
    const trem = c.createGain();
    trem.gain.value = 1 - inst.tremolo.depth / 2;
    const amount = c.createGain();
    amount.gain.value = inst.tremolo.depth / 2;
    amount.connect(trem.gain);
    bag.nodes.push(trem, amount);
    osc(c, "sine", inst.tremolo.hz * (0.95 + 0.1 * opts.rng()), at, end, amount, bag);
    trem.connect(head);
    head = trem;
  }
  level.connect(head);

  // (a) The body, and its twin a few cents off on the other side
  const bodyAmp = c.createGain();
  bodyAmp.connect(level);
  bag.nodes.push(bodyAmp);
  envelope(bodyAmp.gain, at, attack, t60, body.gain);
  const carrier = osc(c, body.wave, hz, at, end, bodyAmp, bag);
  if (inst.chorus) {
    const twinAmp = c.createGain();
    bag.nodes.push(twinAmp);
    envelope(twinAmp.gain, at, attack * 1.5, t60 * 0.85, inst.chorus.gain * (0.25 + 0.75 * v));
    const side = opts.pan >= 0 ? -1 : 1;
    twinAmp.connect(panner(c, clamp(opts.pan + side * inst.chorus.width, -1, 1), into, bag));
    osc(c, body.wave, hz * 2 ** (inst.chorus.cents / 1200), at, end, twinAmp, bag);
  }
  // (b) The top: FM on the body, and partials that die away fast
  if (inst.fm && inst.fm.index > 0) {
    const depth = c.createGain();
    const d0 = Math.max(1e-3, hz * inst.fm.index * bright);
    depth.gain.setValueAtTime(d0, at);
    depth.gain.exponentialRampToValueAtTime(d0 * 0.05, at + Math.max(0.003, inst.fm.decay));
    depth.connect(carrier.frequency);
    bag.nodes.push(depth);
    osc(c, "sine", hz * inst.fm.ratio, at, end, depth, bag);
  }
  for (const p of inst.partials ?? []) {
    const f = hz * p.ratio;
    if (f > nyquist || p.gain <= 0) continue;
    const amp = c.createGain();
    amp.connect(level);
    bag.nodes.push(amp);
    const pEnd = envelope(amp.gain, at, Math.min(attack, 0.003), p.t60, p.gain * bright) + 0.006;
    osc(c, "sine", f, at, pEnd, amp, bag);
  }
  // (c) Breath on the attack, felt under it
  if (inst.breath && inst.breath.gain > 0) {
    const filter = c.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = clamp(hz * inst.breath.ratio, 500, 6000);
    filter.Q.value = inst.breath.q;
    const amp = c.createGain();
    filter.connect(amp);
    amp.connect(level);
    bag.nodes.push(amp);
    const bEnd = envelope(amp.gain, at, inst.breath.attack, inst.breath.t60, inst.breath.gain * (0.3 + 0.7 * bright)) + 0.006;
    noise(c, chain, opts.rng, at, bEnd, filter, bag);
  }
  if (inst.felt && inst.felt.gain > 0) {
    const filter = c.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = inst.felt.hz * (0.6 + 0.6 * v);
    filter.Q.value = 0.7;
    const amp = c.createGain();
    filter.connect(amp);
    amp.connect(level);
    bag.nodes.push(amp);
    const fEnd = envelope(amp.gain, at, 0.0015, inst.felt.t60, inst.felt.gain * v) + 0.006;
    noise(c, chain, opts.rng, at, fEnd, filter, bag);
  }
  return end;
}

/** A raw layer (a swell of air, a thud), into `into`; returns its end */
function buildLayer(c: BaseAudioContext, chain: Chain, layer: SoundLayer, at: number, rng: () => number, into: AudioNode, bag: Bag): number {
  const amp = c.createGain();
  amp.connect(into);
  bag.nodes.push(amp);
  const stop = envelope(amp.gain, at, layer.attack, layer.t60, layer.gain) + 0.006;
  if (layer.kind === "tone") {
    const hz = noteHz(layer.note);
    const o = osc(c, layer.wave ?? "sine", hz, at, stop, amp, bag);
    if (layer.glide) o.frequency.exponentialRampToValueAtTime(hz * 2 ** (layer.glide.semis / 12), at + layer.glide.time);
  } else {
    const filter = c.createBiquadFilter();
    filter.type = layer.filter;
    filter.frequency.setValueAtTime(layer.hz, at);
    filter.Q.value = layer.q;
    if (layer.sweepTo) filter.frequency.exponentialRampToValueAtTime(layer.sweepTo, at + layer.attack + layer.t60 * 0.6);
    filter.connect(amp);
    noise(c, chain, rng, at, stop, filter, bag);
  }
  return stop;
}

/** Builds and schedules one sound at `t` on the context's clock. The caller owns the result's lifetime */
function buildVoice(c: BaseAudioContext, chain: Chain, set: SynthSet, recipe: SoundRecipe, t: number, o: VoiceOptions): Built {
  const rng = o.rng ?? Math.random;
  const spread = (amount = 0) => (rng() * 2 - 1) * amount;
  const inst: Instrument = recipe.voice ? { ...set.instrument, ...recipe.voice } : set.instrument;
  const human = recipe.human ?? {};
  const variant = recipe.variants?.length ? recipe.variants[(o.variant ?? 0) % recipe.variants.length] : undefined;
  const base = recipe.follow ? walkNote(o.value ?? 0, recipe.follow) : 0;
  const bag: Bag = { nodes: [], sources: [] };

  const out = c.createGain();
  out.gain.value = dbToGain(recipe.db + (o.db ?? 0));
  bag.nodes.push(out);
  const tail = panner(c, clamp(o.pan ?? 0, -1, 1), chain.input, bag);
  if (tail === chain.input) out.connect(chain.input);
  else out.connect(tail);
  if (recipe.room > 0 && !o.dry) {
    const send = c.createGain();
    send.gain.value = recipe.room;
    out.connect(send);
    send.connect(chain.room);
    bag.nodes.push(send);
  }

  let end = t;
  const count = recipe.notes.length;
  recipe.notes.forEach((note, i) => {
    const late = i > 0 && human.ms ? (rng() * human.ms) / 1000 : 0;
    const at = t + (note.at ?? 0) + late;
    const cents = (variant?.cents ?? 0) + spread(human.cents);
    const hz = noteHz(base + note.n + (variant?.dn ?? 0)) * 2 ** (cents / 1200);
    const vel = (note.vel ?? 0.6) * (variant?.vel ?? 1) + spread(human.vel);
    const width = recipe.width ?? 0;
    const pan = note.pan ?? (count > 1 && width ? width * (i % 2 ? 1 : -1) * (0.4 + (0.6 * i) / (count - 1)) : 0);
    end = Math.max(end, buildNote(c, chain, inst, hz, at, vel, { attack: note.attack, t60: note.t60, pan, rng }, out, bag));
  });
  for (const layer of recipe.layers ?? []) end = Math.max(end, buildLayer(c, chain, layer, t + (layer.at ?? 0), rng, out, bag));
  return { out, nodes: bag.nodes, sources: bag.sources, end };
}

// ---- Sample sets ------------------------------------------------------------------------------------------------------

/** The files sit 6 dB over the ladder (scripts/audio/earshot_ui_sounds.py), so each is played this much down */
const SAMPLE_DB = -6;
/** Each play is a touch different: up to this many cents either way (taps more than phrases) and this many dB */
const SAMPLE_JITTER = { tapCents: 12, phraseCents: 5, db: 1 };
const SAMPLE_TAPS: ReadonlySet<UiSoundEvent> = new Set<UiSoundEvent>(["move", "tick", "holdProgress", "refuse", "toggleOn", "toggleOff"]);

/** A set's manifest.json, as far as the engine reads it */
interface SampleManifest {
  cues?: Partial<Record<UiSoundEvent, readonly { name: string }[]>>;
}

interface Bank {
  set: UiSoundSetId;
  state: "loading" | "ready" | "failed";
  /** performance.now() when it failed */
  failedAt?: number;
  /** Each cue's takes, decoded */
  cues: Partial<Record<UiSoundEvent, AudioBuffer[]>>;
  files: number;
  bytes: number;
  ready: Promise<void>;
  /** Stops its fetches when another set takes its place or the sound goes off */
  abort: AbortController | null;
}

/** Opus in Ogg where the browser plays it (Chrome, Firefox, Safari 18.4 on), else MP3 */
function sampleFormat(): "ogg" | "mp3" {
  try {
    return typeof document !== "undefined" && document.createElement("audio").canPlayType('audio/ogg; codecs="opus"') ? "ogg" : "mp3";
  } catch {
    return "mp3";
  }
}

/** One take: the preferred format, then MP3; null when neither comes (a missing file is silence, not an error) */
async function decodeTake(c: BaseAudioContext, dir: string, name: string, b: Bank): Promise<AudioBuffer | null> {
  const signal = b.abort?.signal;
  for (const ext of sampleFormat() === "ogg" ? ["ogg", "mp3"] : ["mp3"]) {
    if (signal?.aborted) return null;
    try {
      const res = await fetch(withBasePath(`${dir}/${name}.${ext}`), { signal });
      if (!res.ok) continue;
      const data = await res.arrayBuffer();
      const bytes = data.byteLength;
      const buf = await c.decodeAudioData(data);
      b.files++;
      b.bytes += bytes;
      return buf;
    } catch {
      // The next format, or none
    }
  }
  return null;
}

/** Fetches and decodes a sample set's takes into `c` (a context's decoded buffers play in any other too) */
function loadBank(c: BaseAudioContext, id: UiSoundSetId): Bank {
  const set = UI_SOUND_SETS[id];
  const b: Bank = {
    set: id,
    state: "loading",
    cues: {},
    files: 0,
    bytes: 0,
    ready: Promise.resolve(),
    abort: typeof AbortController === "function" ? new AbortController() : null,
  };
  if (set.kind !== "samples") {
    b.state = "ready";
    return b;
  }
  b.ready = (async () => {
    try {
      const res = await fetch(withBasePath(`${set.dir}/manifest.json`), { signal: b.abort?.signal });
      if (!res.ok) throw new Error(`${set.dir}/manifest.json: ${res.status}`);
      const m = (await res.json()) as SampleManifest;
      await Promise.all(
        UI_SOUND_EVENTS.map(async (ev) => {
          const takes = m.cues?.[ev];
          if (!Array.isArray(takes)) return;
          const bufs = await Promise.all(takes.map((t) => (typeof t?.name === "string" ? decodeTake(c, set.dir, t.name, b) : null)));
          const list = bufs.filter((x): x is AudioBuffer => x !== null);
          if (list.length) b.cues[ev] = list;
        }),
      );
      if (b.abort?.signal.aborted) throw b.abort.signal.reason;
      // Not one take came (a missing folder, a browser that decodes neither format): failed, so it is asked for again
      // later, rather than ready and silent for good. A cue whose takes alone failed stays silent on its own
      if (b.files === 0) throw new Error(`${set.dir}: none of the set's files decoded`);
      b.state = "ready";
    } catch (err) {
      b.state = "failed";
      b.failedAt = performance.now();
      // Stopped on purpose (another set, the sound off): nothing to say
      if (!b.abort?.signal.aborted) warnOnce("the sound set did not load; the menus stay silent", err);
    }
  })();
  return b;
}

/** Plays one take of a sample set at `t`: along the cue's walk for a value, a touch off in pitch and level, panned */
function buildSampleVoice(c: BaseAudioContext, chain: Chain, set: SampleSet, event: UiSoundEvent, take: AudioBuffer, t: number, o: VoiceOptions): Built {
  const rng = o.rng ?? Math.random;
  const spread = (amount: number) => (rng() * 2 - 1) * amount;
  const bag: Bag = { nodes: [], sources: [] };
  const out = c.createGain();
  out.gain.value = dbToGain(SAMPLE_DB + (o.db ?? 0) + spread(SAMPLE_JITTER.db));
  bag.nodes.push(out);
  const tail = panner(c, clamp(o.pan ?? 0, -1, 1), chain.input, bag);
  if (tail === chain.input) out.connect(chain.input);
  else out.connect(tail);
  if (set.room > 0 && !o.dry) {
    const send = c.createGain();
    send.gain.value = set.room;
    out.connect(send);
    send.connect(chain.room);
    bag.nodes.push(send);
  }
  const walk = set.walk[event];
  const semis = walk && o.value !== undefined ? walkNote(o.value, walk) : 0;
  const cents = spread(SAMPLE_TAPS.has(event) ? SAMPLE_JITTER.tapCents : SAMPLE_JITTER.phraseCents);
  const rate = 2 ** ((semis + cents / 100) / 12);
  const src = c.createBufferSource();
  src.buffer = take;
  src.playbackRate.value = rate;
  src.connect(out);
  const end = t + take.duration / rate;
  // The files fade to silence themselves: the source just ends with them
  src.start(t);
  src.stop(end + 0.005);
  bag.nodes.push(src);
  bag.sources.push(src);
  return { out, nodes: bag.nodes, sources: bag.sources, end };
}

/** Cuts a voice's tail from `at` over the time constant `tau` (a newer tap has come); returns its new end */
function duck(b: Built, at: number, tau: number): number {
  const stop = Math.min(b.end, at + tau * 7);
  try {
    const g = b.out.gain;
    if (typeof g.cancelAndHoldAtTime === "function") g.cancelAndHoldAtTime(at);
    else g.cancelScheduledValues(at);
    g.setTargetAtTime(0, at, tau);
    for (const s of b.sources) s.stop(stop);
  } catch {
    return b.end;
  }
  return stop;
}

function disconnectAll(nodes: readonly AudioNode[]): void {
  for (const n of nodes) {
    try {
      n.disconnect();
    } catch {
      // Already gone
    }
  }
}

// ---- The performer: rate limits, round robin, the repeat dip and tail ducking (live and offline alike) ---------------

interface Played {
  event: UiSoundEvent;
  /** On the context's clock */
  start: number;
  end: number;
  built: Built;
}

class Performer {
  private last = new Map<UiSoundEvent, number>();
  private runs = new Map<UiSoundEvent, number>();
  private turns = new Map<UiSoundEvent, number>();
  private picks = new Map<UiSoundEvent, number>();

  /** Which of a cue's `n` takes plays: any but the one played last */
  pick(event: UiSoundEvent, n: number, rng: () => number): number {
    if (n <= 1) return 0;
    const last = this.picks.get(event);
    let i = Math.floor(rng() * (last === undefined ? n : n - 1));
    if (last !== undefined && i >= last) i++;
    this.picks.set(event, i);
    return i;
  }

  /** Whether `event` may sound at `t` (s on the context's clock), and how: null when the rate limit drops it */
  plan(event: UiSoundEvent, t: number, gapMs: number, force: boolean): { variant: number; dipDb: number } | null {
    const last = this.last.get(event);
    // Either way round: a journey schedules its steps ahead of the clock
    if (!force && last !== undefined && Math.abs(t - last) * 1000 < gapMs) return null;
    const run = last !== undefined && Math.abs(t - last) * 1000 < REPEAT_RUN_MS ? (this.runs.get(event) ?? 0) + 1 : 0;
    this.runs.set(event, run);
    this.last.set(event, t);
    const variant = (this.turns.get(event) ?? -1) + 1;
    this.turns.set(event, variant);
    const dipDb = DUCK_TAU[event] !== undefined ? -Math.min(REPEAT_DIP_MAX_DB, run * REPEAT_DIP_DB) : 0;
    return { variant, dipDb };
  }

  /** A new tap of `event` at `t` cuts the tails of the earlier ones still ringing */
  duckBefore(event: UiSoundEvent, t: number, played: readonly Played[]): void {
    const tau = DUCK_TAU[event];
    if (tau === undefined) return;
    for (const p of played) if (p.event === event && p.start < t - 0.005 && p.end > t) p.end = duck(p.built, t, tau);
  }
}

// ---- The live engine -------------------------------------------------------------------------------------------------

interface Voice extends Played {
  left: number;
  done: boolean;
}

let ctx: AudioContext | null = null;
let chain: Chain | null = null;
let performer = new Performer();
/** Suspended by the idle rule (a later cue wakes it), as against never started */
let sleeping = false;
/** A gesture reached primeUiSound / unlockUiSound (for browsers without navigator.userActivation) */
let sawGesture = false;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let warned = false;
const voices: Voice[] = [];
let deferred: { event: UiSoundEvent; opts: PlayOptions; at: number } | null = null;
const stats = { played: 0, limited: 0, dropped: 0, stolen: 0, peakVoices: 0, contexts: 0 };
/** The last cues scheduled, newest last (the kit shows them; the checks read them) */
const recent: UiSoundEvent[] = [];
/** The chosen sample set's takes (one set at a time) */
let bank: Bank | null = null;

/** The chosen sample set's takes: the first ask starts the fetch, another set replaces them, a failure waits a while */
function bankFor(c: BaseAudioContext, id: UiSoundSetId): Bank {
  const retry = bank?.state === "failed" && performance.now() - (bank.failedAt ?? 0) > BANK_RETRY_MS;
  if (!bank || bank.set !== id || retry) {
    dropBank();
    bank = loadBank(c, id);
  }
  return bank;
}

/** Lets the takes go, and stops the fetches of a set still coming in */
function dropBank(): void {
  try {
    if (bank?.state === "loading") bank.abort?.abort();
  } catch {
    // Ignore
  }
  bank = null;
}

/**
 * Whether the page may start audio. Where the browser reports it, the browser decides: Escape and a bare mouse move are
 * no gesture, and a context made after them would only stay suspended and log a warning. Elsewhere, a key or press that
 * reached primeUiSound.
 */
const hasActivation = (): boolean => {
  const ua = typeof navigator !== "undefined" ? (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation : undefined;
  return ua ? ua.hasBeenActive : sawGesture;
};

function warnOnce(message: string, err: unknown): void {
  if (warned) return;
  warned = true;
  console.warn(`[ui-sound] ${message}`, err);
}

function contextNow(): AudioContext | null {
  if (ctx) return ctx;
  if (typeof window === "undefined" || !getUiSoundSettings().enabled) return null;
  // Made in the gesture by the switchboard while this module was still coming in (WebKit starts audio only in one)
  const early = takeEarlyUiSoundContext();
  if (!early && !hasActivation()) return null;
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!early && !AudioCtx) return null;
  try {
    ctx = early ?? new AudioCtx({ latencyHint: "interactive" });
    stats.contexts++;
    sleeping = false;
    performer = new Performer();
  } catch (err) {
    warnOnce("no audio context; the menus stay silent", err);
    return null;
  }
  return ctx;
}

function resume(c: AudioContext): Promise<void> {
  try {
    return Promise.resolve(c.resume()).catch(() => {});
  } catch {
    return Promise.resolve();
  }
}

/**
 * Making the room's impulse and handing it to the convolver takes some 15 to 20 ms of main thread, once per context: it
 * is done just after the handler that asked for the first cue, not inside it, so no input waits for it. That first cue
 * sounds without the room
 */
function fillRoomSoon(c: AudioContext, ch: Chain): void {
  setTimeout(() => {
    if (ctx !== c || chain !== ch || ch.verb.buffer) return;
    try {
      ch.verb.buffer = roomImpulse(c);
    } catch (err) {
      warnOnce("no room; the cues play dry", err);
    }
  }, 0);
}

/** The interface level, and the room's return and the warmth of the chosen set (smoothly, never a click) */
function applyLevel(): void {
  if (!ctx || !chain) return;
  const s = getUiSoundSettings();
  const now = ctx.currentTime;
  const set = (p: AudioParam, v: number) => {
    try {
      p.setTargetAtTime(v, now, 0.03);
    } catch {
      p.value = v;
    }
  };
  set(chain.level.gain, s.volume * masterLevel());
  const tone = toneOf(UI_SOUND_SETS[s.set]);
  set(chain.wet.gain, wetGain(tone.space));
  set(chain.warm.frequency, warmHz(tone.warmth));
  const d = driveFor(tone.warmth);
  set(chain.drive.gain, d / SAT_RANGE);
  set(chain.makeup.gain, SAT_RANGE / d);
}

/** primeUiSound's engine side: makes the context the first time, wakes it from the idle rule, starts the set's files */
function prime(): void {
  try {
    if (!getUiSoundSettings().enabled) return;
    sawGesture = true;
    const c = contextNow();
    if (c && c.state === "suspended") void resume(c).then(() => (sleeping = false));
    // The chosen sample set starts loading with the first gesture, ahead of the cue it brings
    const set = getUiSoundSettings().set;
    if (c && UI_SOUND_SETS[set].kind === "samples") bankFor(c, set);
  } catch {
    // Never into the input path
  }
}

/** unlockUiSound's: the same, from the press that turns the sound on (it is the gesture) */
function unlock(): void {
  sawGesture = true;
  prime();
}

function release(v: Voice): void {
  if (v.done) return;
  v.done = true;
  disconnectAll(v.built.nodes);
  const i = voices.indexOf(v);
  if (i >= 0) voices.splice(i, 1);
  if (voices.length) return;
  if (closeWhenQuiet) shutdown();
  else if (ctx) armIdle();
}

/** The last installer went while a cue still rang (a press that left the page): closed once it has rung out */
let closeWhenQuiet = false;

/** releaseUiSound's: everything closed, now or, while a cue still rings, as soon as it ends (never cut at full level) */
function releaseAll(): void {
  if (voices.some((v) => !v.done)) closeWhenQuiet = true;
  else shutdown();
}

/** Fades a voice out over a few ms and stops it (a newer one takes its place) */
function steal(v: Voice, c: BaseAudioContext): void {
  if (v.done) return;
  v.end = duck(v.built, c.currentTime, 0.006);
  stats.stolen++;
}

function armIdle(): void {
  if (idleTimer !== null) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    idleTimer = null;
    const c = ctx;
    if (!c || voices.length || c.state !== "running") return;
    sleeping = true;
    try {
      void Promise.resolve(c.suspend()).catch(() => {});
    } catch {
      // Ignore
    }
  }, IDLE_SUSPEND_MS);
}

/** Everything off: the voices, the chain and the context */
function shutdown(): void {
  closeWhenQuiet = false;
  if (idleTimer !== null) clearTimeout(idleTimer);
  idleTimer = null;
  deferred = null;
  // The decoded takes go too, and a set still coming in stops: off holds nothing
  dropBank();
  // The context first, so the voices let go below arm no idle timer
  const c = ctx;
  ctx = null;
  for (const v of [...voices]) release(v);
  if (chain) disconnectAll(chain.nodes);
  chain = null;
  sleeping = false;
  if (c) {
    try {
      void Promise.resolve(c.close()).catch(() => {});
    } catch {
      // Ignore
    }
  }
}

/** playUiSound's engine side: now, or held a moment for a context that starts or a set whose files come in */
function play(event: UiSoundEvent, opts: PlayOptions = {}): boolean {
  try {
    const s = getUiSoundSettings();
    if (!s.enabled || !isUiSoundEvent(event)) return false;
    const c = contextNow();
    if (!c) {
      stats.dropped++;
      return false;
    }
    const b = UI_SOUND_SETS[s.set].kind === "samples" ? bankFor(c, s.set) : null;
    if (c.state !== "running" || b?.state === "loading") {
      // Starting, asleep or still loading its takes: one cue waits for it, and sounds if it is quick about it. Blocked
      // (no gesture yet): dropped
      const mine = { event, opts, at: performance.now() };
      if (deferred) stats.dropped++;
      deferred = mine;
      const wait = b?.state === "loading" ? DEFER_BANK_MS : DEFER_MAX_MS;
      void Promise.all([resume(c), b?.ready]).then(() => {
        // Only its own cue: a later one (another set's preview, whose files a stopped set's early end must not
        // pretend are in) waits on its own promise
        if (deferred !== mine) return;
        const d = mine;
        deferred = null;
        if (ctx !== c || c.state !== "running") return;
        sleeping = false;
        if (performance.now() - d.at <= wait) schedule(c, d.event, d.opts);
        else stats.dropped++;
      });
      return false;
    }
    return schedule(c, event, opts);
  } catch (err) {
    warnOnce("a cue failed", err);
    return false;
  }
}

function schedule(c: AudioContext, event: UiSoundEvent, opts: PlayOptions): boolean {
  const s = getUiSoundSettings();
  const policy = POLICY[event];
  const t = c.currentTime + LEAD_S + Math.max(0, opts.delay ?? 0);
  const set = UI_SOUND_SETS[s.set];
  // A sample set plays only once its takes are in, and a cue it has no take for is silent
  const takes = set.kind === "samples" ? (bank?.set === s.set && bank.state === "ready" ? bank.cues[event] : undefined) : undefined;
  if (set.kind === "samples" && !takes?.length) return false;
  const plan = performer.plan(event, t, opts.gapMs ?? policy.gapMs, opts.force === true);
  if (!plan) {
    stats.limited++;
    return false;
  }
  if (!chain) {
    chain = buildChain(c, s.volume * masterLevel(), toneOf(set), false);
    fillRoomSoon(c, chain);
  } else applyLevel();
  // Room for this one: the oldest of the same cue past its limit, then the oldest of all past the total. Only voices
  // sounding now and still sounding when this one starts count: a sequence's later steps wait their turn untouched
  const sounding = (v: Voice) => !v.done && v.start <= c.currentTime + LEAD_S && v.end > t;
  performer.duckBefore(event, t, voices.filter((v) => !v.done));
  const same = voices.filter((v) => v.event === event && sounding(v));
  for (let i = 0; i <= same.length - policy.maxSame; i++) steal(same[i], c);
  const live = voices.filter(sounding);
  for (let i = 0; i <= live.length - MAX_VOICES; i++) steal(live[i], c);
  const vo: VoiceOptions = {
    value: opts.value,
    pan: typeof opts.pan === "function" ? opts.pan() : opts.pan,
    db: (opts.db ?? 0) + plan.dipDb,
    variant: plan.variant,
  };
  const built =
    set.kind === "synth"
      ? buildVoice(c, chain, set, set.sounds[event], t, vo)
      : buildSampleVoice(c, chain, set, event, takes![performer.pick(event, takes!.length, Math.random)], t, vo);
  const voice: Voice = { event, start: t, end: built.end, built, left: built.sources.length, done: false };
  for (const src of built.sources) {
    src.onended = () => {
      if (--voice.left <= 0) release(voice);
    };
  }
  voices.push(voice);
  // A page that plays again keeps it open
  closeWhenQuiet = false;
  stats.played++;
  recent.push(event);
  if (recent.length > 12) recent.shift();
  stats.peakVoices = Math.max(stats.peakVoices, voices.filter(sounding).length);
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  return true;
}

/** stealUiSound's: fades the voices of `event` that started less than `withinS` ago (a cue that turned out to be another) */
function stealEvent(event: UiSoundEvent, withinS: number): void {
  const c = ctx;
  if (!c) return;
  for (const v of voices) if (v.event === event && !v.done && c.currentTime - v.start < withinS) steal(v, c);
}

// ---- Journeys (the kit's buttons and the measured sequences) -------------------------------------------------------

export interface SequenceStep {
  event: UiSoundEvent;
  /** s from the start */
  at: number;
  value?: number;
  pan?: number;
}

const steps = (list: readonly (readonly [UiSoundEvent, number, number?, number?])[]): SequenceStep[] =>
  list.map(([event, at, value, pan]) => ({ event, at, value, pan }));

/** Move, move, move, confirm, open, move, tick ×5 rising, toggle on, back, close */
export const UI_SOUND_SEQUENCE: readonly SequenceStep[] = steps([
  ["move", 0, undefined, -0.1],
  ["move", 0.2, undefined, -0.1],
  ["move", 0.4, undefined, -0.1],
  ["confirm", 0.75, undefined, -0.1],
  ["open", 1.25],
  ["move", 1.95, undefined, 0.1],
  ["tick", 2.3, 0.2, 0.15],
  ["tick", 2.42, 0.3, 0.15],
  ["tick", 2.54, 0.4, 0.15],
  ["tick", 2.66, 0.5, 0.15],
  ["tick", 2.78, 0.6, 0.15],
  ["toggleOn", 3.2, undefined, 0.15],
  ["back", 3.8],
  ["close", 4.3],
]);

export const UI_SOUND_JOURNEYS = {
  menu: { label: "Menu journey", hint: "Three moves, confirm, a panel opens, a move, five rising ticks, a switch on, back, close", steps: UI_SOUND_SEQUENCE },
  /** Browsing a garage: a run of moves, a tab switch, more moves, a choice */
  browse: {
    label: "Browse",
    hint: "Six moves along a row, a tab switch, four quick moves, a pause, confirm",
    steps: steps([
      ["move", 0, undefined, -0.25],
      ["move", 0.16, undefined, -0.15],
      ["move", 0.32, undefined, -0.05],
      ["move", 0.48, undefined, 0.05],
      ["move", 0.64, undefined, 0.15],
      ["move", 0.8, undefined, 0.25],
      ["tab", 1.25, undefined, 0.2],
      ["move", 1.75, undefined, 0.1],
      ["move", 1.86, undefined, 0],
      ["move", 1.97, undefined, -0.1],
      ["move", 2.08, undefined, -0.2],
      ["move", 2.55, undefined, -0.2],
      ["confirm", 2.95, undefined, -0.2],
    ]),
  },
  /** Setting up a race: moves, a choice, a panel, laps stepped up, an assist switched on, Start */
  race: {
    label: "Start a race",
    hint: "Moves, confirm, a panel opens, laps stepped up, an assist on, Start",
    steps: steps([
      ["move", 0, undefined, -0.1],
      ["move", 0.18, undefined, -0.1],
      ["move", 0.36, undefined, -0.1],
      ["confirm", 0.7, undefined, -0.1],
      ["open", 1.15],
      ["tick", 1.85, 0.1, 0.1],
      ["tick", 2.0, 0.2, 0.1],
      ["tick", 2.15, 0.3, 0.1],
      ["tick", 2.3, 0.4, 0.1],
      ["move", 2.65, undefined, 0.1],
      ["toggleOn", 2.95, undefined, 0.15],
      ["move", 3.4, undefined, 0],
      ["start", 3.75],
    ]),
  },
} as const satisfies Record<string, { label: string; hint: string; steps: readonly SequenceStep[] }>;
export const UI_SOUND_JOURNEY_IDS = ["menu", "browse", "race"] as const satisfies readonly (keyof typeof UI_SOUND_JOURNEYS)[];
export type UiSoundJourneyId = keyof typeof UI_SOUND_JOURNEYS;

/** Plays a journey in the chosen set, every step at its time on the audio clock */
export function playUiSequence(list: readonly SequenceStep[] = UI_SOUND_SEQUENCE): void {
  try {
    const c = contextNow();
    if (!c) return;
    const set = getUiSoundSettings().set;
    const b = UI_SOUND_SETS[set].kind === "samples" ? bankFor(c, set) : null;
    const go = () => {
      for (const step of list) schedule(c, step.event, { value: step.value, pan: step.pan, delay: step.at, force: true });
    };
    if (c.state === "running" && b?.state !== "loading") go();
    else void Promise.all([resume(c), b?.ready]).then(() => ctx === c && c.state === "running" && go());
  } catch (err) {
    warnOnce("a journey failed", err);
  }
}

// ---- Offline renders (measurement) -----------------------------------------------------------------------------------

export interface RenderOptions {
  set: UiSoundSetId;
  sampleRate?: number;
  /** Interface level (default 1, the recipes as written) */
  level?: number;
  seed?: number;
  /** Without the room */
  dry?: boolean;
  /** Space and Warmth in place of the set's own (the synth) */
  space?: number;
  warmth?: number;
  /** Apply the live rate limits (a held key); by default every step sounds, as a journey does */
  limit?: boolean;
  /** Seconds of tail after the last step */
  tail?: number;
}

/** Renders one cue through the same chain into a stereo buffer: what the measurement reads */
export async function renderUiSound(event: UiSoundEvent, o: RenderOptions & { value?: number; pan?: number; variant?: number }): Promise<AudioBuffer> {
  return renderSteps([{ event, at: 0, value: o.value, pan: o.pan }], o, o.variant ?? 0);
}

/** Renders a sequence (the menu journey by default), with the round robin, repeat dip and ducking of the live engine */
export async function renderUiSequence(o: RenderOptions, list: readonly SequenceStep[] = UI_SOUND_SEQUENCE): Promise<AudioBuffer> {
  return renderSteps(list, o, 0);
}

/** Renders a recipe of the set's instrument that no event uses (the measurement's single notes) */
export async function renderUiRecipe(recipe: SoundRecipe, o: RenderOptions): Promise<AudioBuffer> {
  const sr = o.sampleRate ?? 48000;
  const c = new OfflineAudioContext(2, Math.ceil(sr * (o.tail ?? 2.5)), sr);
  const set = UI_SOUND_SETS[o.set];
  if (set.kind !== "synth") throw new Error(`${o.set} is not synthesised`);
  const tone = toneOf(set);
  const ch = buildChain(c, o.level ?? 1, { space: o.space ?? tone.space, warmth: o.warmth ?? tone.warmth });
  buildVoice(c, ch, set, recipe, 0.01, { rng: mulberry32(o.seed ?? 1), dry: o.dry });
  return c.startRendering();
}

async function renderSteps(list: readonly SequenceStep[], o: RenderOptions, firstVariant: number): Promise<AudioBuffer> {
  const sr = o.sampleRate ?? 48000;
  const last = list.reduce((m, s) => Math.max(m, s.at), 0);
  const c = new OfflineAudioContext(2, Math.ceil(sr * (last + (o.tail ?? 2.5))), sr);
  const set = UI_SOUND_SETS[o.set];
  const tone = toneOf(set);
  const ch = buildChain(c, o.level ?? 1, { space: o.space ?? tone.space, warmth: o.warmth ?? tone.warmth });
  const rng = mulberry32(o.seed ?? 1);
  const samples = set.kind === "samples" ? loadBank(c, o.set) : null;
  if (samples) await samples.ready;
  const perf = new Performer();
  const played: Played[] = [];
  for (const step of list) {
    const t = 0.01 + step.at;
    const plan = perf.plan(step.event, t, POLICY[step.event].gapMs, o.limit !== true);
    if (!plan) continue;
    perf.duckBefore(step.event, t, played);
    const variant = list.length === 1 ? firstVariant : plan.variant;
    const vo: VoiceOptions = { value: step.value, pan: step.pan, rng, dry: o.dry, db: plan.dipDb, variant };
    let built: Built;
    if (set.kind === "synth") built = buildVoice(c, ch, set, set.sounds[step.event], t, vo);
    else {
      const takes = samples?.cues[step.event];
      if (!takes?.length) continue;
      const i = list.length === 1 ? firstVariant % takes.length : perf.pick(step.event, takes.length, rng);
      built = buildSampleVoice(c, ch, set, step.event, takes[i], t, vo);
    }
    played.push({ event: step.event, start: t, end: built.end, built });
  }
  return c.startRendering();
}

// ---- Inspection -----------------------------------------------------------------------------------------------------

/** uiSoundDebug's: the context's state, the voices and nodes alive now, and running counts */
function debug(): Omit<UiSoundDebug, "engine"> {
  const live = voices.filter((v) => !v.done);
  return {
    context: ctx ? ctx.state : "none",
    sleeping,
    voices: live.length,
    nodes: live.reduce((n, v) => n + v.built.nodes.length, 0) + (chain ? chain.nodes.length : 0),
    chainBuilt: chain !== null,
    bank: bank ? `${bank.set} ${bank.state}` : "none",
    bankFiles: bank?.files ?? 0,
    bankBytes: bank?.bytes ?? 0,
    recent: [...recent],
    ...stats,
  };
}

// ---- Handed to the switchboard -------------------------------------------------------------------------------------

// Last, once everything above is defined: from here on the menus' calls (ui-sound-control.ts) reach the engine
registerUiSoundEngine({
  play,
  prime,
  unlock,
  steal: stealEvent,
  settings: onSettings,
  master: applyLevel,
  release: releaseAll,
  debug,
});
