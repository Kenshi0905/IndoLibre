import * as THREE from "three";
import type { InterpolatedPeerState } from "@/lib/sim/multiplayer-sync";
import type { SimulatorWheel } from "@/lib/sim/simulator-car";
import type { CarTelemetry } from "@/types/f1";

/**
 * Predict display time (Settings > Display > Graphics, off by default): the cars, and the cameras on them, drawn where
 * they will be when the frame reaches the screen rather than at the frame's time. The simulation steps to the
 * animation frame's time; the browser shows that frame a refresh or two later (the page's commit, the compositor, the
 * scan-out), so everything on screen is that old. With this on, each drawn car is carried forward by its own velocity
 * over that wait. Drawing only: the simulation, its inputs, the laps, the ghost's timing and anything sent online keep
 * the frame's time, and every car is carried by the same lead so the gaps between them stay as simulated.
 *
 * Not in a headset (the headset predicts its own pose for its display), in replays, paused or in the podium shot.
 */

/** Refreshes between the animation frame and the picture on screen: the page's commit and the compositor's frame */
export const DISPLAY_FRAMES_AHEAD = 2;
/** With a low-latency canvas the frame skips the compositor's */
export const DISPLAY_FRAMES_AHEAD_LOW_LATENCY = 1;
/** Never carried further than this (s): a stalled display rate is not a reason to draw the car metres ahead */
export const DISPLAY_LEAD_MAX_S = 0.05;

/** `?displayLead=<ms>`: the lead forced, for tuning by eye */
function leadOverrideS(): number | null {
  if (typeof window === "undefined") return null;
  const v = Number(new URLSearchParams(window.location.search).get("displayLead"));
  return Number.isFinite(v) && v > 0 ? Math.min(DISPLAY_LEAD_MAX_S, v / 1000) : null;
}

/** The lead (s) for a screen refreshing every `intervalMs`, `framesAhead` refreshes behind; 0 when not wanted */
export function displayLeadS(on: boolean, intervalMs: number, framesAhead: number): number {
  if (!on) return 0;
  const forced = leadOverrideS();
  if (forced !== null) return forced;
  const ms = Number.isFinite(intervalMs) && intervalMs > 0 ? intervalMs : 1000 / 60;
  return Math.min(DISPLAY_LEAD_MAX_S, (ms * framesAhead) / 1000);
}

/**
 * The drawn other cars carried forward by `leadS` along their own velocity: copies, so nothing reads a moved car back
 * (contact, the radar, the timing tower keep the real ones). The ghost is left alone: the caller samples its recording
 * at the led lap time instead, which is exact. 0 returns `peers` itself.
 */
export function leadPeers(peers: InterpolatedPeerState[], leadS: number, scratch: THREE.Vector3[]): InterpolatedPeerState[] {
  if (!(leadS > 0) || peers.length === 0) return peers;
  const out: InterpolatedPeerState[] = new Array(peers.length);
  for (let i = 0; i < peers.length; i++) {
    const p = peers[i];
    const v = p.linearVelocity;
    if (p.ghost || !v || !(v.lengthSq() > 0)) {
      out[i] = p;
      continue;
    }
    const pos = (scratch[i] ??= new THREE.Vector3()).copy(p.position).addScaledVector(v, leadS);
    out[i] = { ...p, position: pos };
  }
  return out;
}

/** What the player's skid marks, smoke, sparks and Ultra's particles read of the car */
export interface LedPlayerCar {
  readonly wheels: readonly SimulatorWheel[];
  readonly worldPosition: THREE.Vector3;
  readonly worldQuaternion: THREE.Quaternion;
  readonly yawRateRadS: number;
  readonly vxMs: number;
  readonly telemetry: CarTelemetry;
}

/**
 * The player's car as its effects see it, carried forward by `offset` (world, m) with the drawn car: its wheels' world
 * positions moved, everything else read through from the real ones (each led wheel inherits from its wheel). The
 * skid marks and the smoke then start under the drawn tyres. One instance per session; `from` each drawn frame.
 */
export class LedPlayer implements LedPlayerCar {
  private source: readonly SimulatorWheel[] | null = null;
  private led: SimulatorWheel[] = [];
  private readonly pos = new THREE.Vector3();
  private car: Omit<LedPlayerCar, "wheels" | "worldPosition"> | null = null;

  from(car: Omit<LedPlayerCar, "wheels" | "worldPosition"> & { readonly wheels: readonly SimulatorWheel[]; readonly worldPosition: THREE.Vector3 }, offset: THREE.Vector3): this {
    this.car = car;
    if (car.wheels !== this.source || this.led.length !== car.wheels.length) {
      this.source = car.wheels;
      this.led = car.wheels.map((w) => {
        const view = Object.create(w) as SimulatorWheel & { worldPos: THREE.Vector3 };
        view.worldPos = new THREE.Vector3();
        return view;
      });
    }
    for (let i = 0; i < this.led.length; i++) {
      const view = this.led[i] as SimulatorWheel & { worldPos: THREE.Vector3 };
      const w = car.wheels[i];
      // A wheel object the car swapped in place since: inherit from the new one
      if (Object.getPrototypeOf(view) !== w) Object.setPrototypeOf(view, w);
      view.worldPos.set(w.worldPos.x + offset.x, w.worldPos.y + offset.y, w.worldPos.z + offset.z);
    }
    this.pos.copy(car.worldPosition).add(offset);
    return this;
  }

  /** FR, FL, RR, RL, as the car's own */
  get wheels(): readonly [SimulatorWheel, SimulatorWheel, SimulatorWheel, SimulatorWheel] {
    return this.led as unknown as readonly [SimulatorWheel, SimulatorWheel, SimulatorWheel, SimulatorWheel];
  }
  get worldPosition(): THREE.Vector3 {
    return this.pos;
  }
  get worldQuaternion(): THREE.Quaternion {
    return this.car!.worldQuaternion;
  }
  get yawRateRadS(): number {
    return this.car!.yawRateRadS;
  }
  get vxMs(): number {
    return this.car!.vxMs;
  }
  get telemetry(): CarTelemetry {
    return this.car!.telemetry;
  }
}
