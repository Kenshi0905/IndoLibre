/**
 * Car damage from contact and barrier hits: what an impact breaks, and what the broken parts cost on the road.
 *
 * Impacts are judged by the speed along the contact normal (the closing speed the crash structure has to soak up),
 * at the point of contact in the car's frame. Each impact adds damage to the body zone it lands on (front: wing and
 * nose, rear: wing and diffuser, sides: floor and sidepods), to the suspension corner it lands near, and may puncture
 * the tyre there. The thresholds are starting values tuned against the feel of a drive, not measured figures:
 *
 *   - under ~2 m/s (7 km/h): a touch, nothing breaks
 *   - 2–20 m/s: aero parts go a piece at a time (a lost front wing costs ~40 % of the front downforce)
 *   - from ~6 m/s on a wheel: bent suspension (toe out of line, so the car pulls and that tyre scrubs grip)
 *   - from ~4 m/s on a tyre: a chance of a puncture
 *   - one impact past the terminal speed (full damage ~24 m/s ≈ 86 km/h into the hit), or a wheel torn off: retired
 *
 * Wheel arrays are in the simulator's wheel order: FR, FL, RR, RL. Car frame: +X left, +Z forward (model axes).
 */
import { text as t } from '@/lib/text';
import { CLEAN_AIR_WAKE_STATE, type AeroWakeState } from './aero-wake';

export type DamageLevel = 'off' | 'reduced' | 'full';

export const DAMAGE_LEVELS: readonly DamageLevel[] = ['off', 'reduced', 'full'];

export const DAMAGE_LEVEL_LABELS: Record<DamageLevel, string> = {
  get off() { return t('game.damage.off'); },
  get reduced() { return t('game.damage.reduced'); },
  get full() { return t('game.damage.full'); },
};

/** What the damage costs the car; all 1 / 0 on an undamaged car */
export interface CarDamageEffects {
  frontDownforceMult: number;
  rearDownforceMult: number;
  dragMult: number;
  /** Per-wheel grip multiplier (FR, FL, RR, RL): bent suspension, punctures */
  wheelGripMult: [number, number, number, number];
  /** Extra toe per wheel (rad, + toe-in, FR, FL, RR, RL) from bent suspension */
  wheelToeRad: [number, number, number, number];
  /** Engine torque multiplier (0 once the car is out) */
  powerMult: number;
}

export const NO_DAMAGE_EFFECTS: Readonly<CarDamageEffects> = Object.freeze({
  frontDownforceMult: 1,
  rearDownforceMult: 1,
  dragMult: 1,
  wheelGripMult: [1, 1, 1, 1] as [number, number, number, number],
  wheelToeRad: [0, 0, 0, 0] as [number, number, number, number],
  powerMult: 1,
});

export interface DamageImpact {
  /** Contact point in the car frame (m): + left, + forward */
  localX: number;
  localZ: number;
  /** Closing speed along the contact normal (m/s) */
  speedMs: number;
  source: 'car' | 'wall';
}

/** One impact's outcome, for race control's messages and the HUD */
export interface DamageReport {
  /** Biggest damage added to any one part (0..1) */
  severity: number;
  zone: DamageZone;
  /** A tyre went down with this impact */
  puncture: boolean;
  /** This impact put the car out */
  terminal: boolean;
}

export type DamageZone = 'front' | 'rear' | 'left' | 'right';

/** Which way bent front suspension pulls the car */
export type SteeringPullDirection = 'left' | 'right';

/** A wheel corner, in the damage's wheel order (FR, FL, RR, RL) */
export type DamageWheelCorner = 'fr' | 'fl' | 'rr' | 'rl';

export const DAMAGE_WHEEL_CORNERS: readonly DamageWheelCorner[] = ['fr', 'fl', 'rr', 'rl'];

/** What a damage alert is about, the most urgent last (see `ALERT_PRIORITY`) */
export type DamageAlertKind = 'terminal' | 'puncture' | 'steering' | 'suspension' | 'front' | 'rear' | 'side';

