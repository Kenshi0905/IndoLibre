import * as THREE from "three";
import type { HeadlightBeam } from "./car-headlights";
import { BEAM_ANGLE, BEAM_PENUMBRA } from "./car-headlights";
import { applyNodePatch } from "./node-patches";

/**
 * Ultra's retroreflection (WebGPU): brake marker boards, signs and marshals' vests send headlight light straight back
 * towards the lamps, so from a car with its lights on they shine far brighter than the paint around them. The term
 * (webgpu/retroreflection.ts, node patch "retroreflect") adds to the material's emission, for each of the nearest
 * headlight beams: the light reaching the surface (the beam's cone, falling with distance as the headlight spots do),
 * times a narrow lobe round the direction back to the lamp, seen from the camera. From the cockpit or the chase camera,
 * a few degrees off the lamps, that lobe is what lights the board; from a trackside camera it stays dark. In daylight
 * no headlights burn and nothing changes.
 *
 * Circuit materials are picked by name (RETRO_NAME); the patch goes on once with the circuit's model, and the rung
 * (`retro`) switches it per frame through `retroUniforms.uRetroOn`.
 */

// Tuned at night on VIR's boards from a GT3's chase camera: 45 with no knee turned a green sign into a white rectangle
// in a screen-wide bloom; 20 rolling off past 2.5x the colour keeps it green, bright, its lettering legible
const RETRO_GAIN = 20;
const RETRO_KNEE = 2.5;

/** Beams the term reads: the player's and the nearest other car's */
export const RETRO_BEAMS = 2;

export const retroUniforms = {
  uRetroOn: { value: 0 },
  /** How much brighter than a white diffuse surface the sheeting returns the beam's light inside its lobe */
  uRetroGain: { value: RETRO_GAIN },
  /**
   * Where that return rolls off (times the surface's colour): the sheeting really is 100x+ brighter than paint, more
   * than the picture holds, so past the knee it brightens slowly and stays the sign's colour instead of clipping white
   */
  uRetroKnee: { value: RETRO_KNEE },
  /** Per beam: position (xyz) and intensity (w, 0 = none) */
  uRetroPos: Array.from({ length: RETRO_BEAMS }, () => ({ value: new THREE.Vector4() })),
  /** Per beam: unit direction (xyz) and reach (w, m) */
  uRetroDir: Array.from({ length: RETRO_BEAMS }, () => ({ value: new THREE.Vector4(0, 0, 1, 1) })),
};

/** The beam's cone: cosines of its edge and of where the penumbra starts */
export const RETRO_CONE: readonly [number, number] = [Math.cos(BEAM_ANGLE), Math.cos(BEAM_ANGLE * (1 - BEAM_PENUMBRA))];

/**
 * Circuit materials that are retroreflective, by name: brake marker and distance boards, corner and warning signs,
 * arrows and chevrons, sign posts, reflector posts and cat's-eyes, marshals' orange. Matched against the circuits'
 * own names (Board_100, BrakeMarker100, CornerSigns, sign_brakevertical50_a, None__signs_dds, km_signs, DRSMarker,
 * dist01, cats_eye, Marshal_Orange, ...). Advertising (sponsor boards, billboards, banners, logos, a brand's sign),
 * buildings' lettering and the marshals' huts are printed or painted, not reflective sheeting, and are left out.
 */
const RETRO_NAME = new RegExp(
  [
    "brake[ _-]?marker",
    "board_\\d",
    "(^|[_ -])signs?(\\d*[a-z]?)?($|[_ -])",
    "(corner|warning|brea?ke?|bremsen|exit|medical|traverse|marshal)[ _-]?signs?",
    "^\\d+[ _-]?sign",
    "sign_(brake|noentry)",
    "km[ _-]?signs?",
    "sign[ _-]?(arrow|meter)",
    "signpost",
    "^dist(\\d|back)",
    "drs[ _-]?marker",
    "pos[ _-]?marker",
    "^arrow",
    "chevron",
    "delineator",
    "reflector",
    "cat'?s?[ _-]?eye",
    "marshal[ _-]orange",
    "hi[ _-]?vis",
    "safety[ _-]vest",
  ].join("|"),
  "i"
);
const NOT_RETRO = /sponsor|billboard|banner|advert|logo|coca|insect|tudor|rolex|dunlop|cooper|liberty|radlink|coats|united|ticket|screen|display|glass|building|build\d|wood|spec$|hut|lovers|frame|^3d/i;

export function isRetroName(name: string): boolean {
  return RETRO_NAME.test(name) && !NOT_RETRO.test(name);
}

/** Puts the retroreflection on the circuit's matching materials (WebGPU only); returns their names */
export function applyRetroreflection(root: THREE.Object3D): string[] {
  const done = new Set<THREE.Material>();
  const names: string[] = [];
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    for (const mat of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      if (done.has(mat) || !isRetroName(mat.name)) continue;
      done.add(mat);
      applyNodePatch("retroreflect", mat, retroUniforms, RETRO_CONE);
      names.push(mat.name);
    }
  });
  return names;
}

/** This frame's beams (the player's first), and whether the rung is on */
export function updateRetroBeams(beams: readonly HeadlightBeam[], count: number, on: boolean): void {
  retroUniforms.uRetroOn.value = on && count > 0 ? 1 : 0;
  for (let i = 0; i < RETRO_BEAMS; i++) {
    const b = i < count ? beams[i] : null;
    retroUniforms.uRetroPos[i].value.set(b?.pos.x ?? 0, b?.pos.y ?? 0, b?.pos.z ?? 0, b ? b.intensity : 0);
    retroUniforms.uRetroDir[i].value.set(b?.dir.x ?? 0, b?.dir.y ?? 0, b?.dir.z ?? 1, b ? b.range : 1);
  }
}
