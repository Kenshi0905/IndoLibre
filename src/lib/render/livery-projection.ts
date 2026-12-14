import type { F1AtlasLayout } from "@/types/f1";

/**
 * Single source of truth for object-space tri-orthographic livery projection bounds, atlas panel rects,
 * special-region overrides, blend weights, and the GLSL shader strings generated from them.
 *
 * Used by both the runtime projection shaders (`f1-livery-painter.ts`) and the offline template generator
 * (`scripts/cars/build-livery-templates.ts`) so painted templates align pixel-for-pixel with the renderer.
 */

export interface AtlasPanelRect {
  /** Left edge in logical atlas pixels (flipY = false, x increases right) */
  readonly x: number;
  /** Top edge in logical atlas pixels (flipY = false, y increases down) */
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface ClampedAtlasSample {
  /** Clamped normalized texture coordinate [0..1] inside the full atlas */
  readonly u: number;
  readonly v: number;
  /** Clamped pixel coordinate inside the logical atlas */
  readonly px: number;
  readonly py: number;
  /** Unclamped panel-local UV before clamping to [0..1] */
  readonly rawU: number;
  readonly rawV: number;
  readonly clampedU: boolean;
  readonly clampedV: boolean;
  readonly clamped: boolean;
}

export type F1PanelId =
  | "top"
  | "left"
  | "right"
  | "rear"
  | "front"
  | "fwEndplateLeft"
  | "fwEndplateRight";

export const F1_PANEL_IDS: readonly F1PanelId[] = [
  "top",
  "left",
  "right",
  "rear",
  "front",
  "fwEndplateLeft",
  "fwEndplateRight",
];

/**
 * F1 atlas layout and car-space projection parameters (metres: +X left, +Y up, +Z forward).
 * Calibrated for `f12026.glb`; `lc25.glb` uses the exact same projection shader.
 */
export const F1_PROJECTION = {
  atlasSize: 2048,
  padPx: 2,
  bounds: {
    zMin: -2.75,
    zMax: 2.85,
    zSpan: 5.6,
    xMin: -0.95,
    xMax: 0.95,
    xSpan: 1.9,
    yMin: 0.0,
    yMax: 1.15,
    ySpan: 1.15,
  },
  panels: {
    top: { x: 0, y: 0, w: 2048, h: 768 },
    left: { x: 0, y: 768, w: 2048, h: 480 },
    right: { x: 0, y: 1248, w: 2048, h: 480 },
    rear: { x: 0, y: 1728, w: 1024, h: 320 },
    front: { x: 1024, y: 1728, w: 512, h: 320 },
    fwEndplateLeft: { x: 1536, y: 1728, w: 512, h: 160 },
    fwEndplateRight: { x: 1536, y: 1888, w: 512, h: 160 },
  } satisfies Record<F1PanelId, AtlasPanelRect>,
  fwEndplate: {
    zMinTrigger: 1.75,
    absXMinTrigger: 0.55,
    zMin: 1.8,
    zMax: 2.75,
    zSpan: 0.95,
    yMax: 0.46,
    ySpan: 0.38,
  },
  haloInner: {
    yMin: 0.8,
    zMin: -0.06,
    zMax: 0.7,
    absXMax: 0.36,
  },
  rearFace: {
    xMax: 0.65,
    xSpan: 1.3,
    yMax: 1.0,
    ySpan: 0.65,
    midCarZFrom: -1.4,
    midCarZTo: -1.3,
    midCarYFrom: 0.6,
    midCarYTo: 0.64,
  },
  frontFace: {
    yMax: 0.65,
    ySpan: 0.57,
  },
  weights: {
    xPower: 4.0,
    yPower: 4.0,
    yNegScale: 0.35,
    zPower: 6.0,
    rearWingZMax: -2.02,
    rearWingYMin: 0.58,
    rearWingAbsXMax: 0.52,
    rearWingNzMax: -0.22,
    rearWingWzMin: 4.0,
  },
  carbon: {
    smoothFrom: 0.016,
    smoothTo: 0.032,
  },
} as const;

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/** Clamps a panel-local UV into its padded atlas rect, matching `f1AtlasClamp` / `procAtlasClamp` in GLSL */
export function clampToAtlasPanel(
  rawU: number,
  rawV: number,
  rect: AtlasPanelRect,
  atlasSize = F1_PROJECTION.atlasSize,
  padPx = F1_PROJECTION.padPx
): ClampedAtlasSample {
  const pad = padPx / atlasSize;
  const originU = rect.x / atlasSize;
  const originV = rect.y / atlasSize;
  const sizeU = rect.w / atlasSize;
  const sizeV = rect.h / atlasSize;
  const cu = clamp01(rawU);
  const cv = clamp01(rawV);
  const u = originU + pad + cu * Math.max(sizeU - pad * 2, 0.0001);
  const v = originV + pad + cv * Math.max(sizeV - pad * 2, 0.0001);
  const clampedU = rawU < 0 || rawU > 1;
  const clampedV = rawV < 0 || rawV > 1;
  return {
    u,
    v,
    px: u * atlasSize,
    py: v * atlasSize,
    rawU,
    rawV,
    clampedU,
    clampedV,
    clamped: clampedU || clampedV,
  };
}

/** Computes raw (unclamped) panel-local UV [u, v] for a car-space point `(x, y, z)` in an F1 atlas panel */
export function f1PanelRawUv(panel: F1PanelId, x: number, y: number, z: number): [number, number] {
  const b = F1_PROJECTION.bounds;
  switch (panel) {
    case "top":
      return [(z - b.zMin) / b.zSpan, (b.xMax - x) / b.xSpan];
    case "left":
      return [(b.zMax - z) / b.zSpan, (b.yMax - y) / b.ySpan];
    case "right":
      return [(z - b.zMin) / b.zSpan, (b.yMax - y) / b.ySpan];
    case "rear": {
      const r = F1_PROJECTION.rearFace;
      return [(r.xMax - x) / r.xSpan, (r.yMax - y) / r.ySpan];
    }
    case "front": {
      const f = F1_PROJECTION.frontFace;
      return [(x - b.xMin) / b.xSpan, (f.yMax - y) / f.ySpan];
    }
    case "fwEndplateLeft": {
      const fw = F1_PROJECTION.fwEndplate;
      return [(fw.zMax - z) / fw.zSpan, (fw.yMax - y) / fw.ySpan];
    }
    case "fwEndplateRight": {
      const fw = F1_PROJECTION.fwEndplate;
      return [(z - fw.zMin) / fw.zSpan, (fw.yMax - y) / fw.ySpan];
    }
  }
}

/** Projects a car-space point `(x, y, z)` into a specific F1 atlas panel (including the 2 px clamp pad) */
export function f1ProjectToPanel(panel: F1PanelId, x: number, y: number, z: number): ClampedAtlasSample {
  const [rawU, rawV] = f1PanelRawUv(panel, x, y, z);
  return clampToAtlasPanel(rawU, rawV, F1_PROJECTION.panels[panel], F1_PROJECTION.atlasSize, F1_PROJECTION.padPx);
}

export interface F1SlotProjection {
  readonly panel: F1PanelId;
  readonly sample: ClampedAtlasSample;
}

export interface F1PointProjection {
  readonly top: F1SlotProjection;
  readonly side: F1SlotProjection;
  readonly end: F1SlotProjection;
  readonly haloInnerOverride: boolean;
  readonly midCarRearFade: number;
  readonly weights: {
    readonly wx: number;
    readonly wy: number;
    readonly wz: number;
    readonly wTop: number;
    readonly wSide: number;
    readonly wEnd: number;
  };
  /** Final effective blend weight contributed by each atlas panel (sums to 1) */
  readonly panelWeights: Partial<Record<F1PanelId, number>>;
  readonly dominantPanel: F1PanelId;
}

/**
 * Evaluates the exact F1 tri-orthographic projection math for a car-space point and normal,
 * matching `LIV_FRAGMENT_MAP` in `f1-livery-painter.ts`.
 */
export function projectF1Point(
  pos: readonly [number, number, number],
  nrm: readonly [number, number, number]
): F1PointProjection {
  const [lx, ly, lz] = pos;
  const nLen = Math.hypot(nrm[0], nrm[1], nrm[2]);
  const nx = nLen > 1e-12 ? nrm[0] / nLen : 0;
  const ny = nLen > 1e-12 ? nrm[1] / nLen : 1;
  const nz = nLen > 1e-12 ? nrm[2] / nLen : 0;

  const topSample = f1ProjectToPanel("top", lx, ly, lz);

  const fw = F1_PROJECTION.fwEndplate;
  const isLeftSide = nx >= 0;
  const isFwEndplate = lz > fw.zMinTrigger && Math.abs(lx) > fw.absXMinTrigger;
  const sidePanel: F1PanelId = isFwEndplate
    ? isLeftSide
      ? "fwEndplateLeft"
      : "fwEndplateRight"
    : isLeftSide
      ? "left"
      : "right";
  const sideSample = f1ProjectToPanel(sidePanel, lx, ly, lz);

  const halo = F1_PROJECTION.haloInner;
  const haloInnerOverride =
    ly > halo.yMin && lz > halo.zMin && lz < halo.zMax && Math.abs(lx) < halo.absXMax && nx * lx < 0;

  const isRear = nz < 0;
  const endPanel: F1PanelId = isRear ? "rear" : "front";
  const endSample = f1ProjectToPanel(endPanel, lx, ly, lz);

  const rf = F1_PROJECTION.rearFace;
  const midCarRearFade = isRear
    ? smoothstep(rf.midCarZFrom, rf.midCarZTo, lz) * smoothstep(rf.midCarYFrom, rf.midCarYTo, ly)
    : 0;

  const wp = F1_PROJECTION.weights;
  const wx = Math.pow(Math.abs(nx), wp.xPower);
  const wy = Math.pow(Math.max(ny, 0) + wp.yNegScale * Math.max(-ny, 0), wp.yPower);
  let wz = Math.pow(Math.abs(nz), wp.zPower);
  if (
    lz < wp.rearWingZMax &&
    ly > wp.rearWingYMin &&
    Math.abs(lx) < wp.rearWingAbsXMax &&
    nz < wp.rearWingNzMax
  ) {
    wz = Math.max(wz, wp.rearWingWzMin);
  }
  const wSum = Math.max(wx + wy + wz, 1e-4);
  const wTop = wy / wSum;
  const wSide = wx / wSum;
  const wEnd = wz / wSum;

  const panelWeights: Partial<Record<F1PanelId, number>> = {};
  const addWeight = (panel: F1PanelId, w: number) => {
    if (w <= 0) return;
    panelWeights[panel] = (panelWeights[panel] ?? 0) + w;
  };
  addWeight("top", wTop);
  addWeight(haloInnerOverride ? "top" : sidePanel, wSide);
  if (isRear) {
    addWeight("rear", wEnd * (1 - midCarRearFade));
    addWeight("top", wEnd * midCarRearFade);
  } else {
    addWeight("front", wEnd);
  }

  let dominantPanel: F1PanelId = "top";
  let bestWeight = -1;
  for (const [panel, w] of Object.entries(panelWeights) as [F1PanelId, number][]) {
    if (w > bestWeight) {
      bestWeight = w;
      dominantPanel = panel;
    }
  }

  return {
    top: { panel: "top", sample: topSample },
    side: { panel: sidePanel, sample: sideSample },
    end: { panel: endPanel, sample: endSample },
    haloInnerOverride,
    midCarRearFade,
    weights: { wx, wy, wz, wTop, wSide, wEnd },
    panelWeights,
    dominantPanel,
  };
}

// ---------------------------------------------------------------------------
// GLSL generation from F1_PROJECTION constants
// ---------------------------------------------------------------------------

function glslNum(n: number): string {
  return Number.isInteger(n) ? n.toFixed(1) : String(n);
}

function glslFixed2(n: number): string {
  return n.toFixed(2);
}

function glslFixed3(n: number): string {
  return n.toFixed(3);
}

export interface F1LiveryShaderChunks {
  readonly vertexPatch: string;
  readonly vertexBody: string;
  readonly fragmentPatch: string;
  readonly fragmentMap: string;
  readonly fragmentRoughness: string;
}

/** Builds the F1 tri-orthographic GLSL shader chunks directly from `F1_PROJECTION` */
export function buildF1LiveryShaders(): F1LiveryShaderChunks {
  const p = F1_PROJECTION;
  const b = p.bounds;
  const s = p.atlasSize;
  const fw = p.fwEndplate;
  const halo = p.haloInner;
  const rf = p.rearFace;
  const ff = p.frontFace;
  const w = p.weights;
  const c = p.carbon;

  const topRect = p.panels.top;
  const leftRect = p.panels.left;
  const rightRect = p.panels.right;
  const rearRect = p.panels.rear;
  const frontRect = p.panels.front;
  const fwLRect = p.panels.fwEndplateLeft;
  const fwRRect = p.panels.fwEndplateRight;

  const vertexPatch = /* glsl */ `#include <common>
uniform mat4 uLiveryFrame;
varying vec3 vLivPos;
varying vec3 vLivNrm;`;

  const vertexBody = /* glsl */ `#include <begin_vertex>
vLivPos = ( uLiveryFrame * vec4( position, 1.0 ) ).xyz;
vLivNrm = normalize( mat3( uLiveryFrame ) * normal );`;

  const fragmentPatch = /* glsl */ `#include <common>
uniform sampler2D uLiveryAtlas;
uniform float uLiveryEnabled;
uniform float uLiveryCarbonStrength;
varying vec3 vLivPos;
varying vec3 vLivNrm;

vec2 f1AtlasClamp( vec2 uv, vec2 rectOrigin, vec2 rectSize ) {
\tvec2 pad = vec2( ${glslNum(p.padPx)} / ${glslNum(s)} );
\tvec2 clamped = clamp( uv, vec2( 0.0 ), vec2( 1.0 ) );
\treturn rectOrigin + pad + clamped * max( rectSize - pad * 2.0, vec2( 0.0001 ) );
}

float f1CarbonTwill( vec2 p ) {
\tvec2 c = floor( p );
\tfloat warp = step( mod( c.x + c.y, 4.0 ), 1.5 );
\treturn 2.0 * warp - 1.0;
}`;

  const fragmentMap = /* glsl */ `#include <map_fragment>
float f1CarbonMask = 0.0;
if ( uLiveryEnabled > 0.5 ) {
\tvec3 lp = vLivPos;
\tvec3 ln = normalize( vLivNrm );

\t// 1) TOP panel: rect (0, 0, 1, ${topRect.h}/${s})
\tvec2 uvTop = vec2( ( lp.z - (${glslFixed2(b.zMin)}) ) / ${glslFixed2(b.zSpan)}, (${glslFixed2(b.xMax)} - lp.x) / ${glslFixed2(b.xSpan)} );
\tvec3 colTop = texture2D( uLiveryAtlas, f1AtlasClamp( uvTop, vec2( ${glslNum(topRect.x / s)}, ${glslNum(topRect.y / s)} ), vec2( ${glslNum(topRect.w / s)}, ${glslNum(topRect.h / s)} ) ) ).rgb;

\t// 2) SIDE panel: Left (+X), Right (-X), or dedicated Front Wing Endplates (|x|>${glslFixed2(fw.absXMinTrigger)} & z>${glslFixed2(fw.zMinTrigger)})
\tvec3 colSide;
\tbool isLeftSide = ln.x >= 0.0;
\tif ( lp.z > ${glslFixed2(fw.zMinTrigger)} && abs( lp.x ) > ${glslFixed2(fw.absXMinTrigger)} ) {
\t\tfloat fwU = isLeftSide ? ( ${glslFixed2(fw.zMax)} - lp.z ) / ${glslFixed2(fw.zSpan)} : ( lp.z - ${glslFixed2(fw.zMin)} ) / ${glslFixed2(fw.zSpan)};
\t\tfloat fwV = ( ${glslFixed2(fw.yMax)} - lp.y ) / ${glslFixed2(fw.ySpan)};
\t\tfloat fwY0 = isLeftSide ? ${glslNum(fwLRect.y / s)} : ${glslNum(fwRRect.y / s)};
\t\tcolSide = texture2D( uLiveryAtlas, f1AtlasClamp( vec2( fwU, fwV ), vec2( ${glslNum(fwLRect.x / s)}, fwY0 ), vec2( ${glslNum(fwLRect.w / s)}, ${glslNum(fwLRect.h / s)} ) ) ).rgb;
\t} else if ( isLeftSide ) {
\t\tvec2 uvL = vec2( (${glslFixed2(b.zMax)} - lp.z) / ${glslFixed2(b.zSpan)}, (${glslFixed2(b.yMax)} - lp.y) / ${glslFixed2(b.ySpan)} );
\t\tcolSide = texture2D( uLiveryAtlas, f1AtlasClamp( uvL, vec2( ${glslNum(leftRect.x / s)}, ${glslNum(leftRect.y / s)} ), vec2( ${glslNum(leftRect.w / s)}, ${glslNum(leftRect.h / s)} ) ) ).rgb;
\t} else {
\t\tvec2 uvR = vec2( ( lp.z - (${glslFixed2(b.zMin)}) ) / ${glslFixed2(b.zSpan)}, (${glslFixed2(b.yMax)} - lp.y) / ${glslFixed2(b.ySpan)} );
\t\tcolSide = texture2D( uLiveryAtlas, f1AtlasClamp( uvR, vec2( ${glslNum(rightRect.x / s)}, ${glslNum(rightRect.y / s)} ), vec2( ${glslNum(rightRect.w / s)}, ${glslNum(rightRect.h / s)} ) ) ).rgb;
\t}

\t// The halo's inner faces (above the cockpit rim, facing the car's centre line) would take the far side's panel and
\t// its halo sponsor, squeezed onto the curved tube: they take the top view's colour, like the rest of the hoop
\tif ( lp.y > ${glslFixed2(halo.yMin)} && lp.z > ${glslFixed2(halo.zMin)} && lp.z < ${glslFixed2(halo.zMax)} && abs( lp.x ) < ${glslFixed2(halo.absXMax)} && ln.x * lp.x < 0.0 ) {
\t\tcolSide = colTop;
\t}

\t// 3) REAR / FRONT face panel
\tvec3 colEnd;
\tif ( ln.z < 0.0 ) {
\t\tvec2 uvRear = vec2( ( ${glslFixed2(rf.xMax)} - lp.x ) / ${glslFixed2(rf.xSpan)}, ( ${glslFixed2(rf.yMax)} - lp.y ) / ${glslFixed2(rf.ySpan)} );
\t\tcolEnd = texture2D( uLiveryAtlas, f1AtlasClamp( uvRear, vec2( ${glslNum(rearRect.x / s)}, ${glslNum(rearRect.y / s)} ), vec2( ${glslNum(rearRect.w / s)}, ${glslNum(rearRect.h / s)} ) ) ).rgb;
\t\t// The rear panel's upper part is the rear wing's face (its title banner spans y 0.71..0.91): projected along Z it
\t\t// also landed on every rear-facing surface ahead of the gearbox at that height, the halo's front arc above all,
\t\t// where the banner showed as smeared letter slices across the hoop. Those take the top view's colour; lower down
\t\t// the panel is plain carbon and stays
\t\tfloat midCar = smoothstep( ${glslFixed2(rf.midCarZFrom)}, ${glslFixed2(rf.midCarZTo)}, lp.z ) * smoothstep( ${glslFixed2(rf.midCarYFrom)}, ${glslFixed2(rf.midCarYTo)}, lp.y );
\t\tcolEnd = mix( colEnd, colTop, midCar );
\t} else {
\t\tvec2 uvFront = vec2( ( lp.x - (${glslFixed2(b.xMin)}) ) / ${glslFixed2(b.xSpan)}, ( ${glslFixed2(ff.yMax)} - lp.y ) / ${glslFixed2(ff.ySpan)} );
\t\tcolEnd = texture2D( uLiveryAtlas, f1AtlasClamp( uvFront, vec2( ${glslNum(frontRect.x / s)}, ${glslNum(frontRect.y / s)} ), vec2( ${glslNum(frontRect.w / s)}, ${glslNum(frontRect.h / s)} ) ) ).rgb;
\t}

\t// Sharp tri-orthographic weights so top/side/rear text stays crisp without ghosting
\tfloat wx = pow( abs( ln.x ), ${glslNum(w.xPower)} );
\tfloat wy = pow( max( ln.y, 0.0 ) + ${glslFixed2(w.yNegScale)} * max( -ln.y, 0.0 ), ${glslNum(w.yPower)} );
\tfloat wz = pow( abs( ln.z ), ${glslNum(w.zPower)} );
\t// Ensure the angled rear wing mainplane & DRS flap face shows the crisp chase-cam rear banner
\tif ( lp.z < ${glslFixed2(w.rearWingZMax)} && lp.y > ${glslFixed2(w.rearWingYMin)} && abs( lp.x ) < ${glslFixed2(w.rearWingAbsXMax)} && ln.z < ${glslFixed2(w.rearWingNzMax)} ) {
\t\twz = max( wz, ${glslNum(w.rearWingWzMin)} );
\t}
\tvec3 livCol = ( colTop * wy + colSide * wx + colEnd * wz ) / max( wx + wy + wz, 1e-4 );
\tdiffuseColor.rgb = livCol;

\t// Detect exposed dark carbon regions (linear max channel < 0.028) for subtle 2x2 twill sheen modulation
\tfloat maxC = max( livCol.r, max( livCol.g, livCol.b ) );
\tf1CarbonMask = ( 1.0 - smoothstep( ${glslFixed3(c.smoothFrom)}, ${glslFixed3(c.smoothTo)}, maxC ) ) * uLiveryCarbonStrength;
}`;

  const fragmentRoughness = /* glsl */ `#include <roughnessmap_fragment>
if ( f1CarbonMask > 0.01 ) {
\tvec3 cn = abs( normalize( vLivNrm ) );
\tvec2 cp = cn.y > 0.6 ? vLivPos.xz : ( cn.x > 0.6 ? vLivPos.zy : vLivPos.xy );
\tfloat invPitch = 190.0;
\tvec3 dP = fwidth( vLivPos );
\tfloat towsPerPx = max( dP.x, max( dP.y, dP.z ) ) * invPitch;
\tfloat fade = ( 1.0 - smoothstep( 0.15, 0.32, towsPerPx ) ) * ( 1.0 - smoothstep( 8.0, 24.0, length( vViewPosition ) ) );
\tfloat twill = f1CarbonTwill( cp * invPitch ) * fade * f1CarbonMask;
\troughnessFactor = mix( roughnessFactor, 0.36, f1CarbonMask * 0.7 ) + 0.055 * twill;
\tdiffuseColor.rgb *= 1.0 + 0.14 * twill;
}`;

  return { vertexPatch, vertexBody, fragmentPatch, fragmentMap, fragmentRoughness };
}

export const F1_LIVERY_SHADERS: F1LiveryShaderChunks = buildF1LiveryShaders();

// ---------------------------------------------------------------------------
// Ported 5-Panel Projection (amg-gt3, bmw-m4-gt3, lc-lmdh)
// ---------------------------------------------------------------------------

export type PortedPanelId = "top" | "left" | "right" | "rear" | "front";

export const PORTED_PANEL_IDS: readonly PortedPanelId[] = ["top", "left", "right", "rear", "front"];

export interface PortedProjectionProfile {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly wingRearZ: number;
  readonly wingMinY: number;
  readonly hoodStartZ: number;
  readonly hoodMinY: number;
  readonly splitterMaxY: number;
  readonly splitterMinZ: number;
  /** Flip interpolated normals on back-facing fragments (`!gl_FrontFacing`) for double-sided GLBs with inverted faces */
  readonly flipBackfacing?: boolean;
}

/** Shared 2048x2048 5-panel atlas layout and blend parameters for ported GT3 and LMDh bodywork */
export const PORTED_PROJECTION = {
  atlasSize: 2048,
  padPx: 2,
  panels: {
    top: { x: 0, y: 0, w: 2048, h: 832 },
    left: { x: 0, y: 832, w: 2048, h: 448 },
    right: { x: 0, y: 1280, w: 2048, h: 448 },
    rear: { x: 0, y: 1728, w: 1024, h: 320 },
    front: { x: 1024, y: 1728, w: 1024, h: 320 },
  } satisfies Record<PortedPanelId, AtlasPanelRect>,
  weights: {
    xPower: 4.0,
    yPower: 4.0,
    yNegScale: 0.3,
    zPower: 5.0,
    hoodNyMin: 0.42,
    hoodWyMul: 2.6,
    gt3HoodWyMul: 2.4,
    wingAbsXMax: 0.86,
    wingRearNzMax: -0.35,
    wingMainMinWeight: 3.5,
    wingEndplateWxMin: 4.0,
  },
  carbon: {
    smoothFrom: 0.014,
    smoothTo: 0.028,
  },
} as const;

/** Computes raw (unclamped) panel-local UV [u, v] for a car-space point in a ported 5-panel atlas */
export function portedPanelRawUv(
  panel: PortedPanelId,
  x: number,
  y: number,
  z: number,
  profile: Pick<PortedProjectionProfile, "min" | "max">
): [number, number] {
  const spanX = Math.max(profile.max[0] - profile.min[0], 0.001);
  const spanY = Math.max(profile.max[1] - profile.min[1], 0.001);
  const spanZ = Math.max(profile.max[2] - profile.min[2], 0.001);
  const sideV = (profile.max[1] - y) / spanY;
  switch (panel) {
    case "top":
      return [(z - profile.min[2]) / spanZ, (profile.max[0] - x) / spanX];
    case "left":
      return [(profile.max[2] - z) / spanZ, sideV];
    case "right":
      return [(z - profile.min[2]) / spanZ, sideV];
    case "rear":
      return [(profile.max[0] - x) / spanX, sideV];
    case "front":
      return [(x - profile.min[0]) / spanX, sideV];
  }
}

/** Projects a car-space point into a specific ported 5-panel atlas rect (including the 2 px clamp pad) */
export function portedProjectToPanel(
  panel: PortedPanelId,
  x: number,
  y: number,
  z: number,
  profile: Pick<PortedProjectionProfile, "min" | "max">
): ClampedAtlasSample {
  const [rawU, rawV] = portedPanelRawUv(panel, x, y, z, profile);
  return clampToAtlasPanel(rawU, rawV, PORTED_PROJECTION.panels[panel], PORTED_PROJECTION.atlasSize, PORTED_PROJECTION.padPx);
}

export interface PortedSlotProjection {
  readonly panel: PortedPanelId;
  readonly sample: ClampedAtlasSample;
}

export interface PortedPointProjection {
  readonly top: PortedSlotProjection;
  readonly side: PortedSlotProjection;
  readonly end: PortedSlotProjection;
  readonly splitterCarbonOverride: boolean;
  readonly weights: {
    readonly wx: number;
    readonly wy: number;
    readonly wz: number;
    readonly wTop: number;
    readonly wSide: number;
    readonly wEnd: number;
  };
  readonly panelWeights: Partial<Record<PortedPanelId, number>>;
  readonly dominantPanel: PortedPanelId;
}

/**
 * Evaluates the exact ported tri-orthographic projection math for a car-space point and normal,
 * matching `PORTED_FRAGMENT_MAP` in `ported-procedural-livery.ts`.
 */
export function projectPortedPoint(
  pos: readonly [number, number, number],
  nrm: readonly [number, number, number],
  profile: PortedProjectionProfile,
  frontFacing = true
): PortedPointProjection {
  const [lx, ly, lz] = pos;
  const nLen = Math.hypot(nrm[0], nrm[1], nrm[2]);
  const nSign = profile.flipBackfacing && !frontFacing ? -1 : 1;
  const nx = (nLen > 1e-12 ? nrm[0] / nLen : 0) * nSign;
  const ny = (nLen > 1e-12 ? nrm[1] / nLen : 1) * nSign;
  const nz = (nLen > 1e-12 ? nrm[2] / nLen : 0) * nSign;

  const topSample = portedProjectToPanel("top", lx, ly, lz, profile);
  const sidePanel: PortedPanelId = nx >= 0 ? "left" : "right";
  const sideSample = portedProjectToPanel(sidePanel, lx, ly, lz, profile);
  const endPanel: PortedPanelId = nz < 0 ? "rear" : "front";
  const endSample = portedProjectToPanel(endPanel, lx, ly, lz, profile);

  const wp = PORTED_PROJECTION.weights;
  let wx = Math.pow(Math.abs(nx), wp.xPower);
  let wy = Math.pow(Math.max(ny, 0) + wp.yNegScale * Math.max(-ny, 0), wp.yPower);
  let wz = Math.pow(Math.abs(nz), wp.zPower);

  if (lz > profile.hoodStartZ && ly > profile.hoodMinY && ny > wp.hoodNyMin) {
    wy *= wp.hoodWyMul;
  }
  if (lz < profile.wingRearZ && ly > profile.wingMinY) {
    if (Math.abs(lx) < wp.wingAbsXMax) {
      if (nz < wp.wingRearNzMax) wz = Math.max(wz, wp.wingMainMinWeight);
      else wy = Math.max(wy, wp.wingMainMinWeight);
    } else {
      wx = Math.max(wx, wp.wingEndplateWxMin);
    }
  }

  const wSum = Math.max(wx + wy + wz, 1e-4);
  const wTop = wy / wSum;
  const wSide = wx / wSum;
  const wEnd = wz / wSum;

  const panelWeights: Partial<Record<PortedPanelId, number>> = {};
  if (wTop > 0) panelWeights.top = wTop;
  if (wSide > 0) panelWeights[sidePanel] = wSide;
  if (wEnd > 0) panelWeights[endPanel] = wEnd;

  let dominantPanel: PortedPanelId = "top";
  let bestWeight = -1;
  for (const [panel, w] of Object.entries(panelWeights) as [PortedPanelId, number][]) {
    if (w > bestWeight) {
      bestWeight = w;
      dominantPanel = panel;
    }
  }

  const splitterCarbonOverride =
    profile.splitterMaxY > 0 && ly < profile.splitterMaxY && lz > profile.splitterMinZ;

  return {
    top: { panel: "top", sample: topSample },
    side: { panel: sidePanel, sample: sideSample },
    end: { panel: endPanel, sample: endSample },
    splitterCarbonOverride,
    weights: { wx, wy, wz, wTop, wSide, wEnd },
    panelWeights,
    dominantPanel,
  };
}

/** Builds the unified ported procedural/image-atlas shader chunks from `PORTED_PROJECTION` */
export function buildPortedLiveryShaders(): F1LiveryShaderChunks {
  const p = PORTED_PROJECTION;
  const s = p.atlasSize;
  const w = p.weights;
  const c = p.carbon;
  const topRect = p.panels.top;
  const leftRect = p.panels.left;
  const rightRect = p.panels.right;
  const rearRect = p.panels.rear;
  const frontRect = p.panels.front;

  const vertexPatch = /* glsl */ `#include <common>
uniform mat4 uProcFrame;
varying vec3 vProcPos;
varying vec3 vProcNrm;`;

  const vertexBody = /* glsl */ `#include <begin_vertex>
vProcPos = ( uProcFrame * vec4( position, 1.0 ) ).xyz;
vProcNrm = normalize( mat3( uProcFrame ) * normal );`;

  const fragmentPatch = /* glsl */ `#include <common>
uniform sampler2D uProcAtlas;
uniform float uProcEnabled;
uniform float uProcCarbonStrength;
uniform vec3 uProcMin;
uniform vec3 uProcMax;
uniform float uProcWingRearZ;
uniform float uProcWingMinY;
uniform float uProcHoodStartZ;
uniform float uProcHoodMinY;
uniform float uProcSplitterMaxY;
uniform float uProcSplitterMinZ;
uniform float uProcFlipBackfacing;
varying vec3 vProcPos;
varying vec3 vProcNrm;

vec2 procAtlasClamp( vec2 uv, vec2 rectOrigin, vec2 rectSize ) {
\tvec2 pad = vec2( ${glslNum(p.padPx)} / ${glslNum(s)} );
\tvec2 clamped = clamp( uv, vec2( 0.0 ), vec2( 1.0 ) );
\treturn rectOrigin + pad + clamped * max( rectSize - pad * 2.0, vec2( 0.0001 ) );
}

float procCarbonTwill( vec2 p ) {
\tvec2 c = floor( p );
\tfloat warp = step( mod( c.x + c.y, 4.0 ), 1.5 );
\treturn 2.0 * warp - 1.0;
}`;

  const fragmentMap = /* glsl */ `#include <map_fragment>
float procCarbonMask = 0.0;
if ( uProcEnabled > 0.5 ) {
\tvec3 lp = vProcPos;
\tvec3 ln = normalize( vProcNrm );
\tif ( uProcFlipBackfacing > 0.5 && !gl_FrontFacing ) {
\t\tln = -ln;
\t}
\tvec3 span = max( uProcMax - uProcMin, vec3( 0.001 ) );

\t// 1) TOP panel: rect (0, 0, 1.0, ${topRect.h}/${s} = ${glslNum(topRect.h / s)})
\tvec2 uvTop = vec2( ( lp.z - uProcMin.z ) / span.z, ( uProcMax.x - lp.x ) / span.x );
\tvec3 colTop = texture2D( uProcAtlas, procAtlasClamp( uvTop, vec2( ${glslNum(topRect.x / s)}, ${glslNum(topRect.y / s)} ), vec2( ${glslNum(topRect.w / s)}, ${glslNum(topRect.h / s)} ) ) ).rgb;

\t// 2) LEFT (+X) and RIGHT (-X) SIDE panels
\tvec3 colSide;
\tfloat sideV = ( uProcMax.y - lp.y ) / span.y;
\tif ( ln.x >= 0.0 ) {
\t\tfloat leftU = ( uProcMax.z - lp.z ) / span.z;
\t\tcolSide = texture2D( uProcAtlas, procAtlasClamp( vec2( leftU, sideV ), vec2( ${glslNum(leftRect.x / s)}, ${glslNum(leftRect.y / s)} ), vec2( ${glslNum(leftRect.w / s)}, ${glslNum(leftRect.h / s)} ) ) ).rgb;
\t} else {
\t\tfloat rightU = ( lp.z - uProcMin.z ) / span.z;
\t\tcolSide = texture2D( uProcAtlas, procAtlasClamp( vec2( rightU, sideV ), vec2( ${glslNum(rightRect.x / s)}, ${glslNum(rightRect.y / s)} ), vec2( ${glslNum(rightRect.w / s)}, ${glslNum(rightRect.h / s)} ) ) ).rgb;
\t}

\t// 3) REAR (-Z) and FRONT (+Z) panels
\tvec3 colEnd;
\tif ( ln.z < 0.0 ) {
\t\tvec2 uvRear = vec2( ( uProcMax.x - lp.x ) / span.x, sideV );
\t\tcolEnd = texture2D( uProcAtlas, procAtlasClamp( uvRear, vec2( ${glslNum(rearRect.x / s)}, ${glslNum(rearRect.y / s)} ), vec2( ${glslNum(rearRect.w / s)}, ${glslNum(rearRect.h / s)} ) ) ).rgb;
\t} else {
\t\tvec2 uvFront = vec2( ( lp.x - uProcMin.x ) / span.x, sideV );
\t\tcolEnd = texture2D( uProcAtlas, procAtlasClamp( uvFront, vec2( ${glslNum(frontRect.x / s)}, ${glslNum(frontRect.y / s)} ), vec2( ${glslNum(frontRect.w / s)}, ${glslNum(frontRect.h / s)} ) ) ).rgb;
\t}

\tfloat wx = pow( abs( ln.x ), ${glslNum(w.xPower)} );
\tfloat wy = pow( max( ln.y, 0.0 ) + ${glslFixed2(w.yNegScale)} * max( -ln.y, 0.0 ), ${glslNum(w.yPower)} );
\tfloat wz = pow( abs( ln.z ), ${glslNum(w.zPower)} );

\t// Keep sloped hoods / prototype noses sharp on the TOP projection
\tif ( lp.z > uProcHoodStartZ && lp.y > uProcHoodMinY && ln.y > ${glslFixed2(w.hoodNyMin)} ) {
\t\twy *= ${glslNum(w.hoodWyMul)};
\t}
\t// Rear wing mainplane top/rear crispness & wing endplate side crispness
\tif ( lp.z < uProcWingRearZ && lp.y > uProcWingMinY ) {
\t\tif ( abs( lp.x ) < ${glslFixed2(w.wingAbsXMax)} ) {
\t\t\tif ( ln.z < ${glslFixed2(w.wingRearNzMax)} ) wz = max( wz, ${glslNum(w.wingMainMinWeight)} );
\t\t\telse wy = max( wy, ${glslNum(w.wingMainMinWeight)} );
\t\t} else {
\t\t\twx = max( wx, ${glslNum(w.wingEndplateWxMin)} );
\t\t}
\t}

\tvec3 livCol = ( colTop * wy + colSide * wx + colEnd * wz ) / max( wx + wy + wz, 1e-4 );

\t// Keep the protruding AMG GT3 Evo front aero splitter tray exposed dark carbon fiber
\tif ( uProcSplitterMaxY > 0.0 && lp.y < uProcSplitterMaxY && lp.z > uProcSplitterMinZ ) {
\t\tlivCol = vec3( 0.011, 0.012, 0.015 );
\t}

\tdiffuseColor.rgb = livCol;

\tfloat maxC = max( livCol.r, max( livCol.g, livCol.b ) );
\tprocCarbonMask = ( 1.0 - smoothstep( ${glslFixed3(c.smoothFrom)}, ${glslFixed3(c.smoothTo)}, maxC ) ) * uProcCarbonStrength;
}`;

  const fragmentRoughness = /* glsl */ `#include <roughnessmap_fragment>
if ( procCarbonMask > 0.01 ) {
\tvec3 cn = abs( normalize( vProcNrm ) );
\tvec2 cp = cn.y > 0.6 ? vProcPos.xz : ( cn.x > 0.6 ? vProcPos.zy : vProcPos.xy );
\tfloat invPitch = 190.0;
\tvec3 dP = fwidth( vProcPos );
\tfloat towsPerPx = max( dP.x, max( dP.y, dP.z ) ) * invPitch;
\tfloat fade = ( 1.0 - smoothstep( 0.15, 0.32, towsPerPx ) ) * ( 1.0 - smoothstep( 8.0, 24.0, length( vViewPosition ) ) );
\tfloat twill = procCarbonTwill( cp * invPitch ) * fade * procCarbonMask;
\troughnessFactor = mix( roughnessFactor, 0.36, procCarbonMask * 0.72 ) + 0.055 * twill;
\tdiffuseColor.rgb *= 1.0 + 0.14 * twill;
}`;

  return { vertexPatch, vertexBody, fragmentPatch, fragmentMap, fragmentRoughness };
}

/** Builds the legacy GT3 shader chunks (`gt3-livery-painter.ts`) directly from `PORTED_PROJECTION` */
export function buildGt3LiveryShaders(): F1LiveryShaderChunks {
  const p = PORTED_PROJECTION;
  const s = p.atlasSize;
  const w = p.weights;
  const c = p.carbon;
  const topRect = p.panels.top;
  const leftRect = p.panels.left;
  const rightRect = p.panels.right;
  const rearRect = p.panels.rear;
  const frontRect = p.panels.front;

  const vertexPatch = /* glsl */ `#include <common>
uniform mat4 uGt3Frame;
varying vec3 vGt3Pos;
varying vec3 vGt3Nrm;`;

  const vertexBody = /* glsl */ `#include <begin_vertex>
vGt3Pos = ( uGt3Frame * vec4( position, 1.0 ) ).xyz;
vGt3Nrm = normalize( mat3( uGt3Frame ) * normal );`;

  const fragmentPatch = /* glsl */ `#include <common>
uniform sampler2D uGt3Atlas;
uniform float uGt3Enabled;
uniform float uGt3CarbonStrength;
uniform vec3 uGt3Min;
uniform vec3 uGt3Max;
uniform float uGt3WingRearZ;
uniform float uGt3HoodStartZ;
uniform float uGt3SplitterMaxY;
uniform float uGt3SplitterMinZ;
varying vec3 vGt3Pos;
varying vec3 vGt3Nrm;

vec2 gt3AtlasClamp( vec2 uv, vec2 rectOrigin, vec2 rectSize ) {
\tvec2 pad = vec2( ${glslNum(p.padPx)} / ${glslNum(s)} );
\tvec2 clamped = clamp( uv, vec2( 0.0 ), vec2( 1.0 ) );
\treturn rectOrigin + pad + clamped * max( rectSize - pad * 2.0, vec2( 0.0001 ) );
}

float gt3CarbonTwill( vec2 p ) {
\tvec2 c = floor( p );
\tfloat warp = step( mod( c.x + c.y, 4.0 ), 1.5 );
\treturn 2.0 * warp - 1.0;
}`;

  const fragmentMap = /* glsl */ `#include <map_fragment>
float gt3CarbonMask = 0.0;
if ( uGt3Enabled > 0.5 ) {
\tvec3 lp = vGt3Pos;
\tvec3 ln = normalize( vGt3Nrm );
\tvec3 span = max( uGt3Max - uGt3Min, vec3( 0.001 ) );

\t// 1) TOP panel: rect (0, 0, 1.0, ${topRect.h}/${s} = ${glslNum(topRect.h / s)})
\tvec2 uvTop = vec2( ( lp.z - uGt3Min.z ) / span.z, ( uGt3Max.x - lp.x ) / span.x );
\tvec3 colTop = texture2D( uGt3Atlas, gt3AtlasClamp( uvTop, vec2( ${glslNum(topRect.x / s)}, ${glslNum(topRect.y / s)} ), vec2( ${glslNum(topRect.w / s)}, ${glslNum(topRect.h / s)} ) ) ).rgb;

\t// 2) LEFT (+X) and RIGHT (-X) SIDE panels: rects (0, ${glslNum(leftRect.y / s)}, 1.0, ${glslNum(leftRect.h / s)}) and (0, ${glslNum(rightRect.y / s)}, 1.0, ${glslNum(rightRect.h / s)})
\tvec3 colSide;
\tfloat sideV = ( uGt3Max.y - lp.y ) / span.y;
\tif ( ln.x >= 0.0 ) {
\t\tfloat leftU = ( uGt3Max.z - lp.z ) / span.z;
\t\tcolSide = texture2D( uGt3Atlas, gt3AtlasClamp( vec2( leftU, sideV ), vec2( ${glslNum(leftRect.x / s)}, ${glslNum(leftRect.y / s)} ), vec2( ${glslNum(leftRect.w / s)}, ${glslNum(leftRect.h / s)} ) ) ).rgb;
\t} else {
\t\tfloat rightU = ( lp.z - uGt3Min.z ) / span.z;
\t\tcolSide = texture2D( uGt3Atlas, gt3AtlasClamp( vec2( rightU, sideV ), vec2( ${glslNum(rightRect.x / s)}, ${glslNum(rightRect.y / s)} ), vec2( ${glslNum(rightRect.w / s)}, ${glslNum(rightRect.h / s)} ) ) ).rgb;
\t}

\t// 3) REAR (-Z) and FRONT (+Z) panels: rects (0, ${glslNum(rearRect.y / s)}, ${glslNum(rearRect.w / s)}, ${glslNum(rearRect.h / s)}) and (${glslNum(frontRect.x / s)}, ${glslNum(frontRect.y / s)}, ${glslNum(frontRect.w / s)}, ${glslNum(frontRect.h / s)})
\tvec3 colEnd;
\tif ( ln.z < 0.0 ) {
\t\tvec2 uvRear = vec2( ( uGt3Max.x - lp.x ) / span.x, sideV );
\t\tcolEnd = texture2D( uGt3Atlas, gt3AtlasClamp( uvRear, vec2( ${glslNum(rearRect.x / s)}, ${glslNum(rearRect.y / s)} ), vec2( ${glslNum(rearRect.w / s)}, ${glslNum(rearRect.h / s)} ) ) ).rgb;
\t} else {
\t\tvec2 uvFront = vec2( ( lp.x - uGt3Min.x ) / span.x, sideV );
\t\tcolEnd = texture2D( uGt3Atlas, gt3AtlasClamp( uvFront, vec2( ${glslNum(frontRect.x / s)}, ${glslNum(frontRect.y / s)} ), vec2( ${glslNum(frontRect.w / s)}, ${glslNum(frontRect.h / s)} ) ) ).rgb;
\t}

\t// Sharp tri-orthographic weights so hood/door/rear graphics stay crisp with zero ghosting
\tfloat wx = pow( abs( ln.x ), ${glslNum(w.xPower)} );
\tfloat wy = pow( max( ln.y, 0.0 ) + ${glslFixed2(w.yNegScale)} * max( -ln.y, 0.0 ), ${glslNum(w.yPower)} );
\tfloat wz = pow( abs( ln.z ), ${glslNum(w.zPower)} );

\t// Keep gently sloped GT3 hoods sharp on the TOP projection
\tif ( lp.z > uGt3HoodStartZ && lp.y > 0.50 && ln.y > ${glslFixed2(w.hoodNyMin)} ) {
\t\twy *= ${glslNum(w.gt3HoodWyMul)};
\t}
\t// Rear wing mainplane top/rear crispness & wing endplate side crispness
\tif ( lp.z < uGt3WingRearZ && lp.y > 1.00 ) {
\t\tif ( abs( lp.x ) < ${glslFixed2(w.wingAbsXMax)} ) {
\t\t\tif ( ln.z < ${glslFixed2(w.wingRearNzMax)} ) wz = max( wz, ${glslNum(w.wingMainMinWeight)} );
\t\t\telse wy = max( wy, ${glslNum(w.wingMainMinWeight)} );
\t\t} else {
\t\t\twx = max( wx, ${glslNum(w.wingEndplateWxMin)} );
\t\t}
\t}

\tvec3 livCol = ( colTop * wy + colSide * wx + colEnd * wz ) / max( wx + wy + wz, 1e-4 );

\t// Keep the protruding AMG GT3 Evo front aero splitter tray exposed dark carbon fiber
\tif ( uGt3SplitterMaxY > 0.0 && lp.y < uGt3SplitterMaxY && lp.z > uGt3SplitterMinZ ) {
\t\tlivCol = vec3( 0.011, 0.012, 0.015 );
\t}

\tdiffuseColor.rgb = livCol;

\t// Detect exposed dark carbon regions (linear max channel < 0.025) for 2x2 twill weave roughness sheen
\tfloat maxC = max( livCol.r, max( livCol.g, livCol.b ) );
\tgt3CarbonMask = ( 1.0 - smoothstep( ${glslFixed3(c.smoothFrom)}, ${glslFixed3(c.smoothTo)}, maxC ) ) * uGt3CarbonStrength;
}`;

  const fragmentRoughness = /* glsl */ `#include <roughnessmap_fragment>
if ( gt3CarbonMask > 0.01 ) {
\tvec3 cn = abs( normalize( vGt3Nrm ) );
\tvec2 cp = cn.y > 0.6 ? vGt3Pos.xz : ( cn.x > 0.6 ? vGt3Pos.zy : vGt3Pos.xy );
\tfloat invPitch = 190.0;
\tvec3 dP = fwidth( vGt3Pos );
\tfloat towsPerPx = max( dP.x, max( dP.y, dP.z ) ) * invPitch;
\tfloat fade = ( 1.0 - smoothstep( 0.15, 0.32, towsPerPx ) ) * ( 1.0 - smoothstep( 8.0, 24.0, length( vViewPosition ) ) );
\tfloat twill = gt3CarbonTwill( cp * invPitch ) * fade * gt3CarbonMask;
\troughnessFactor = mix( roughnessFactor, 0.36, gt3CarbonMask * 0.72 ) + 0.055 * twill;
\tdiffuseColor.rgb *= 1.0 + 0.14 * twill;
}`;

  return { vertexPatch, vertexBody, fragmentPatch, fragmentMap, fragmentRoughness };
}

export const PORTED_LIVERY_SHADERS: F1LiveryShaderChunks = buildPortedLiveryShaders();
export const GT3_LIVERY_SHADERS: F1LiveryShaderChunks = buildGt3LiveryShaders();

// ---------------------------------------------------------------------------
// Unfolded body layout (lc26, lc25)
// ---------------------------------------------------------------------------
//
// The second F1 atlas layout. The body is one flattened area instead of separate top and side views: a point's place
// across it is its distance over the body from the centre line (`s`), measured along the body's outline seen from the
// front. That outline (the "envelope") is the highest body surface over each point of the floor plan, made to never
// rise going outward, so walking out from the centre line runs over the top, down the side and out along the floor.
// A stripe painted across the top carries on down the side with no seam, and shapes keep their proportions (the body
// area is drawn at the same pixels per metre both ways).
//
// Surfaces below the envelope take `s = arc + (envelope height - y)` (their distance down the wall under the outline);
// surfaces on it take `s = arc`. Wings, the halo, mirrors and other parts above the body sit at their floor-plan place
// (a top view) and their sides take two cropped side views under the body area. Undersides take the top's colour,
// mirrored, as in the six-view layout. The front, rear and front wing endplate panels are the six-view layout's.

export type F1UnfoldPanelId =
  | "body"
  | "sideLeft"
  | "sideRight"
  | "rear"
  | "front"
  | "fwEndplateLeft"
  | "fwEndplateRight";

export const F1_UNFOLD_PANEL_IDS: readonly F1UnfoldPanelId[] = [
  "body",
  "sideLeft",
  "sideRight",
  "rear",
  "front",
  "fwEndplateLeft",
  "fwEndplateRight",
];

export type { F1AtlasLayout };

export const F1_ATLAS_LAYOUTS: readonly F1AtlasLayout[] = ["views", "unfolded"];

export const F1_UNFOLD = {
  atlasSize: 2048,
  padPx: 2,
  /** Half the body area's height, in metres over the body: centre line across the middle, the car's left (+X) above */
  sMax: 1.6,
  panels: {
    // 2048 px for 5.6 m along the car and 1170 px for 3.2 m across: the same 365.7 px/m both ways
    body: { x: 0, y: 0, w: 2048, h: 1170 },
    // Side views at 242.6 px/m both ways (5.6 m x 1.15 m), for parts that stand above the body
    sideLeft: { x: 0, y: 1170, w: 1359, h: 279 },
    sideRight: { x: 0, y: 1449, w: 1359, h: 279 },
    rear: F1_PROJECTION.panels.rear,
    front: F1_PROJECTION.panels.front,
    fwEndplateLeft: F1_PROJECTION.panels.fwEndplateLeft,
    fwEndplateRight: F1_PROJECTION.panels.fwEndplateRight,
  } satisfies Record<F1UnfoldPanelId, AtlasPanelRect>,
  /** Height above the (dilated) envelope over which side-facing parts hand over from the body area to the side views */
  appendageFrom: 0.02,
  appendageTo: 0.06,
  envelope: {
    /** Rows along the car (zMin..zMax of F1_PROJECTION: 12.6 mm apart) */
    nz: 448,
    /** Columns out from the centre line (0..profile xMax) */
    nx: 128,
    /** Morphological opening radius in cells: drops fins, pylons and thin plates from the envelope */
    openCells: 3,
    /** Dilation radius in cells of the height that decides whether a part stands above the body */
    dilateCells: 2,
    /** The envelope is widened by this many cells after the opening, so the body's own walls sit just inside it */
    padCells: 2,
    /** Height stored in the file in units of 0.1 mm */
    heightUnitM: 1e-4,
    /** Subdivision step (m) when sampling triangles into the height grid */
    sampleStepM: 0.006,
    fileMagic: "LCUE",
    fileVersion: 1,
  },
} as const;

/** A car's envelope settings: how far out the grid reaches and which parts stay out of the envelope */
export interface F1UnfoldProfile {
  readonly xMax: number;
  /** Boxes (car space) whose geometry stays out of the envelope; those parts keep a top view and get the side views */
  readonly exclude: readonly {
    readonly z: readonly [number, number];
    readonly y: readonly [number, number];
    readonly absX: readonly [number, number];
  }[];
}

const INF = 9;

export const F1_UNFOLD_PROFILES: Readonly<Record<"lc26" | "lc25", F1UnfoldProfile>> = {
  lc26: {
    xMax: 0.95,
    exclude: [
      { z: [-INF, -2.0], y: [0.5, INF], absX: [0, INF] }, // rear wing and its pylons
      { z: [-INF, -2.1], y: [-INF, INF], absX: [0.3, INF] }, // rear wing endplates
      { z: [-0.25, 0.75], y: [0.74, INF], absX: [0, 0.45] }, // halo
      { z: [0.3, 0.62], y: [0.66, INF], absX: [0.3, INF] }, // mirrors
      { z: [1.8, INF], y: [-INF, INF], absX: [0.19, INF] }, // front wing beside the nose
      { z: [1.8, INF], y: [-INF, 0.24], absX: [0, INF] }, // front wing under the nose
      { z: [-0.65, -0.2], y: [1.0, INF], absX: [0, INF] }, // camera pod on the airbox
    ],
  },
  lc25: {
    xMax: 1.1,
    exclude: [
      { z: [-INF, -2.0], y: [0.5, INF], absX: [0, INF] }, // rear wing and its pylons
      { z: [-INF, -2.15], y: [-INF, INF], absX: [0.3, INF] }, // rear wing endplates
      { z: [-0.3, 0.75], y: [0.78, INF], absX: [0, 0.45] }, // halo
      { z: [0.1, 0.5], y: [0.75, INF], absX: [0.5, INF] }, // mirrors
      { z: [1.85, INF], y: [-INF, INF], absX: [0.2, INF] }, // front wing beside the nose
      { z: [1.85, INF], y: [-INF, 0.3], absX: [0, INF] }, // front wing under the nose
    ],
  },
};

/** A car's decoded envelope: texel data as the shader samples it (RGBA half floats) and the same values as numbers */
export interface F1UnfoldEnvelope {
  readonly nz: number;
  readonly nx: number;
  readonly zMin: number;
  readonly zMax: number;
  readonly xMax: number;
  /** RGBA half-float bits per texel, row = z, column = distance from the centre line: arc - |x|, height, dilated height, 0 */
  readonly texels: Uint16Array;
  /** `texels` decoded back to numbers (what the GPU filters) */
  readonly values: Float32Array;
}

/** Float to IEEE half-float bits, round to nearest even (matches THREE.DataUtils.toHalfFloat for finite values) */
export function toHalfBits(v: number): number {
  const f32 = new Float32Array(1);
  const u32 = new Uint32Array(f32.buffer);
  f32[0] = v;
  const x = u32[0];
  const sign = (x >>> 16) & 0x8000;
  const exp = (x >>> 23) & 0xff;
  let mant = x & 0x7fffff;
  if (exp === 0xff) return sign | 0x7c00 | (mant ? 0x200 : 0);
  let e = exp - 127 + 15;
  if (e >= 0x1f) return sign | 0x7c00;
  if (e <= 0) {
    if (e < -10) return sign;
    mant |= 0x800000;
    const shift = 14 - e;
    let half = mant >>> shift;
    const rem = mant & ((1 << shift) - 1);
    const mid = 1 << (shift - 1);
    if (rem > mid || (rem === mid && half & 1)) half++;
    return sign | half;
  }
  let half = (e << 10) | (mant >>> 13);
  const rem = mant & 0x1fff;
  if (rem > 0x1000 || (rem === 0x1000 && half & 1)) half++;
  e = half >>> 10;
  return sign | (e >= 0x1f ? 0x7c00 : half);
}

/** IEEE half-float bits to a number */
export function fromHalfBits(h: number): number {
  const sign = h & 0x8000 ? -1 : 1;
  const exp = (h >>> 10) & 0x1f;
  const mant = h & 0x3ff;
  if (exp === 0) return sign * mant * 2 ** -24;
  if (exp === 0x1f) return mant ? NaN : sign * Infinity;
  return sign * (1 + mant / 1024) * 2 ** (exp - 15);
}

type Tri3 = readonly [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]];

