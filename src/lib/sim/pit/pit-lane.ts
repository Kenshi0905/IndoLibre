/**
 * A circuit's pit lane, read from its track data's `pitLane` and placed against the lap.
 *
 * The stored lane is the Assetto Corsa pit spline (`pit_lane.ai`) the porter keeps, or the circuit's own: it starts and
 * ends on the racing surface (AC's spline carries 65-680 m of road before the lane leaves it, and as much after it
 * rejoins), so where the lane is really a lane is worked out here: the longest stretch of it more than
 * `OFF_ROAD_M` past the road edge (`leaveM`..`rejoinM` along the lane). Track data written by
 * `scripts/tracks/export_pit_lanes.py` (v2) carries the full-resolution lane, those two points and the real pit boxes
 * (AC_PIT_n); older track data has the porter's ~80-point copy, and the boxes are laid out along the lane.
 *
 * A car joins the pit lane only off the racing surface (a car on the road is on the track, however close the lane runs),
 * within the corridor of the lane, where it turns in from the road: in the lane's first `ENTRY_REGION_M` past the leave
 * point, and on down the entry road to the pit entry line (`joinEndM`, `turnsIn`). It stays in it until it is plainly on
 * the road (`STAY_OFF_ROAD_M`), or past the pit exit line off its exit road (`EXIT_ROAD_KEEP_M`), or out past its garages
 * (`STAY_PAST_BOX_M`): a lane that runs along the road's edge (Sachsenring's, past its boxes) keeps the car in it. There
 * its lap position is the lane's own (`trackSAt`): monotonic along the lane, so a lane that skips a corner neither jumps
 * the lap clock nor reads as a cut.
 *
 * No pit lane: hill climbs, a layout whose lane is a stub or runs back on itself (Dunsfold's teardrop, Spielberg's inner
 * loop), and `pitLane.none` in the data.
 *
 * Pure, no three.js: the simulation worker builds the same model from the same track data.
 */
import type { BuiltTrackData } from "@/lib/track-data";

/** The `pitLane` object in track_data.json: the porter's fields, and the export script's (v2) */
export interface PitLaneData {
  entryS?: number;
  exitS?: number;
  widthM?: number;
  centerline?: number[][];
  /** Export script version (2): the fields below are set */
  v?: number;
  /** Along the centreline (m): where the lane leaves the road and where it rejoins it */
  leaveM?: number;
  rejoinM?: number;
  /** Speed-limit zone along the centreline (m) */
  limitStartM?: number;
  limitEndM?: number;
  /** Pit boxes in garage order: x, y, z, heading (rad, atan2(dx, dz) of the car's nose) */
  boxes?: number[][];
  /** Pit lane speed limit (km/h) */
  limitKmh?: number;
  /** The layout has no pit lane */
  none?: boolean;
}

export interface PitBox {
  index: number;
  x: number;
  y: number;
  z: number;
  /** Heading of a car parked in it: atan2(dx, dz) of its nose */
  yawRad: number;
  /** Along the lane (m) */
  laneM: number;
  /** Signed offset from the lane's centreline (m, + right of the lane's direction) */
  offsetM: number;
}

export interface PitLaneSpot {
  /** Along the lane (m) */
  laneM: number;
  /** Signed offset from the centreline (m, + right of the lane's direction) */
  offsetM: number;
  /** Lap position (m, wrapped to the lap) */
  trackS: number;
  /** Inside the speed-limit zone */
  inLimitZone: boolean;
}

export interface PitLanePoint {
  x: number;
  y: number;
  z: number;
  /** Unit direction of the lane (x/z) */
  tx: number;
  tz: number;
}

/** The lane counts from this far past the road edge (m) */
const OFF_ROAD_M = 2;
/** Shorter than this off the road is no pit lane (m): Dunsfold's 50 m teardrop (VIR Patriot's lane is 131 m) */
const MIN_LANE_M = 100;
/** Spacing the lane is resampled to before it is measured (m) */
const STEP_M = 2;
/** A car off the road counts as in the lane this far either side of the leave and rejoin points (m) */
const END_SLACK_M = 25;
/** A car joins the lane this far past the road's edge (m, its centre), and leaves it this far inside the edge */
const JOIN_OFF_ROAD_M = 0.5;
const STAY_OFF_ROAD_M = -1;
/** ... except on the exit road, past the pit exit line, where it stays in the lane within this far of its line (m) */
const EXIT_ROAD_KEEP_M = 3;
/** A lane rejoins the road where it is no more than this past its edge, up to this far past where it first met it (m) */
const EXIT_MERGE_PAST_M = 0.5;
const EXIT_ALONG_MAX_M = 120;
/** The stretch of lane past where it leaves the road that says which side a car turns off to (m) */
const ENTRY_SIDE_M = 60;
/** The speed-limit zone starts this far into the lane and ends this far before its end (m), without data of its own */
const LIMIT_INSET_M = 15;
/** Default pit lane speed limit (km/h) */
export const PIT_LIMIT_KMH_DEFAULT = 60;
/** Boxes laid out along the lane when the data has none: spacing and offset to the garage side (m) */
const BOX_SPACING_M = 9;
const BOX_OFFSET_M = 3.2;
/** Lap metres per lane metre the projection may run at and still be the lane's lap position (else it is evened out) */
const MIN_RATE = 0.2;
const MAX_RATE = 3;
/** A circuit's pit line counts only this close to its copy of the lane (m): another layout's lane is elsewhere */
const LIMIT_LINE_MAX_DIST_M = 25;
/** Clear lane kept between the zone ends and the first and last boxes (m) */
const BOX_MARGIN_M = 30;
/**
 * A car in the lane stays in it out to this far past its furthest box (m): the garages' walls stand 3.5-4.1 m past the
 * boxes (Grobnik's at 8.5-9.3 m, its boxes at 4.2-5.2 m), and a car brushing them was out of the lane at 7.7 m (its
 * limiter off, and off the track) while still in the pits
 */
