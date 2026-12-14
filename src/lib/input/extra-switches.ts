/*
 * The controls Extra switch A and B: a car's extra switches (`CAR.extras.extFx`, src/lib/render/car-ext-fx.ts), which
 * each car uses for its own extras: the LC-GT3's doors (A) and bonnet (B), another car's fog lamps. Kept apart from the
 * drive loop so the checks can run it (scripts/verify/verify-car-ext-fx.ts).
 *
 * A switch that opens a door, the bonnet or the boot (a panel) opens only with the car at rest, and open panels shut
 * by themselves once it pulls away; a switch that works anything else works at any speed. A car with nothing on a
 * switch ignores it.
 */
import type { ExtExtraSwitchDef } from "@/lib/render/car-ext-fx-types";

export type ExtraSlot = ExtExtraSwitchDef["slot"];
export type ExtraSwitchAction = "extraA" | "extraB";

/** The switch each control works */
export const EXTRA_SWITCH_SLOT: Readonly<Record<ExtraSwitchAction, ExtraSlot>> = { extraA: "a", extraB: "b" };

/** A panel opens only this slowly (km/h): the car at rest, give or take its creep */
export const PANEL_OPEN_MAX_KMH = 3;
/** Open panels shut once the car goes faster than this (km/h) */
export const PANEL_SHUT_KMH = 8;

/** What these rules need of a car (CarExtFxController) */
export interface ExtraSwitchCar {
  readonly extraSlots: readonly ExtraSlot[];
  readonly panelSlots: readonly ExtraSlot[];
  extraSwitchOn(slot: ExtraSlot): boolean;
  setExtraSwitch(slot: ExtraSlot, on: boolean): void;
}

/** A press of a switch's control: its new state, or null when the car has nothing on it or a panel can't open yet */
export function pressExtraSwitch(car: ExtraSwitchCar, slot: ExtraSlot, speedKmh: number): boolean | null {
  if (!car.extraSlots.includes(slot)) return null;
  const on = car.extraSwitchOn(slot);
  if (!on && car.panelSlots.includes(slot) && !(Math.abs(speedKmh) <= PANEL_OPEN_MAX_KMH)) return null;
  car.setExtraSwitch(slot, !on);
  return !on;
}

/** Opens or shuts every panel at once (the showroom's button; a restart shuts them). Whether any moved */
export function setPanels(car: ExtraSwitchCar, open: boolean): boolean {
  let moved = false;
  for (const slot of car.panelSlots) {
    if (car.extraSwitchOn(slot) === open) continue;
    car.setExtraSwitch(slot, open);
    moved = true;
  }
  return moved;
}

/** Every frame of a drive: open panels shut once the car is moving. Whether any shut */
export function shutPanelsWhenMoving(car: ExtraSwitchCar, speedKmh: number): boolean {
  return Math.abs(speedKmh) > PANEL_SHUT_KMH && setPanels(car, false);
}

/** Whether any panel is open */
export const panelsOpen = (car: ExtraSwitchCar): boolean => car.panelSlots.some((s) => car.extraSwitchOn(s));