/**
 * Builds a car's envelope heights from its paint triangles (car space): the highest surface over each grid cell,
 * opened to drop thin parts, then never rising outward. Heights are in `heightUnitM` units, row = z, column = |x|.
 */
export function buildF1UnfoldHeights(triangles: Iterable<Tri3>, profile: F1UnfoldProfile): Uint16Array {
  const e = F1_UNFOLD.envelope;
  const b = F1_PROJECTION.bounds;
  const nz = e.nz;
  const nx = e.nx;
  const dz = (b.zMax - b.zMin) / (nz - 1);
  const dx = profile.xMax / (nx - 1);
  const raw = new Float32Array(nz * nx).fill(-1);
  const excluded = (x: number, y: number, z: number) =>
    profile.exclude.some(
      (k) => z >= k.z[0] && z <= k.z[1] && y >= k.y[0] && y <= k.y[1] && Math.abs(x) >= k.absX[0] && Math.abs(x) <= k.absX[1]
    );
  const splat = (p: readonly [number, number, number]) => {
    if (excluded(p[0], p[1], p[2])) return;
    const zi = Math.round((p[2] - b.zMin) / dz);
    const xi = Math.round(Math.abs(p[0]) / dx);
    if (zi < 0 || zi >= nz || xi >= nx) return;
    const o = zi * nx + xi;
    if (p[1] > raw[o]) raw[o] = p[1];
  };
  type P = readonly [number, number, number];
  const stack: [P, P, P][] = [];
  for (const tri of triangles) {
    stack.push([tri[0], tri[1], tri[2]]);
    while (stack.length) {
      const [p, q, r] = stack.pop()!;
      const lpq = Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
      const lqr = Math.hypot(r[0] - q[0], r[1] - q[1], r[2] - q[2]);
      const lrp = Math.hypot(p[0] - r[0], p[1] - r[1], p[2] - r[2]);
      const m = Math.max(lpq, lqr, lrp);
      if (m <= e.sampleStepM) {
        splat(p);
        splat(q);
        splat(r);
        continue;
      }
      const mid = (a: P, c: P): P => [(a[0] + c[0]) / 2, (a[1] + c[1]) / 2, (a[2] + c[2]) / 2];
      if (m === lpq) {
        const k = mid(p, q);
        stack.push([p, k, r], [k, q, r]);
      } else if (m === lqr) {
        const k = mid(q, r);
        stack.push([p, q, k], [p, k, r]);
      } else {
        const k = mid(r, p);
        stack.push([p, q, k], [k, q, r]);
      }
    }
  }

  // Opening (erode then dilate) over a square of cells, mirrored across the centre line; outside the grid is empty
  const R = e.openCells;
  const filter = (src: Float32Array, takeMin: boolean): Float32Array => {
    const out = new Float32Array(src.length);
    for (let zi = 0; zi < nz; zi++) {
      for (let xi = 0; xi < nx; xi++) {
        let m = takeMin ? Infinity : -Infinity;
        for (let a = -R; a <= R; a++) {
          const z2 = zi + a;
          for (let c = -R; c <= R; c++) {
            const x2 = Math.abs(xi + c);
            const v = z2 < 0 || z2 >= nz || x2 >= nx ? -1 : src[z2 * nx + x2];
            m = takeMin ? Math.min(m, v) : Math.max(m, v);
          }
        }
        out[zi * nx + xi] = m;
      }
    }
    return out;
  };
  const opened = R > 0 ? filter(filter(raw, true), false) : raw;
  // Widen it a little: the grid puts each wall's drop up to a cell inside the real surface, and the top edge of a wall
  // must stay under the envelope or it would jump across the drop
  const pad = e.padCells;
  const padded = new Float32Array(nz * nx);
  for (let zi = 0; zi < nz; zi++) {
    for (let xi = 0; xi < nx; xi++) {
      let m = -1;
      for (let a = -pad; a <= pad; a++) {
        const z2 = zi + a;
        if (z2 < 0 || z2 >= nz) continue;
        for (let c = -pad; c <= pad; c++) {
          const x2 = Math.abs(xi + c);
          if (x2 < nx) m = Math.max(m, opened[z2 * nx + x2]);
        }
      }
      padded[zi * nx + xi] = m;
    }
  }

  const heights = new Uint16Array(nz * nx);
  for (let zi = 0; zi < nz; zi++) {
    let run = 0;
    for (let xi = nx - 1; xi >= 0; xi--) {
      run = Math.max(run, padded[zi * nx + xi]);
      heights[zi * nx + xi] = Math.min(65535, Math.round(run / e.heightUnitM));
    }
  }
  return heights;
}