const STAY_PAST_BOX_M = 6;

/**
 * Circuits whose legacy v1 `track_data.json` carries no real `boxes` array and whose painted pit-box strip lies
 * further off the fast-lane centreline (or over a shorter stretch of the limit zone) than the generic
 * `BOX_OFFSET_M = 3.2 m` fallback. Defined in lane-relative `(laneM, offsetM)` coordinates measured from the circuit
 * geometry so shared venues with different `modelOffset`s (e.g. Watkins Glen full & short) get identical placement.
 * Ignored once a circuit ships real `boxes` in its `track_data.json`.
 */
interface PitBoxStripOverride {
  readonly startM: number;
  readonly endM: number;
  readonly offsetKnots: readonly (readonly [number, number])[];
}

const WATKINS_GLEN_BOX_STRIP: PitBoxStripOverride = {
  // Painted pit-box ribbon (`pitburnouts_chunk0` / `linespit_chunk0`) runs along laneM 296..701 m,
  // 6.5 m wide between the fast-lane dividing line (+5.0..6.7 m) and the right pit wall (+11.5..13.1 m).
  startM: 304,
  endM: 694,
  offsetKnots: [
    [296, 8.25],
    [410, 8.4],
    [510, 8.95],
    [610, 9.85],
    [701, 8.2],
  ],
};

/**
 * Okayama's garages: their apron (the drawn `14 - Default` strip) starts 6.5 m right of the lane's centreline, the
 * garage doors' wall stands at 8.75 m, and it runs along lane 444..697 m (Okayama), 456..708 m (the drift layout's
 * lane) and 440..691 m (Piper's); the boxes stand on it, 4 m in from its ends. Laid out by default, 3.2 m off the
 * centreline, they stood halfway between the fast lane and the garages
 */
const okayamaBoxStrip = (startM: number, endM: number): PitBoxStripOverride => ({
  startM: startM + 4,
  endM: endM - 4,
  offsetKnots: [
    [startM, 7.4],
    [endM, 7.4],
  ],
});

const PIT_BOX_STRIP_OVERRIDES: Readonly<Record<string, PitBoxStripOverride>> = {
  watkins_glen: WATKINS_GLEN_BOX_STRIP,
  watkins_glen_short: WATKINS_GLEN_BOX_STRIP,
  okayama: okayamaBoxStrip(444, 697),
  okayama_drift: okayamaBoxStrip(456, 708),
  okayama_piper: okayamaBoxStrip(440, 691),
};

/**
 * Where each circuit's pit speed limit starts and ends, and the limit. The stored data's zone is a generic one (15 m
 * inside where the lane leaves and rejoins the road, 60 km/h); this is the circuit's own:
 * - `start` / `end`: the pit-entry and pit-exit lines painted across the lane in its model, else the signs at them,
 *   else where the model's pit-lane surface starts and ends, as world x/z (track frame), so any copy of the lane finds
 *   the same lines. VIR's lane has no line: its limit starts where the painted entry gore beside the lane ends and
 *   runs to the end of the box apron, short of the start-finish line. Istanbul's ends at its pit-exit light.
 *   Qiddiya's runs between its two white lines across the lane, 35 m before its PIT gantry and 23 m before its PIT OUT
 *   gantry. Road America's runs between the wide yellow lines across its lane, 260 m before the first box and 29 m
 *   after the last. Sebring's runs between the start of its pit surface / entry chevrons and the end of its pit wall.
 *   Valencia's runs between the mod's own pit-in and pit-out gates, which take in its ten stalls, and Daytona's
 *   between its mod's, 64 m before the first of its 44 stalls and 6 m after the last (the same gates on the oval,
 *   whose lane runs on along the apron to Turn 2). Chang's and Okayama's entry lines lie 280-350 m down their entry
 *   roads, each with the circuit's round limit board beside it (Okayama's 2 m before its line) and an end-of-limit
 *   board at the exit line: the limit starts at the board, not where the lane leaves the road.
 * - `kmh`: the number on the circuit's own pit signs or road markings (Barbagallo, Chang, Grobnik, Okayama, Qiddiya,
 *   Sachsenring, the Red Bull Ring), else the mod's own pit limit (Valencia, Daytona), else the limit its main series
 *   races to there today (F1 80 at Istanbul, Las Vegas and Jeddah, 60 at Monaco; DTM 40 at the Norisring and 50 at
 *   Oschersleben; IMSA 60 at VIR, Watkins Glen, Road America and Sebring; WEC 60 at Le Mans; the clubs' 40 at Willow
 *   Springs), and 60 where there is none (a closed or private venue).
 */
export interface PitLimitLines {
  readonly kmh: number;
  readonly start?: readonly [number, number];
  readonly end?: readonly [number, number];
}