/** Damage that changes how the car drives, newly taken: for the HUD's alert */
export interface DamageAlertEvent {
  kind: DamageAlertKind;
  /** Crimson (the car is badly hurt) or amber */
  severity: 'critical' | 'warn';
  /** The wheel, for a puncture or one bent corner */
  corner?: DamageWheelCorner;
  /** Which way the car pulls, for steering damage */
  pull?: SteeringPullDirection | null;
  /** The car's overall damage (%) when it was taken */
  overallPct: number;
  /** Counts up with each alert, so the same words twice still show again */
  seq: number;
}

/** The damage readout the alert compares (the HUD's damage status has this shape) */
export interface DamageAlertSnapshot {
  front: number;
  rear: number;
  left: number;
  right: number;
  suspension: readonly [number, number, number, number];
  punctured: readonly [boolean, boolean, boolean, boolean];
  overall: number;
  terminal: boolean;
  steerPull?: SteeringPullDirection | null;
}

/** What `detectDamageAlert` remembers between frames */
export interface DamageAlertTrackerState {
  /** Damage last seen; null while there is none */
  prev: DamageAlertSnapshot | null;
  /**
   * The first look has been taken. The first damage a tracker sees is only remembered: a HUD mounted again with the
   * damage already there (a layout switch mid-race) does not call it out a second time
   */
  seeded: boolean;
  lastAlertAtMs: number;
  lastAlertPriority: number;
  seq: number;
}

/** Why a car's damage became terminal */
export type TerminalDamageReason = 'collision' | 'wall_impact' | 'suspension';

/** Plain copy of a `CarDamage` instance's state, for Flashback history restore */
export interface CarDamageSnapshot {
  front: number;
  rear: number;
  left: number;
  right: number;
  suspension: [number, number, number, number];
  toeSign: [number, number, number, number];
  punctured: [boolean, boolean, boolean, boolean];
  terminal: boolean;
  terminalReason?: TerminalDamageReason | null;
}

/** What a level does: damage scale, the terminal impact speed (m/s), whether punctures happen */
const LEVEL: Record<DamageLevel, { scale: number; terminalMs: number; punctures: boolean }> = {
  off: { scale: 0, terminalMs: Infinity, punctures: false },
  reduced: { scale: 0.5, terminalMs: 34, punctures: true },
  full: { scale: 1, terminalMs: 24, punctures: true },
};

/** Barriers do not give like another car's bodywork */
const WALL_SEVERITY = 1.25;
const WALL_AERO_FROM_MS = 2;
const WALL_AERO_FULL_MS = 20;
const WALL_AERO_EXP = 1.3;
const WALL_SUSPENSION_FROM_MS = 6;
const WALL_PUNCTURE_FROM_MS = 4;
/** Car-to-car contact: bumpers/bodywork flex and share momentum, so light low-delta taps break nothing */
const CAR_AERO_FROM_MS = 4;
const CAR_AERO_FULL_MS = 24;
const CAR_AERO_EXP = 1.85;
const CAR_SUSPENSION_FROM_MS = 8;
const CAR_PUNCTURE_FROM_MS = 6.5;
const SUSPENSION_FULL_MS = 22;
/** Toe a fully bent corner gets (rad): ~2.3°, a car that pulls hard */
const BENT_TOE_RAD = 0.04;

export class CarDamage {
  /** Body zones 0..1 */
  public front = 0;
  public rear = 0;
  public left = 0;
  public right = 0;
  /** Suspension per corner 0..1 (FR, FL, RR, RL); 1 = the wheel is gone */
  public readonly suspension: [number, number, number, number] = [0, 0, 0, 0];
  /** Toe direction of each bent corner (+1 in, −1 out), chosen on the first hit to it */
  private readonly toeSign: [number, number, number, number] = [0, 0, 0, 0];
  public readonly punctured: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  /** Out of the race */
  public terminal = false;
  /** Why damage became terminal (null while the car is still running) */
  public terminalReason: TerminalDamageReason | null = null;
  /** Monotonic counter incremented on every damage mutation/reset/restore so Flashback history captures non-terminal hits immediately */
  public version = 0;
  /** Damage changed since effects() was last read */
  private dirty = true;
  private cached: CarDamageEffects = { ...NO_DAMAGE_EFFECTS, wheelGripMult: [1, 1, 1, 1], wheelToeRad: [0, 0, 0, 0] };