/** The envelope file: "LCUE", version, nz, nx (u16 LE), then zMin, zMax, xMax (f32 LE), then nz * nx u16 heights */
export function encodeF1UnfoldEnvelope(heights: Uint16Array, profile: F1UnfoldProfile): Uint8Array {
  const e = F1_UNFOLD.envelope;
  const b = F1_PROJECTION.bounds;
  const header = 4 + 2 * 3 + 4 * 3 + 2;
  const out = new Uint8Array(header + heights.length * 2);
  const dv = new DataView(out.buffer);
  for (let i = 0; i < 4; i++) out[i] = e.fileMagic.charCodeAt(i);
  dv.setUint16(4, e.fileVersion, true);
  dv.setUint16(6, e.nz, true);
  dv.setUint16(8, e.nx, true);
  dv.setFloat32(10, b.zMin, true);
  dv.setFloat32(14, b.zMax, true);
  dv.setFloat32(18, profile.xMax, true);
  dv.setUint16(22, 0, true);
  for (let i = 0; i < heights.length; i++) dv.setUint16(header + i * 2, heights[i], true);
  return out;
}

/** Reads an envelope file and derives what the shader samples: arc length, height and dilated height per texel */
export function decodeF1UnfoldEnvelope(buf: ArrayBuffer | Uint8Array): F1UnfoldEnvelope {
  const e = F1_UNFOLD.envelope;
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== e.fileMagic) throw new Error(`livery envelope: bad magic "${magic}"`);
  const version = dv.getUint16(4, true);
  if (version !== e.fileVersion) throw new Error(`livery envelope: unsupported version ${version}`);
  const nz = dv.getUint16(6, true);
  const nx = dv.getUint16(8, true);
  const zMin = dv.getFloat32(10, true);
  const zMax = dv.getFloat32(14, true);
  const xMax = dv.getFloat32(18, true);
  const header = 24;
  if (bytes.byteLength !== header + nz * nx * 2) throw new Error(`livery envelope: expected ${header + nz * nx * 2} bytes, got ${bytes.byteLength}`);
  const h = new Float64Array(nz * nx);
  for (let i = 0; i < nz * nx; i++) h[i] = dv.getUint16(header + i * 2, true) * e.heightUnitM;

  const dx = xMax / (nx - 1);
  const D = e.dilateCells;
  const texels = new Uint16Array(nz * nx * 4);
  const values = new Float32Array(nz * nx * 4);
  for (let zi = 0; zi < nz; zi++) {
    let arc = 0;
    for (let xi = 0; xi < nx; xi++) {
      const o = zi * nx + xi;
      if (xi > 0) arc += Math.hypot(dx, h[o] - h[o - 1]);
      let hd = 0;
      for (let a = -D; a <= D; a++) {
        const z2 = Math.min(nz - 1, Math.max(0, zi + a));
        for (let c = -D; c <= D; c++) {
          const x2 = Math.min(nx - 1, Math.abs(xi + c));
          hd = Math.max(hd, h[z2 * nx + x2]);
        }
      }
      const ch = [arc - xi * dx, h[o], hd, 0];
      for (let k = 0; k < 4; k++) {
        const bits = toHalfBits(ch[k]);
        texels[o * 4 + k] = bits;
        values[o * 4 + k] = fromHalfBits(bits);
      }
    }
  }
  return { nz, nx, zMin, zMax, xMax, texels, values };
}

