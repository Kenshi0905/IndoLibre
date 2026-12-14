import * as THREE from "three";
import { FLOOD } from "./lighting-look";
import { leverOn } from "./shader-levers";
import { POOL_HANDOFF_MAX, type VenueLampLight, type VenueNightLighting } from "./venue-night-lighting";

/*
 * Floodlights on WebGL (lighting-look.ts FLOOD): the lamps nearest the camera light the cars as real lights do, with
 * their direction, their falloff and their highlights, soft-edged (wide penumbra) like an area light. The ground keeps
 * the venue map's pools (one texture read), which already light it as these lamps would.
 *
 * Why on the cars alone: WebGL has no per-object light lists, so a scene SpotLight runs the whole lighting model on
 * every lit pixel inside its cone. Four of them over the road cost about 40 % of a night frame on High. Evaluated in
 * the car materials (car-lamp-light.ts) they cost the cars' pixels only. On a moonlit circuit the cars already take
 * the lamps' pools as light that is simply there (lightAt): the pools of the lamps lit here step out of it by the same
 * weight (VenueNightLighting.setPoolHandoff), so no light doubles. On a floodlit circuit the night's key light lights
 * the cars everywhere; the lamps add `FLOOD.carShareFloodlit` of their light on top, the local shape of each mast.
 *
 * Every FLOOD.repickS the nearest lamps are found again; a slot whose lamp is no longer among them fades out over
 * FLOOD.fadeS and comes back on its new lamp. No light count reaches a shader's defines, so nothing recompiles when
 * the night comes or when the quality step-down turns them off. Ultra (WebGPU) lights every lamp through its clustered
 * lights instead.
 */

/** Lamps the cars' shader takes at most (its uniform arrays' size) */
export const CAR_FLOOD_SLOTS = 4;

/** The lamps on the cars now, in world space (one shared set for every car material) */
export const carFloodUniforms = {
  /** The lamp's head, and its reach (m: three's spot light `distance`) */
  uLcFloodPos: { value: Array.from({ length: CAR_FLOOD_SLOTS }, () => new THREE.Vector4()) },
  /** Unit vector from the pool up to the head, and the cone's outer cosine */
  uLcFloodAxis: { value: Array.from({ length: CAR_FLOOD_SLOTS }, () => new THREE.Vector4(0, 1, 0, 2)) },
  /** Linear colour times intensity (three's units, decay 2), and the cone's inner cosine (the penumbra's start) */
  uLcFloodColor: { value: Array.from({ length: CAR_FLOOD_SLOTS }, () => new THREE.Vector4()) },
  uLcFloodCount: { value: 0 },
};

/** The car shader's declarations (fragment `#include <common>`) */
export const CAR_FLOOD_PARS_GLSL = /* glsl */ `
uniform vec4 uLcFloodPos[ ${CAR_FLOOD_SLOTS} ];
uniform vec4 uLcFloodAxis[ ${CAR_FLOOD_SLOTS} ];
uniform vec4 uLcFloodColor[ ${CAR_FLOOD_SLOTS} ];
uniform float uLcFloodCount;`;

/**
 * The lamps as spot lights in the car shader, before `#include <lights_fragment_end>`: three's own direct-light model
 * (RE_Direct: clearcoat, sheen and all), a spot light's cone and range window, a block per slot behind a uniform
 * count, so a car out of every lamp's reach pays a comparison per lamp. Blocks, not a loop (shader-levers.ts
 * `floodform`): with the loop (a break and continues on uniforms) compiled into the car shaders, ANGLE over Metal drew
 * High's night rain race on the M4 Max 8-27 ms a frame slower, about as much as with no lamps at all
 */
const floodSlot = (i: number | "i") => /* glsl */ `
		vec3 lcFloodL = ( viewMatrix * vec4( uLcFloodPos[ ${i} ].xyz, 1.0 ) ).xyz - geometryPosition;
		float lcFloodD = length( lcFloodL );
		IncidentLight lcFlood;
		lcFlood.direction = lcFloodL / max( lcFloodD, 1e-4 );
		vec3 lcFloodAxis = ( viewMatrix * vec4( uLcFloodAxis[ ${i} ].xyz, 0.0 ) ).xyz;
		float lcFloodSpot = lcFloodD < uLcFloodPos[ ${i} ].w ? getSpotAttenuation( uLcFloodAxis[ ${i} ].w, uLcFloodColor[ ${i} ].w, dot( lcFlood.direction, lcFloodAxis ) ) : 0.0;
		if ( lcFloodSpot > 0.0 ) {
			lcFlood.color = uLcFloodColor[ ${i} ].rgb * ( lcFloodSpot * getDistanceAttenuation( lcFloodD, uLcFloodPos[ ${i} ].w, 2.0 ) );
			lcFlood.visible = true;
			RE_Direct( lcFlood, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
		}`;

export const CAR_FLOOD_GLSL = leverOn("floodform")
  ? `
	#if defined( RE_Direct )${Array.from({ length: CAR_FLOOD_SLOTS }, (_, k) => `\n\tif ( uLcFloodCount > ${k}.5 ) {${floodSlot(k)}\n\t}`).join("")}
	#endif
`
  : /* glsl */ `
	#if defined( RE_Direct )
	for ( int i = 0; i < ${CAR_FLOOD_SLOTS}; i ++ ) {
		if ( float( i ) >= uLcFloodCount ) break;${floodSlot("i")}
	}
	#endif
`;