export const PIT_LIMIT_LINES: Readonly<Record<string, PitLimitLines>> = {
  barbagallo: { kmh: 40, start: [-358.9, 101.7], end: [-351.9, -128.1] },
  bridgehampton: { kmh: 60, start: [318, 181.1], end: [134.3, 335.1] },
  chang: { kmh: 80, start: [-615.1, 150], end: [-421.1, -211.9] },
  daytona: { kmh: 80, start: [-203.8, -422], end: [-474.2, -47.8] },
  daytona_oval: { kmh: 80, start: [-203.8, -422], end: [-474.2, -47.8] },
  grobnik: { kmh: 80, start: [201.7, -22.6], end: [-134.2, 15.5] },
  istanbul_park: { kmh: 80, start: [-437.4, 598.5], end: [-40.9, 507] },
  jeddah: { kmh: 80, start: [160.7, 833.6], end: [21.1, 423.2] },
  las_vegas: { kmh: 80, start: [300, 924.6], end: [541.3, 682.5] },
  le_mans_82: { kmh: 60, start: [-1364.2, -1299.6], end: [-1356.3, -1722.5] },
  monaco: { kmh: 60, start: [-204.9, 470.5], end: [-332.9, 201.4] },
  norisring: { kmh: 40, start: [-334.4, 64.8], end: [82, 72.4] },
  okayama: { kmh: 80, start: [441.8, 206.5], end: [136.7, 230.8] },
  okayama_drift: { kmh: 80, start: [203.3, 82], end: [-101.8, 106.3] },
  okayama_piper: { kmh: 80, start: [203.2, 81.9], end: [-101.9, 106.2] },
  oschersleben: { kmh: 50, start: [-299.1, -63.5], end: [25.9, -64.5] },
  qiddiya: { kmh: 80, start: [-161.7, -57.5], end: [469.2, 127.6] },
  riverside: { kmh: 60, start: [-325, 471.4], end: [-262.5, 176.3] },
  riverside_nascar: { kmh: 60, start: [-325, 471.3], end: [-262.4, 176.3] },
  riverside_short: { kmh: 60, start: [-182.5, 471.4], end: [-119.9, 176.4] },
  road_america: { kmh: 60, start: [510.4, -252.5], end: [513.2, 395.3] },
  road_america_moto: { kmh: 60, start: [535.1, -252.4], end: [537.9, 395.4] },
  rwanda_official: { kmh: 60, start: [616.8, 43.1], end: [226.7, -45.3] },
  rwanda_official_short: { kmh: 60, start: [616.8, 43.1], end: [226.7, -45.3] },
  sachsenring: { kmh: 80, start: [-279.7, 116], end: [-2, -64.6] },
  sachsenring_short: { kmh: 80, start: [-78.6, 110.9], end: [199.1, -69.7] },
  sebring: { kmh: 60, start: [-343.1, 295.6], end: [217.8, 293.5] },
  speedvegas: { kmh: 60, start: [151, -351.7], end: [48, -186.7] },
  spielberg: { kmh: 80, start: [377.6, 244.1], end: [95.7, 326] },
  spielberg_south: { kmh: 80, start: [214.8, 76.8], end: [-67.1, 158.7] },
  valencia: { kmh: 80, start: [-70.7, 216.1], end: [-184.7, 16.3] },
  vir: { kmh: 60, start: [-270.6, -770], end: [64.3, -916.9] },
  vir_grand_east: { kmh: 60, start: [-270.4, -770.1], end: [64.3, -916.8] },
  vir_grand_west: { kmh: 60, start: [-270.5, -770], end: [64.3, -916.8] },
  vir_north: { kmh: 60, start: [-270.6, -312.8], end: [64.3, -459.7] },
  vir_patriot: { kmh: 60, start: [128.7, -228.2], end: [22.4, -247.4] },
  vir_patriot_reverse: { kmh: 60, start: [21.4, -246.7], end: [131.2, -228.4] },
  vir_south: { kmh: 60, start: [78, 269.4], end: [-50.3, 62.3] },
  watkins_glen: { kmh: 60, start: [-335.5, -268], end: [-289.8, -759.6] },
  watkins_glen_short: { kmh: 60, start: [-335.5, -174.9], end: [-289.8, -666.4] },
  willow_springs: { kmh: 40, start: [-303.9, -302.2], end: [67.9, -45.3] },
};

function sampleKnotOffset(knots: readonly (readonly [number, number])[], m: number): number {
  if (m <= knots[0][0]) return knots[0][1];
  for (let i = 1; i < knots.length; i++) {
    if (m <= knots[i][0]) {
      const [m0, o0] = knots[i - 1];
      const [m1, o1] = knots[i];
      const t = m1 > m0 ? (m - m0) / (m1 - m0) : 0;
      return o0 + (o1 - o0) * t;
    }
  }
  return knots[knots.length - 1][1];
}