/** Bilinear envelope lookup at texel centres (as `texture2D` with linear filtering and clamp-to-edge samples it) */
export function sampleF1UnfoldEnvelope(env: F1UnfoldEnvelope, z: number, absX: number): { arcExtra: number; height: number; dilated: number } {
  const fx = clamp01(absX / env.xMax) * (env.nx - 1);
  const fz = clamp01((z - env.zMin) / (env.zMax - env.zMin)) * (env.nz - 1);
  const x0 = Math.floor(fx);
  const z0 = Math.floor(fz);
  const x1 = Math.min(x0 + 1, env.nx - 1);
  const z1 = Math.min(z0 + 1, env.nz - 1);
  const tx = fx - x0;
  const tz = fz - z0;
  const v = env.values;
  const at = (zi: number, xi: number, k: number) => v[(zi * env.nx + xi) * 4 + k];
  const bil = (k: number) =>
    (at(z0, x0, k) * (1 - tx) + at(z0, x1, k) * tx) * (1 - tz) + (at(z1, x0, k) * (1 - tx) + at(z1, x1, k) * tx) * tz;
  return { arcExtra: bil(0), height: bil(1), dilated: bil(2) };
}

/** Signed distance over the body from the centre line (+ on the car's left): `body` for the walls, `top` for upward and downward faces */
export function f1UnfoldS(env: F1UnfoldEnvelope, x: number, y: number, z: number, ny: number): { body: number; top: number; aboveBody: number } {
  const ax = Math.abs(x);
  const sgn = x >= 0 ? 1 : -1;
  const s = sampleF1UnfoldEnvelope(env, z, ax);
  const arc = s.arcExtra + ax;
  const below = Math.max(s.height - y, 0);
  return { body: sgn * (arc + below), top: sgn * (arc + (ny >= 0 ? below : 0)), aboveBody: y - s.dilated };
}

