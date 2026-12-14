/**
 * How many cars a circuit's start grid seats: its track data's `spawnGrid` (scripts/tracks/port_ac_track.py writes at
 * most 20 slots, from the circuit's start markers or one every 8 m behind the line). A room or a scheduled race never
 * seats more cars than that, or the cars past the last slot would start on top of each other.
 *
 * A scheduled race seats fewer on a grid whose back rows stand in a corner (STRAIGHT_GRID_CARS, `raceSeatsOn`); a
 * private room lines up to the last slot, where the circuit's own markers put it.
 *
 * The track data is fetched by the game, not bundled, so the servers read the counts here; the room's host checks the
 * circuit it loaded too (`maxCarsOn`). verify-room-server.ts compares GRID_SLOTS with the track data when it has it,
 * verify-race-schedule.ts STRAIGHT_GRID_CARS. No three.js and no DOM: the Worker imports this file.
 */

/** Most cars in one room or race, AI cars included: the network's limit (relay costs grow with the square of it) */
export const MAX_CARS = 24;
/** Slots a circuit's grid has unless listed below (the exporter's cap) */
export const DEFAULT_GRID_SLOTS = 20;
/** The circuits whose grid has other than DEFAULT_GRID_SLOTS slots: the hill climbs, one car behind another */
export const GRID_SLOTS: Readonly<Record<string, number>> = {
  borgloh: 7,
  goodwood: 7,
};

/**
 * The cars a circuit's grid holds before it runs into a corner, where that is fewer than its slots: the road turns less
 * than 20 degrees from the pole to the last of them (the rule RACE_PAIRS is held to, race-rotation.ts), measured at the
 * grid's own slots in the hosted track files (1 Dec 2026; all 46 again 10 Dec, Jeddah, Qiddiya and Daytona's two
 * layouts among them). A car on a slot further back would start in the corner. Not listed: the grid is straight to its
 * last slot. Scheduled races only (`raceSeatsOn`): a private room's friends pick their circuit and race its whole grid.
 */
export const STRAIGHT_GRID_CARS: Readonly<Record<string, number>> = {
  // A hill climb (the climbs don't race, but a room may line up there)
  borgloh: 5,
  // The 13th slot is in the final hairpin
  chang: 12,
  dunsfold: 5,
  le_mans_82: 13,
  speedvegas: 15,
  // The kart circuit: a sixth kart would start in the first corner
  speedvegas_kart: 5,
  spielberg_inner: 2,
  vir_patriot: 5,
  vir_patriot_reverse: 12,
};

/** The cars a circuit's grid holds before it runs into a corner (Infinity: to its last slot) */
export function straightGridOf(trackId: string | undefined): number {
  return (trackId !== undefined && Object.hasOwn(STRAIGHT_GRID_CARS, trackId) ? STRAIGHT_GRID_CARS[trackId] : undefined) ?? Infinity;
}

/** The slots on a circuit's grid, by its id (a circuit not listed, a mod's too, has DEFAULT_GRID_SLOTS) */
export function gridSlotsOf(trackId: string | undefined): number {
  return (trackId !== undefined && Object.hasOwn(GRID_SLOTS, trackId) ? GRID_SLOTS[trackId] : undefined) ?? DEFAULT_GRID_SLOTS;
}

/**
 * The players a room lets in while its host is on a circuit. A grid that seats fewer than DEFAULT_GRID_SLOTS (the hill
 * climbs, where rooms don't race) doesn't shut the door: the room may move to another
 * circuit, and the race's own grid is held to `maxCarsOn` when it starts
 */
export function roomSeatsOn(trackId: string | undefined): number {
  return Math.max(maxCarsOn(trackId), maxCarsOn(undefined));
}

/** The most cars a room or race may seat on a circuit: its grid's slots, and never more than MAX_CARS */
export function maxCarsOn(trackId: string | undefined, loadedGridSlots?: number): number {
  const slots = loadedGridSlots !== undefined && loadedGridSlots > 0 ? loadedGridSlots : gridSlotsOf(trackId);
  return Math.max(1, Math.min(MAX_CARS, slots));
}

/**
 * The cars a scheduled race seats on a circuit: its grid (`maxCarsOn`), no more than it holds before it runs into a
 * corner (STRAIGHT_GRID_CARS)
 */
export function raceSeatsOn(trackId: string | undefined): number {
  return Math.max(1, Math.min(maxCarsOn(trackId), straightGridOf(trackId)));
}
