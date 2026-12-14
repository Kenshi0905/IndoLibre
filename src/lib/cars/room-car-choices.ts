/**
 * The cars a player in an online room's lobby can change to ("Change car", hud/MultiplayerPanel.tsx): the ones the
 * room's rule allows, which is the rule the room enforces (`isVehicleAllowed`, src/lib/net/wire.ts). A race on one car
 * model offers the cars of that model; a class, the class's cars; any car, all of them.
 *
 * No React and no DOM: the verify scripts import this file.
 */
import type { CarClassRule, LobbySettings } from '../net/wire';
import { CARS } from './car-registry';

export interface RoomCarChoice {
  id: string;
  title: string;
}

export function roomCarChoices(
  settings: Pick<LobbySettings, 'carClass' | 'vehicle'>,
  carsForClass: ((rule: CarClassRule) => RoomCarChoice[]) | undefined,
): RoomCarChoice[] {
  if (settings.vehicle) return CARS.filter((c) => c.physics === settings.vehicle).map((c) => ({ id: c.id, title: c.title }));
  return carsForClass?.(settings.carClass) ?? [];
}

/**
 * The lobby offers "Change car": the player drives (not watching), nothing is under way or counted down, and there is
 * another car to take (a lone choice counts only while the player is on a car the room doesn't allow)
 */
export function canChangeRoomCar(o: {
  choices: number;
  canSwitch: boolean;
  spectator: boolean;
  sessionRunning: boolean;
  starting: boolean;
  drivingAllowed?: boolean;
}): boolean {
  if (!o.canSwitch || o.spectator || o.sessionRunning || o.starting) return false;
  return o.choices > 1 || (o.choices === 1 && o.drivingAllowed === false);
}
