import type { CarTelemetry, PeerTelemetrySummary, RadarBlip } from "@/types/f1";

/*
 * The HUD's telemetry commit (20-30 times a second) without a new array per wheel field each time: the frame loop
 * copied ~20 per-wheel arrays (and the band temperatures' and wear's) with spreads on every commit. Two sets of arrays are
 * filled in turn instead, so each commit still hands the HUD a new object and new arrays (React and the memoised HUD
 * parts see a change exactly as before: different from the last commit's), while a commit never writes into the
 * arrays the HUD is showing. Nothing keeps a commit's arrays past the next one: a snapshot that is kept (the drive
 * snapshot's telemetry, published on a structural change or a pause) is copied with `cloneHudTelemetry`.
 *
 * The other cars and the proximity radar come in rows the frame loop fills again every frame (drive-session.ts keeps
 * the pools), so each set owns rows of its own and the commit copies the values across. Copying the rows themselves
 * would hand React rows the next frame writes into.
 */

type Quad = [number, number, number, number];
type Band3 = [number, number, number];

const QUAD_FIELDS = [
  "tireTempsC",
  "brakeTempsC",
  "wheelSlipRatios",
  "wheelSlipAnglesDeg",
  "wheelLoadsN",
  "wheelRideHeightsMm",
  "suspensionTravelMm",
  "tireWearPct",
  "tireGripFactor",
] as const;

/** Per-wheel fields some cars carry */
const OPTIONAL_QUAD_FIELDS = [
  "tirePressuresPsi",
  "tireOptimalPsi",
  "tireFlatSpotSeverity",
  "tireGrainLevel",
  "tireBlisterLevel",
  "tireDirtyLevel",
  "brakeCoreTempsC",
  "brakePadMuFactor",
] as const;

type QuadField = (typeof QUAD_FIELDS)[number] | (typeof OPTIONAL_QUAD_FIELDS)[number];

interface HudArrays {
  quads: Record<QuadField, Quad>;
  surfaces: CarTelemetry["wheelSurfaces"];
  bands: [Band3, Band3, Band3, Band3];
  bandWear: [Band3, Band3, Band3, Band3];
  /** The rows handed to the HUD, and the pool they are taken from (a shorter field keeps the rest for later) */
  peers: PeerTelemetrySummary[];
  peerPool: PeerTelemetrySummary[];
  radar: RadarBlip[];
  radarPool: RadarBlip[];
}

const quad = (): Quad => [0, 0, 0, 0];

function makeArrays(): HudArrays {
  const quads = {} as Record<QuadField, Quad>;
  for (const f of QUAD_FIELDS) quads[f] = quad();
  for (const f of OPTIONAL_QUAD_FIELDS) quads[f] = quad();
  return {
    quads,
    surfaces: [] as unknown as CarTelemetry["wheelSurfaces"],
    bands: [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ],
    bandWear: [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ],
    peers: [],
    peerPool: [],
    radar: [],
    radarPool: [],
  };
}

function copyInto<T>(dst: T[], src: readonly T[]): void {
  dst.length = src.length;
  for (let i = 0; i < src.length; i++) dst[i] = src[i];
}

const blankPeer = (): PeerTelemetrySummary => ({
  peerId: "",
  driverCode: "",
  teamColorHex: "",
  trackDistanceM: 0,
  speedKmh: 0,
  gapSeconds: 0,
  isAiPeer: false,
});

/** The other cars, into this set's own rows */
function copyPeers(set: HudArrays, src: readonly PeerTelemetrySummary[]): void {
  for (let i = 0; i < src.length; i++) {
    const from = src[i];
    const to = (set.peerPool[i] ??= blankPeer());
    to.peerId = from.peerId;
    to.driverCode = from.driverCode;
    to.teamColorHex = from.teamColorHex;
    to.trackDistanceM = from.trackDistanceM;
    to.speedKmh = from.speedKmh;
    to.gapSeconds = from.gapSeconds;
    to.isAiPeer = from.isAiPeer;
    set.peers[i] = to;
  }
  set.peers.length = src.length;
}

const blankBlip = (): RadarBlip => ({ x: 0, z: 0, yaw: 0, color: "" });

/** The proximity radar's blips, into this set's own rows */
function copyRadar(set: HudArrays, src: readonly RadarBlip[]): void {
  for (let i = 0; i < src.length; i++) {
    const from = src[i];
    const to = (set.radarPool[i] ??= blankBlip());
    to.x = from.x;
    to.z = from.z;
    to.yaw = from.yaw;
    to.color = from.color;
    set.radar[i] = to;
  }
  set.radar.length = src.length;
}

/** The fields the frame loop adds to the car's telemetry for the HUD */
export interface HudTelemetryExtra {
  steerInput: number | undefined;
  steerLockDeg: number;
}

/** A commit function: the car's telemetry as the HUD gets it, its arrays the HUD's own until the commit after next */
export function createHudTelemetryCommit(): (src: CarTelemetry, extra: HudTelemetryExtra) => CarTelemetry {
  const sets = [makeArrays(), makeArrays()];
  let turn = 0;
  return (src, extra) => {
    const set = sets[turn];
    turn ^= 1;
    const out: CarTelemetry = { ...src, steerInput: extra.steerInput, steerLockDeg: extra.steerLockDeg };
    for (const f of QUAD_FIELDS) {
      copyInto(set.quads[f], src[f]);
      out[f] = set.quads[f];
    }
    copyInto(set.surfaces as unknown as unknown[], src.wheelSurfaces);
    out.wheelSurfaces = set.surfaces;
    for (const f of OPTIONAL_QUAD_FIELDS) {
      const from = src[f];
      if (!from) continue;
      copyInto(set.quads[f], from);
      out[f] = set.quads[f];
    }
    if (src.tireBandTempsC) {
      for (let w = 0; w < 4; w++) copyInto(set.bands[w], src.tireBandTempsC[w]);
      out.tireBandTempsC = set.bands;
    }
    if (src.tireBandWearPct) {
      for (let w = 0; w < 4; w++) copyInto(set.bandWear[w], src.tireBandWearPct[w]);
      out.tireBandWearPct = set.bandWear;
    }
    copyPeers(set, src.peers ?? []);
    out.peers = set.peers;
    if (src.radar) {
      copyRadar(set, src.radar);
      out.radar = set.radar;
    }
    return out;
  };
}

/** A copy of a HUD commit that owns its arrays, for a snapshot that is kept */
export function cloneHudTelemetry(t: CarTelemetry): CarTelemetry {
  const out: CarTelemetry = { ...t };
  for (const f of QUAD_FIELDS) out[f] = [...t[f]] as Quad;
  out.wheelSurfaces = [...t.wheelSurfaces] as CarTelemetry["wheelSurfaces"];
  for (const f of OPTIONAL_QUAD_FIELDS) {
    const from = t[f];
    if (from) out[f] = [...from] as Quad;
  }
  if (t.tireBandTempsC) out.tireBandTempsC = t.tireBandTempsC.map((b) => [b[0], b[1], b[2]] as Band3) as [Band3, Band3, Band3, Band3];
  if (t.tireBandWearPct) out.tireBandWearPct = t.tireBandWearPct.map((b) => [b[0], b[1], b[2]] as Band3) as [Band3, Band3, Band3, Band3];
  // The rows themselves, not just the lists: the frame loop and the commit both fill theirs again
  if (t.peers) out.peers = t.peers.map((p) => ({ ...p }));
  if (t.radar) out.radar = t.radar.map((b) => ({ ...b }));
  return out;
}