  constructor(
    public level: DamageLevel = 'reduced',
    /** Half length / half width of the car (m), to place an impact on a corner */
    private readonly halfLengthM = 2.5,
    private readonly halfWidthM = 0.975,
    /** Dice for punctures and which way a bent corner toes (a race reseeds it from its own seed) */
    public rng: () => number = Math.random,
    /** How far the box above is centred ahead of the centre of gravity, which impacts are placed from (m) */
    private readonly centreAheadM = 0
  ) {}

  public reset(): void {
    this.front = this.rear = this.left = this.right = 0;
    this.suspension.fill(0);
    this.toeSign.fill(0);
    this.punctured.fill(false);
    this.terminal = false;
    this.terminalReason = null;
    this.dirty = true;
    this.version++;
  }

  /** Captures a plain copy of all damage fields for Flashback rewind */
  public snapshot(): CarDamageSnapshot {
    return {
      front: this.front,
      rear: this.rear,
      left: this.left,
      right: this.right,
      suspension: [this.suspension[0], this.suspension[1], this.suspension[2], this.suspension[3]],
      toeSign: [this.toeSign[0], this.toeSign[1], this.toeSign[2], this.toeSign[3]],
      punctured: [this.punctured[0], this.punctured[1], this.punctured[2], this.punctured[3]],
      terminal: this.terminal,
      terminalReason: this.terminalReason,
    };
  }

  /** Restores all damage fields from a snapshot and marks cached effects dirty */
  public restore(s: CarDamageSnapshot): void {
    this.front = s.front;
    this.rear = s.rear;
    this.left = s.left;
    this.right = s.right;
    for (let i = 0; i < 4; i++) {
      this.suspension[i] = s.suspension[i];
      this.toeSign[i] = s.toeSign[i];
      this.punctured[i] = s.punctured[i];
    }
    this.terminal = s.terminal;
    this.terminalReason = s.terminalReason ?? null;
    this.dirty = true;
    this.version++;
  }

  /** Nothing broken */
  get pristine(): boolean {
    return (
      !this.terminal &&
      this.front + this.rear + this.left + this.right === 0 &&
      this.suspension.every((s) => s === 0) &&
      !this.punctured.some(Boolean)
    );
  }

  /** Overall state for a HUD (0 = as new, 1 = out) */
  get overall(): number {
    if (this.terminal) return 1;
    const worst = Math.max(this.front, this.rear, this.left, this.right, ...this.suspension);
    return Math.min(1, worst * 0.8 + (this.punctured.some(Boolean) ? 0.25 : 0));
  }

  /**
   * Which way the bent front suspension pulls the car, or null when the front toe is (nearly) even: the same toe
   * `effects()` puts on the wheels, where toe-in on the front right steers the car left and on the front left right
   */
  public steeringPull(thresholdRad = 0.004): SteeringPullDirection | null {
    const toeFr = this.toeSign[0] * BENT_TOE_RAD * this.suspension[0];
    const toeFl = this.toeSign[1] * BENT_TOE_RAD * this.suspension[1];
    const net = 0.5 * (toeFr - toeFl);
    if (Math.abs(net) < thresholdRad) return null;
    return net > 0 ? 'left' : 'right';
  }

