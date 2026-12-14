/**
 * The race setup an AI race on track runs on, at its start and every restart: the player's own (`settings.race`), a
 * career round's (`RaceOverride`), and over either the rows a race fixes for itself (the weekly challenge's laps, start
 * and damage). Those rows live on the race itself (`SessionRace`), so they go with it: practice, another race, a car or
 * circuit change, the title menu or an online race are each a new race, and the player's own setup is back.
 *
 * No three.js and no DOM: the verify scripts import this file.
 */
import type { VehicleModelId } from '@/types/f1';
import { startTypeForClass, vehicleClassOf } from '@/lib/net/wire';
import type { RaceSetup } from './race-setup';
import { isRaceMinutes } from './race-length';

/** The rows a scheduled race fixes, whatever the player's own race setup says */
export type WeeklyRaceTerms = Pick<RaceSetup, 'laps' | 'length' | 'startMode' | 'damage' | 'pitStops' | 'fuelUse'> & Partial<Pick<RaceSetup, 'minutes'>>;

/**
 * A scheduled race against the AI (the weekly challenge's race, or any scheduled race nobody else entered): its
 * distance (its laps, or a long race's time, race-length.ts), the start its car's class has online (rolling for a GT3
 * or a prototype, standing for the rest), no damage, as in an open race with other drivers (their cars take none),
 * no stop required: an open race asks for none (the long race's stops are free, drive-session.ts), and the fixed fuel
 * loads of an open race (race-fuel.ts)
 */
export function weeklyRaceTerms(race: { laps: number; raceMinutes?: number; vehicle: VehicleModelId }): WeeklyRaceTerms {
  const timed = isRaceMinutes(race.raceMinutes);
  return {
    laps: race.laps,
    length: timed ? 'time' : 'laps',
    ...(timed ? { minutes: race.raceMinutes } : {}),
    startMode: startTypeForClass(vehicleClassOf(race.vehicle)),
    damage: 'off',
    pitStops: 0,
    fuelUse: false,
  };
}

/**
 * The setup a race starts and restarts on: `base` (a career round's, else the player's own), with the rows the race on
 * track fixes for itself over it. Any other race (practice, an online one, an AI race without its own rows) gets `base`
 */
export function raceSetupFor(base: RaceSetup, race: { kind: string; setup?: Partial<RaceSetup> }): RaceSetup {
  return race.kind === 'ai' && race.setup ? { ...base, ...race.setup } : base;
}
