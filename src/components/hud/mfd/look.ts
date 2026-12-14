/*
 * The MFD's look: the game's hard plates (UI standard: no radius, no blur, one 45° cut, volt only for the cursor), or
 * the active third-party layout's construction (third-party-skin.tsx). Every part of the MFD draws from one of these.
 */
import { HUD_LBL } from "../hud-format";
import { skinCss } from "../styles/third-party-skin";

export interface MfdLook {
  skinned: boolean;
  /** A row at rest, and the row under the D-pad's cursor */
  row: string;
  cursor: string;
  /** A box holding a read-out, and the one-line read-back at the foot of every tab */
  box: string;
  foot: string;
  /** Small uppercase label */
  label: string;
  ink: string;
  soft: string;
  dim: string;
  faint: string;
  gain: string;
  loss: string;
  caution: string;
  info: string;
  best: string;
  /** The player's own line in a table */
  player: string;
  /** A bar's fill and its empty segments */
  fill: string;
  empty: string;
}

const OWN: MfdLook = {
  skinned: false,
  row: "bg-white/3",
  cursor: "bg-lc-volt/7 inset-ring-2 inset-ring-lc-volt",
  box: "bg-white/3",
  foot: "bg-lc-void/96",
  label: `${HUD_LBL} tracking-[0.12em]`,
  ink: "text-lc-chalk",
  soft: "text-lc-fog",
  dim: "text-lc-slate",
  faint: "text-lc-dim",
  gain: "text-lc-gain",
  loss: "text-lc-loss",
  caution: "text-lc-caution",
  info: "text-lc-info",
  best: "text-lc-best",
  player: "bg-lc-volt text-lc-void",
  fill: "bg-lc-volt",
  empty: "bg-lc-titanium",
};

const SKINNED: MfdLook = {
  skinned: true,
  row: skinCss.deepBox,
  cursor: "bg-(--tp-sel-bg) text-(--tp-sel-ink) inset-ring-1 inset-ring-(--tp-sel-edge)",
  box: skinCss.deepBox,
  foot: skinCss.subBar,
  label: skinCss.label,
  ink: skinCss.ink,
  soft: skinCss.inkSoft,
  dim: skinCss.inkDim,
  faint: skinCss.inkDim,
  gain: skinCss.inkGain,
  loss: skinCss.inkLoss,
  caution: skinCss.inkCaution,
  info: skinCss.inkInfo,
  best: "text-(--tp-best)",
  player: skinCss.playerRow,
  fill: skinCss.fillAccent,
  empty: skinCss.fillDim,
};

export const mfdLook = (skinned: boolean): MfdLook => (skinned ? SKINNED : OWN);

/** The panel's size: the same on every tab, so its top edge never moves */
export const MFD_W = "w-[316px]";
/** Height of the tab's own area (between the tab strip and the prompts) */
export const MFD_BODY_H = "h-[286px]";