  /** Records an impact; null when it broke nothing */
  public registerImpact(hit: DamageImpact): DamageReport | null {
    const L = LEVEL[this.level];
    const isWall = hit.source === 'wall';
    const aeroFrom = isWall ? WALL_AERO_FROM_MS : CAR_AERO_FROM_MS;
    if (L.scale === 0 || this.terminal || !(hit.speedMs > aeroFrom)) return null;
    const v = hit.speedMs * (isWall ? WALL_SEVERITY : 1);
    const aeroFull = isWall ? WALL_AERO_FULL_MS : CAR_AERO_FULL_MS;
    const aeroExp = isWall ? WALL_AERO_EXP : CAR_AERO_EXP;
    const suspFrom = isWall ? WALL_SUSPENSION_FROM_MS : CAR_SUSPENSION_FROM_MS;
    const puncFrom = isWall ? WALL_PUNCTURE_FROM_MS : CAR_PUNCTURE_FROM_MS;
    const boxZ = hit.localZ - this.centreAheadM;
    const zone = zoneOf(hit.localX, boxZ, this.halfLengthM, this.halfWidthM);
    const aero = L.scale * Math.pow(Math.min(1, Math.max(0, (v - aeroFrom) / (aeroFull - aeroFrom))), aeroExp);
    let severity = aero;
    if (aero >= 0.02) this[zone] = Math.min(1, this[zone] + aero);

    // A corner: within the outer 40 % of the length and the outer half of the width (wheels stick out on an open-wheeler)
    const corner = cornerOf(hit.localX, boxZ, this.halfLengthM, this.halfWidthM);
    let puncture = false;
    if (corner >= 0) {
      if (v > suspFrom) {
        const bend = L.scale * Math.min(1, (v - suspFrom) / (SUSPENSION_FULL_MS - suspFrom));
        if (this.toeSign[corner] === 0) this.toeSign[corner] = this.rng() < 0.6 ? -1 : 1;
        this.suspension[corner] = Math.min(1, this.suspension[corner] + bend);
        severity = Math.max(severity, bend);
      }
      if (L.punctures && !this.punctured[corner] && v > puncFrom && this.rng() < Math.min(0.6, (v - puncFrom) / 14)) {
        this.punctured[corner] = true;
        puncture = true;
      }
    }
    const suspensionBroken = this.suspension.some((s) => s >= 1);
    const terminal = hit.speedMs >= L.terminalMs || suspensionBroken;
    if (terminal) {
      this.terminal = true;
      this.terminalReason =
        suspensionBroken && hit.speedMs < L.terminalMs
          ? 'suspension'
          : isWall
            ? 'wall_impact'
            : 'collision';
    }
    if (severity < 0.02 && !puncture && !terminal) return null;
    this.dirty = true;
    this.version++;
    return { severity, zone, puncture, terminal };
  }

  /** What the damage costs on the road now */
  public effects(): Readonly<CarDamageEffects> {
    if (!this.dirty) return this.cached;
    this.dirty = false;
    const side = 0.5 * (this.left + this.right);
    const e = this.cached;
    // Front wing and nose: the front downforce; rear wing / diffuser: the rear; sidepods and floor edges: both
    e.frontDownforceMult = Math.max(0.45, 1 - 0.4 * this.front - 0.12 * side);
    e.rearDownforceMult = Math.max(0.45, 1 - 0.3 * this.rear - 0.15 * side);
    e.dragMult = 1 + 0.06 * this.front + 0.08 * this.rear + 0.05 * side;
    for (let i = 0; i < 4; i++) {
      const s = this.suspension[i];
      e.wheelToeRad[i] = this.toeSign[i] * BENT_TOE_RAD * s;
      e.wheelGripMult[i] = (1 - 0.3 * s) * (this.punctured[i] ? 0.45 : 1);
    }
    e.powerMult = this.terminal ? 0 : 1;
    return e;
  }
}

function zoneOf(x: number, z: number, hl: number, hw: number): DamageZone {
  // Compare against the box's own proportions, so a hit near the nose corner counts as the front
  const nz = z / hl;
  const nx = x / hw;
  if (Math.abs(nz) * 1.4 >= Math.abs(nx)) return nz >= 0 ? 'front' : 'rear';
  return nx >= 0 ? 'left' : 'right';
}