export class PitLaneModel {
  /** x, y, z per point, resampled to `STEP_M` (read-only outside: the verify script and the box visual) */
  readonly px: Float64Array;
  readonly py: Float64Array;
  readonly pz: Float64Array;
  /** Distance along the lane at each point (m) */
  readonly cum: Float64Array;
  /** Lap position at each point, unwrapped from the leave point (m) */
  private readonly lapS: Float64Array;
  private readonly n: number;
  readonly lengthM: number;
  readonly leaveM: number;
  readonly rejoinM: number;
  readonly limitStartM: number;
  readonly limitEndM: number;
  readonly limitKmh: number;
  readonly boxes: readonly PitBox[];
  /** Half-width of the corridor a car is in the lane within (m) */
  readonly corridorM: number;
  /** ... and stays in it within, once in: out to the garages' walls (`STAY_PAST_BOX_M`) */
  readonly stayCorridorM: number;
  /** Lap positions (wrapped) where the lane leaves the road and where it rejoins it */
  readonly leaveTrackS: number;
  readonly rejoinTrackS: number;
  /** +1 when the lane lies right of the track (its garages further right), -1 left */
  readonly side: 1 | -1;
  /** The side of the road a car turns off to come in: +1 right, -1 left (where the lane's first stretch leaves it) */
  readonly entrySide: 1 | -1;
  /** Real pit boxes from the data (else laid out here) */
  readonly realBoxes: boolean;
  /**
   * How far along the lane a car turning in from the road joins it (m): `ENTRY_REGION_M` past the leave point, or on to
   * the pit entry line where that lies further down the entry road (`turnsIn`)
   */
  readonly joinEndM: number;
  /** ... and how far past where the lane leaves the road such a car is along the lap, at most (m, `nearEntry`) */
  private readonly entryAfterM: number;
  private readonly trackLen: number;

  private constructor(args: {
    px: Float64Array;
    py: Float64Array;
    pz: Float64Array;
    cum: Float64Array;
    lapS: Float64Array;
    leaveM: number;
    rejoinM: number;
    limitStartM: number;
    limitEndM: number;
    limitKmh: number;
    boxes: PitBox[];
    side: 1 | -1;
    entrySide: 1 | -1;
    realBoxes: boolean;
    trackLen: number;
  }) {
    this.px = args.px;
    this.py = args.py;
    this.pz = args.pz;
    this.cum = args.cum;
    this.lapS = args.lapS;
    this.n = args.px.length;
    this.lengthM = args.cum[args.cum.length - 1];
    this.leaveM = args.leaveM;
    this.rejoinM = args.rejoinM;
    this.limitStartM = args.limitStartM;
    this.limitEndM = args.limitEndM;
    this.limitKmh = args.limitKmh;
    this.boxes = args.boxes;
    this.side = args.side;
    this.entrySide = args.entrySide;
    this.realBoxes = args.realBoxes;
    this.trackLen = args.trackLen;
    const maxBox = args.boxes.reduce((m, b) => Math.max(m, Math.abs(b.offsetM)), 0);
    this.corridorM = Math.max(5, maxBox + 2.5);
    this.stayCorridorM = Math.max(this.corridorM, maxBox + STAY_PAST_BOX_M);
    this.leaveTrackS = this.trackSAt(args.leaveM);
    this.rejoinTrackS = this.trackSAt(args.rejoinM);
    this.joinEndM = Math.min(args.rejoinM, Math.max(args.leaveM + ENTRY_REGION_M, args.limitStartM));
    const toLineM =
      this.joinEndM > args.leaveM + ENTRY_REGION_M ? wrapPos(this.trackSAt(this.joinEndM) - this.leaveTrackS, args.trackLen) : 0;
    this.entryAfterM = Math.max(ENTRY_AFTER_M, toLineM + ENTRY_PAST_LINE_M);
  }

