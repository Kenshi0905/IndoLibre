/**
 * The words for the player's car damage, named for its body (an open-wheeler's wings and floor, a closed car's aero and
 * bodywork): the damage widget's worst part and the damage alert's headline. Plain functions, so the checks in scripts/verify can read them.
 */
import type { PlayerDamageStatus } from "@/types/f1";
import type { DamageAlertEvent, DamageWheelCorner } from "@/lib/sim/car-damage";
import type { MessageKey } from "@/i18n/types";
import { isOpenWheelCode, type CarClassCode } from "@/components/ui/badges/class-colors";
import { t as tr } from "@/i18n/runtime";
import { perLanguage } from "@/lib/per-language";

const partWords = perLanguage(() => ({
  frontWing: tr("hud.damageWidget.part.frontWing"),
  rearWing: tr("hud.damageWidget.part.rearWing"),
  floor: tr("hud.damageWidget.part.floor"),
  frontAero: tr("hud.damageWidget.part.frontAero"),
  rearAero: tr("hud.damageWidget.part.rearAero"),
  bodywork: tr("hud.damageWidget.part.bodywork"),
  suspension: tr("hud.damageWidget.part.suspension"),
}));

/**
 * The part that is worst off, in a word or two, named for the car's body: an open-wheeler's wings and floor, a closed
 * car's (GT, prototype, classic, road) front and rear aero and bodywork
 */
export function worstPart(d: PlayerDamageStatus, carClass: CarClassCode = "openWheel"): string {
  const susp = Math.max(...d.suspension);
  const w = partWords();
  const open = isOpenWheelCode(carClass);
  const parts: [string, number][] = [
    [open ? w.frontWing : w.frontAero, d.front],
    [open ? w.rearWing : w.rearAero, d.rear],
    [open ? w.floor : w.bodywork, Math.max(d.left, d.right)],
    [w.suspension, susp],
  ];
  parts.sort((a, b) => b[1] - a[1]);
  return parts[0][0];
}

const PUNCTURE_KEY: Record<DamageWheelCorner, MessageKey> = {
  fl: "hud.damageAlert.punctureFl",
  fr: "hud.damageAlert.punctureFr",
  rl: "hud.damageAlert.punctureRl",
  rr: "hud.damageAlert.punctureRr",
};

/** The alert's words: its tag, the headline (the part named for the car's body) and the line under it */
export function formatDamageAlert(
  event: DamageAlertEvent,
  carClass: CarClassCode = "openWheel",
): { badge: string; text: string; detail: string; icon: "puncture" | "damage" } {
  const open = isOpenWheelCode(carClass);
  const overall = tr("hud.damageAlert.overall", { percent: event.overallPct });
  const damage = (key: MessageKey) => ({ badge: tr("hud.damageAlert.badgeDamage"), text: tr(key), detail: overall, icon: "damage" as const });
  switch (event.kind) {
    case "terminal":
      return damage("hud.damageAlert.terminal");
    case "puncture":
      return {
        badge: tr("hud.damageAlert.badgePuncture"),
        text: tr(PUNCTURE_KEY[event.corner ?? "fl"]),
        detail: `${tr("hud.damageAlert.punctureDetail")} · ${overall}`,
        icon: "puncture",
      };
    case "steering":
      return damage(event.pull === "right" ? "hud.damageAlert.steeringPullRight" : "hud.damageAlert.steeringPullLeft");
    case "suspension":
      return damage("hud.damageAlert.suspension");
    case "front":
      return damage(open ? "hud.damageAlert.frontWing" : "hud.damageAlert.frontAero");
    case "rear":
      return damage(open ? "hud.damageAlert.rearWing" : "hud.damageAlert.rearAero");
    case "side":
      return damage(open ? "hud.damageAlert.floor" : "hud.damageAlert.bodywork");
  }
}
