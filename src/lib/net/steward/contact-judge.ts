/**
 * A contact between two cars in a race between people, judged from what each car said about itself.
 *
 * Each client resolves contact for its own car only, so the two screens can see a touch differently. Race control
 * judges from the two cars' own states instead (car-history.ts), with the AI race's rules (race-incidents.ts
 * `judgeContact`) in a frame of the cars' own: the road's direction is where the two were heading over the second
 * before, so no circuit is needed.
 *
 * Every doubt is a racing incident: no fault when either car's timing is uncertain, when the histories don't put the
 * two cars together at the touch, or when the geometry is one no two solid cars can have.
 *
 * A punt (from #251): the car behind runs into a car ahead that is braking, fast enough to matter. Fault and a penalty
 * even when the car ahead gets away with it.
 *
 * No three.js and no DOM: the race server imports this file.
 */
import { judgeContact } from '../../sim/race-incidents';
import type { CarHistory, CarSample } from './car-history';

export const CAR_LENGTH_M = 5;
export const CAR_WIDTH_M = 1.95;
/** Centres further apart than this at the touch: the histories show no contact (m) */
export const MAX_CONTACT_DIST_M = 7.5;
/** A car's packets later than this on average: its timing is too loose to say who was where (ms) */
export const MAX_JITTER_MS = 60;
/** How much a car's own report of the closing speed may add to what both states show (m/s) */
export const REPORT_CLOSING_SLACK = 2;
/** The states just before the touch, which the contact's push has not changed yet (ms) */
const PRE_IMPACT_MS = 150;
/** The road's direction: the two cars' mean heading over this stretch before the touch (ms) */
const HEADING_FROM_MS = 1200;
const HEADING_TO_MS = 300;
/** A punt: closing at least this fast (m/s) into a car braking at least this hard (pedal 0..1) */
export const PUNT_MIN_MS = 4;
export const PUNT_BRAKE = 0.3;
/** Braking, as the AI race counts it */
const BRAKING = 0.2;

export type ContactDoubt = 'no_samples' | 'far' | 'jitter' | 'geometry';

export interface ContactVerdict {
  /** The cars' own histories put them together at the touch */
  confirmed: boolean;
  /** Why there is no fault although the cars touched, or why the touch was not confirmed */
  doubt?: ContactDoubt;
  /** `a` is the car further back along the road */
  a: string;
  b: string;
  atFault: 'a' | 'b' | null;
  /** judgeContact's reason ("Hit the car ahead", "Moved into a car alongside", "Racing incident") */
  reason: string;
  punt: boolean;
  /** Closing speed (m/s): the larger of the report's and the histories' */
  impactMs: number;
  /** b's lead over a along the road, and b's offset to the right of a (m) */
  dsM: number;
  latGapM: number;
  aLatSpeedMs: number;
  bLatSpeedMs: number;
  aBrake: number;
  bBrake: number;
}

const near = (h: CarHistory, t: number): CarSample | null => h.at(t, 200);

/** The two cars' mean heading before `t` (unit x, z); null when neither was moving */
function roadDirection(ha: CarHistory, hb: CarHistory, t: number): { x: number; z: number } | null {
  let x = 0;
  let z = 0;
  for (const s of [...ha.between(t - HEADING_FROM_MS, t - HEADING_TO_MS), ...hb.between(t - HEADING_FROM_MS, t - HEADING_TO_MS)]) {
    x += s.vx;
    z += s.vz;
  }
  const len = Math.hypot(x, z);
  if (len > 1e-3) return { x: x / len, z: z / len };
  const sa = near(ha, t);
  const sb = near(hb, t);
  if (!sa || !sb) return null;
  const yx = Math.sin(sa.yaw) + Math.sin(sb.yaw);
  const yz = Math.cos(sa.yaw) + Math.cos(sb.yaw);
  const ylen = Math.hypot(yx, yz);
  return ylen > 1e-3 ? { x: yx / ylen, z: yz / ylen } : null;
}