/** Wheel index (FR, FL, RR, RL) an impact lands on, or −1 mid-body */
function cornerOf(x: number, z: number, hl: number, hw: number): number {
  if (Math.abs(z) < 0.45 * hl || Math.abs(x) < 0.45 * hw) return -1;
  const left = x > 0;
  if (z > 0) return left ? 1 : 0;
  return left ? 3 : 2;
}

/** A world (X, Z) point into the frame of a car at (cx, cz) heading (fwdX, fwdZ): + left, + forward */
export function worldToCarLocal(px: number, pz: number, cx: number, cz: number, fwdX: number, fwdZ: number): { x: number; z: number } {
  const dx = px - cx;
  const dz = pz - cz;
  // left = (fwdZ, −fwdX)
  return { x: dx * fwdZ - dz * fwdX, z: dx * fwdX + dz * fwdZ };
}

/**
 * The wake state a damaged car's aero runs on: the cars read downforce and drag through the wake multipliers, so a
 * broken wing is the wake's multipliers times the damage's. The wake as given when there is no damage.
 */
export function withDamage(wake: AeroWakeState | null, damage: Readonly<CarDamageEffects> | null): AeroWakeState | null {
  if (!damage || (damage.frontDownforceMult === 1 && damage.rearDownforceMult === 1 && damage.dragMult === 1)) return wake;
  const w = wake ?? CLEAN_AIR_WAKE_STATE;
  const front = w.frontDownforceMultiplier * damage.frontDownforceMult;
  const rear = w.rearDownforceMultiplier * damage.rearDownforceMult;
  return {
    ...w,
    dragMultiplier: w.dragMultiplier * damage.dragMult,
    frontDownforceMultiplier: front,
    rearDownforceMultiplier: rear,
    totalDownforceMultiplier: 0.5 * (front + rear),
  };
}

/** Between two alerts of the same or lower urgency (ms); a more urgent one comes through at once */
export const DAMAGE_ALERT_COOLDOWN_MS = 2500;

const ALERT_PRIORITY: Record<DamageAlertKind, number> = {
  side: 1,
  rear: 1,
  front: 1,
  suspension: 2,
  steering: 3,
  puncture: 4,
  terminal: 5,
};

export function createDamageAlertTracker(): DamageAlertTrackerState {
  return { prev: null, seeded: false, lastAlertAtMs: -Infinity, lastAlertPriority: 0, seq: 0 };
}

function cloneDamageSnapshot(d: DamageAlertSnapshot): DamageAlertSnapshot {
  return {
    front: d.front,
    rear: d.rear,
    left: d.left,
    right: d.right,
    suspension: [d.suspension[0], d.suspension[1], d.suspension[2], d.suspension[3]],
    punctured: [d.punctured[0], d.punctured[1], d.punctured[2], d.punctured[3]],
    overall: d.overall,
    terminal: d.terminal,
    steerPull: d.steerPull ?? null,
  };
}

/** A part's damage went up past a tier that changes the car (25 %, 55 %), or jumped a long way in one hit */
function crossedDamageTier(prev: number, next: number, moderate = 0.25, severe = 0.55, jump = 0.2): boolean {
  if (next <= prev + 1e-4) return false;
  return (prev < moderate && next >= moderate) || (prev < severe && next >= severe) || next - prev >= jump;
}

/**
 * The damage just taken that changes how the car drives, or null: the car out, a puncture, steering that pulls, bent
 * suspension, or a part past 25 % / 55 %. Compared with the damage the tracker saw last; damage going down (a
 * Flashback) says nothing. Within `cooldownMs` of an alert only a more urgent one comes through.
 */