  /**
   * The model of a circuit's lane, or null where there is none. `track` is the built lap (its samples and projection);
   * `pitboxes` the circuit's box count (metadata) for a lane laid out here
   */
  static build(data: PitLaneData | null | undefined, track: BuiltTrackData, pitboxes?: number, trackId?: string): PitLaneModel | null {
    if (!data || data.none || track.pointToPoint) return null;
    const raw = (data.centerline ?? []).filter((p) => Array.isArray(p) && p.length >= 3 && p.every(Number.isFinite));
    if (raw.length < 6) return null;
    const L = track.totalLengthM;
    // Resample to STEP_M so the off-road test and the projections are even along the lane
    const xs: number[] = [];
    const ys: number[] = [];
    const zs: number[] = [];
    xs.push(raw[0][0]);
    ys.push(raw[0][1]);
    zs.push(raw[0][2]);
    for (let i = 1; i < raw.length; i++) {
      const a = raw[i - 1];
      const b = raw[i];
      const d = Math.hypot(b[0] - a[0], b[2] - a[2]);
      if (d < 1e-6) continue;
      const k = Math.max(1, Math.ceil(d / STEP_M));
      for (let j = 1; j <= k; j++) {
        const t = j / k;
        xs.push(a[0] + (b[0] - a[0]) * t);
        ys.push(a[1] + (b[1] - a[1]) * t);
        zs.push(a[2] + (b[2] - a[2]) * t);
      }
    }
    const n = xs.length;
    if (n < 6) return null;
    const px = Float64Array.from(xs);
    const py = Float64Array.from(ys);
    const pz = Float64Array.from(zs);
    const cum = new Float64Array(n);
    for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + Math.hypot(px[i] - px[i - 1], pz[i] - pz[i - 1]);
    // Each point against the lap: its position and how far past the road edge it is
    const projS = new Float64Array(n);
    const past = new Float64Array(n);
    const lat = new Float64Array(n);
    let hintS: number | undefined = data.entryS;
    for (let i = 0; i < n; i++) {
      const p = track.projectWorldToTrack(px[i], pz[i], hintS);
      projS[i] = p.s;
      lat[i] = p.lateralOffset;
      past[i] = Math.abs(p.lateralOffset) - p.sample.width / 2;
      hintS = p.s;
    }
    let leaveM: number;
    let rejoinM: number;
    if (data.v === 2 && Number.isFinite(data.leaveM) && Number.isFinite(data.rejoinM)) {
      leaveM = Math.max(0, data.leaveM!);
      rejoinM = Math.min(cum[n - 1], data.rejoinM!);
    } else {
      // The longest run of points past the edge
      let bestA = -1;
      let bestB = -1;
      let a = -1;
      for (let i = 0; i <= n; i++) {
        const off = i < n && past[i] > OFF_ROAD_M;
        if (off && a < 0) a = i;
        if (!off && a >= 0) {
          if (bestA < 0 || cum[i - 1] - cum[a] > cum[bestB] - cum[bestA]) {
            bestA = a;
            bestB = i - 1;
          }
          a = -1;
        }
      }
      if (bestA < 0) return null;
      leaveM = cum[bestA];
      rejoinM = cum[bestB];
    }
    // A lane that runs on beside the road's edge past where it first meets it rejoins where it is on the road: the
    // Sachsenring short course's exit road runs 1.4-1.8 m past the lap's edge for 50 m after it (its data has the
    // full course's merge correction, not its own), and a car leaving by it was out of the lane and off the track there
    {
      const iFrom = indexAt(cum, rejoinM);
      const iMax = indexAt(cum, Math.min(cum[n - 1], rejoinM + EXIT_ALONG_MAX_M));
      const sideAt = Math.sign(lat[iFrom]);
      let i = iFrom;
      while (i < iMax && past[i + 1] > EXIT_MERGE_PAST_M && Math.sign(lat[i + 1]) === sideAt) i++;
      if (i > iFrom) rejoinM = cum[i];
    }
    if (rejoinM - leaveM < MIN_LANE_M) return null;
    // The lane has to go the way the lap does: from where it leaves the road it rejoins further round, by less than half
    // a lap (Spielberg's inner loop rejoins behind where it left)
    const iLeave = indexAt(cum, leaveM);
    const iRejoin = indexAt(cum, rejoinM);
    const ahead = wrapPos(projS[iRejoin] - projS[iLeave], L);
    if (ahead <= 0 || ahead > L * 0.5) return null;
    // Lap position along the lane: the projections, unwrapped from the leave point and never going back. Before the
    // leave point and after the rejoin point the lane is on the road and the projection is the car's own
    const lapS = new Float64Array(n);
    let prev = projS[iLeave];
    for (let i = iLeave; i < n; i++) {
      let s = projS[i];
      while (s < prev - L * 0.5) s += L;
      while (s > prev + L * 0.5) s -= L;
      if (s < prev) s = prev;
      lapS[i] = s;
      prev = s;
    }
    prev = projS[iLeave];
    for (let i = iLeave - 1; i >= 0; i--) {
      let s = projS[i];
      while (s < prev - L * 0.5) s += L;
      while (s > prev + L * 0.5) s -= L;
      if (s > prev) s = prev;
      lapS[i] = s;
      prev = s;
    }
    // Where the lane runs beside the road its lap position is the road's (the same a car's own projection gives, so
    // joining the lane moves no lap clock). Where the projection stalls or leaps (a lane that bends away from the road, or
    // passes another part of the lap as Monaco's does behind the Swimming Pool) it runs evenly between the good points
    // either side. A point is good when the projection there neither stalls behind the points before it nor runs more
    // than `MAX_RATE` lap metres per lane metre to the next one
    const good = new Uint8Array(n);
    for (let i = iLeave; i <= iRejoin; i++) {
      const j = Math.min(n - 1, i + 1);
      const dl = cum[j] - cum[i];
      const ds = lapS[j] - lapS[i];
      const own = Math.abs(wrapHalf(projS[i] - lapS[i], L)) < 0.5;
      good[i] = own && (j === i || (ds >= MIN_RATE * dl && ds <= MAX_RATE * dl)) ? 1 : 0;
    }
    good[iLeave] = 1;
    good[iRejoin] = 1;
    let last = iLeave;
    for (let i = iLeave + 1; i <= iRejoin; i++) {
      if (!good[i]) continue;
      if (i - last > 1) {
        for (let k = last + 1; k < i; k++) {
          const t = (cum[k] - cum[last]) / Math.max(1e-6, cum[i] - cum[last]);
          lapS[k] = lapS[last] + (lapS[i] - lapS[last]) * t;
        }
      }
      last = i;
    }
    // The side the lane lies (and its garages): where most of its off-road points are
    let sideSum = 0;
    for (let i = iLeave; i <= iRejoin; i++) sideSum += Math.sign(lat[i]);
    const side: 1 | -1 = sideSum >= 0 ? 1 : -1;
    // The side a car turns off to: where the lane's first stretch past the leave point lies, the points further off the
    // road counting more (a lane that crosses under the lap to garages on the other side still leaves on its own side)
    let entrySum = 0;
    for (let i = iLeave; i <= iRejoin && cum[i] - leaveM <= ENTRY_SIDE_M; i++) entrySum += Math.sign(lat[i]) * Math.max(0, past[i]);
    const entrySide: 1 | -1 = entrySum > 0 ? 1 : entrySum < 0 ? -1 : side;
    let limitStartM =
      data.v === 2 && Number.isFinite(data.limitStartM) ? Math.max(leaveM, data.limitStartM!) : leaveM + LIMIT_INSET_M;
    let limitEndM =
      data.v === 2 && Number.isFinite(data.limitEndM) ? Math.min(rejoinM, data.limitEndM!) : rejoinM - LIMIT_INSET_M;
    let limitKmh =
      Number.isFinite(data.limitKmh) && data.limitKmh! >= 30 && data.limitKmh! <= 120 ? data.limitKmh! : PIT_LIMIT_KMH_DEFAULT;
    const shape = { px, py, pz, cum, n };
    // The circuit's own pit lines and signs, where known: the lines placed on this copy of the lane
    const lines = trackId ? PIT_LIMIT_LINES[trackId] : undefined;
    if (lines?.start && lines.end) {
      const a = projectPolyline(shape, lines.start[0], lines.start[1], 0, n - 1);
      const b = projectPolyline(shape, lines.end[0], lines.end[1], 0, n - 1);
      const startM = Math.max(leaveM, a.laneM);
      const endM = Math.min(rejoinM, b.laneM);
      if (a.distM < LIMIT_LINE_MAX_DIST_M && b.distM < LIMIT_LINE_MAX_DIST_M && endM - startM >= MIN_LANE_M / 2) {
        limitStartM = startM;
        limitEndM = endM;
      }
    }
    if (lines && lines.kmh >= 30 && lines.kmh <= 120) limitKmh = lines.kmh;
    let boxes: PitBox[] = [];
    const realBoxes = Array.isArray(data.boxes) && data.boxes.length > 0;
    if (realBoxes) {
      for (const b of data.boxes!) {
        if (!Array.isArray(b) || b.length < 4 || !b.every(Number.isFinite)) continue;
        const pr = projectPolyline(shape, b[0], b[2], 0, n - 1);
        if (pr.laneM < limitStartM || pr.laneM > limitEndM) continue;
        boxes.push({ index: 0, x: b[0], y: b[1], z: b[2], yawRad: b[3], laneM: pr.laneM, offsetM: pr.offsetM });
      }
      boxes.sort((a, b) => a.laneM - b.laneM);
    }
    if (boxes.length < 4) {
      boxes = layOutBoxes(shape, limitStartM, limitEndM, side, pitboxes, trackId ? PIT_BOX_STRIP_OVERRIDES[trackId] : undefined);
    }
    boxes.forEach((b, i) => (b.index = i));
    return new PitLaneModel({
      px,
      py,
      pz,
      cum,
      lapS,
      leaveM,
      rejoinM,
      limitStartM,
      limitEndM,
      limitKmh,
      boxes,
      side,
      entrySide,
      realBoxes: realBoxes && boxes.length >= 4,
      trackLen: L,
    });
  }

