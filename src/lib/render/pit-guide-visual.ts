/**
 * The way into the player's pit box, painted on the road (Discussion #270): the path pit-guide.ts lays from the racing
 * line to the box, as the racing line is drawn (scene-builder.ts): flat dashes on the ground, one unlit mesh on the
 * driving-aid layer (never in the mirrors or the cars' reflections). It is narrower and quieter than the racing line, in
 * a blue of its own outside the line's green / amber / red braking cues, and turns into chevrons over the last metres
 * before the box, pointing in (the box itself is painted by pit-box-visual.ts).
 *
 * Built once per call to the pits (and again only for another box, another racing line, or once the ground is in to seat
 * it on), never per frame. Plain `MeshBasicMaterial`: it draws the same on WebGL and WebGPU and costs one draw on a phone.
 */
import * as THREE from "three";
import type { BuiltTrackData } from "@/lib/track-data";
import type { PitBox, PitLaneModel } from "@/lib/sim/pit/pit-lane";
import { buildPitGuidePath, type PitGuidePoint } from "@/lib/sim/pit/pit-guide";
import { createGroundHit, type GroundQuery } from "@/lib/sim/f12026-car/TrackColliderQuery";
import type { RacingLineId } from "@/types/f1";
import { OVERLAY_LAYER } from "./layers";

export interface PitGuideFrame {
  /** The player has called the stop and the guide is on (pit-guide.ts `pitGuideWanted`, the setting, the app phase) */
  wanted: boolean;
  lane: PitLaneModel | null | undefined;
  box: PitBox | null | undefined;
  /** The racing line the player's car draws */
  line: RacingLineId;
  /** The circuit's ground, once its colliders are in: the dashes are seated on it */
  ground: GroundQuery | null | undefined;
}

export interface PitGuideVisual {
  readonly group: THREE.Group;
  /** Times the mesh was built (the verify script checks it is not rebuilt per frame) */
  readonly builds: number;
  update(frame: PitGuideFrame): void;
  dispose(): void;
}

/** Half the dash width (m): the racing line's is 0.44 */
const HALF_WIDTH_M = 0.3;
/** A dash over two of the path's 2 m steps, this share of them drawn */
const DASH_STEPS = 2;
const DASH_SHARE = 0.68;
/** Chevrons over the last metres before the box's rear edge (the bay is 6 m long, centred on the box) */
const BAY_HALF_M = 3;
const CHEVRON_SPACING_M = 3;
const CHEVRONS = 4;
const CHEVRON_ARM_M = 0.95;
const CHEVRON_HALF_SPREAD_M = 0.7;
const CHEVRON_HALF_WIDTH_M = 0.12;
/** Over the ground (m): a hair above the racing line's dashes (0.035) where the two meet at the fork */
const SEAT_LIFT_M = 0.045;
/** Unseated (no ground yet): over the path's own height */
const UNSEATED_LIFT_M = 0.06;
const DASH_RGB = [0.16, 0.56, 1.0] as const;
const CHEVRON_RGB = [0.4, 0.82, 1.0] as const;
const OPACITY = 0.78;