export function detectDamageAlert(
  next: DamageAlertSnapshot | undefined,
  nowMs: number,
  state: DamageAlertTrackerState,
  cooldownMs = DAMAGE_ALERT_COOLDOWN_MS
): DamageAlertEvent | null {
  if (!state.seeded) {
    state.seeded = true;
    state.prev = next ? cloneDamageSnapshot(next) : null;
    return null;
  }
  if (!next) {
    state.prev = null;
    state.lastAlertAtMs = -Infinity;
    state.lastAlertPriority = 0;
    return null;
  }

  const prev = state.prev;
  state.prev = cloneDamageSnapshot(next);

  const overallPct = Math.round(next.overall * 100);
  let candidate: Omit<DamageAlertEvent, 'seq'> | null = null;

  if (next.terminal && !prev?.terminal) candidate = { kind: 'terminal', severity: 'critical', overallPct };

  if (!candidate) {
    for (let i = 0; i < 4; i++) {
      if (next.punctured[i] && !(prev?.punctured[i] ?? false)) {
        candidate = { kind: 'puncture', severity: 'critical', corner: DAMAGE_WHEEL_CORNERS[i], overallPct };
        break;
      }
    }
  }

  // Bent front suspension that pulls the car one way
  if (!candidate) {
    const prevFront = prev ? Math.max(prev.suspension[0], prev.suspension[1]) : 0;
    const nextFront = Math.max(next.suspension[0], next.suspension[1]);
    const prevPull = prev?.steerPull ?? null;
    const nextPull = next.steerPull ?? null;
    if (nextPull && ((nextPull !== prevPull && nextFront >= 0.18) || crossedDamageTier(prevFront, nextFront))) {
      candidate = {
        kind: 'steering',
        severity: nextFront >= 0.45 ? 'critical' : 'warn',
        corner: next.suspension[1] >= next.suspension[0] ? 'fl' : 'fr',
        pull: nextPull,
        overallPct,
      };
    }
  }

  // Suspension bent anywhere else (or evenly at the front)
  if (!candidate) {
    const prevSusp = prev ? Math.max(...prev.suspension) : 0;
    const nextSusp = Math.max(...next.suspension);
    if (crossedDamageTier(prevSusp, nextSusp)) {
      let worst = 0;
      for (let i = 1; i < 4; i++) if (next.suspension[i] > next.suspension[worst]) worst = i;
      candidate = { kind: 'suspension', severity: nextSusp >= 0.5 ? 'critical' : 'warn', corner: DAMAGE_WHEEL_CORNERS[worst], overallPct };
    }
  }

  // The front, the rear, the sides: the one that took the most in this hit
  if (!candidate) {
    const prevSide = prev ? Math.max(prev.left, prev.right) : 0;
    const nextSide = Math.max(next.left, next.right);
    const hits: { kind: DamageAlertKind; val: number; delta: number; crit: number }[] = [];
    if (crossedDamageTier(prev?.front ?? 0, next.front, 0.25, 0.55, 0.22)) hits.push({ kind: 'front', val: next.front, delta: next.front - (prev?.front ?? 0), crit: 0.55 });
    if (crossedDamageTier(prev?.rear ?? 0, next.rear, 0.25, 0.55, 0.22)) hits.push({ kind: 'rear', val: next.rear, delta: next.rear - (prev?.rear ?? 0), crit: 0.55 });
    if (crossedDamageTier(prevSide, nextSide, 0.3, 0.6, 0.25)) hits.push({ kind: 'side', val: nextSide, delta: nextSide - prevSide, crit: 0.6 });
    if (hits.length > 0) {
      hits.sort((a, b) => b.delta - a.delta || b.val - a.val);
      const top = hits[0];
      candidate = { kind: top.kind, severity: top.val >= top.crit ? 'critical' : 'warn', overallPct };
    }
  }

  if (!candidate) return null;
  const priority = ALERT_PRIORITY[candidate.kind];
  if (nowMs - state.lastAlertAtMs < cooldownMs && priority <= state.lastAlertPriority) return null;
  state.lastAlertAtMs = nowMs;
  state.lastAlertPriority = priority;
  state.seq += 1;
  return { ...candidate, seq: state.seq };
}