  /** Lap position (wrapped) at `laneM` along the lane */
  trackSAt(laneM: number): number {
    const i = indexAt(this.cum, laneM);
    const j = Math.min(this.n - 1, i + 1);
    const span = this.cum[j] - this.cum[i];
    const t = span > 1e-6 ? (laneM - this.cum[i]) / span : 0;
    const s = this.lapS[i] + (this.lapS[j] - this.lapS[i]) * Math.max(0, Math.min(1, t));
    return wrapPos(s, this.trackLen);
  }

  /** The lane's centreline and direction at `laneM` */
  pointAt(laneM: number, out: PitLanePoint = { x: 0, y: 0, z: 0, tx: 0, tz: 1 }): PitLanePoint {
    const m = Math.max(0, Math.min(this.lengthM, laneM));
    const i = Math.min(this.n - 2, indexAt(this.cum, m));
    const j = i + 1;
    const span = this.cum[j] - this.cum[i];
    const t = span > 1e-6 ? (m - this.cum[i]) / span : 0;
    out.x = this.px[i] + (this.px[j] - this.px[i]) * t;
    out.y = this.py[i] + (this.py[j] - this.py[i]) * t;
    out.z = this.pz[i] + (this.pz[j] - this.pz[i]) * t;
    const dx = this.px[j] - this.px[i];
    const dz = this.pz[j] - this.pz[i];
    const d = Math.hypot(dx, dz) || 1;
    out.tx = dx / d;
    out.tz = dz / d;
    return out;
  }

  /**
   * Where a car is in the lane, or null when it is not: on the road (`offRoadM` = how far past the road edge it is,
   * negative on the road; a car already in the lane, `staying`, is on the road only well inside its edge), outside the
   * lane's corridor, or before the leave / past the rejoin point
   */
  locate(x: number, z: number, offRoadM: number, staying = false): PitLaneSpot | null {
    const onRoad = offRoadM < (staying ? STAY_OFF_ROAD_M : JOIN_OFF_ROAD_M);
    if (onRoad && !staying) return null;
    const lo = indexAt(this.cum, Math.max(0, this.leaveM - END_SLACK_M - 60));
    const hi = indexAt(this.cum, Math.min(this.lengthM, this.rejoinM + END_SLACK_M + 60)) + 1;
    const pr = projectPolyline(this, x, z, lo, Math.min(this.n - 1, hi));
    // On the road, a car coming out stays in the lane along its exit road up to where it merges, within
    // `EXIT_ROAD_KEEP_M` of its line: Monaco's and the Sachsenring's exit roads run along the lap's edge for 200 m past
    // the pit exit line (on its road, by the lap's width, in places), and a car leaving by them was off the track there
    if (onRoad && !(pr.laneM > this.limitEndM && pr.laneM <= this.rejoinM && Math.abs(pr.offsetM) <= EXIT_ROAD_KEEP_M)) return null;
    const corridor = staying ? this.stayCorridorM : this.corridorM;
    if (Math.abs(pr.offsetM) > corridor || pr.distM > corridor) return null;
    if (pr.laneM < this.leaveM - END_SLACK_M || pr.laneM > this.rejoinM + END_SLACK_M) return null;
    return {
      laneM: pr.laneM,
      offsetM: pr.offsetM,
      trackS: this.trackSAt(pr.laneM),
      inLimitZone: pr.laneM >= this.limitStartM && pr.laneM <= this.limitEndM,
    };
  }