export function createPitGuideVisual(track: BuiltTrackData): PitGuideVisual {
  const group = new THREE.Group();
  group.name = "player-pit-guide";
  group.visible = false;
  const material = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: OPACITY,
    side: THREE.DoubleSide,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  });
  const hit = createGroundHit();
  let mesh: THREE.Mesh | null = null;
  let builtKey = "";
  let builds = 0;

  const clear = () => {
    if (!mesh) return;
    mesh.removeFromParent();
    mesh.geometry.dispose();
    mesh = null;
  };

  const build = (lane: PitLaneModel, box: PitBox, line: RacingLineId, ground: GroundQuery | null) => {
    clear();
    builds++;
    const path = buildPitGuidePath(track, lane, box, line);
    if (!path) return;
    const pts = path.points;
    const n = pts.length;
    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];
    const seatY = (x: number, y: number, z: number) =>
      ground && ground.query(x, z, y + 1.5, hit) ? hit.height + SEAT_LIFT_M : y + UNSEATED_LIFT_M;
    /** A flat quad: two edges, each a left and a right corner (x, y, z) */
    const quad = (corners: readonly number[], rgb: readonly number[]) => {
      const base = positions.length / 3;
      for (let k = 0; k < 12; k += 3) {
        positions.push(corners[k], seatY(corners[k], corners[k + 1], corners[k + 2]), corners[k + 2]);
        colors.push(rgb[0], rgb[1], rgb[2]);
      }
      indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
    };
    // Distance left to the box from each point, and the direction there
    const left = new Float64Array(n);
    for (let i = n - 2; i >= 0; i--) left[i] = left[i + 1] + Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].z - pts[i].z);
    const dirAt = (i: number) => {
      const a = pts[Math.max(0, i - 1)];
      const b = pts[Math.min(n - 1, i + 1)];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const d = Math.hypot(dx, dz) || 1;
      return { tx: dx / d, tz: dz / d };
    };
    const lerp = (a: PitGuidePoint, b: PitGuidePoint, t: number) => ({
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
      z: a.z + (b.z - a.z) * t,
    });
    const chevronFrom = BAY_HALF_M + CHEVRON_SPACING_M * (CHEVRONS - 0.5);
    // The dashes, up to the chevrons
    for (let i = 0; i + DASH_STEPS < n; i += DASH_STEPS) {
      if (left[i] < chevronFrom) break;
      const a = pts[i];
      const end = lerp(a, pts[i + DASH_STEPS], DASH_SHARE);
      const da = dirAt(i);
      const db = dirAt(i + DASH_STEPS - 1);
      // Right of a direction (tx, tz) is (-tz, tx)
      quad(
        [
          a.x + da.tz * HALF_WIDTH_M, a.y, a.z - da.tx * HALF_WIDTH_M,
          a.x - da.tz * HALF_WIDTH_M, a.y, a.z + da.tx * HALF_WIDTH_M,
          end.x + db.tz * HALF_WIDTH_M, end.y, end.z - db.tx * HALF_WIDTH_M,
          end.x - db.tz * HALF_WIDTH_M, end.y, end.z + db.tx * HALF_WIDTH_M,
        ],
        DASH_RGB
      );
    }
    // The chevrons, pointing into the box: the tip ahead, both arms back to either side
    for (let c = 0; c < CHEVRONS; c++) {
      const want = BAY_HALF_M + CHEVRON_SPACING_M * c + CHEVRON_ARM_M * 0.5;
      let i = n - 2;
      while (i > 0 && left[i] < want) i--;
      const span = left[i] - left[i + 1] || 1;
      const p = lerp(pts[i], pts[i + 1], Math.max(0, Math.min(1, (left[i] - want) / span)));
      const { tx, tz } = dirAt(i);
      const rx = -tz;
      const rz = tx;
      const tip = { x: p.x + tx * CHEVRON_ARM_M * 0.5, z: p.z + tz * CHEVRON_ARM_M * 0.5 };
      for (const side of [-1, 1]) {
        const back = {
          x: p.x - tx * CHEVRON_ARM_M * 0.5 + rx * CHEVRON_HALF_SPREAD_M * side,
          z: p.z - tz * CHEVRON_ARM_M * 0.5 + rz * CHEVRON_HALF_SPREAD_M * side,
        };
        // The arm's own sideways (perpendicular to it in the ground plane)
        const ax = tip.x - back.x;
        const az = tip.z - back.z;
        const al = Math.hypot(ax, az) || 1;
        const nx = (-az / al) * CHEVRON_HALF_WIDTH_M;
        const nz = (ax / al) * CHEVRON_HALF_WIDTH_M;
        quad(
          [
            back.x - nx, p.y, back.z - nz,
            back.x + nx, p.y, back.z + nz,
            tip.x - nx, p.y, tip.z - nz,
            tip.x + nx, p.y, tip.z + nz,
          ],
          CHEVRON_RGB
        );
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    geometry.setIndex(indices);
    geometry.computeBoundingSphere();
    mesh = new THREE.Mesh(geometry, material);
    mesh.name = "player-pit-guide-dashes";
    // Drawn over the racing line where the two meet
    mesh.renderOrder = 3;
    mesh.frustumCulled = true;
    // A driving aid, not part of the world: only the view camera sees it
    mesh.layers.set(OVERLAY_LAYER);
    group.add(mesh);
  };

  return {
    group,
    get builds() {
      return builds;
    },
    update({ wanted, lane, box, line, ground }) {
      if (!wanted || !lane || !box) {
        group.visible = false;
        return;
      }
      const key = `${box.index}|${box.laneM.toFixed(2)}|${line}|${ground ? 1 : 0}`;
      if (key !== builtKey) {
        builtKey = key;
        build(lane, box, line, ground ?? null);
      }
      group.visible = mesh !== null;
    },
    dispose() {
      clear();
      material.dispose();
      group.removeFromParent();
    },
  };
}