/** Raw (unclamped) panel-local UV in the unfolded layout; the body panel needs the signed distance `s` */
export function f1UnfoldPanelRawUv(panel: F1UnfoldPanelId, x: number, y: number, z: number, s = 0): [number, number] {
  const b = F1_PROJECTION.bounds;
  switch (panel) {
    case "body":
      return [(z - b.zMin) / b.zSpan, (F1_UNFOLD.sMax - s) / (2 * F1_UNFOLD.sMax)];
    case "sideLeft":
      return [(b.zMax - z) / b.zSpan, (b.yMax - y) / b.ySpan];
    case "sideRight":
      return [(z - b.zMin) / b.zSpan, (b.yMax - y) / b.ySpan];
    default:
      return f1PanelRawUv(panel, x, y, z);
  }
}

export function f1UnfoldProjectToPanel(panel: F1UnfoldPanelId, x: number, y: number, z: number, s = 0): ClampedAtlasSample {
  const [rawU, rawV] = f1UnfoldPanelRawUv(panel, x, y, z, s);
  return clampToAtlasPanel(rawU, rawV, F1_UNFOLD.panels[panel], F1_UNFOLD.atlasSize, F1_UNFOLD.padPx);
}

export interface F1UnfoldPointProjection {
  /** Signed distances over the body (see `f1UnfoldS`) */
  readonly s: { readonly body: number; readonly top: number; readonly aboveBody: number };
  /** How much of the side-facing weight goes to the side views (0..1) */
  readonly appendage: number;
  readonly panelWeights: Partial<Record<F1UnfoldPanelId, number>>;
  readonly dominantPanel: F1UnfoldPanelId;
  /** The sample each weighted panel takes at this point */
  readonly samples: Partial<Record<F1UnfoldPanelId, ClampedAtlasSample>>;
}

