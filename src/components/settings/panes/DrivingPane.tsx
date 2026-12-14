"use client";

import React from "react";
import { useTranslations } from "use-intl/react";
import { t } from "@/i18n/runtime";
import { DEFAULT_DEVICE_ASSIST_TUNING, ASSIST_PRESETS, assistPresetDetail, matchingAssistPreset } from "@/lib/sim/steering-assist";
import { AssistCurve } from "@/components/menu/steps/setup-ui";
import {
  assistLevel,
  assistSliders,
  autoClutch,
  autoGearbox,
  autoOvertake,
  brakeHelp,
  controllerSteerAssist,
  ghost,
  pedalHelpStrength,
  pitGuide,
  practiceDamage,
  RACING_LINE_OPTION_ROWS,
  racingLine,
  launch,
  realism,
  tcAbs,
  throttleHelp,
} from "../defs";
import { useSettingsEnv } from "../env";
import { choice, Fields, rowState, SettingsCard, type RowDef } from "../fields";
import { Disclosure } from "@/components/ui";

/** Settings > Driving > Assists: the first-run assist levels and every driving aid, in one place */
export function AssistsTab() {
  const env = useSettingsEnv();
  const tx = useTranslations("settings.driving");
  const onPad = env.settings.device === "controller";
  // The racing line's options open under it; the rest of the card's rows follow, all under the card's one Reset
  const afterLine: readonly RowDef[] = [pitGuide, autoGearbox, autoClutch, autoOvertake, launch, { ...controllerSteerAssist, advanced: !onPad }];
  const below = [...RACING_LINE_OPTION_ROWS, ...afterLine].map((r) => rowState(r, env));
  return (
    <>
      <SettingsCard
        title={tx("drivingAids")}
        first
        rows={[assistLevel, tcAbs, racingLine]}
        extraReset={{
          changed: below.some((s) => s.changed),
          reset: () => {
            for (const s of below) if (s.changed) s.reset();
          },
        }}
      >
        <Disclosure moreLabel={tx("lineOptions")} lessLabel={tx("lineOptionsHide")}>
          <Fields rows={RACING_LINE_OPTION_ROWS} />
        </Disclosure>
        <Fields rows={afterLine} />
      </SettingsCard>
      <SettingsCard title={tx("pedalHelp")} rows={[throttleHelp, brakeHelp]} />
      <SettingsCard title={tx("onTrack")} rows={[realism, practiceDamage, ghost]} />
    </>
  );
}

/** A device's steering assist preset, as a list chosen once (a preset replaces the tuning below it) */
function presetRow(device: "keyboard" | "controller"): RowDef {
  const tuningOf = (env: ReturnType<typeof useSettingsEnv>) =>
    device === "keyboard" ? env.settings.keyboardTuning : env.settings.padTuning;
  return choice("select", {
    id: `${device}-assistPreset`,
    get label() { return t("settings.rows.steeringPreset.label"); },
    hint: (env) => {
      const p = matchingAssistPreset(tuningOf(env));
      return p ? assistPresetDetail(p.tuning, env.steerLockDeg) : t("settings.rows.steeringPreset.custom");
    },
    advanced: true,
    options: (env) => [
      ...ASSIST_PRESETS.map((p) => ({ id: p.id, label: p.label, detail: assistPresetDetail(p.tuning, env.steerLockDeg) })),
      { id: "custom", label: t("settings.rows.steeringPreset.options.custom"), disabled: true },
    ],
    read: (env) => matchingAssistPreset(tuningOf(env))?.id ?? "custom",
    write: (env, id) => {
      const preset = ASSIST_PRESETS.find((p) => p.id === id);
      if (!preset) return;
      env.update((s) =>
        device === "keyboard"
          ? { ...s, keyboardTuning: { ...s.keyboardTuning, ...preset.tuning } }
          : { ...s, padTuning: { ...s.padTuning, ...preset.tuning } },
      );
    },
    initial: () => matchingAssistPreset(DEFAULT_DEVICE_ASSIST_TUNING)?.id ?? "balanced",
  });
}

const KEYBOARD_ROWS = [presetRow("keyboard"), ...assistSliders("keyboard"), pedalHelpStrength];
const CONTROLLER_ROWS = [presetRow("controller"), ...assistSliders("controller")];

/** Settings > Driving > Steering help: how the keyboard and controller steering assists catch the car (all advanced) */
export function SteeringHelpTab() {
  const env = useSettingsEnv();
  const tx = useTranslations("settings.driving");
  const lock = env.steerLockDeg ?? 30;
  return (
    <>
      <SettingsCard title={tx("keyboardSteering")} rows={KEYBOARD_ROWS} first>
        <div className="max-w-[280px] pt-2">
          <AssistCurve tuning={env.settings.keyboardTuning} device="keyboard" lockDeg={lock} />
        </div>
      </SettingsCard>
      <SettingsCard title={tx("controllerSteering")} rows={CONTROLLER_ROWS}>
        <div className="max-w-[280px] pt-2">
          <AssistCurve tuning={env.settings.padTuning} device="controller" lockDeg={lock} />
        </div>
      </SettingsCard>
    </>
  );
}