  /** The nearest point of the lane, up to `maxM` along it, to `x`/`z`: along it and sideways from it (m, + right) */
  nearestLaneM(x: number, z: number, maxM = this.lengthM): { laneM: number; offsetM: number } {
    const pr = projectPolyline(this, x, z, 0, Math.min(this.n - 1, indexAt(this.cum, maxM) + 1));
    return { laneM: pr.laneM, offsetM: pr.offsetM };
  }

  /** Whether the lap position `s` is in the stretch of the lap the lane runs beside (with a margin, m) */
  besideLap(s: number, marginM = 60): boolean {
    const span = wrapPos(this.rejoinTrackS - this.leaveTrackS, this.trackLen);
    return wrapPos(s - this.leaveTrackS + marginM, this.trackLen) <= span + 2 * marginM;
  }

  /**
   * Metres along the lap from `s` to where the lane leaves the road: positive before it, negative past it (within half
   * a lap either way)
   */
  toEntryM(s: number): number {
    return wrapHalf(this.leaveTrackS - s, this.trackLen);
  }

  /**
   * Whether lap position `s` is where a car turns into the lane: from 60 m before the leave point to 150 m after it, or
   * to 60 m past the pit entry line where the lane joins on to it (`joinEndM`)
   */
  nearEntry(s: number): boolean {
    const d = wrapPos(s - this.leaveTrackS + 60, this.trackLen);
    return d <= 60 + this.entryAfterM;
  }

  /**
   * Whether a car off the road at `at` (`offRoadM` past the road's edge, lap position `lapS`), not in the lane yet, turns
   * into it there: in the lane's first `ENTRY_REGION_M` past the leave point, or further down the entry road up to the pit
   * entry line (`joinEndM`) once it is nearer the lane's line than the road's edge. The Norisring's lane runs open beside
   * turn 6 for 145 m to its entry line, and a car that kept to the road past the lane's first 90 m and turned in there
   * was never in the lane: no limiter, no box, no crew, and judged for track limits all the way down it (#567). Running
   * wide beside the entry road is not turning in (a car 1 m past the edge, the lane 3 m past it)
   */
  turnsIn(at: PitLaneSpot, offRoadM: number, lapS: number): boolean {
    if (at.laneM > this.joinEndM || !this.nearEntry(lapS)) return false;
    return at.laneM <= this.leaveM + ENTRY_REGION_M || Math.abs(at.offsetM) < offRoadM;
  }

  /**
   * Whether a car at `x`/`z` (lap position `lapS`, `lateralM` off the lap's centreline, + right) is on the way into the
   * lane but not yet in it: beside the lane's first stretch, from where the stored lane starts on the road to where a car
   * joins it, within its corridor, on its side of the road. The pit entry road there is the start of a pit visit
   */
  onEntryRoad(x: number, z: number, lapS: number, lateralM: number): boolean {
    if (Math.sign(lateralM) !== this.side) return false;
    const endM = Math.min(this.joinEndM, (this.leaveM + this.rejoinM) / 2);
    const pr = projectPolyline(this, x, z, 0, Math.min(this.n - 1, indexAt(this.cum, endM) + 1));
    if (pr.distM > this.corridorM || pr.laneM > endM) return false;
    const from = this.trackSAt(0);
    return wrapPos(lapS - from + 20, this.trackLen) <= wrapPos(this.trackSAt(endM) - from, this.trackLen) + 40;
  }

  /** Lap position (m, wrapped) where a car still on the road turns into the lane: the leave point less `beforeM` */
  entryTrackS(beforeM = 0): number {
    return wrapPos(this.leaveTrackS - beforeM, this.trackLen);
  }
}

/**
 * A car joins the lane in its first this many metres past the leave point (m), and on to the pit entry line where that
 * lies further down the entry road (`PitLaneModel.joinEndM`)
 */
const ENTRY_REGION_M = 90;
/**
 * A car turning in is along the lap up to this far past the leave point (m), or this far past the pit entry line where
 * the lane joins on to it (`PitLaneModel.nearEntry`)
 */
const ENTRY_AFTER_M = 150;
const ENTRY_PAST_LINE_M = 60;

/**
 * One car's state against the lane: it is in the pit lane from when it turns into it on the entry road until it is back
 * on the road. A car running wide onto the grass beside the lane further down is not in it (it never came in at the entry)
 */
export class PitLaneTracker {
  spot: PitLaneSpot | null = null;
  constructor(readonly lane: PitLaneModel) {}