/** The unfolded layout's projection for one car-space point and normal, matching `F1_UNFOLD_LIVERY_SHADERS` */
export function projectF1UnfoldPoint(
  env: F1UnfoldEnvelope,
  pos: readonly [number, number, number],
  nrm: readonly [number, number, number]
): F1UnfoldPointProjection {
  const [lx, ly, lz] = pos;
  const nLen = Math.hypot(nrm[0], nrm[1], nrm[2]);
  const nx = nLen > 1e-12 ? nrm[0] / nLen : 0;
  const ny = nLen > 1e-12 ? nrm[1] / nLen : 1;
  const nz = nLen > 1e-12 ? nrm[2] / nLen : 0;
  const s = f1UnfoldS(env, lx, ly, lz, ny);
  const samples: Partial<Record<F1UnfoldPanelId, ClampedAtlasSample>> = {};
  const panelWeights: Partial<Record<F1UnfoldPanelId, number>> = {};
  const add = (panel: F1UnfoldPanelId, w: number, sample: ClampedAtlasSample) => {
    if (w <= 0) return;
    panelWeights[panel] = (panelWeights[panel] ?? 0) + w;
    samples[panel] ??= sample;
  };

  const topSample = f1UnfoldProjectToPanel("body", lx, ly, lz, s.top);
  const bodySample = f1UnfoldProjectToPanel("body", lx, ly, lz, s.body);

  const fw = F1_PROJECTION.fwEndplate;
  const isLeftSide = nx >= 0;
  const isFwEndplate = lz > fw.zMinTrigger && Math.abs(lx) > fw.absXMinTrigger;
  const appendage = isFwEndplate ? 0 : smoothstep(F1_UNFOLD.appendageFrom, F1_UNFOLD.appendageTo, s.aboveBody);
  const halo = F1_PROJECTION.haloInner;
  const haloInnerOverride =
    ly > halo.yMin && lz > halo.zMin && lz < halo.zMax && Math.abs(lx) < halo.absXMax && nx * lx < 0;

  const isRear = nz < 0;
  const rf = F1_PROJECTION.rearFace;
  const midCarRearFade = isRear ? smoothstep(rf.midCarZFrom, rf.midCarZTo, lz) * smoothstep(rf.midCarYFrom, rf.midCarYTo, ly) : 0;

  const wp = F1_PROJECTION.weights;
  const wx = Math.pow(Math.abs(nx), wp.xPower);
  const wy = Math.pow(Math.max(ny, 0) + wp.yNegScale * Math.max(-ny, 0), wp.yPower);
  let wz = Math.pow(Math.abs(nz), wp.zPower);
  if (lz < wp.rearWingZMax && ly > wp.rearWingYMin && Math.abs(lx) < wp.rearWingAbsXMax && nz < wp.rearWingNzMax) {
    wz = Math.max(wz, wp.rearWingWzMin);
  }
  const wSum = Math.max(wx + wy + wz, 1e-4);
  const wTop = wy / wSum;
  const wSide = wx / wSum;
  const wEnd = wz / wSum;

  add("body", wTop, topSample);
  if (haloInnerOverride) {
    add("body", wSide, topSample);
  } else if (isFwEndplate) {
    const fwPanel: F1UnfoldPanelId = isLeftSide ? "fwEndplateLeft" : "fwEndplateRight";
    add(fwPanel, wSide, f1UnfoldProjectToPanel(fwPanel, lx, ly, lz));
  } else {
    const sidePanel: F1UnfoldPanelId = isLeftSide ? "sideLeft" : "sideRight";
    add("body", wSide * (1 - appendage), bodySample);
    add(sidePanel, wSide * appendage, f1UnfoldProjectToPanel(sidePanel, lx, ly, lz));
  }
  if (isRear) {
    add("rear", wEnd * (1 - midCarRearFade), f1UnfoldProjectToPanel("rear", lx, ly, lz));
    add("body", wEnd * midCarRearFade, topSample);
  } else {
    add("front", wEnd, f1UnfoldProjectToPanel("front", lx, ly, lz));
  }

  let dominantPanel: F1UnfoldPanelId = "body";
  let best = -1;
  for (const [panel, w] of Object.entries(panelWeights) as [F1UnfoldPanelId, number][]) {
    if (w > best) {
      best = w;
      dominantPanel = panel;
    }
  }
  return { s, appendage, panelWeights, dominantPanel, samples };
}

