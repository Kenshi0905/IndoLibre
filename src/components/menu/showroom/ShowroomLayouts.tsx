"use client";

import React, { useState } from "react";
import type { useTranslations } from "use-intl/react";
import { Button, CountingNumber, IconButton, RollingText, Segmented, Tooltip } from "@/components/ui";
import { Icon } from "@/components/ui/icons/Icon";
import { KeyCap } from "@/components/ui/prompts/KeyCap";
import { PadGlyph } from "@/components/ui/prompts/PadGlyph";
import { PromptBar, type Prompt } from "@/components/ui/prompts/PromptBar";
import { cx } from "@/components/ui/styles";
import { CarClassTag } from "../menu-content-ui";
import { useInputMode } from "../input-mode";
import { useArrival } from "../menu-shell";
import type { ShowroomModel, ShowroomProps } from "./showroom-data";
import type { ShowroomShot } from "@/lib/render/showroom-camera";

type Tx = ReturnType<typeof useTranslations<"menu.showroom">>;
type Tp = ReturnType<typeof useTranslations<"menu.prompts">>;

export interface LayoutProps {
  model: ShowroomModel;
  props: ShowroomProps;
  onViewer: () => void;
  tx: Tx;
  tp: Tp;
}

/** Each side of the screen clears the safe area (DESIGN §9) */
const EDGE_X = "pl-[max(1.25rem,env(safe-area-inset-left))] pr-[max(1.25rem,env(safe-area-inset-right))] sm:pl-[max(2.5rem,env(safe-area-inset-left))] sm:pr-[max(2.5rem,env(safe-area-inset-right))]";
const EDGE_TOP = "pt-[max(1.25rem,env(safe-area-inset-top))] short:pt-[max(0.75rem,env(safe-area-inset-top))]";
const EDGE_BOTTOM = "pb-[max(1.25rem,env(safe-area-inset-bottom))] short:pb-[max(0.75rem,env(safe-area-inset-bottom))]";

/** The prompts every page shows: what the shoulders, Y and Menu do here */
function pagePrompts(model: ShowroomModel, tx: Tx, tp: Tp, mode: string): Prompt[] {
  return [
    { action: "move", label: tp("move") },
    { action: "select", label: tp("select") },
    ...(model.cycleCar ? [{ action: "tabs" as const, label: tx("switchCar") }] : []),
    { action: "select", label: tx("viewer"), key: "Y", pad: "y" },
    { action: "back", label: tp("back") },
    ...(mode === "pad" ? [{ action: "start" as const, label: tx("drive") }] : []),
  ];
}

/** Back to the title screen: a pointer's way out; a controller has B and the keyboard Esc */
const BackButton: React.FC<{ onClick: () => void; label: string }> = ({ onClick, label }) => {
  const { mode, family } = useInputMode();
  return (
    <Button
      variant="secondary"
      size="sm"
      data-nav-skip=""
      onClick={onClick}
      prompt={mode === "pad" ? <PadGlyph button="b" family={family} /> : <KeyCap>Esc</KeyCap>}
      icon={mode === "pad" ? undefined : <Icon name="back" />}
    >
      {label}
    </Button>
  );
};

/** Where the car's number goes in the "1 of 29" line (a private-use character, never in a translation) */
const NUMBER_MARK = "\uE000";

/** Which of the cars LB / RB are on: the arrows for a pointer, the shoulders' glyphs beside them */
const CarStepper: React.FC<{ model: ShowroomModel; tx: Tx; className?: string }> = ({ model, tx, className }) => {
  const { mode, family } = useInputMode();
  if (!model.cycleCar) return null;
  const cycle = model.cycleCar;
  // The words around the number stay the language's own, in its order; only the number rolls
  const [before = "", after = ""] = tx("carCount", { index: NUMBER_MARK, count: model.count }).split(NUMBER_MARK);
  return (
    <div className={cx("pointer-events-auto flex items-center gap-2.5", className)} data-nav-skip="">
      <span className={cx("inline-flex", mode === "pad" ? undefined : "pointer-coarse:hidden")}>
        {mode === "pad" ? <PadGlyph button="lb" family={family} /> : <KeyCap>Q</KeyCap>}
      </span>
      <IconButton variant="ghost" size="sm" icon={<Icon name="previous" />} aria-label={tx("prevCar")} onClick={() => cycle(-1)} />
      <span className="lc-mono text-lc-ui-sm whitespace-pre text-lc-fog">
        {before}
        <RollingText text={String(model.index + 1)} value={model.index + 1} />
        {after}
      </span>
      <IconButton variant="ghost" size="sm" icon={<Icon name="next" />} aria-label={tx("nextCar")} onClick={() => cycle(1)} />
      <span className={cx("inline-flex", mode === "pad" ? undefined : "pointer-coarse:hidden")}>
        {mode === "pad" ? <PadGlyph button="rb" family={family} /> : <KeyCap>E</KeyCap>}
      </span>
    </div>
  );
};