/** Judges a contact at race clock `t` between car `idA` and car `idB`; `reportedClosingMs` from the report(s) */
export function judgeOnlineContact(idA: string, ha: CarHistory, idB: string, hb: CarHistory, t: number, reportedClosingMs: number): ContactVerdict {
  const base = (a: string, b: string): ContactVerdict => ({
    confirmed: false,
    a,
    b,
    atFault: null,
    reason: 'Racing incident',
    punt: false,
    impactMs: reportedClosingMs,
    dsM: 0,
    latGapM: 0,
    aLatSpeedMs: 0,
    bLatSpeedMs: 0,
    aBrake: 0,
    bBrake: 0,
  });
  const sa = near(ha, t);
  const sb = near(hb, t);
  const dir = roadDirection(ha, hb, t);
  if (!sa || !sb || !dir) return { ...base(idA, idB), doubt: 'no_samples' };
  if (Math.hypot(sb.x - sa.x, sb.z - sa.z) > MAX_CONTACT_DIST_M) return { ...base(idA, idB), doubt: 'far' };

  const pa = ha.at(t - PRE_IMPACT_MS, 200) ?? sa;
  const pb = hb.at(t - PRE_IMPACT_MS, 200) ?? sb;
  // Right of the road's direction: (z, -x) for a heading of (x, z) on the ground plane
  const right = { x: dir.z, z: -dir.x };
  const along = (p: CarSample, q: CarSample) => (q.x - p.x) * dir.x + (q.z - p.z) * dir.z;
  const across = (p: CarSample, q: CarSample) => (q.x - p.x) * right.x + (q.z - p.z) * right.z;
  // `a` is the car further back
  const swap = along(pa, pb) < 0;
  const [ida, idb, A, B, hA, hB] = swap ? [idB, idA, pb, pa, hb, ha] : [idA, idB, pa, pb, ha, hb];
  const dsM = along(A, B);
  const latGapM = across(A, B);
  // Both speeds across in the one frame and from before the touch's push: the judge takes who moved into whom from
  // the closing speed between them, so two cars turning across the road together are nobody's fault
  const aLatSpeedMs = A.vx * right.x + A.vz * right.z;
  const bLatSpeedMs = B.vx * right.x + B.vz * right.z;
  const gap = Math.hypot(B.x - A.x, B.z - A.z);
  const closing = gap > 1e-3 ? ((A.vx - B.vx) * (B.x - A.x) + (A.vz - B.vz) * (B.z - A.z)) / gap : 0;
  // The reports are the cars' own word: they may add a little to what both states show (a touch between two 20 Hz
  // samples), never more than REPORT_CLOSING_SLACK, so one client can't talk a light touch into a punt
  const impactMs = Math.max(closing, Math.min(reportedClosingMs, Math.max(0, closing) + REPORT_CLOSING_SLACK));
  const facts: ContactVerdict = {
    ...base(ida, idb),
    confirmed: true,
    impactMs,
    dsM,
    latGapM,
    aLatSpeedMs,
    bLatSpeedMs,
    aBrake: A.brake,
    bBrake: B.brake,
  };
  if (hA.jitterMs > MAX_JITTER_MS || hB.jitterMs > MAX_JITTER_MS) return { ...facts, doubt: 'jitter' };
  // Overlapping in line and alongside at once: no two solid cars are ever there, so the states are off
  if (Math.abs(dsM) < 0.3 * CAR_LENGTH_M && Math.abs(latGapM) < 0.5 * CAR_WIDTH_M) return { ...facts, doubt: 'geometry' };

  const verdict = judgeContact(
    {
      kind: 'contact',
      a: ida,
      b: idb,
      aIsPlayer: false,
      bIsPlayer: false,
      impactMs,
      dsM,
      aLatM: 0,
      bLatM: latGapM,
      aLatSpeedMs,
      bLatSpeedMs,
      aBraking: A.brake > BRAKING,
      bBraking: B.brake > BRAKING,
      s: A.trackS,
    },
    CAR_LENGTH_M,
    CAR_WIDTH_M,
  );
  const fromBehind = verdict.atFault === 'a' && Math.abs(latGapM) < 0.65 * CAR_WIDTH_M && dsM > 0.55 * CAR_LENGTH_M;
  return {
    ...facts,
    atFault: verdict.atFault,
    reason: verdict.reason,
    punt: fromBehind && B.brake >= PUNT_BRAKE && impactMs >= PUNT_MIN_MS,
  };
}

export interface Consequence {
  spun: boolean;
  slowed: boolean;
  off: boolean;
}

/** A car's yaw rate past this, or its heading this far from where it is going at speed, is a spin (rad/s, rad) */
const SPIN_YAW_RATE = 1.6;
const SPIN_SLIP_RAD = (50 * Math.PI) / 180;
/** Losing this much speed, and this share of it, after a contact is being knocked out of the way (m/s) */
const SLOWED_MS = 8;
const SLOWED_SHARE = 0.4;

/** What happened to a car in the `windowMs` after `t`: spun, knocked slow, or put off the track */
export function consequenceOf(h: CarHistory, t: number, windowMs = 3000): Consequence {
  const before = h.at(t - PRE_IMPACT_MS, 300) ?? h.at(t, 300);
  const after = h.between(t + 100, t + windowMs);
  let spun = false;
  let off = false;
  let minSpeed = Infinity;
  for (const s of after) {
    if (Math.abs(s.yawRate) > SPIN_YAW_RATE) spun = true;
    if (s.speedMs > 4) {
      let slip = Math.atan2(s.vx, s.vz) - s.yaw;
      while (slip > Math.PI) slip -= 2 * Math.PI;
      while (slip < -Math.PI) slip += 2 * Math.PI;
      if (Math.abs(slip) > SPIN_SLIP_RAD) spun = true;
    }
    if (s.off && !(before?.off ?? false)) off = true;
    minSpeed = Math.min(minSpeed, s.speedMs);
  }
  const v0 = before?.speedMs ?? 0;
  const lost = Number.isFinite(minSpeed) ? v0 - minSpeed : 0;
  return { spun, off, slowed: lost > Math.max(SLOWED_MS, SLOWED_SHARE * v0) };
}
