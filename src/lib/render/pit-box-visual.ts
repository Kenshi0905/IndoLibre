/**
 * The player's pit box on the ground (after PR #183 by adamikoo): a painted bay with its stop line and a lollipop at the
 * front, in the box's own spot of the lane (pit-lane.ts). It shows wherever the player can stop, once they have called
 * the stop or are in the lane, or while the car has damage to repair (pit-stop.ts `pitBoxShown`): a pit box painted on
 * every lap would be noise.
 * It lies on the ground's own slope (the box strip's crossfall, the lane's grade), clear of every point of it.
 *
 * Its colour says what to do: amber on the way in, green to stop, red while the crew works, green again to go.
 */
import * as THREE from "three";
import type { PitBox } from "@/lib/sim/pit/pit-lane";
import { pitBoxShown } from "@/lib/sim/pit/pit-stop";
import type { PitTelemetry } from "@/types/f1";

export interface PitBoxVisual {
  readonly group: THREE.Group;
  /** `shown`: a session the player can stop in */
  update(pit: PitTelemetry | undefined, shown: boolean, timeS: number): void;
  /** Lay it on the ground (the circuit's colliders, once loaded): tilted to the ground's plane under the bay */
  seatOnGround(heightAt: (x: number, z: number) => number | null): void;
  dispose(): void;
}

const BAY_LENGTH_M = 6;
const BAY_WIDTH_M = 3;
const AMBER = 0xf5a524;
const GREEN = 0x22c55e;
const RED = 0xef4444;
/** The bay stands this far over the highest point of the ground under it (m) */
const SEAT_CLEAR_M = 0.03;

export function createPitBoxVisual(box: PitBox): PitBoxVisual {
  const group = new THREE.Group();
  group.name = "player-pit-box";
  group.position.set(box.x, box.y + SEAT_CLEAR_M, box.z);
  group.rotation.y = box.yawRad;
  group.visible = false;
  const disposables: { dispose(): void }[] = [];
  const halfW = BAY_WIDTH_M / 2;
  const halfL = BAY_LENGTH_M / 2;

  // The bay: a painted outline (four thin strips) and a faint fill
  const paint = new THREE.MeshBasicMaterial({ color: AMBER, transparent: true, opacity: 0.85, depthWrite: false });
  const fill = new THREE.MeshBasicMaterial({ color: AMBER, transparent: true, opacity: 0.08, depthWrite: false });
  disposables.push(paint, fill);
  const strip = (w: number, l: number, x: number, z: number) => {
    const g = new THREE.PlaneGeometry(w, l);
    g.rotateX(-Math.PI / 2);
    disposables.push(g);
    const m = new THREE.Mesh(g, paint);
    m.position.set(x, 0.02, z);
    m.renderOrder = 2;
    group.add(m);
  };
  strip(0.12, BAY_LENGTH_M, -halfW, 0);
  strip(0.12, BAY_LENGTH_M, halfW, 0);
  strip(BAY_WIDTH_M, 0.12, 0, -halfL);
  // The stop line where the front wheels go
  strip(BAY_WIDTH_M * 0.8, 0.3, 0, halfL - 0.8);
  const fillGeo = new THREE.PlaneGeometry(BAY_WIDTH_M, BAY_LENGTH_M);
  fillGeo.rotateX(-Math.PI / 2);
  disposables.push(fillGeo);
  const fillMesh = new THREE.Mesh(fillGeo, fill);
  fillMesh.position.y = 0.01;
  fillMesh.renderOrder = 1;
  group.add(fillMesh);

  // The lollipop, held out in front of the bay
  const pole = new THREE.MeshStandardMaterial({ color: 0x1b1f29, roughness: 0.5, metalness: 0.5 });
  const sign = new THREE.MeshStandardMaterial({ color: AMBER, emissive: AMBER, emissiveIntensity: 0.9, roughness: 0.4 });
  const poleGeo = new THREE.CylinderGeometry(0.03, 0.03, 1.6, 8);
  const signGeo = new THREE.CylinderGeometry(0.28, 0.28, 0.04, 20);
  signGeo.rotateX(Math.PI / 2);
  disposables.push(pole, sign, poleGeo, signGeo);
  const lollipop = new THREE.Group();
  lollipop.position.set(0, 0, halfL + 0.6);
  const poleMesh = new THREE.Mesh(poleGeo, pole);
  poleMesh.position.y = 0.8;
  const signMesh = new THREE.Mesh(signGeo, sign);
  signMesh.position.y = 1.6;
  lollipop.add(poleMesh, signMesh);
  group.add(lollipop);

  const setColour = (hex: number, glow: number) => {
    paint.color.setHex(hex);
    fill.color.setHex(hex);
    sign.color.setHex(hex);
    sign.emissive.setHex(hex);
    sign.emissiveIntensity = glow;
  };

  return {
    group,
    update(pit, shown, timeS) {
      const visible = pitBoxShown(pit, shown);
      group.visible = visible;
      if (!visible || !pit) return;
      const pulse = 0.5 + 0.5 * Math.sin(timeS * 6);
      if (pit.phase === "servicing") setColour(RED, 1.2);
      else if (pit.phase === "box" || pit.phase === "released") setColour(GREEN, 1.2 + pulse * 0.6);
      else setColour(AMBER, 0.8 + pulse * 0.4);
      fill.opacity = pit.phase === "box" ? 0.16 + pulse * 0.08 : 0.08;
    },
    seatOnGround(heightAt) {
      // The ground under the bay and its lollipop, on a grid in the bay's own frame (x across, z along): the plane
      // through it (least squares), and the bay lifted over the highest point above that plane
      const sin = Math.sin(box.yawRad);
      const cos = Math.cos(box.yawRad);
      const pts: [number, number, number][] = [];
      for (let along = -halfL; along <= halfL + 0.6 + 1e-6; along += halfL / 2) {
        for (let across = -halfW; across <= halfW + 1e-6; across += halfW) {
          const y = heightAt(box.x + across * cos + along * sin, box.z - across * sin + along * cos);
          if (y !== null && Number.isFinite(y)) pts.push([across, along, y]);
        }
      }
      if (pts.length < 3) return;
      let sa = 0, sl = 0, sy = 0, saa = 0, sll = 0, sal = 0, say = 0, sly = 0;
      for (const [a, l, y] of pts) {
        sa += a; sl += l; sy += y; saa += a * a; sll += l * l; sal += a * l; say += a * y; sly += l * y;
      }
      const n = pts.length;
      // Normal equations of y = h + ga * across + gl * along, centred
      const ma = sa / n, ml = sl / n, my = sy / n;
      const caa = saa / n - ma * ma, cll = sll / n - ml * ml, cal = sal / n - ma * ml;
      const cay = say / n - ma * my, cly = sly / n - ml * my;
      const det = caa * cll - cal * cal;
      const ga = Math.abs(det) > 1e-9 ? (cay * cll - cly * cal) / det : 0;
      const gl = Math.abs(det) > 1e-9 ? (cly * caa - cay * cal) / det : 0;
      const h = my - ga * ma - gl * ml;
      let lift = 0;
      for (const [a, l, y] of pts) lift = Math.max(lift, y - (h + ga * a + gl * l));
      group.position.y = h + lift + SEAT_CLEAR_M;
      // Yaw, then the grade along the bay (about its x) and the crossfall (about its z)
      group.rotation.set(-Math.atan(gl), box.yawRad, Math.atan(ga), "YXZ");
    },
    dispose() {
      group.removeFromParent();
      for (const d of disposables) d.dispose();
    },
  };
}
