/**
 * The layout of a circuit's `track_data.json`, which every circuit shares. Written out as the default circuit's file
 * (RISE Motordrome's short lap) reads, from when that file was bundled with the game and its JSON was the schema; every
 * circuit is hosted on librecorsa.org now, so none is in the repository to read it from. The fields newer circuits add
 * are in `TrackMetaExtras` (track-data.ts).
 */

/** A braking zone of a racing line */
type RawBrakingZone = {
  startS: number;
  endS: number;
  entryKmh: number;
  minKmh: number;
};

/** A car's drive-plan check (`metadata.aiPlans`, typed fully as `AiPlanCheck` in track-data.ts) */
type RawPlanCheck = {
  ok: boolean;
  physicsLapS: number;
  planLapS: number;
  wallHits: number;
  offTrackFrames: number;
  maxErrM: number;
  checked: string;
  maxGrip: number;
};

export type RawTrackJson = {
  metadata: {
    name: string;
    shortName: string;
    description: string;
    country: string;
    city: string;
    lengthMeters: number;
    widthMeters: string;
    pitboxes: number;
    direction: string;
    geotags: string[];
    author: string;
    originOffset: number[];
    latProfileOffsets: number[];
    sampleSpacingM: number;
    elevationRangeM: number[];
    baseAltitudeM: number;
    surfaces: {
      roadGrip: number;
      tarmacGrip: number;
      kerbGrip: number;
    };
    surfaceTable: {
      kerb: {
        bumpHeightM: number;
        bumpLengthM: number;
        bumpRise: number;
      };
    };
    mesh: {
      url: string;
      scenery: string[];
      road: string;
      kerbs: string;
      runoff: string;
      startLights: string[];
      colliders: string[];
      water: string;
    };
    racingLine: {
      method: string;
      modelLapS: number;
      physicsAiLapS: number;
      brakingZones: RawBrakingZone[];
    };
    racingLineGt3: {
      method: string;
      modelLapS: number;
      physicsLapS: number;
      brakingZones: RawBrakingZone[];
      physicsAiLapS: number;
      start: string;
      planGrip: number;
    };
    aiPlans: {
      lc26: RawPlanCheck;
      "f12026-car": RawPlanCheck;
      "amg-gt3": RawPlanCheck;
    };
    otherLayoutRoads: number[][];
  };
  drsZones: {
    id: string;
    detection: number;
    start: number;
    end: number;
  }[];
  cameras: {
    name: string;
    position: number[];
    forward: number[];
    up: number[];
    minFov: number;
    maxFov: number;
    inPoint: number;
    outPoint: number;
  }[];
  turns: {
    number: number;
    name: string;
    complexName: string;
    sector: number;
    elevationM: number;
    bankingDeg: number;
    apexSpeedKmh: number;
    gear: number;
    direction: string;
    radiusM: number;
    angleDeg: number;
    description: string;
    sApprox: number;
  }[];
  sectors: {
    id: number;
    startS: number;
    endS: number;
    gate: {
      s: number;
      left: number[];
      right: number[];
      normal: number[];
    };
  }[];
  checkpoints: {
    id: number;
    s: number;
    left: number[];
    right: number[];
    normal: number[];
  }[];
  spawnGrid: {
    slot: number;
    s: number;
    lateral: number;
    position: number[];
    yawRad: number;
    forward: number[];
  }[];
  pitLane: {
    entryS: number;
    exitS: number;
    widthM: number;
    centerline: number[][];
    v: number;
    leaveM: number;
    rejoinM: number;
    limitStartM: number;
    limitEndM: number;
    boxes: number[][];
    limitKmh: number;
  };
  boundaries: {
    spacingM: number;
    left: number[][];
    right: number[][];
    wallLeft: number[][];
    wallRight: number[][];
  };
  samples: {
    s: number;
    p: number[];
    r: number[];
    t: number[];
    yProf: number[];
    ro: number;
    w: number;
    b: number;
    g: number;
    v: number;
    gas: number;
    brk: number;
    sec: number;
    turn: number;
    zone: string;
    kL: number;
    kR: number;
    rL: number;
    rR: number;
    gL: number;
    gR: number;
    wL: number;
    wR: number;
    roGt3: number;
  }[];
};