export interface FloodLights {
  /**
   * Night share 0..1, the camera's position, the frame's time step, and how many of the lamps to use now (the onboard
   * views take FLOOD.onboardLamps: the player's own car fills half the screen there)
   */
  update(night: number, camera: THREE.Vector3, dtS: number, maxLamps?: number): void;
  /** Off: no lamp on the cars (the pools light them again on a moonlit circuit). Nothing recompiles either way */
  setEnabled(on: boolean): void;
  dispose(): void;
}

interface Slot {
  lamp: VenueLampLight | null;
  next: VenueLampLight | null;
  weight: number;
}

/** The cone's outer and inner cosine of a lamp, as three's SpotLight takes angle and penumbra */
function coneOf(lamp: VenueLampLight): { outer: number; inner: number } {
  // a little wider than the pool, the edge soft all the way in: an area-like spread rather than a cone
  const angle = Math.min(1.2, lamp.angle * 1.15);
  return { outer: Math.cos(angle), inner: Math.cos(angle * (1 - FLOOD.penumbra)) };
}

export function createFloodLights(venue: VenueNightLighting, count: number): FloodLights | null {
  const lamps = venue.lampLights;
  const n = Math.min(count, CAR_FLOOD_SLOTS, POOL_HANDOFF_MAX, lamps.length);
  if (n <= 0) return null;
  // On a floodlit circuit the key light already lights the cars: the lamps add their local shape on top
  const share = venue.mode === "floodlit" ? FLOOD.carShareFloodlit : 1;
  const slots: Slot[] = Array.from({ length: n }, () => ({ lamp: null, next: null, weight: 0 }));
  let enabled = true;
  let sinceRepickS = Infinity;
  const handoff: Array<{ light: VenueLampLight; weight: number }> = [];
  const order = lamps.map((_, i) => i);
  const distSq = new Float32Array(lamps.length);
  const axis = new THREE.Vector3();
  const u = carFloodUniforms;

  let limit = n;
  const repick = (camera: THREE.Vector3) => {
    for (let i = 0; i < lamps.length; i++) {
      const lamp = lamps[i];
      distSq[i] = (lamp.targetX - camera.x) ** 2 + (lamp.targetZ - camera.z) ** 2;
    }
    order.sort((a, b) => distSq[a] - distSq[b]);
    const wanted = new Set(order.slice(0, limit).map((i) => lamps[i]));
    // Slots already on a wanted lamp keep it; the others take the wanted lamps nobody has
    const free: Slot[] = [];
    for (const slot of slots) {
      if (slot.lamp && wanted.has(slot.lamp)) {
        wanted.delete(slot.lamp);
        slot.next = slot.lamp;
      } else free.push(slot);
    }
    const rest = [...wanted];
    for (const slot of free) slot.next = rest.shift() ?? null;
  };

  const clear = () => {
    u.uLcFloodCount.value = 0;
    venue.setPoolHandoff([]);
  };

  return {
    update(night: number, camera: THREE.Vector3, dtS: number, maxLamps = n): void {
      const k = enabled ? THREE.MathUtils.clamp(night, 0, 1) : 0;
      const nextLimit = THREE.MathUtils.clamp(Math.floor(maxLamps), 0, n);
      if (nextLimit !== limit) {
        // the lamps past the new count fade out (or the new ones in) at the next pick, which is now
        limit = nextLimit;
        sinceRepickS = Infinity;
      }
      if (k <= 0.02) {
        if (u.uLcFloodCount.value !== 0) clear();
        return;
      }
      sinceRepickS += dtS;
      if (sinceRepickS >= FLOOD.repickS) {
        sinceRepickS = 0;
        repick(camera);
      }
      const step = dtS / FLOOD.fadeS;
      handoff.length = 0;
      let used = 0;
      for (const slot of slots) {
        if (slot.next !== slot.lamp) {
          // fade out, then move to the new lamp
          slot.weight = Math.max(0, slot.weight - step);
          if (slot.weight === 0) slot.lamp = slot.next;
        } else if (slot.lamp) slot.weight = Math.min(1, slot.weight + step);
        const lamp = slot.lamp;
        if (!lamp || slot.weight <= 0) continue;
        const w = slot.weight * k * share;
        const cone = coneOf(lamp);
        axis.set(lamp.x - lamp.targetX, lamp.y - lamp.targetY, lamp.z - lamp.targetZ).normalize();
        u.uLcFloodPos.value[used].set(lamp.x, lamp.y, lamp.z, lamp.distance);
        u.uLcFloodAxis.value[used].set(axis.x, axis.y, axis.z, cone.outer);
        u.uLcFloodColor.value[used].set(lamp.color.r * lamp.intensity * w, lamp.color.g * lamp.intensity * w, lamp.color.b * lamp.intensity * w, cone.inner);
        used++;
        // the map's pools scale with the night on their own: they step aside by the crossfade alone
        handoff.push({ light: lamp, weight: slot.weight });
      }
      u.uLcFloodCount.value = used;
      venue.setPoolHandoff(handoff);
    },
    setEnabled(on: boolean): void {
      if (on === enabled) return;
      enabled = on;
      if (!on) clear();
    },
    dispose(): void {
      clear();
    },
  };
}