/** The livery's swatch and name; a new one arrives in place */
const LiveryChip: React.FC<{ model: ShowroomModel; className?: string }> = ({ model, className }) =>
  model.livery ? (
    <span key={model.livery.name} className={cx("lc-arrive inline-flex min-w-0 items-center gap-2", className)}>
      <span
        aria-hidden
        className="h-3 w-7 shrink-0 rounded-full inset-ring inset-ring-white/20"
        // A livery's own colours are data
        style={{ background: model.livery.swatch }}
      />
      <span className="truncate">{model.livery.name}</span>
    </span>
  ) : null;

// ---------------------------------------------------------------------------------------------------------------
// The page: the car full frame between letterbox bars, filmed in cuts; a lower third names it, a table of figures and
// the actions run along the bottom bar
// ---------------------------------------------------------------------------------------------------------------

export const ShowroomPage: React.FC<LayoutProps> = ({ model, props, onViewer, tx, tp }) => {
  const { mode } = useInputMode();
  const prompts = pagePrompts(model, tx, tp, mode);
  const figures = model.specs.filter((s) => s.id !== "engine");
  // The letterbox closes in as the page comes up: each bar from its own edge (on every way in, the viewer's way back too)
  const topBar = useArrival<HTMLDivElement>({ y: "-100%", fade: false });
  const bottomBar = useArrival<HTMLDivElement>({ y: "100%", fade: false });
  // The car the page opened on: its plate waits for the bars; a car switched to cuts straight in
  const [openedOn] = useState(model.car.id);
  return (
    <div className="pointer-events-none absolute inset-0 flex flex-col">
      {/* The top bar: back, which car of how many */}
      <div
        ref={topBar}
        className={cx("pointer-events-auto flex min-h-[clamp(56px,10vh,104px)] items-center justify-between gap-4 bg-lc-void phone:min-h-0", EDGE_X, EDGE_TOP, "pb-3 phone:pb-2")}
      >
        <BackButton onClick={props.onClose} label={tx("back")} />
        <CarStepper model={model} tx={tx} />
      </div>

      {/* The lower third: a hard plate, cut at one corner, over the shot */}
      <div className={cx("flex flex-1 flex-col justify-end pb-6 short:pb-3", EDGE_X)}>
        <LowerThird key={model.car.id} model={model} late={model.car.id === openedOn} />
      </div>

      {/* The bottom bar: the figures as one table row, then the actions */}
      <div ref={bottomBar} className={cx("pointer-events-auto flex flex-col gap-3 bg-lc-void pt-4 phone:pt-2", EDGE_X, EDGE_BOTTOM)}>
        <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
          <table className="border-collapse short:hidden phone:hidden">
            <thead>
              <tr>
                {figures.map((s) => (
                  <th key={s.id} scope="col" className="lc-lbl pe-7 pb-1 text-start font-semibold">
                    {s.label}
                  </th>
                ))}
                <th scope="col" className="lc-lbl pb-1 text-start font-semibold">
                  {tx("bestHere")}
                </th>
              </tr>
            </thead>
            <tbody>
              <tr>
                {figures.map((s) => (
                  <td key={s.id} className="lc-data pe-7 text-[20px] text-lc-chalk">
                    {/* A new car's figures count to theirs. The second line (the rev range, the other unit) is the
                        figure's tip, and its description to a screen reader: as a line of its own under each figure it
                        pushed the actions under the table in a longer language */}
                    <Tooltip content={s.detail ?? ""}>
                      <span className="whitespace-nowrap">
                        {s.amount !== undefined && s.format ? <CountingNumber value={s.amount} format={s.format} /> : s.value}
                      </span>
                    </Tooltip>
                  </td>
                ))}
                <td className={cx("lc-data text-[20px]", model.pbText ? "text-lc-chalk" : "text-lc-dim")}>
                  <RollingText text={model.pbText ?? "–"} value={props.pb?.lapTimeMs} />
                </td>
              </tr>
            </tbody>
          </table>
          <nav className="flex flex-wrap items-center gap-2 phone:max-w-full phone:flex-nowrap phone:overflow-x-auto" aria-label={tx("actions")}>
            <Button variant="secondary" size="md" icon={<Icon name="car" />} onClick={props.onOpenCarBrowser} disabledReason={props.lockedReason}>
              {tx("changeCar")}
            </Button>
            {model.livery && model.livery.count > 1 ? (
              <Button variant="secondary" size="md" icon={<Icon name="livery" />} onClick={() => model.livery!.cycle(1)}>
                {tx("livery")}
              </Button>
            ) : null}
            <Button variant="secondary" size="md" icon={<Icon name="camera" />} onClick={onViewer}>
              {tx("viewer")}
            </Button>
            <Button data-nav-default="" variant="primary" size="md" icon={<Icon name="play" />} onClick={props.onDrive} className="shrink-0 phone:order-first">
              {tx("drive")}
            </Button>
          </nav>
        </div>
        <PromptBar prompts={prompts} />
      </div>
    </div>
  );
};