/** Builds the unfolded layout's GLSL chunks (a separate program from `F1_LIVERY_SHADERS`, which stays as it was) */
export function buildF1UnfoldLiveryShaders(): F1LiveryShaderChunks {
  const p = F1_PROJECTION;
  const u = F1_UNFOLD;
  const b = p.bounds;
  const s = u.atlasSize;
  const fw = p.fwEndplate;
  const halo = p.haloInner;
  const rf = p.rearFace;
  const ff = p.frontFace;
  const w = p.weights;
  const c = p.carbon;
  const body = u.panels.body;
  const sl = u.panels.sideLeft;
  const sr = u.panels.sideRight;
  const rearRect = u.panels.rear;
  const frontRect = u.panels.front;
  const fwLRect = u.panels.fwEndplateLeft;
  const fwRRect = u.panels.fwEndplateRight;
  const views = buildF1LiveryShaders();
  const rect = (r: AtlasPanelRect) =>
    `vec2( ${glslNum(r.x / s)}, ${glslNum(r.y / s)} ), vec2( ${glslNum(r.w / s)}, ${glslNum(r.h / s)} )`;

  const fragmentPatch = /* glsl */ `${views.fragmentPatch}
uniform sampler2D uLiveryEnvelope;
// zMin, zMax, xMax of the envelope grid, then its columns (x) and rows (z)
uniform vec3 uLiveryEnvelopeGrid;
uniform vec2 uLiveryEnvelopeSize;

// Arc length beyond |x|, envelope height and dilated height at this point of the floor plan
vec3 f1UnfoldEnvelope( float z, float ax ) {
\tvec2 cell = vec2( clamp( ax / uLiveryEnvelopeGrid.z, 0.0, 1.0 ) * ( uLiveryEnvelopeSize.x - 1.0 ), clamp( ( z - uLiveryEnvelopeGrid.x ) / ( uLiveryEnvelopeGrid.y - uLiveryEnvelopeGrid.x ), 0.0, 1.0 ) * ( uLiveryEnvelopeSize.y - 1.0 ) );
\treturn texture2D( uLiveryEnvelope, ( cell + 0.5 ) / uLiveryEnvelopeSize ).rgb;
}`;

  const fragmentMap = /* glsl */ `#include <map_fragment>
float f1CarbonMask = 0.0;
if ( uLiveryEnabled > 0.5 ) {
\tvec3 lp = vLivPos;
\tvec3 ln = normalize( vLivNrm );

\t// Distance over the body from the centre line: walls below the envelope add their depth under it, undersides don't
\tfloat ax = abs( lp.x );
\tfloat sgn = lp.x >= 0.0 ? 1.0 : -1.0;
\tvec3 env = f1UnfoldEnvelope( lp.z, ax );
\tfloat arc = env.r + ax;
\tfloat below = max( env.g - lp.y, 0.0 );
\tfloat sBody = sgn * ( arc + below );
\tfloat sTop = sgn * ( arc + ( ln.y >= 0.0 ? below : 0.0 ) );
\tfloat bodyU = ( lp.z - (${glslFixed2(b.zMin)}) ) / ${glslFixed2(b.zSpan)};

\t// 1) BODY area, as the top-facing part sees it
\tvec3 colTop = texture2D( uLiveryAtlas, f1AtlasClamp( vec2( bodyU, ( ${glslNum(u.sMax)} - sTop ) / ${glslNum(2 * u.sMax)} ), ${rect(body)} ) ).rgb;

\t// 2) Side-facing part: front wing endplates keep their panels; walls take the body area; parts standing above the
\t// body (wings, halo, mirrors) hand over to the side views
\tvec3 colSide;
\tbool isLeftSide = ln.x >= 0.0;
\tif ( lp.z > ${glslFixed2(fw.zMinTrigger)} && abs( lp.x ) > ${glslFixed2(fw.absXMinTrigger)} ) {
\t\tfloat fwU = isLeftSide ? ( ${glslFixed2(fw.zMax)} - lp.z ) / ${glslFixed2(fw.zSpan)} : ( lp.z - ${glslFixed2(fw.zMin)} ) / ${glslFixed2(fw.zSpan)};
\t\tfloat fwV = ( ${glslFixed2(fw.yMax)} - lp.y ) / ${glslFixed2(fw.ySpan)};
\t\tfloat fwY0 = isLeftSide ? ${glslNum(fwLRect.y / s)} : ${glslNum(fwRRect.y / s)};
\t\tcolSide = texture2D( uLiveryAtlas, f1AtlasClamp( vec2( fwU, fwV ), vec2( ${glslNum(fwLRect.x / s)}, fwY0 ), vec2( ${glslNum(fwLRect.w / s)}, ${glslNum(fwLRect.h / s)} ) ) ).rgb;
\t} else {
\t\tvec3 colBody = texture2D( uLiveryAtlas, f1AtlasClamp( vec2( bodyU, ( ${glslNum(u.sMax)} - sBody ) / ${glslNum(2 * u.sMax)} ), ${rect(body)} ) ).rgb;
\t\tvec3 colApp;
\t\tif ( isLeftSide ) {
\t\t\tcolApp = texture2D( uLiveryAtlas, f1AtlasClamp( vec2( ( ${glslFixed2(b.zMax)} - lp.z ) / ${glslFixed2(b.zSpan)}, ( ${glslFixed2(b.yMax)} - lp.y ) / ${glslFixed2(b.ySpan)} ), ${rect(sl)} ) ).rgb;
\t\t} else {
\t\t\tcolApp = texture2D( uLiveryAtlas, f1AtlasClamp( vec2( ( lp.z - (${glslFixed2(b.zMin)}) ) / ${glslFixed2(b.zSpan)}, ( ${glslFixed2(b.yMax)} - lp.y ) / ${glslFixed2(b.ySpan)} ), ${rect(sr)} ) ).rgb;
\t\t}
\t\tcolSide = mix( colBody, colApp, smoothstep( ${glslFixed2(u.appendageFrom)}, ${glslFixed2(u.appendageTo)}, lp.y - env.b ) );
\t}

\t// The halo's inner faces take the body area's colour, like the rest of the hoop
\tif ( lp.y > ${glslFixed2(halo.yMin)} && lp.z > ${glslFixed2(halo.zMin)} && lp.z < ${glslFixed2(halo.zMax)} && abs( lp.x ) < ${glslFixed2(halo.absXMax)} && ln.x * lp.x < 0.0 ) {
\t\tcolSide = colTop;
\t}

\t// 3) REAR / FRONT face panel (as in the six-view layout)
\tvec3 colEnd;
\tif ( ln.z < 0.0 ) {
\t\tvec2 uvRear = vec2( ( ${glslFixed2(rf.xMax)} - lp.x ) / ${glslFixed2(rf.xSpan)}, ( ${glslFixed2(rf.yMax)} - lp.y ) / ${glslFixed2(rf.ySpan)} );
\t\tcolEnd = texture2D( uLiveryAtlas, f1AtlasClamp( uvRear, ${rect(rearRect)} ) ).rgb;
\t\tfloat midCar = smoothstep( ${glslFixed2(rf.midCarZFrom)}, ${glslFixed2(rf.midCarZTo)}, lp.z ) * smoothstep( ${glslFixed2(rf.midCarYFrom)}, ${glslFixed2(rf.midCarYTo)}, lp.y );
\t\tcolEnd = mix( colEnd, colTop, midCar );
\t} else {
\t\tvec2 uvFront = vec2( ( lp.x - (${glslFixed2(b.xMin)}) ) / ${glslFixed2(b.xSpan)}, ( ${glslFixed2(ff.yMax)} - lp.y ) / ${glslFixed2(ff.ySpan)} );
\t\tcolEnd = texture2D( uLiveryAtlas, f1AtlasClamp( uvFront, ${rect(frontRect)} ) ).rgb;
\t}

\tfloat wx = pow( abs( ln.x ), ${glslNum(w.xPower)} );
\tfloat wy = pow( max( ln.y, 0.0 ) + ${glslFixed2(w.yNegScale)} * max( -ln.y, 0.0 ), ${glslNum(w.yPower)} );
\tfloat wz = pow( abs( ln.z ), ${glslNum(w.zPower)} );
\tif ( lp.z < ${glslFixed2(w.rearWingZMax)} && lp.y > ${glslFixed2(w.rearWingYMin)} && abs( lp.x ) < ${glslFixed2(w.rearWingAbsXMax)} && ln.z < ${glslFixed2(w.rearWingNzMax)} ) {
\t\twz = max( wz, ${glslNum(w.rearWingWzMin)} );
\t}
\tvec3 livCol = ( colTop * wy + colSide * wx + colEnd * wz ) / max( wx + wy + wz, 1e-4 );
\tdiffuseColor.rgb = livCol;

\tfloat maxC = max( livCol.r, max( livCol.g, livCol.b ) );
\tf1CarbonMask = ( 1.0 - smoothstep( ${glslFixed3(c.smoothFrom)}, ${glslFixed3(c.smoothTo)}, maxC ) ) * uLiveryCarbonStrength;
}`;

  return {
    vertexPatch: views.vertexPatch,
    vertexBody: views.vertexBody,
    fragmentPatch,
    fragmentMap,
    fragmentRoughness: views.fragmentRoughness,
  };
}