  /**
   * `offRoadM`: how far past the road edge the car is (m, negative on the road); `lapS`: its lap position on the road's
   * projection. A car joins only on the entry road (`PitLaneModel.turnsIn`): Monaco's lane runs beside the lap twice more
   * (behind the barriers at the Swimming Pool), and a car off the road there is not in it
   */
  update(x: number, z: number, offRoadM: number, lapS: number, anywhere = false): PitLaneSpot | null {
    const at = this.lane.locate(x, z, offRoadM, this.spot !== null);
    if (!this.spot) {
      // `anywhere`: a car just put down in the lane (a flashback) is in it wherever it is along it
      if (at && (anywhere || this.lane.turnsIn(at, offRoadM, lapS))) this.spot = at;
      return this.spot;
    }
    this.spot = at;
    return at;
  }

  /** Put the car in the lane at `laneM` (an AI car driven down it) */
  place(laneM: number, offsetM: number): PitLaneSpot {
    const spot: PitLaneSpot = {
      laneM,
      offsetM,
      trackS: this.lane.trackSAt(laneM),
      inLimitZone: laneM >= this.lane.limitStartM && laneM <= this.lane.limitEndM,
    };
    this.spot = spot;
    return spot;
  }

  reset(): void {
    this.spot = null;
  }
}

interface LaneShape {
  readonly px: Float64Array;
  readonly pz: Float64Array;
  readonly cum: Float64Array;
}

/** Nearest point of the lane's polyline between points `lo` and `hi` */
function projectPolyline(
  shape: LaneShape,
  x: number,
  z: number,
  lo: number,
  hi: number
): { laneM: number; offsetM: number; distM: number; index: number } {
  let best = Infinity;
  let bestM = 0;
  let bestOff = 0;
  let bestI = lo;
  for (let i = Math.max(0, lo); i < Math.min(hi, shape.px.length - 1); i++) {
    const ax = shape.px[i];
    const az = shape.pz[i];
    const bx = shape.px[i + 1];
    const bz = shape.pz[i + 1];
    const abx = bx - ax;
    const abz = bz - az;
    const l2 = abx * abx + abz * abz;
    if (l2 < 1e-9) continue;
    const u = Math.max(0, Math.min(1, ((x - ax) * abx + (z - az) * abz) / l2));
    const cx = ax + abx * u;
    const cz = az + abz * u;
    const dx = x - cx;
    const dz = z - cz;
    const d2 = dx * dx + dz * dz;
    if (d2 < best) {
      best = d2;
      const l = Math.sqrt(l2);
      bestM = shape.cum[i] + u * l;
      // Signed offset right of the lane's direction: the game's right (binormal) of a tangent (tx, tz) is (-tz, tx)
      bestOff = (dx * -abz + dz * abx) / l;
      bestI = i;
    }
  }
  return { laneM: bestM, offsetM: bestOff, distM: Math.sqrt(best), index: bestI };
}

/** Boxes along the limit zone, offset to the garage side, when the data has none */
function layOutBoxes(
  shape: LaneShape & { py: Float64Array; n: number },
  limitStartM: number,
  limitEndM: number,
  side: 1 | -1,
  pitboxes?: number,
  override?: PitBoxStripOverride
): PitBox[] {
  const a = override ? Math.max(limitStartM, override.startM) : limitStartM + BOX_MARGIN_M;
  const b = override ? Math.min(limitEndM, override.endM) : limitEndM - BOX_MARGIN_M;
  const span = Math.max(0, b - a);
  const want = Math.max(10, Math.min(40, Math.round(pitboxes ?? 20)));
  const count = Math.max(1, Math.min(want, Math.floor(span / BOX_SPACING_M) + 1));
  const step = count > 1 ? span / (count - 1) : 0;
  const mid = count > 1 ? a : (a + b) / 2;
  const out: PitBox[] = [];
  for (let k = 0; k < count; k++) {
    const m = mid + step * k;
    const i = Math.min(shape.n - 2, indexAt(shape.cum, m));
    const j = i + 1;
    const segL = shape.cum[j] - shape.cum[i] || 1;
    const t = (m - shape.cum[i]) / segL;
    const tx = (shape.px[j] - shape.px[i]) / segL;
    const tz = (shape.pz[j] - shape.pz[i]) / segL;
    // Right of the lane = (-tz, tx); the garages lie away from the track
    const rx = -tz;
    const rz = tx;
    const off = override ? sampleKnotOffset(override.offsetKnots, m) : BOX_OFFSET_M * side;
    out.push({
      index: k,
      x: shape.px[i] + (shape.px[j] - shape.px[i]) * t + rx * off,
      y: shape.py[i] + (shape.py[j] - shape.py[i]) * t,
      z: shape.pz[i] + (shape.pz[j] - shape.pz[i]) * t + rz * off,
      yawRad: Math.atan2(tx, tz),
      laneM: m,
      offsetM: off,
    });
  }
  return out;
}

/** Index of the last point at or before `m` along the lane */
function indexAt(cum: Float64Array, m: number): number {
  let lo = 0;
  let hi = cum.length - 1;
  if (m <= cum[0]) return 0;
  if (m >= cum[hi]) return hi;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= m) lo = mid;
    else hi = mid;
  }
  return lo;
}

function wrapPos(s: number, L: number): number {
  return L > 0 ? ((s % L) + L) % L : s;
}

function wrapHalf(d: number, L: number): number {
  const w = wrapPos(d, L);
  return w > L / 2 ? w - L : w;
}