/**
 * The car's name strap: slides in from the start edge as a broadcast's does, after the bars when the page opens, at
 * once as a new car cuts in (it is keyed on the car)
 */
const LowerThird: React.FC<{ model: ShowroomModel; late: boolean }> = ({ model, late }) => {
  const strap = useArrival<HTMLDivElement>({ x: -24, delay: late ? "instant" : undefined });
  return (
    <div ref={strap} className="pointer-events-auto flex max-w-[min(820px,100%)] flex-col items-start">
      <span className="flex items-center gap-3 bg-lc-void/90 py-2 ps-4 pe-5">
        <CarClassTag car={model.car} size="sm" />
        <span className="lc-mono text-lc-ui-sm text-lc-fog">{model.car.year}</span>
        <LiveryChip model={model} className="max-w-[14rem] text-lc-ui-sm font-semibold text-lc-fog phone:hidden" />
      </span>
      <div className="bg-lc-void/90 px-5 pt-3 pb-4 [clip-path:polygon(0_0,100%_0,100%_calc(100%-22px),calc(100%-22px)_100%,0_100%)] phone:px-3.5 phone:pt-2 phone:pb-2.5">
        <h1 className="lc-disp m-0 text-[clamp(34px,5.4vw,80px)] leading-[0.92] text-balance [overflow-wrap:anywhere] phone:text-[24px]">{model.car.title}</h1>
        <p className="m-0 pt-2 text-lc-ui font-semibold text-lc-fog phone:hidden">{model.summary}</p>
        <p className="lc-hint m-0 pt-1 phone:hidden">{model.credit}</p>
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------------------------------------------
// The car viewer: nothing over the car but the way out, the camera's mode and the prompts
// ---------------------------------------------------------------------------------------------------------------

export const ViewerLayout: React.FC<
  LayoutProps & { shot: Extract<ShowroomShot, "viewer" | "cinematic">; onShot: (s: "viewer" | "cinematic") => void; onClose: () => void }
> = ({ model, props, tx, tp, shot, onShot, onClose }) => {
  // The car's doors, bonnet and boot, where it has them: the one button the viewer's focus goes to
  const panels = props.panels?.available && props.onPanels ? props.panels : null;
  const panelsLabel = panels?.open ? tx("closePanels") : tx("openPanels");
  const prompts: Prompt[] = [
    ...(panels ? [{ action: "select" as const, label: panelsLabel }] : []),
    ...(shot === "viewer"
      ? [
          { action: "move" as const, label: tx("turn"), pad: "rs" as const },
          { action: "pages" as const, label: tx("zoom") },
        ]
      : []),
    { action: "select", label: shot === "viewer" ? tx("filmed") : tx("free"), key: "Y", pad: "y" },
    { action: "back", label: tp("back") },
  ];
  const top = useArrival<HTMLDivElement>({ y: "-8px", duration: "base" });
  const bottom = useArrival<HTMLDivElement>({ y: "8px", duration: "base" });
  return (
    <div className={cx("pointer-events-none absolute inset-0 flex flex-col justify-between", EDGE_X, EDGE_TOP, EDGE_BOTTOM)}>
      <div ref={top} className="flex items-start justify-between gap-4">
        <div className="pointer-events-auto">
          <BackButton onClick={onClose} label={tx("done")} />
        </div>
        <div className="pointer-events-auto flex flex-wrap items-center justify-end gap-2">
          {panels ? (
            <Button
              data-nav-default=""
              variant="secondary"
              size="sm"
              icon={<Icon name="car" />}
              aria-pressed={panels.open}
              onClick={() => props.onPanels!(!panels.open)}
            >
              {panelsLabel}
            </Button>
          ) : null}
          <div data-nav-skip="">
            <Segmented
              aria-label={tx("cameraMode")}
              size="sm"
              options={[
                { id: "viewer", label: tx("free") },
                { id: "cinematic", label: tx("filmed") },
              ]}
              value={shot}
              onChange={onShot}
            />
          </div>
        </div>
      </div>
      <div ref={bottom} className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <CarClassTag car={model.car} size="sm" />
          <span className="lc-h3 hud-text-shadow">{model.car.title}</span>
        </div>
        {shot === "viewer" ? <p className="lc-hint m-0 hud-text-shadow">{tx("dragHint")}</p> : null}
        <div className="pointer-events-auto">
          <PromptBar prompts={prompts} />
        </div>
      </div>
    </div>
  );
};