export const F1_UNFOLD_LIVERY_SHADERS: F1LiveryShaderChunks = buildF1UnfoldLiveryShaders();

/** The F1 projection's atlas lookups for a point and normal, weighted as LIV_FRAGMENT_MAP blends them (uv y down) */
export function f1LiveryTaps(pos: readonly [number, number, number], nrm: readonly [number, number, number]): [number, number, number][] {
  const p = projectF1Point(pos, nrm);
  const w = p.weights;
  const isRear = p.end.panel === "rear";
  const topW = w.wTop + (p.haloInnerOverride ? w.wSide : 0) + (isRear ? w.wEnd * p.midCarRearFade : 0);
  const sideW = p.haloInnerOverride ? 0 : w.wSide;
  const endW = isRear ? w.wEnd * (1 - p.midCarRearFade) : w.wEnd;
  return [
    [p.top.sample.u, p.top.sample.v, topW],
    [p.side.sample.u, p.side.sample.v, sideW],
    [p.end.sample.u, p.end.sample.v, endW],
  ];
}

/** The ported projection's atlas lookups for a point and normal, weighted as its fragment shader blends them */
export function portedLiveryTaps(
  pos: readonly [number, number, number],
  nrm: readonly [number, number, number],
  profile: PortedProjectionProfile
): [number, number, number][] {
  const p = projectPortedPoint(pos, nrm, profile);
  const w = p.weights;
  return [
    [p.top.sample.u, p.top.sample.v, w.wTop],
    [p.side.sample.u, p.side.sample.v, w.wSide],
    [p.end.sample.u, p.end.sample.v, w.wEnd],
  ];
}
