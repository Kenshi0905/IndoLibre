"use client";
import { seriesById } from "@/lib/career/ladder";
import { useBackGesture } from "@/lib/back-gesture";
import { seriesName } from "@/components/career/career-ui";
import { useTranslations } from "use-intl/react";

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import dynamic from "next/dynamic";
import { flushSync } from "react-dom";
import type { PauseMenuProps } from "@/components/hud/PauseMenu";
import type { VehicleModelId } from "@/types/f1";
import { carById, carClass, carSkinSwatchBackground, type CarId } from "@/lib/cars/car-registry";
import { carSkinFor } from "@/lib/cars/car-skins";
import { vehicleModelSpec, vehicleModelsFor } from "@/lib/cars/vehicle-models";
import { isVehicleRestricted } from "@/lib/sim/multiplayer-sync";
import type { VehicleRule } from "@/lib/net/wire";
import { COMPOUNDS } from "@/components/ui/badges/compounds";
import { formatLapTime } from "@/components/hud/hud-format";
import { EngineersGarage } from "./EngineersGarage";
import { MultiplayerPanel } from "@/components/hud/MultiplayerPanel";
import { ChallengePanel, type ChallengePanelProps } from "@/components/menu/ChallengePanel";
import { isPermanentChallenge, timeLeftLabel } from "@/lib/net/weekly-challenge";
import { LeaderboardPanel } from "@/components/hud/LeaderboardPanel";
import { buildHudMap } from "@/components/hud/styles/hud-style-parts";
import { ACTIVE_TRACK_ID, getActivePointToPoint, getTrackData } from "@/lib/track-data";
import { getTrackInfo, DEFAULT_TRACK_ID, LISTED_TRACKS, type TrackInfo } from "@/lib/track-registry";
import { SCENERY_CREDITS } from "@/lib/render/scenery-credits";
import { isLikelyWheel, padDisplayName } from "@/lib/input/device-input";
import { isTouchDevice } from "@/lib/input/touch-input";
import type { SpeedUnit } from "@/lib/settings/player-settings";
import { HUD_LICENSE_URL, THIRD_PARTY_HUD_LAYOUTS, hudLayout, type HudLayoutCredit } from "@/lib/settings/hud-layouts";
import { useUnits } from "@/lib/settings/ui-prefs";
import { DISTANCE_LABEL, distanceIn } from "@/lib/settings/units";
import { useGamepads, type PadState } from "./useMenuNav";
import { usePlayerPad } from "./usePlayerPad";
import { focusInZone, focusZone, useFocusNav } from "./useFocusNav";
import { useInputMode } from "./input-mode";
import { Button, IconButton, ScreenTransition, Sheet, type TransitionDirection } from "@/components/ui";
import { Badge } from "@/components/ui/Badge";
import { Icon } from "@/components/ui/icons/Icon";
import type { IconName } from "@/components/ui/icons/registry";
import { KeyCap } from "@/components/ui/prompts/KeyCap";
import { PadGlyph } from "@/components/ui/prompts/PadGlyph";
import type { Prompt } from "@/components/ui/prompts/PromptBar";
import { CarClassTag, TrackQualityBadge } from "./menu-content-ui";
import { arrive, CutText, HeroAction, MarkedRail, RailRow, RESET_ROW_PROMPT, ShellPrompts, usePanelReadingOrder, useRowResettable } from "./menu-shell";
import { feedbackContextOf, RequestPanel, type FeedbackContext } from "./RequestPanel";
import { CircuitBrowser } from "./CircuitBrowser";
import { WhatsNewPanel } from "./WhatsNewPanel";
import { useWhatsNewNotes } from "@/lib/whats-new-seen";
/** For a value that never changes while the page is open */
const noSubscription = () => () => {};
// The Mods panel, and what it brings (the zip reader, the package store, the catalogue), loads only where mods are taken
const ModsPanel = dynamic(() => import("./ModsPanel").then((m) => m.ModsPanel), { ssr: false });
import { modsAvailable, modsState } from "@/lib/mods/mod-loader";
import { CarBrowser } from "./CarBrowser";
import { SoftwareRenderNotice } from "./SoftwareRenderNotice";
import { TrackOutline } from "./circuit-outline";
import { ConditionsPanel } from "./ConditionsPanel";
import { RaceSetupPanel } from "./RaceSetupPanel";
import { DEFAULT_RACE_SETUP, raceStartSuffix } from "@/lib/sim/race-setup";
import { bestLapForCircuit } from "@/lib/sim/ghost-store";
import { useBestLapSummaries } from "@/lib/sim/use-best-laps";
import { TIME_OF_DAY_LABELS, WEATHER_LABELS } from "@/lib/sim/weather";
import { LibreCorsaLogo } from "@/components/ui/LibreCorsaLogo";
import { PoweredByLibreCorsa } from "@/components/ui/PoweredByLibreCorsa";
import { AI_SKILL_DEFAULT, aiSkillLabel } from "@/lib/sim/ai-tuning";
import { DOCS_URL, REPO_URL, SUBREDDIT_NAME, SUBREDDIT_URL, TAKEDOWN_URL } from "@/lib/site";
import { HOSTED_CONTENT, carListed } from "@/lib/hosted-content";
import { useStoreBuild } from "@/lib/use-store-build";
import { APPLE_APP } from "@/lib/store-mode";
import { moddersList } from "@/lib/modders";
import { workText, type ModderWorkItem } from "@/lib/modder-work";
import type { PromptItem } from "@/lib/support-prompt";
import { countSupportPress } from "@/lib/support-press";
import { fetchSupporterCredits } from "@/lib/support-goal";
import { SupportButton } from "@/components/SupportButton";
import { SupportCard, type SupportCardOffer } from "@/components/support/SupportCard";
import { cx } from "@/components/ui/styles";
import { withBasePath } from "@/lib/base-path";
import { InstallAppButton } from "./InstallAppButton";
import { LiveLine } from "./LiveLine";
import { UpdateReady } from "./UpdateReady";
import { LauncherUpdate } from "@/components/launcher/LauncherUpdate";
import { RetiredAppNotice } from "./RetiredAppNotice";
import { TitleMusic } from "./TitleMusic";
import { Showroom } from "./showroom/Showroom";
import type { BackdropPreset, ShowroomState } from "@/lib/render/showroom-camera";

/** The garage backdrop's angle for each panel (render/showroom-camera.ts BACKDROP): the rest share one */
const BACKDROP_FOR: Partial<Record<TitlePanel, BackdropPreset>> = {
  race: "race",
  multiplayer: "multiplayer",
  challenge: "challenge",
  circuit: "circuit",
  car: "car",
  conditions: "conditions",
  garage: "garage",
  leaderboard: "leaderboard",
};

type TitlePanel = "race" | "circuit" | "car" | "conditions" | "garage" | "multiplayer" | "challenge" | "leaderboard" | "display" | "credits" | "mods" | "request" | "whatsNew";
/** Where a panel opened from another place goes back to */
type ReturnTo = "race" | "multiplayer" | "showroom" | "garage";

/**
 * The panel view's columns: the slim rail, and beside it the widest a panel's sheet goes. One for every panel, so the
 * column never changes as panels change: each sheet takes its own width inside it (below), from the start, and the
 * sheets cross over in place rather than the column jumping.
 */
const PANEL_GRID = "lg:grid-cols-[240px_minmax(0,1480px)]";
/**
 * How far a panel's sheet reaches beside the rail, in CSS px (the big-screen zoom scales them): each as wide as its
 * content reads well, so a wide screen gains what the panel can use and no stretched rows. The circuit and car walls
 * fit four tiles beside the details; a panel of two columns gives each about 540 px; the feedback form a form's width
 * and its notes; a timing list a list's width; and the garage leaves the car in view on the right while its setup and
 * livery change.
 */
const SHEET_WIDTH = "lg:max-w-[1160px]";
const SHEET_WIDTHS: Partial<Record<TitlePanel, string>> = {
  circuit: "lg:max-w-[1480px]",
  car: "lg:max-w-[1480px]",
  challenge: "lg:max-w-[1360px]",
  leaderboard: "lg:max-w-[1200px]",
  request: "lg:max-w-[1080px]",
  whatsNew: "lg:max-w-[960px]",
  garage: "lg:max-w-[1000px]",
};
/**
 * Multiplayer before there is a room or an open race: the one column of the room card (MultiplayerPanel's `max-w-xl`,
 * 576 px, plus the sheet's padding), not a sheet twice its width with nothing on the right. A lobby or the open races
 * take the full width again, in columns.
 */
const MULTIPLAYER_ALONE = "lg:max-w-[640px]";

/**
 * Where the title menu picks up when it comes back: Controls is a screen of its own, and loading a circuit reloads the
 * whole scene, so both unmount the menu. Kept outside React for that reason; only honoured for the circuit it was meant
 * for (a failed load stays on the old one and must not reopen a panel later) and for a few minutes.
 */
let resumeAt: { panel: TitlePanel | null; focus: string; trackId: string; at: number } | null = null;
const peekResume = (trackId: string) =>
  resumeAt && resumeAt.trackId === trackId && Date.now() - resumeAt.at < 10 * 60_000 ? resumeAt : null;

/** The career's keep racing link to an AI race on another circuit: the menu opens the race setup once that circuit loads */
export function resumeTitleOnRace(trackId: string): void {
  resumeAt = { panel: "race", focus: "race", trackId, at: Date.now() };
}

export interface TitleMenuProps extends PauseMenuProps {
  /** The car browser was left with another car picked and Choose car never pressed (CarBrowser `onLeaveWithCar`) */
  onLeaveWithCar?: (car: CarId) => void;
  firstRun: boolean;
  onDrive: () => void;
  /** Starts the AI race (from the race setup panel's Start race) */
  onRaceAi: () => void;
  onControls: () => void;
  initialPanel?: TitlePanel | null;
  /**
   * A panel asked for while the menu is up (the career's keep racing links): the race setup, or the lap board on a
   * circuit and car. A new `seq` opens it again
   */
  openRequest?: { panel: "race" | "leaderboard"; board?: { trackId: string; vehicle: VehicleModelId }; seq: number } | null;
  /** Active circuit id */
  trackId?: string;
  /** Switches circuit (reloads the scene); settles when the load fails or lands */
  onSelectTrack?: (id: string) => void | Promise<void>;
  /** This week's challenge (only with an online board) */
  challengePanel?: ChallengePanelProps;
  /** Career mode: its screen (career/CareerScreen.tsx) opens over the menu, as Settings does */
  onOpenCareer?: () => void;
  /** The career under way, for the menu entry's line: its series and next round (null round: pre-season) */
  careerStatus?: { seriesId: string; round: number | null; rounds: number } | null;
  /** The note after a drive (support-prompt.ts): the circuit and car just driven whose makers take donations */
  supportNote?: PromptItem[] | null;
  onCloseSupportNote?: () => void;
  /** A maker's donate button was pressed in the note */
  onSupportThanked?: (maker: string) => void;
  /** The support card (support-card.ts) after a session with a personal best: in the note's place, which it stands for */
  supportCard?: SupportCardOffer | null;
  /** The showroom's camera (drive-session setShowroom); without it there is no showroom */
  onShowroomCamera?: (state: ShowroomState | null) => void;
  /** The player turned, tilted or zoomed the showroom's camera */
  onShowroomNudge?: (yaw: number, pitch: number, zoom: number) => void;
  /** The car's doors, bonnet and boot for the showroom's viewer (drive-session `carPanels` / `setCarPanels`) */
  showroomPanels?: { readonly available: boolean; readonly open: boolean };
  onShowroomPanels?: (open: boolean) => void;
  /**
   * The car rule of the room or scheduled race the player is in. A scheduled race's lobby is not passed as `lobby`
   * (it shows on the Races card, not as a room), so the car browser takes its rule from here
   */
  carRule?: VehicleRule | null;
}

const linkClass = "text-lc-chalk underline decoration-lc-keyline underline-offset-2 hover:decoration-lc-chalk";
/** A link in the bottom bar, as the home page's bar links (a touch target's height on touch screens) */
const BAR_LINK =
  "inline-flex items-center rounded-lc-nub text-lc-slate underline decoration-lc-keyline decoration-1 underline-offset-4 transition-colors duration-lc-base ease-lc hover:text-lc-chalk hover:decoration-lc-chalk focus-visible:text-lc-chalk pointer-coarse:min-h-11";
/** A licence's name never breaks at its hyphen or space ("CC BY-NC-" / "SA 4.0") */
const licenceClass = cx(linkClass, "whitespace-nowrap");
/** What a circuit's credit line is for: its source's address, else its own title and author (a mod circuit may have no link) */
const creditKey = (t: TrackInfo): string => t.credit?.url || `${t.credit?.title}\u0000${t.credit?.author}`;

/** A circuit's length in the player's units ("5.34 km") */
// A no-break space: the number and its unit stay on one line
const lengthOf = (t: TrackInfo, unit: SpeedUnit) => `\u2066${distanceIn(t.lengthM / 1000, unit).toFixed(2)}\u00a0${DISTANCE_LABEL[unit]}\u2069`;

/**
 * A credits section: its `lead`, credit lines and `note`, all in the player's language and the page's direction. In a
 * credit line only the wording is translated: names, titles, sites and licence names stay as written (docs/TRANSLATING.md),
 * each isolated (`iso`) so a right-to-left page keeps their quotes, years and brackets in place
 */
const CreditRow: React.FC<{ title: string; lead?: React.ReactNode; note?: React.ReactNode; children?: React.ReactNode }> = ({ title, lead, note, children }) => (
  <div className="flex flex-col gap-1.5 border-t border-lc-line py-4">
    <h3 className="lc-row-label m-0">{title}</h3>
    {lead ? <p className="lc-body m-0">{lead}</p> : null}
    {children ? <p className="lc-body m-0 text-start">{children}</p> : null}
    {note ? <p className="lc-body m-0">{note}</p> : null}
  </div>
);

/** A name, title or site inside a translated credit line, kept as written and isolated from the words around it */
const iso = (chunks: React.ReactNode) => <bdi>{chunks}</bdi>;
/** The same, linked (a source, a modder's page, a donation page) */
const out =
  (href: string) =>
  (chunks: React.ReactNode): React.ReactNode => (
    <a href={href} target="_blank" rel="noreferrer" className={linkClass}>
      <bdi>{chunks}</bdi>
    </a>
  );
/** A licence's name as written, linked to its text where it has one */
const Licence: React.FC<{ name: string; href?: string }> = ({ name, href }) =>
  href ? (
    <a href={href} target="_blank" rel="noreferrer" className={licenceClass}>
      <bdi>{name}</bdi>
    </a>
  ) : (
    <bdi>{name}</bdi>
  );
const CC_BY = "http://creativecommons.org/licenses/by/4.0/";
const CC_BY_NC_SA = "http://creativecommons.org/licenses/by-nc-sa/4.0/";
/** Between the parts of a credit line */
const SEP = " · ";

/** sagatron918's PayPal donation link: left out in the Android store build (Google Play payment rules) */
const SagatronDonateLink: React.FC = () =>
  useStoreBuild() ? null : (
    <>
      {" "}
      ({out("https://www.paypal.me/SagarNaikB")("paypal.me/SagarNaikB")})
    </>
  );

/** "Monaco, Red Bull Ring, Chang and 7 more" */
const worksLine = (works: readonly string[], more: (works: string, count: number) => string) =>
  works.length > 3 ? more(works.slice(0, 3).join(", "), works.length - 3) : works.join(", ");

/**
 * The modders who take donations, first in the Credits: their name, what of theirs is in the game, and their
 * support link. Not in the Android app, which leaves payment links out.
 */
const ModderSupport: React.FC = () => {
  const store = useStoreBuild();
  const tx = useTranslations("menu.credits");
  const tw = useTranslations("common.modderWork");
  const modders = useMemo(() => moddersList().filter((m) => m.support), []);
  const said = (works: readonly ModderWorkItem[]) => works.map((w) => workText(w, (part, title) => tw(part, { title })));
  if (store || !modders.length) return null;
  return (
    <section aria-labelledby="support-modders" className="flex flex-col gap-1.5 border-t border-lc-line py-4">
      <h3 id="support-modders" className="lc-row-label m-0">
        {tx("supportModders")}
      </h3>
      <p className="lc-body m-0 max-w-[70ch]">{tx("supportModdersBody")}</p>
      {/* The buttons share one width from sm up, so their left edges line up down each column (the labels differ:
          "Donate via PayPal", "Support on Streamlabs"); a column is wide enough for a name beside the widest. On a
          narrow phone each button goes under its name, at the left */}
      <ul className="m-0 mt-2 grid list-none grid-cols-[repeat(auto-fill,minmax(min(380px,100%),1fr))] gap-x-6 p-0">
        {modders.map((m) => (
          <li
            key={m.name}
            className="flex min-w-0 flex-col items-start gap-2 border-t border-white/5 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-3"
          >
            <span className="flex max-w-full min-w-0 flex-col">
              <a href={m.url} target="_blank" rel="noreferrer" className={cx(linkClass, "self-start font-semibold")}>
                {m.name}
              </a>
              <CutText
                className="lc-hint truncate"
                text={worksLine(said(m.works), (works, count) => tx("moreWorks", { works, count }))}
                whole={said(m.works).join(", ")}
              />
            </span>
            <SupportButton support={m.support} maker={m.name} variant="secondary" className="shrink-0 sm:min-w-60" />
          </li>
        ))}
      </ul>
    </section>
  );
};

/**
 * The note after a drive, beside Up next on the main menu: who made the circuit and car just driven, with their
 * donation links, and for regular players now and then my own line under them, which opens the support page
 * (support-prompt.ts). It never takes the cursor (Drive keeps it) and goes with Close, a donation, or the next drive.
 */
const SupportNote: React.FC<{ items: PromptItem[]; onClose?: () => void; onThanked?: (maker: string) => void }> = ({
  items,
  onClose,
  onThanked,
}) => {
  const tx = useTranslations("menu.supportNote");
  const circuit = items.find((i) => i.kind === "circuit");
  const car = items.find((i) => i.kind === "car");
  const own = items.find((i) => i.kind === "game");
  const modders = items.filter((i) => i.kind !== "game");
  // "Circuit de Monaco by Mitja Bonca", "the Suzuki Liana 1.6, physics by alekabul": in the credit's own words
  const values = {
    circuit: circuit?.title ?? "",
    circuitMaker: circuit?.maker ?? "",
    car: car?.title ?? "",
    carMaker: car?.maker ?? "",
    role: car?.role.toLowerCase() ?? "",
    maker: (chunks: React.ReactNode) => <span className="font-semibold text-lc-chalk">{chunks}</span>,
  };
  const role = car?.role === "Model" ? "" : car?.role === "Physics" ? "Physics" : "Role";
  const drove = circuit
    ? car
      ? tx.rich(`both${role}` as const, values)
      : tx.rich("circuit", values)
    : car
      ? tx.rich(role ? (`car${role}` as const) : "car", values)
      : null;
  const ownLine = own ? <p className="lc-body m-0">{tx("own")}</p> : null;
  const ownButton = own ? (
    <Button
      href={own.support.url}
      target="_blank"
      rel="noopener"
      size="sm"
      variant="secondary"
      icon={<Icon name="support" />}
      onClick={() => {
        countSupportPress("note", "page");
      }}
      className="self-start"
    >
      {tx("ownButton")}
    </Button>
  ) : null;
  return (
    <Sheet role="region" aria-label={tx("region")} className="flex w-full flex-col gap-3">
      <div className="flex items-start justify-between gap-3">
        {drove ? <p className="lc-body m-0">{drove}</p> : ownLine}
        {onClose ? <IconButton size="sm" variant="ghost" icon={<Icon name="close" />} aria-label={tx("close")} onClick={onClose} className="-mt-1 -me-1 shrink-0" /> : null}
      </div>
      {modders.length ? (
        <>
          <p className="lc-hint m-0">{tx("thanks")}</p>
          <div className="flex flex-wrap gap-2">
            {modders.map((i) => (
              <SupportButton key={i.key} support={i.support} maker={i.maker} named variant="secondary" onOpen={() => onThanked?.(i.maker)} />
            ))}
          </div>
        </>
      ) : null}
      {own && drove ? <div className="flex flex-col gap-2 border-t border-lc-line pt-3">{ownLine}{ownButton}</div> : ownButton}
    </Sheet>
  );
};

/**
 * The supporters who asked to be thanked by name (the switch beside their Supporter code), under the modders: nothing
 * until there is one. Names only, no payment link, so in the store builds too
 */
const CreditSupporters: React.FC = () => {
  const tx = useTranslations("menu.credits");
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    void fetchSupporterCredits().then((n) => live && setNames(n));
    return () => {
      live = false;
    };
  }, []);
  if (!names.length) return null;
  return (
    <section aria-labelledby="credit-supporters" className="flex flex-col gap-1.5 border-t border-lc-line py-4">
      <h3 id="credit-supporters" className="lc-row-label m-0">
        {tx("supporters")}
      </h3>
      <p className="lc-body m-0 max-w-[70ch]">{tx("supportersBody")}</p>
      <ul className="m-0 mt-1 flex list-none flex-wrap gap-x-5 gap-y-1 p-0">
        {names.map((n) => (
          <li key={n} className="lc-body font-semibold text-lc-green">
            <bdi>{n}</bdi>
          </li>
        ))}
      </ul>
    </section>
  );
};

const Credits: React.FC = () => {
  const tx = useTranslations("menu.credits");
  // Store builds leave out payment links (Patreon, PayPal), as ModderSupport does
  const store = useStoreBuild();
  return (
    <div className="flex flex-col gap-4.5">
      <p className="m-0 max-w-[760px] text-[18px] leading-snug font-semibold text-lc-chalk sm:text-[20px]">{tx("intro")}</p>

      <ModderSupport />
      <CreditSupporters />

      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(320px,100%),1fr))] gap-x-8">
        <div>
          <CreditRow title={tx("physicsTitle")} lead={tx("physicsBody")} />
          <CreditRow title={tx("graphicsTitle")} lead={tx("graphicsBody")} />
          <CreditRow
            title={tx("hudTitle")}
            lead={tx("hudBody")}
            note={tx.rich("hudLicences", {
              link: (chunks) => (
                <a href={`${REPO_URL}/blob/main/THIRD_PARTY_NOTICES.md`} target="_blank" rel="noreferrer" className={linkClass}>
                  {chunks}
                </a>
              ),
            })}
          >
            {THIRD_PARTY_HUD_LAYOUTS.map((l) => {
              const credit: HudLayoutCredit = l.credit;
              return (
                <React.Fragment key={l.id}>
                  {tx.rich("workFromBy", { title: l.label, site: "github.com", author: credit.author, t: iso, s: out(credit.repoUrl), a: iso })}
                  {SEP}
                  {credit.site ? (
                    <>
                      {out(credit.site.url)(credit.site.name)}
                      {SEP}
                    </>
                  ) : null}
                  <Licence name={credit.license === "MIT" ? "MIT" : "GPL v3"} href={HUD_LICENSE_URL[credit.license]} />
                  <br />
                </React.Fragment>
              );
            })}
          </CreditRow>
        </div>
        <div>
          <CreditRow title={tx("carModelsTitle")}>
            {tx.rich("lc26Model", {
              car: "LC26 Prototype",
              title: "F1 2026 concept (polygon model)",
              author: "Qvist Designs",
              wheelAuthor: "DeX",
              wheelModel: "AM26",
              site: "skfb.ly/pKNCK",
              t: iso,
              a: out("https://qvistdesigns.framer.website/"),
              s: out("https://skfb.ly/pKNCK"),
            })}
            {SEP}
            <Licence name="CC BY 4.0" href={CC_BY} />
            <br />
            {tx.rich("lc25Model", {
              car: "LC25 Prototype",
              title: "F1 2025 McLaren MCL39",
              site: "sketchfab.com",
              author: "shunqi",
              wheelAuthor: "DeX",
              wheelModel: "AM26",
              t: iso,
              s: out("https://sketchfab.com/3d-models/f1-2025-mclaren-mcl39-c6194270002b401bb25be7e35ab56e34"),
            })}
            {SEP}
            <Licence name="CC BY 4.0" href={CC_BY} />
            {carListed("amg-gt3") ? (
              <>
                <br />
                {tx.rich("amgModel", {
                  car: "Mercedes-AMG GT3 Evo",
                  title: "Mercedes-AMG GT3",
                  site: "sketchfab.com",
                  author: "Vecarz",
                  team: "Red Bull Racing",
                  livery1: "toddeppe",
                  livery2: "VTX",
                  t: iso,
                  s: out("https://sketchfab.com/3d-models/mercedes-amg-gt3-wwwvecarzcom-6a3f7e3455064721b74b7f0b66427a07"),
                  a: out("https://vecarz.com/"),
                })}
                {SEP}
                <Licence name="CC BY-NC-SA 4.0" href={CC_BY_NC_SA} />
              </>
            ) : null}
            {carListed("bmw-m4-gt3") ? (
              <>
                <br />
                {tx.rich("workFromBy", {
                  title: "2025 BMW M4 GT3 EVO G82",
                  site: "sketchfab.com",
                  author: "Ddiaz Design",
                  t: iso,
                  s: out("https://sketchfab.com/3d-models/2025-bmw-m4-gt3-evo-g82-113f83dd87064697a5ec2511d280b9d5"),
                  a: iso,
                })}
                {SEP}
                <Licence name="CC BY-NC-SA 4.0" href={CC_BY_NC_SA} />
              </>
            ) : null}
          </CreditRow>
          <CreditRow title={tx("tyresTitle")}>
            {tx.rich("workBy", { title: "2025 Pirelli tyres", author: "Purple Sector", t: iso, a: out("https://www.overtake.gg/members/purple-sector.3636642/") })}
            {store ? null : <> ({out("https://www.patreon.com/cw/PurpleSector")("patreon.com/cw/PurpleSector")})</>}
            {SEP}
            {tx("f1CarsTyres")}
            {SEP}
            {tx("usedWithPermission")}
            <br />
            {tx("nuzziTyres", { car: "LC25", author: "Nuzzi" })}
            {SEP}
            {tx("usedWithPermission")}
            <br />
            {tx.rich("workFromBy", {
              title: "2026 Pirelli Tire Pack",
              site: "overtake.gg",
              author: "Cxjovich",
              t: iso,
              s: out("https://www.overtake.gg/downloads/pirelli-tire-pack-for-formula-hybrid-x-2026.81209/"),
              a: out("https://www.overtake.gg/members/cxjovich.4261212/"),
            })}
            {SEP}
            <Licence name="CC BY-NC-SA 4.0" href={CC_BY_NC_SA} />
            {SEP}
            {tx("usedWithPermission")}
            <br />
            {tx.rich("gtmPack", {
              title: "GT-M Tyre Extension Packs",
              brands: "Pirelli, Michelin, Goodyear, Bridgestone, Yokohama, Falken",
              author: "sagatron918",
              t: iso,
            })}
            <SagatronDonateLink />
            {SEP}
            {tx("gtmUse")}
            {SEP}
            {tx("usedWithPermission")}
          </CreditRow>
          {HOSTED_CONTENT ? (
            <CreditRow title="LC26 Prototype">
              {tx.rich("engineSound", {
                title: "Red Bull Ford Engine Sound Mod [F1 26]",
                author: "gallagheri",
                t: iso,
                a: out("https://www.overtake.gg/downloads/red-bull-ford-engine-sound-mod-f1-26.88478/"),
              })}
              {store ? null : (
                <>
                  {" "}
                  ({out("https://ko-fi.com/gallagheri")("Ko-fi")}
                  {SEP}
                  {out("https://www.patreon.com/posts/f1-26-broadcast-175114397")("Patreon")})
                </>
              )}
              {SEP}
              {tx("usedWithPermission")}
              {SEP}
              {tx("allRightsReserved")}
            </CreditRow>
          ) : null}
          {HOSTED_CONTENT ? (
            <CreditRow title="LC25 Prototype">
              {tx.rich("engineSound", { title: "Red Bull RB21 (Honda RBPT)", author: "hahmad", t: iso, a: out("https://www.overtake.gg/members/hahmad.2388716/") })} (
              {out("https://www.overtake.gg/members/hahmad.2388716/")("overtake.gg/members/hahmad.2388716")})
              {SEP}
              {tx("usedWithPermission")}
              {SEP}
              {tx("allRightsReserved")}
            </CreditRow>
          ) : null}
          {carListed("mtr-496r") ? (
            <CreditRow title="MTRacing 496R">
              {tx.rich("mtrWork", { title: "MTRacing 496R", author: "munyuturbo", t: iso, a: out("https://www.overtake.gg/members/munyuturbo.1202939/") })}
              {store ? null : <> ({out("https://www.patreon.com/cw/MTRacing651")("Patreon")})</>}
              {SEP}
              {tx("usedWithPermission")}
            </CreditRow>
          ) : null}
          {carListed("nissan-r33-jgtc") || carListed("nissan-r32-jtcc") ? (
            <CreditRow title={tx("nissansTitle")}>
              {tx.rich("nissansWork", {
                car1: "Skyline GT-R R33 JGTC",
                car2: "Skyline GT-R R32 JTCC",
                author: "gregsediting",
                a: out("https://www.gtplanet.net/forum/members/greg_st.314907/"),
              })}
              {store ? null : <> ({out("https://www.patreon.com/cw/gregsediting")("Patreon")})</>}
              {SEP}
              {tx("withPermissionThen", {
                more: tx("nissansMore", {
                  car: "R32",
                  by1: "Shin956",
                  works1: "UNISIA, Castrol",
                  by2: "TOHIRA official",
                  works2: "OTX, WISE SPORTS",
                  by3: "tomo 427 S/C",
                  works3: "427 Motorsports, Tamiya",
                  sound: "Neko Taisen",
                }),
              })}
            </CreditRow>
          ) : null}
          {carListed("bmw-m1-procar") || carListed("vw-scirocco-gtx") || carListed("porsche-934-rsr") ? (
            <CreditRow title={tx("pfalzdriverTitle")}>
              {tx.rich("pfalzWork", {
                car1: "BMW M1 Procar",
                car2: "Volkswagen Scirocco GTX 16V",
                car3: "Porsche 934 Turbo RSR",
                author: "Pfalzdriver",
                a: out("https://www.gtplanet.net/forum/members/pfalzdriver.315633/"),
              })}
              {SEP}
              {tx("withPermissionThen", { more: tx("pfalzMore", { car: "M1 Procar", partner: "DaWallace", liveries: "Johnny23", sound: "Ama FMOD" }) })}
            </CreditRow>
          ) : null}
          {carListed("chaparral-2d") || carListed("chaparral-2d-67") ? (
            <CreditRow title="Chaparral 2D">
              {tx.rich("chaparralWork", { car: "Chaparral 2D", author: "NPanic", a: out("https://www.overtake.gg/members/npanic.761347/") })}
              {store ? null : <> ({out("https://www.paypal.com/paypalme/williampasta")(tx("teamPaypal"))})</>}
              {SEP}
              {tx("withPermissionThen", {
                more: tx("chaparralMore", { model: "Nugget & NPanic", lods: "Dodge33", skins: "Pasta", physics: "Bazza", config: "Valentin K", sound: "Felix789" }),
              })}
            </CreditRow>
          ) : null}
          {carListed("f1-2007") ? (
            <CreditRow title="F1 2007">
              {tx.rich("f12007Work", { author: "Cimmerian Iter", a: out("https://www.gtplanet.net/forum/members/kakauiyt.314068/") })}
              {SEP}
              {tx("usedWithPermission")}
            </CreditRow>
          ) : null}
          {carListed("bmw-m6-gt3") ? (
            <CreditRow title="BMW M6 GT3">
              {tx("m6Work", { car: "BMW M6 GT3", author: "vityaz" })}
              {store ? null : <> ({out("https://boosty.to/9nepe/donate")("Boosty")})</>}
              {SEP}
              {tx("withPermissionThen", { more: tx("madeWith", { name: "Bonny" }) })}
              {SEP}
              {tx("dashBy", { name: "Ignacio Prieto" })}
            </CreditRow>
          ) : null}
          {carListed("mx5-gt4") ? (
            <CreditRow title="Mazda MX-5 NE GT4">
              {tx("m6Work", { car: "Mazda MX-5 NE GT4", author: "iballobar13" })} (
              {out("https://www.overtake.gg/members/iballobar13.1550202/")("OverTake")})
              {SEP}
              {tx("usedWithPermission")}
            </CreditRow>
          ) : null}
          {carListed("zonda-c12r") ? (
            <CreditRow title="Pagani Zonda C12R">
              {tx("m6Work", { car: "Pagani Zonda C12R", author: "Exzzeria" })} (
              {out("https://www.overtake.gg/members/e-x-z-z-e-r-i-a.5856289/")("OverTake")})
              {SEP}
              {tx("usedWithPermission")}
            </CreditRow>
          ) : null}
          {carListed("copa-montana") ? (
            <CreditRow title="Chevrolet Copa Montana">
              {tx("m6Work", { car: "Chevrolet Copa Montana", author: "iballobar13" })} (
              {out("https://www.overtake.gg/members/iballobar13.1550202/")("OverTake")})
              {SEP}
              {tx("usedWithPermission")}
            </CreditRow>
          ) : null}
          {carListed("ligier-jsp4") ? (
            <CreditRow title="Ligier JS P4">
              {tx("m6Work", { car: "Ligier JS P4", author: "iballobar13" })} (
              {out("https://www.overtake.gg/members/iballobar13.1550202/")("OverTake")})
              {SEP}
              {tx("usedWithPermission")}
            </CreditRow>
          ) : null}
          {carListed("audi-r8-hit") ? (
            <CreditRow title="Audi R8 Hypercar">
              {tx("m6Work", { car: "Audi R8 Hypercar", author: "iballobar13" })} (
              {out("https://www.overtake.gg/members/iballobar13.1550202/")("OverTake")})
              {SEP}
              {tx("usedWithPermission")}
            </CreditRow>
          ) : null}
          {carListed("oreca-07") ? (
            <CreditRow title="Oreca 07">
              {tx("m6Work", { car: "Oreca 07", author: "Yezhrod" })}
              {store ? null : <> ({out("https://www.patreon.com/cw/yezhrod")("Patreon")})</>}
              {SEP}
              {tx("withPermissionThen", {
                more: tx("orecaMore", { model: "F302", parts: "Sovers & A_D_M", rework: "Yezhrod", data: "Mach77 & Kallig", tyres: "MrBeam" }),
              })}
            </CreditRow>
          ) : null}
          {carListed("vanwall-680") ? (
            <CreditRow title="Vanwall Vandervell 680">
              {tx("m6Work", { car: "Vanwall Vandervell 680", author: "Yezhrod" })}
              {store ? null : <> ({out("https://www.patreon.com/cw/yezhrod")("Patreon")})</>}
              {SEP}
              {tx("withPermissionThen", { more: tx("engineDataBy", { name: "MrBeam" }) })}
            </CreditRow>
          ) : null}
          {carListed("aston-vantage-gte") ? (
            <CreditRow title="Aston Martin V8 Vantage GTE">
              {tx("workSoundDataAnimations", {
                car: "Aston Martin V8 Vantage GTE",
                author: "Yezhrod",
                by1: "Mach77",
                by2: "Kallig",
                animations: "MrDK",
              })}
              {store ? null : <> ({out("https://www.patreon.com/cw/yezhrod")("Patreon")})</>}
              {SEP}
              {tx("usedWithPermission")}
            </CreditRow>
          ) : null}
          {carListed("porsche-911-rsr") ? (
            <CreditRow title="Porsche 911 RSR">
              {tx("m6Work", { car: "Porsche 911 RSR", author: "Yezhrod" })}
              {store ? null : <> ({out("https://www.patreon.com/cw/yezhrod")("Patreon")})</>}
              {SEP}
              {tx("usedWithPermission")}
            </CreditRow>
          ) : null}
          {carListed("ferrari-488-gte") ? (
            <CreditRow title="Ferrari 488 GTE Evo">
              {tx("workDataSoundLiveries", { car: "Ferrari 488 GTE Evo", author: "Yezhrod", data: "Kallig", sound: "CorsaMode", liveries: "RaevnXIII" })}
              {store ? null : <> ({out("https://www.patreon.com/cw/yezhrod")("Patreon")})</>}
              {SEP}
              {tx("usedWithPermission")}
            </CreditRow>
          ) : null}
          {carListed("nissan-gtr-gt1") ? (
            <CreditRow title="Nissan GT-R NISMO GT1">
              {tx("reworkWork", { car: "Nissan GT-R NISMO GT1", author: "Yezhrod" })}
              {store ? null : <> ({out("https://www.patreon.com/cw/yezhrod")("Patreon")})</>}
              {SEP}
              {tx("usedWithPermission")}
            </CreditRow>
          ) : null}
          {carListed("cat04") ? (
            <CreditRow title="ETSEIB Motorsport CAT04">
              {tx("m6Work", { car: "ETSEIB Motorsport CAT04", author: "iballobar13" })} (
              {out("https://www.overtake.gg/members/iballobar13.1550202/")("OverTake")})
              {SEP}
              {tx("usedWithPermission")}
              {SEP}
              {tx("gearboxBy", { name: "iballobar13" })}
            </CreditRow>
          ) : null}
          {carListed("liana") ? (
            <CreditRow title="Suzuki Liana">
              {tx.rich("lianaWork", {
                title: "Physics reworked for Top Gear Liana 1.6 GLX",
                site: "overtake.gg",
                author: "alekabul",
                t: iso,
                s: out("https://www.overtake.gg/downloads/physics-reworked-for-top-gear-liana-1-6-glx.28636/"),
                a: out("https://www.overtake.gg/members/alekabul.294399/"),
              })}
              {SEP}
              {tx("usedWithPermission")}
            </CreditRow>
          ) : null}
          {LISTED_TRACKS.some((t) => t.credit) ? (
            <CreditRow title={tx("circuitsTitle")} note={tx("circuitsConverted")}>
              {/* One line per source: a venue's layouts share one, and a mod circuit with no link of its own is its own line */}
              {LISTED_TRACKS.filter((t, i, arr) => t.credit && arr.findIndex((o) => creditKey(o) === creditKey(t)) === i).map((t) => {
                const c = t.credit!;
                const source = c.short ?? c.url;
                const author = c.authorUrl ? out(c.authorUrl) : iso;
                return (
                  <React.Fragment key={t.id}>
                    {source
                      ? tx.rich("workFromBy", {
                          title: c.title,
                          site: c.short ? c.short.replace(/^https?:\/\//, "") : c.url.replace(/^https?:\/\/(www\.)?([^/]+).*$/, "$2"),
                          author: c.author,
                          t: iso,
                          s: out(source),
                          a: author,
                        })
                      : tx.rich("workBy", { title: c.title, author: c.author, t: iso, a: author })}
                    {SEP}
                    <Licence name={c.license || tx("noLicence")} href={c.licenseUrl || undefined} />
                    <br />
                  </React.Fragment>
                );
              })}
            </CreditRow>
          ) : null}
          <CreditRow title={tx("sceneryTitle")} note={tx("sceneryNote")}>
            {SCENERY_CREDITS.map((c) => (
              <React.Fragment key={c.id}>
                {tx.rich("workFromBy", { title: c.title, site: "sketchfab.com", author: c.author, t: iso, s: out(c.url), a: iso })}
                {SEP}
                <Licence name={c.license} href={c.licenseUrl} />
                <br />
              </React.Fragment>
            ))}
          </CreditRow>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-4 rounded-lc-tile border border-lc-line bg-lc-well px-4 py-3.5 sm:px-5 sm:py-4">
        <div className="flex max-w-[600px] min-w-0 flex-col gap-1">
          <h3 className="lc-row-label m-0">{tx("rightsTitle")}</h3>
          <p className="lc-body m-0">{tx("rightsBody")}</p>
        </div>
        <Button href={TAKEDOWN_URL} target="_blank" rel="noopener noreferrer" variant="secondary" size="md" icon={<Icon name="externalLink" />}>
          {tx("rightsButton")}
        </Button>
      </div>

      <p className="lc-hint m-0 max-w-[620px] border-t border-lc-line pt-3.5">{tx("builtWith")}</p>
      <PoweredByLibreCorsa />
    </div>
  );
};

/**
 * The frosted sheet an open panel sits on, with its heading and a Close button. `.lc-title-frame` lets the
 * shared panels (also shown in the pause menu) switch their cards to the inset look of this sheet.
 */
const PanelFrame: React.FC<{
  /** A line under the heading where the panel is about one thing (the circuit a race is on) */
  subtitle?: string;
  title?: string;
  onClose: () => void;
  /** Its width beside the rail (SHEET_WIDTHS) */
  className?: string;
  children: React.ReactNode;
}> = ({ subtitle, title, onClose, className, children }) => {
  const { mode, family } = useInputMode();
  const tx = useTranslations("menu.panel");
  return (
    <div
      className={cx(
        "lc-title-frame lc-glass flex w-full min-w-0 flex-col gap-4.5 rounded-lc-sheet p-5 text-lc-chalk sm:px-7 sm:pt-6 sm:pb-6.5 phone:gap-3.5 phone:p-3.5",
        className,
      )}
    >
      {title ? (
        <div className="flex items-start justify-between gap-x-4">
          <div className="flex min-w-0 flex-col gap-1.5">
            {/* As tall as Close beside it (36 px, 44 on touch screens), the heading centred in it: Close sits on the
                heading's line, not under it, where the button is taller than the heading (phones) */}
            <div className="flex min-h-9 items-center pointer-coarse:min-h-11">
              <h2 className="lc-h2 text-lc-chalk">{title}</h2>
            </div>
            {subtitle ? <p className="lc-body m-0 text-pretty">{subtitle}</p> : null}
          </div>
          {/* A pointer / touch affordance: a controller steps back with B, so the cursor skips it */}
          <Button
            variant="ghost"
            size="sm"
            data-nav-skip=""
            onClick={onClose}
            prompt={mode === "pad" ? <PadGlyph button="b" family={family} /> : <KeyCap>Esc</KeyCap>}
            icon={mode === "pad" ? undefined : <Icon name="close" />}
          >
            {tx("close")}
          </Button>
        </div>
      ) : null}
      {children}
    </div>
  );
};

interface MenuItem {
  id: string;
  label: string;
  detail?: string;
  icon: IconName;
  run?: () => void;
  /** A link out instead of an action: opens in a new tab */
  href?: string;
  panel?: TitlePanel;
  primary?: boolean;
  badge?: string;
  /** Label for the slim rail beside an open panel, where the full one would be cut */
  short?: string;
  /** A panel with no rail entry of its own (Car opens from the Garage, the Showroom and the race setup) */
  hidden?: boolean;
}

/** The active input device in the header */
const InputHint: React.FC<{ pad: PadState | undefined }> = ({ pad }) => {
  const tx = useTranslations("menu.title");
  const touch = !pad && isTouchDevice();
  const wheel = pad ? isLikelyWheel(pad) : false;
  const kind = pad ? (wheel ? tx("inputWheel") : tx("inputController")) : touch ? tx("inputTouch") : tx("inputKeyboard");
  const icon: IconName = pad ? (wheel ? "wheel" : "controller") : touch ? "touch" : "keyboard";
  return (
    <p className="m-0 flex min-w-0 items-center gap-2 text-lc-ui-sm text-lc-slate">
      <Icon name={icon} className="text-lc-fog" />
      <span className="min-w-0 truncate">
        <span className="font-semibold text-lc-fog">{kind}</span>
        {pad ? <span className="max-sm:hidden short:hidden">: {padDisplayName(pad.id).slice(0, 32)}</span> : null}
      </span>
    </p>
  );
};

/**
 * Title menu shown on every launch, over the live 3D grid (attract camera). The rail sits left so the car
 * stays in shot on the right; panels open beside it. A controller moves through every control
 * (rail, panel, sliders), LB / RB switch panels and Ⓑ steps back out.
 */
export const TitleMenu: React.FC<TitleMenuProps> = (props) => {
  const { firstRun, onDrive, onRaceAi, onControls, trackId = DEFAULT_TRACK_ID, onSelectTrack } = props;
  const track = getTrackInfo(trackId);
  // Back from Controls or a circuit load: the panel the player was on (read once; a StrictMode re-run must see it too)
  const [resume] = useState(() => (props.initialPanel ? null : peekResume(trackId)));
  // The panel asked for; `panel` below is the one shown, which must still be on offer
  const [chosenPanel, setPanel] = useState<TitlePanel | null>(props.initialPanel ?? resume?.panel ?? null);
  const [leaderboardJump, setLeaderboardJump] = useState<{ trackId: string; vehicle: VehicleModelId; seq: number } | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const { mode } = useInputMode();
  // The music's footer control: once a track has played, or while the music is switched off
  const musicShown = Boolean(props.onToggleMusicMute) && (Boolean(props.nowPlaying) || props.musicMuted === true);
  const units = useUnits();
  const t = useTranslations("menu.title");
  const tc = useTranslations("menu.career");
  const tp = useTranslations("menu.prompts");
  const tn = useTranslations("menu.upNext");
  const th = useTranslations("home.hub");
  const tk = useTranslations("board.kinds");
  const tcommon = useTranslations("common");
  const tstate = useTranslations("common.state");
  const storeBuild = useStoreBuild();
  // The home page's patch notes, loaded once the menu is up; a chip on the entry while they hold something unread
  const whatsNew = useWhatsNewNotes();
  // The panel the circuit, car or conditions panel was opened from (the race setup's Event card, the room's Circuit
  // row, the Garage's Change car): picking there returns to it
  const returnToRef = useRef<ReturnTo | null>(null);
  // The showroom takes the whole screen over the title screen; Change car opens its panel and comes back to it
  const [showroomOpen, setShowroomOpen] = useState(false);
  // Which way the panel's sheet changes (ScreenTransition): a panel opened from another (the race setup's Change
  // circuit, the Garage's Change car) comes in deeper, going back to it comes back, the rail and LB / RB go across.
  // Set with the panel, in the same commit, which is when the transition reads it
  const [panelMove, setPanelMove] = useState<TransitionDirection>("lateral");

  // Scrolled down a long panel, LB / RB or Ⓑ still lands on an entry the player can see. Car has no entry of its own:
  // the Garage, where the car is changed, stands for it
  const focusRail = (id: string) => {
    const railId = id === "car" ? "garage" : id;
    const entry = rootRef.current?.querySelector<HTMLElement>(`[data-rail-id="${railId}"]`);
    entry?.focus({ preventScroll: true });
    entry?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };

  useEffect(() => {
    resumeAt = null;
    if (resume) focusRail(resume.focus);
    // Mount only: where the menu came back to
  }, []);

  // The career's keep racing links. Each request opens its panel once: a request made before this mount (the menu
  // remounted while it was still set) is not replayed
  const openRequest = props.openRequest;
  const seenRequest = useRef(openRequest?.seq ?? 0);
  useEffect(() => {
    if (!openRequest || openRequest.seq === seenRequest.current) return;
    seenRequest.current = openRequest.seq;
    const board = openRequest.board;
    if (board) setLeaderboardJump((prev) => ({ trackId: board.trackId, vehicle: board.vehicle, seq: (prev?.seq ?? 0) + 1 }));
    // Plain state updates (no flushSync inside an effect); the rail's entry takes the focus after the commit
    returnToRef.current = null;
    setShowroomOpen(false);
    setPanelMove("lateral");
    setPanel(openRequest.panel);
    const id = openRequest.panel;
    const before = document.activeElement;
    requestAnimationFrame(() => keepFocus(id, before));
  }, [openRequest?.seq]);

  /** Remembers where to come back to, just before something unmounts the menu */
  const resumeHere = (focus: string, panelAfter: TitlePanel | null, forTrack = trackId) => {
    resumeAt = { panel: panelAfter, focus, trackId: forTrack, at: Date.now() };
  };

  // The title screen and the panel view draw the rail differently: keep the focus on its entry across the switch. The
  // focus stays only where it was before (`before`) and still is (the slim rail's entry, pressed); a transition that
  // carried it into the new content, or content that went with it, hands it to the rail entry
  const keepFocus = (id: string, before: Element | null) => {
    const now = document.activeElement;
    if (now !== before || !rootRef.current?.contains(now)) focusRail(id);
  };

  // Below lg the panel opens under the rail, usually off-screen: render it now and bring it into view. `way`: the
  // sheet's transition (a panel opened from another comes in deeper)
  const openPanel = (next: TitlePanel, opts: { returnTo?: ReturnTo; way?: TransitionDirection } = {}) => {
    returnToRef.current = opts.returnTo ?? null;
    const before = document.activeElement;
    flushSync(() => {
      setShowroomOpen(false);
      setPanelMove(opts.way ?? (opts.returnTo ? "forward" : "lateral"));
      setPanel(next);
    });
    keepFocus(next, before);
    if (window.matchMedia("(min-width: 64rem)").matches) return;
    // Instant: the tap's own touch gesture would cancel a smooth scroll
    panelRef.current?.scrollIntoView({ block: "start" });
  };

  const openShowroom = () => {
    returnToRef.current = null;
    flushSync(() => {
      setPanel(null);
      setShowroomOpen(true);
    });
  };
  const closeShowroom = () => {
    flushSync(() => setShowroomOpen(false));
    focusRail("showroom");
  };

  /** Back to the Garage from its car browser: the focus on its rail entry, or in it where the rail is hidden (below lg) */
  const backToGarage = () => {
    openPanel("garage", { way: "back" });
    const entry = rootRef.current?.querySelector<HTMLElement>('[data-rail-id="garage"]');
    if (!entry || entry.offsetParent === null) focusZone(rootRef.current, "panel");
  };

  const closePanel = () => {
    // Opened from the showroom or the Garage: back there
    if (returnToRef.current === "showroom") return openShowroom();
    if (returnToRef.current === "garage") return backToGarage();
    const from = document.activeElement?.closest("[data-rail-id]")?.getAttribute("data-rail-id") ?? panel;
    flushSync(() => setPanel(null));
    if (from) focusRail(from);
  };

  /** The phone's "Main menu" button above an open panel: the menu itself, wherever the panel was opened from */
  const toMainMenu = () => {
    returnToRef.current = null;
    closePanel();
  };

  const pads = useGamepads();
  const pad = usePlayerPad(pads);
  const lobbyPlayers = props.lobby?.players.length ?? 0;

  // Outline of the active circuit (the scene's): only once its data is the loaded track
  const activeTrackId = ACTIVE_TRACK_ID;
  const map = useMemo(() => (activeTrackId === trackId ? buildHudMap(getTrackData()) : null), [activeTrackId, trackId]);

  const raceSetup = props.raceSetup ?? DEFAULT_RACE_SETUP;
  const vehicle = carById(props.carId);
  // The car is fixed for an online race (the shell refuses the swap too)
  const carLocked = props.telemetry.race?.multiplayer === true || props.raceRunning === true;
  // When in a class-locked or spec-locked lobby (a room or a scheduled race), restrict the car browser to eligible vehicles
  const lobbyCarRule = props.carRule ?? props.lobby?.settings;
  const lobbyCarRestriction = useMemo(() => {
    const s = lobbyCarRule;
    if (!s || !isVehicleRestricted(s)) return null;
    const allowedVehicles: VehicleModelId[] = s.vehicle ? [s.vehicle] : vehicleModelsFor(s.carClass);
    const label = s.vehicle
      ? (props.vehicleLabel?.(s.vehicle) ?? s.vehicle)
      : s.carClass === "any"
        ? ""
        : carClass(s.carClass).title;
    return { label, allowedVehicles };
  }, [lobbyCarRule, props.vehicleLabel]);
  // A hill climb is driven one car at a time, from the start line to the finish: no races against the AI
  const hillClimb = activeTrackId === trackId && getActivePointToPoint() !== null;
  // This car's personal best on this circuit, for the Lap times entry and the Up next sheet alike: this car's own laps
  // only (another car's never stands in), a lap on the current physics before an older one. Live: a best saved or
  // deleted, here or in another tab, shows at once
  const bestLaps = useBestLapSummaries();
  // A mod car's are its own laps, never its vehicle model's own car's (nor the other way round)
  const pbModCar = vehicle.mod ? props.carId : null;
  const pb = useMemo(
    () =>
      bestLapForCircuit(
        bestLaps.filter((s) => s.vehicle === props.vehicleModel && (s.modCar ?? null) === pbModCar),
        trackId,
        props.vehicleModel,
        pbModCar,
      ),
    [bestLaps, trackId, props.vehicleModel, pbModCar],
  );
  // The mod packages switched on (read once, as the game started with them)
  const modCount = useMemo(() => modsState().packages.filter((p) => p.enabled && p.manifest).length, []);
  // Mods are for the offline launcher and a clone's dev server (mod-loader.ts modsAvailable); the page is built without
  // a window, so the entry comes in after the first render
  const modsHere = useSyncExternalStore(noSubscription, modsAvailable, () => false);
  const careerLine = (status: TitleMenuProps["careerStatus"]): string => {
    const series = status ? seriesById(status.seriesId) : undefined;
    if (!status || !series) return t("careerDetail");
    const name = seriesName(series, tc);
    return status.round === null ? t("careerDetailPreseason", { series: name }) : t("careerDetailRound", { series: name, round: status.round, rounds: status.rounds });
  };
  const items: MenuItem[] = [
    {
      id: "drive",
      label: t("drive"),
      detail: firstRun ? t("driveQuickSetup") : hillClimb ? t("driveTimedRun") : undefined,
      icon: "drive" as const,
      run: onDrive,
      primary: true,
    },
    ...(hillClimb ? [] : [{
      id: "race",
      label: t("raceAi"),
      detail: t("raceAiDetail", {
        opponents: raceSetup.opponents,
        laps: raceSetup.laps,
        skill: aiSkillLabel(props.aiSkill ?? AI_SKILL_DEFAULT),
        start: raceStartSuffix(raceSetup.startMode, " · "),
      }),
      icon: "race" as const,
      // The race is set up first; its panel has the start (without a setter there is nothing to set: straight to the lights)
      ...(props.onChangeRaceSetup ? { panel: "race" as const, run: () => openPanel("race") } : { run: onRaceAi }),
    } satisfies MenuItem]),
    ...(props.onOpenCareer
      ? [
          {
            id: "career",
            label: t("career"),
            detail: careerLine(props.careerStatus),
            icon: "podium" as const,
            run: props.onOpenCareer,
          } satisfies MenuItem,
        ]
      : []),
    {
      id: "multiplayer",
      label: t("multiplayer"),
      icon: "multiplayer" as const,
      panel: "multiplayer",
      run: () => openPanel("multiplayer"),
      badge: props.races?.entry.state === "joined" ? t("multiplayerEntered") : lobbyPlayers > 1 ? t("multiplayerInLobby", { count: lobbyPlayers }) : undefined,
    },
    ...(props.challengePanel && props.challengePanel.trials.length > 0
      ? (() => {
          const weeklyTrial = props.challengePanel.trials.find((tr) => !isPermanentChallenge(tr.event));
          const detail =
            weeklyTrial && !isPermanentChallenge(weeklyTrial.event)
              ? t("timeTrialsDetail", {
                  timeLeft: timeLeftLabel(weeklyTrial.event.endsMs, Date.now()),
                  circuit: weeklyTrial.trackName,
                })
              : props.challengePanel.trials[0]?.trackName;
          return [
            {
              id: "challenge",
              label: t("timeTrials"),
              short: t("timeTrialsShort"),
              detail,
              badge: props.challengePanel.trials.length > 1 ? String(props.challengePanel.trials.length) : undefined,
              icon: "challenge" as const,
              panel: "challenge" as const,
              run: () => openPanel("challenge"),
            },
          ];
        })()
      : []),
    {
      id: "circuit",
      label: t("circuit"),
      detail: `${track.name} · ${lengthOf(track, units.speed)}`,
      icon: "circuit" as const,
      panel: "circuit",
      run: () => openPanel("circuit"),
    },
    {
      id: "car",
      label: t("car"),
      detail: carLocked ? t("carLocked", { car: vehicle.title }) : vehicle.title,
      icon: "car" as const,
      panel: "car",
      run: () => openPanel("car"),
      hidden: true,
    },
    {
      id: "garage",
      label: t("garage"),
      // The car and the tyres it goes out on (a road car's street tyres can't be changed)
      detail: `${carLocked ? t("carLocked", { car: vehicle.title }) : vehicle.title} · ${
        vehicleModelSpec(vehicle.physics).onlyTyre ?? t("garageTyres", { compound: COMPOUNDS[props.tireCompound].name })
      }`,
      icon: "garage" as const,
      panel: "garage",
      run: () => openPanel("garage"),
    },
    ...(props.conditionsPanel
      ? [
          {
            id: "conditions",
            label: t("conditions"),
            detail: `${WEATHER_LABELS[props.conditionsPanel.conditions.weather].label} · ${TIME_OF_DAY_LABELS[props.conditionsPanel.conditions.timeOfDay]}`,
            icon: "conditions" as const,
            panel: "conditions" as const,
            run: () => openPanel("conditions"),
          },
        ]
      : []),
    ...(props.leaderboardPanel
      ? [
          {
            id: "leaderboard",
            label: t("lapTimes"),
            // This car's best on this circuit, when there is one
            detail: pb ? t("lapTimesBest", { time: formatLapTime(pb.lapTimeMs) }) : undefined,
            icon: "lapTimes" as const,
            panel: "leaderboard" as const,
            run: () => openPanel("leaderboard"),
          },
        ]
      : []),
    {
      id: "settings",
      label: t("settings"),
      icon: "settings" as const,
      // A screen over this one: closing it lands back on this entry, with the panel that was open still open
      run: () => (props.onOpenSettings ? props.onOpenSettings() : onControls()),
    },
    // The car on show, to look at: its figures, a free camera, the other cars
    ...(props.onShowroomCamera && props.onShowroomNudge
      ? [{ id: "showroom", label: t("showroom"), icon: "car" as const, run: openShowroom } satisfies MenuItem]
      : []),
    { id: "credits", label: t("credits"), icon: "credits" as const, panel: "credits", run: () => openPanel("credits") },
    ...(modsHere
      ? [
          {
            id: "mods",
            label: t("mods"),
            // How many packages are switched on, when any are installed
            badge: modCount > 0 ? t("modsDetail", { count: modCount }) : undefined,
            icon: "mods" as const,
            panel: "mods" as const,
            run: () => openPanel("mods"),
          },
        ]
      : []),
    {
      id: "request",
      label: t("feedback"),
      short: t("feedback"),
      icon: "feedback" as const,
      panel: "request",
      run: () => openPanel("request"),
    },
    // The support page (src/app/support), in a new tab; not in the Android app (store-mode.ts)
    ...(storeBuild
      ? []
      : [{ id: "support", label: t("support"), icon: "support" as const, href: withBasePath("/support"), run: () => countSupportPress("title-menu", "page") }]),
    {
      id: "whatsNew",
      label: th("tabs.whatsNew"),
      icon: "info" as const,
      badge: whatsNew.unseen ? tstate("new") : undefined,
      panel: "whatsNew",
      run: () => openPanel("whatsNew"),
    },
  ];
  const panelItems = items.filter((i) => i.panel);
  // A panel's place down the rail, which way the sheet moves going across (the Car panel is the Garage's)
  const railIndex = (p: TitlePanel) => panelItems.findIndex((i) => i.panel === (p === "car" ? "garage" : p));
  // Some panels exist only while their props do: when an open one's go away, back to the title screen (and it stays
  // closed, rather than springing open again if they come back)
  const panel = chosenPanel && panelItems.some((i) => i.panel === chosenPanel) ? chosenPanel : null;
  // A touch screen's system Back closes the open panel instead of leaving the game
  useBackGesture(panel !== null, closePanel);
  useEffect(() => {
    if (chosenPanel && !panel) setPanel(null);
  }, [chosenPanel, panel]);
  // <html data-title-panel> while a panel is open: its footer (Race AI's Start race) is where the title's bottom
  // prompts sit on a wide screen, so they wait until it closes
  const panelOpen = panel !== null;
  useEffect(() => {
    if (!panelOpen) return;
    const root = document.documentElement;
    root.setAttribute("data-title-panel", "");
    return () => root.removeAttribute("data-title-panel");
  }, [panelOpen]);
  // Opening the notes marks them read, here and on the home page
  const { markSeen: markWhatsNewSeen } = whatsNew;
  useEffect(() => {
    if (panel === "whatsNew") markWhatsNewSeen();
  }, [panel, markWhatsNewSeen]);
  const byId = (ids: readonly string[]) => ids.flatMap((id) => items.filter((i) => i.id === id));

  // Ⓑ: out of the panel to its rail entry, then close the panel (straight out where the rail is hidden: phones)
  const back = () => {
    if (panel && returnToRef.current === "showroom") return openShowroom();
    if (panel && returnToRef.current === "garage") return backToGarage();
    if (panel && focusInZone(rootRef.current, "panel")) {
      const entry = rootRef.current?.querySelector<HTMLElement>(`[data-rail-id="${panel}"]`);
      if (entry && entry.offsetParent !== null) return focusRail(panel);
    }
    if (panel) closePanel();
  };
  // LB / RB: the neighbouring panel, with the focus on its rail entry
  const cycle = (step: number) => {
    // The panels with a rail entry (Car belongs to the Garage)
    const railPanels = panelItems.filter((p) => !p.hidden);
    const i = railPanels.findIndex((p) => p.panel === (panel === "car" ? "garage" : panel));
    // No panel open: RB starts at the first, LB at the last (from -1, a step back would land on the one before last)
    const from = i >= 0 ? i : step > 0 ? -1 : 0;
    const next = railPanels[(from + step + railPanels.length) % railPanels.length] ?? railPanels[0];
    if (!next?.panel) return;
    returnToRef.current = null;
    flushSync(() => {
      setPanelMove("lateral");
      setPanel(next.panel!);
    });
    const entry = rootRef.current?.querySelector<HTMLElement>(`[data-rail-id="${next.id}"]`);
    // Below lg the slim rail is hidden: the cursor goes into the panel instead of nowhere
    if (entry && entry.offsetParent === null) {
      focusZone(rootRef.current, "panel");
      panelRef.current?.scrollIntoView({ block: "start" });
    } else focusRail(next.id);
  };
  // Menu / Start is the screen's main action: the race on the race setup, Drive on the title screen
  const raceOpen = panel === "race" && Boolean(props.onChangeRaceSetup);
  useFocusNav(rootRef, {
    enabled: !showroomOpen,
    onBack: back,
    onPrevTab: () => cycle(-1),
    onNextTab: () => cycle(1),
    onStart: raceOpen ? onRaceAi : panel ? undefined : onDrive,
    // The Garage's rows have a reset each: Delete / X puts the row under the cursor back, and the prompt bar says so
    rowReset: panel === "garage",
  });
  const rowResettable = useRowResettable(panel === "garage");
  // Up / down inside an open panel follow reading order and never fall out to the rail
  usePanelReadingOrder(rootRef);

  // The garage behind the menus: the car framed in the part of the screen they leave clear (right of the open panel, or
  // of the rail on the title screen; the whole screen below lg, where a panel takes it), at the panel's own angle
  const [clearArea, setClearArea] = useState({ frameX: 0.15, space: 0.62 });
  useLayoutEffect(() => {
    if (showroomOpen) return;
    const measure = () => {
      const w = window.innerWidth;
      if (w < 1024) {
        setClearArea((a) => (a.frameX === 0 && a.space === 1 ? a : { frameX: 0, space: 1 }));
        return;
      }
      // Beside a panel, its sheet's far edge: the sheet takes its own width from the column's start (the one coming
      // in, not one leaving; its width, not its box, which slides a few px as it comes)
      const rtl = rootRef.current ? getComputedStyle(rootRef.current).direction === "rtl" : false;
      let near: number | null = null;
      if (panel && panelRef.current) {
        const column = panelRef.current.getBoundingClientRect();
        const sheet = panelRef.current.querySelector<HTMLElement>('.lc-st-layer:not([data-state="exit"]) > .lc-title-frame');
        const width = sheet ? sheet.getBoundingClientRect().width : column.width;
        near = rtl ? column.right - width : column.left + width;
      } else if (!panel) {
        const rail = rootRef.current?.querySelector<HTMLElement>('[data-nav-zone="rail"]')?.getBoundingClientRect();
        if (rail) near = rtl ? rail.left : rail.right;
      }
      // The clear part is on the rail's far side: right of it, or left of it right to left
      const clear = Math.max(120, rtl ? (near ?? w * 0.7) - 24 : w - Math.min(w - 120, (near ?? w * 0.3) + 24));
      const centre = rtl ? clear / 2 : w - clear / 2;
      const next = { frameX: centre / w - 0.5, space: clear / w };
      setClearArea((a) => (Math.abs(a.frameX - next.frameX) < 0.002 && Math.abs(a.space - next.space) < 0.002 ? a : next));
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [panel, showroomOpen]);
  const onShowroomCamera = props.onShowroomCamera;
  useEffect(() => {
    // The Showroom sets its own shots while it is open
    if (!onShowroomCamera || showroomOpen) return;
    onShowroomCamera({ shot: "backdrop", preset: panel ? (BACKDROP_FOR[panel] ?? "other") : "title", ...clearArea });
  }, [onShowroomCamera, showroomOpen, panel, clearArea]);
  // Gone (driving, the HUD editor): the menus' own orbit until a menu sets the garage's camera again
  useEffect(() => () => onShowroomCamera?.(null), [onShowroomCamera]);

  const panelTitle = items.find((i) => i.panel === panel)?.label;
  // The heading speaks for itself; the race setup says which circuit it is on, under it (Lap times picks its own)
  const panelSubtitle: Partial<Record<TitlePanel, string>> = {
    race: `${track.name}${track.layout ? ` · ${track.layout}` : ""}`,
    // What Time trials hold, beside Lap times and the Hall of Fame (#9)
    challenge: tk("timeTrials"),
  };

  const vehicleColor = carClass(vehicle.classId).color;
  const livery = props.selectedLivery;
  // A car with liveries of its own wears the one picked for it (read on each render: the menus re-render as panels change)
  const skin = carSkinFor(vehicle.id);
  const hudPreset = props.displayPanel?.settings.hud.preset;
  const assistLabels: Record<PauseMenuProps["assistPreset"], string> = {
    pro: tn("assistsPro"),
    semi_pro: tn("assistsSemiPro"),
    assisted: tn("assistsAssisted"),
  };
  // What a bug report gets without the player typing it
  const feedbackContext: FeedbackContext = feedbackContextOf(track, vehicle.title, props.displayPanel?.settings);

  // A rail entry for the title screen or the slim rail: the open panel's entry is chosen. The slim rail's chosen fill is
  // its one sliding marker (`marked`, MarkedRail)
  const row = (item: MenuItem, size: "lg" | "md" | "sm", slim = false, marked?: boolean) => (
    <RailRow
      key={item.id}
      id={item.id}
      label={slim ? (item.short ?? item.label) : item.label}
      detail={slim || size === "sm" ? undefined : item.detail}
      icon={item.icon}
      size={size}
      // The title screen mixes rows with and without a detail line, side by side and one under another: their labels
      // stay on one line
      align={slim || size === "sm" ? "center" : "top"}
      tone={slim ? "slate" : "chalk"}
      // The Garage stands for its Car panel
      chosen={slim && (item.panel === panel || (item.id === "garage" && panel === "car"))}
      marked={slim ? marked : undefined}
      expanded={item.panel ? item.panel === panel : undefined}
      href={item.href}
      onClick={item.run}
      badge={
        item.badge ? (
          <Badge tone="info" size="sm" className="group-focus:bg-lc-void group-focus:text-lc-volt">
            {item.badge}
          </Badge>
        ) : undefined
      }
    />
  );
  const drive = items.find((i) => i.id === "drive")!;

  const prompts: Prompt[] = [
    { action: "move", label: tp("move") },
    { action: "select", label: tp("select") },
    ...(rowResettable ? [RESET_ROW_PROMPT] : []),
    ...(panel ? [{ action: "back" as const, label: panelTitle ? tp("closePanel", { panel: panelTitle }) : tp("back") }] : []),
    { action: "tabs", label: tp("switchPanel") },
    // The online board turns its pages with the triggers (Z / C), the shoulders stay the panels
    ...(panel === "leaderboard" && props.leaderboardPanel?.remoteEnabled ? [{ action: "pages" as const, label: tp("page") }] : []),
    // A controller's Menu button has no key: shown with a pad only
    ...(mode === "pad" && (raceOpen || !panel) ? [{ action: "start" as const, label: raceOpen ? tp("startRace") : tp("drive") }] : []),
  ];
  const phonePrompts = prompts.filter((p) => p.action !== "move" && p.action !== "tabs");
  // What reloading the page for an update ends, if anything: a room, or a race joined
  const updateEnds = props.lobby
    ? t("updateLeavesRoom")
    : props.races?.entry.state === "joined" || props.races?.entry.state === "joining"
      ? t("updateLeavesRace")
      : undefined;

  // The scene's scrim, darkest behind the rail: a layer of its own under the menu (not the scrolling root's background),
  // so it never scrolls and can change by fading. A panel adds a second layer over the title screen's, darker behind
  // the sheet and lighter where the car is; the two composed match the panel view's scrim, so going in and out only
  // fades the second one (two gradients crossing would dip in the middle). The showroom fades both out. Mirrored right
  // to left, where the rail is on the right
  const showroomCamera = showroomOpen ? props.onShowroomCamera : undefined;
  const showroomNudge = props.onShowroomNudge;
  const showroomShown = Boolean(showroomCamera && showroomNudge);
  const scrim = (
    <div aria-hidden className="pointer-events-none fixed inset-0 z-(--z-lc-shell) rtl:-scale-x-100">
      <div
        data-state={showroomShown ? "exit" : "open"}
        className="lc-motion-fade absolute inset-0 bg-linear-to-r from-lc-void/97 via-lc-void/80 via-35% to-transparent to-70% max-lg:bg-lc-void/80 max-lg:bg-none"
      />
      <div
        data-state={panel && !showroomShown ? "open" : "exit"}
        className="lc-motion-fade absolute inset-0 bg-linear-to-r from-transparent via-lc-void/87 via-60% to-lc-void/40 max-lg:from-lc-void/85 max-lg:via-lc-void/50 max-lg:to-transparent"
      />
    </div>
  );

  // Back from the showroom, the menu comes up as its letterbox goes: it fades in from the rail's side. Only after the
  // showroom: the title's first paint never waits on it
  const wasShowroom = useRef(false);
  useLayoutEffect(() => {
    if (showroomShown) {
      wasShowroom.current = true;
      return;
    }
    if (!wasShowroom.current) return;
    wasShowroom.current = false;
    const run = arrive(rootRef.current?.firstElementChild as HTMLElement | null, { x: -16, duration: "base" });
    return () => run?.cancel();
  }, [showroomShown]);

  if (showroomCamera && showroomNudge) {
    return (
      <>
      {scrim}
      <Showroom
        carId={props.carId}
        onChangeCar={props.onChangeCar}
        selectedLivery={props.selectedLivery}
        onChangeLivery={props.onChangeLivery}
        lockedReason={carLocked ? t("carFixed") : undefined}
        allowedVehicles={lobbyCarRestriction?.allowedVehicles ?? null}
        pb={pb}
        trackName={track.name}
        onOpenCarBrowser={() => openPanel("car", { returnTo: "showroom" })}
        onDrive={onDrive}
        onClose={closeShowroom}
        onCamera={showroomCamera}
        onNudge={showroomNudge}
        panels={props.showroomPanels}
        onPanels={props.onShowroomPanels}
      />
      </>
    );
  }

  return (
    <>
    {scrim}
    <div
      ref={rootRef}
      // The account's questions (src/components/account/AccountDialogs.tsx) wait for this menu or Settings to be up
      data-title-menu=""
      // In a room or entered in an open race: a page reload for the account's save would drop it, so it waits
      data-in-room={props.lobby || props.races?.entry.state === "joined" ? "" : undefined}
      // The header sits where it is on the title screen and beside a panel alike (the same top, the same logo), so only
      // what is under it changes
      className={`lc-ui-zoom pointer-events-auto fixed inset-0 z-(--z-lc-shell) flex flex-col overflow-y-auto [scrollbar-gutter:stable_both-edges] pt-[max(1.75rem,env(safe-area-inset-top))] pr-[max(1.25rem,env(safe-area-inset-right))] pb-[max(1.25rem,env(safe-area-inset-bottom))] pl-[max(1.25rem,env(safe-area-inset-left))] sm:pr-[max(2.5rem,env(safe-area-inset-right))] sm:pl-[max(2.5rem,env(safe-area-inset-left))] short:pt-[max(1rem,env(safe-area-inset-top))] ${raceOpen ? "scroll-pb-24" : ""}`}
    >
      {/* The menu is not drawn while Settings is open over it (SettingsScreen marks <html data-settings-open>): its
          frosted panel and volt buttons glowed through Settings' scrim and cards. Its own scrim (the layer before it)
          stays, so the scene behind Settings is as dim as before. Hidden, not removed, it keeps its panel, scroll and
          the entry Settings hands the focus back to */}
      <div className="flex w-full flex-1 flex-col gap-5.5 in-data-[settings-open]:invisible in-data-[career-open]:invisible short:gap-4">
        <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
          <div className="flex min-w-0 flex-wrap items-center gap-x-5 gap-y-3">
            {/* The large lock-up on both screens; the small one where the height is short (a landscape phone) */}
            <span className="contents short:hidden">
              <LibreCorsaLogo variant="compact" size="md" />
            </span>
            <span className="hidden short:contents">
              <LibreCorsaLogo variant="compact" size="sm" />
            </span>
            {/* Beside the logo: who is driving now and how many have (gone with the online side) */}
            <LiveLine className="short:hidden" />
            {/* Not in a frame, which can't install (another site's frame shows no game at all: OfficialSiteGate) */}
            <InstallAppButton />
            {/* A newer build is out: from the title screen a reload loses nothing, unless it leaves a room or a race */}
            <UpdateReady endsSession={updateEnds} />
            {/* The desktop app's own update (the offline launcher): installed with a restart that keeps this window */}
            <LauncherUpdate endsSession={updateEnds} />
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-5 gap-y-2">
            <InputHint pad={pad} />
            {panel || !props.profile ? null : props.displayPanel ? (
              // A raised button, chalk on titanium: a ghost's slate label read as greyed out beside the input hint
              <Button
                variant="secondary"
                size="sm"
                // The name shown comes first, so saying it presses the button
                aria-label={t("editProfile", { name: props.profile.name })}
                onClick={() => props.onOpenSettings?.("profile")}
                icon={
                  <span
                    className="size-4 rounded-full inset-ring-2 inset-ring-white/25"
                    // The driver's own colour is data
                    style={{ background: props.profile.color }}
                  />
                }
              >
                <CutText className="max-w-[10rem] truncate" text={props.profile.name} />
              </Button>
            ) : (
              <span className="inline-flex items-center gap-2 text-lc-ui font-semibold text-lc-chalk">
                <span
                  aria-hidden
                  className="size-4 rounded-full"
                  // The driver's own colour is data
                  style={{ background: props.profile.color }}
                />
                {props.profile.name}
              </span>
            )}
          </div>
        </header>

        {/* The title screen and the panel view change in place: opening a panel goes in a step, closing comes back out;
            the header and footer stay. Nothing waits on it (the first paint plays nothing) */}
        <ScreenTransition
          id={panel ? "panels" : "title"}
          direction={panel ? "forward" : "back"}
          className="flex flex-1 flex-col"
          layerClassName="flex flex-1 flex-col"
        >
        {panel ? (
          /* Panel view: slim rail + the panel's sheet */
          <div className={`grid flex-1 grid-cols-1 items-start gap-5 lg:gap-7 ${PANEL_GRID}`}>
            {/* Below lg the rail would stack 13 rows above the panel: the panel takes the screen, Close goes back */}
            {/* The chosen fill glides to the next panel's entry for a press or the shoulder buttons (the cursor in the
                sheet), and lands at once where a key or the pad moved the cursor in the rail */}
            <MarkedRail
              chosen={panel === "car" ? "garage" : panel}
              itemsKey={items.map((i) => i.id).join("|")}
              className="flex flex-col gap-0.5 max-lg:hidden"
              data-nav-zone="rail"
              aria-label={t("mainMenu")}
            >
              {(marked) => (
                <>
                  <HeroAction id={drive.id} label={drive.label} onClick={drive.run!} size="slim" sound="start" />
                  {byId(["race", "career", "multiplayer", "challenge"]).map((item) => row(item, "md", true, marked))}
                  <div aria-hidden className="h-3" />
                  {byId(["circuit", "garage", "conditions", "leaderboard", "settings", "showroom"]).map((item) => row(item, "md", true, marked))}
                  <div aria-hidden className="h-3" />
                  {byId(["credits", "mods", "request", "support", "whatsNew"]).map((item) => row(item, "md", true, marked))}
                </>
              )}
            </MarkedRail>

            <section ref={panelRef} className="min-h-0 min-w-0 scroll-mt-4" data-nav-zone="panel" aria-label={panelTitle}>
              {/* Below lg (phones) the side menu is hidden while a panel is open: the way back to it, and to its
                  other entries (playtest: Multiplayer was not found from an open panel), is said plainly above the panel */}
              <Button variant="secondary" size="md" data-nav-skip="" icon={<Icon name="back" className="rtl:-scale-x-100" />} onClick={toMainMenu} className="mb-3 lg:hidden">
                {t("mainMenu")}
              </Button>
              {/* One sheet after another in the same column: the new one is there at once, the old fades over it. Each
                  takes its own width from the column's start, so the column itself never changes */}
              <ScreenTransition id={panel} direction={panelMove} index={railIndex(panel)} layerClassName="flex flex-col items-start">
                <PanelFrame
                  subtitle={panelSubtitle[panel]}
                  title={panelTitle}
                  onClose={closePanel}
                  className={panel === "multiplayer" && !props.lobby && !props.races ? MULTIPLAYER_ALONE : (SHEET_WIDTHS[panel] ?? SHEET_WIDTH)}
                >
                  {panel === "race" && props.onChangeRaceSetup ? (
                    <RaceSetupPanel
                      setup={raceSetup}
                      onChange={props.onChangeRaceSetup}
                      aiSkill={props.aiSkill}
                      onChangeAiSkill={props.onChangeAiSkill}
                      track={track}
                      conditionsLabel={
                        props.conditionsPanel
                          ? `${WEATHER_LABELS[props.conditionsPanel.conditions.weather].label} · ${TIME_OF_DAY_LABELS[props.conditionsPanel.conditions.timeOfDay]}`
                          : undefined
                      }
                      car={{ id: vehicle.id, quality: vehicle.quality, title: vehicle.title, badge: vehicle.badge, color: vehicleColor }}
                      playerCode={props.profile?.code}
                      playerColor={props.profile?.color}
                      autoGearbox={props.autoGearbox}
                      onOpenCircuit={() => openPanel("circuit", { returnTo: "race" })}
                      onOpenConditions={props.conditionsPanel ? () => openPanel("conditions", { returnTo: "race" }) : undefined}
                      onOpenGarage={() => openPanel("car", { returnTo: "race" })}
                      onStart={onRaceAi}
                    />
                  ) : null}
                  {panel === "circuit" ? (
                    <CircuitBrowser
                      trackId={trackId}
                      vehicleModel={props.vehicleModel}
                      modCar={pbModCar}
                      driverName={props.profile?.name ?? props.leaderboardPanel?.driverName}
                      boardVersion={props.leaderboardPanel?.boardVersion}
                      onSelect={
                        onSelectTrack
                          ? (id) => {
                              // The scene reloads: come back to the race setup or the room if that is where the player came from
                              const from = returnToRef.current;
                              const back: TitlePanel =
                                from === "race" && props.onChangeRaceSetup ? "race" : from === "multiplayer" ? "multiplayer" : "circuit";
                              resumeHere(back, back, id);
                              return onSelectTrack(id);
                            }
                          : undefined
                      }
                      library={props.library}
                    />
                  ) : null}
                  {panel === "conditions" && props.conditionsPanel ? (
                    <ConditionsPanel {...props.conditionsPanel} onOpenSettings={props.onOpenSettings} />
                  ) : null}
                  {panel === "car" ? (
                    <CarBrowser
                      carId={props.carId}
                      onChangeCar={(id) => {
                        props.onChangeCar(id);
                        // Picked from the race setup's Event card: back to the race with its new car
                        if (returnToRef.current === "race" && props.onChangeRaceSetup) openPanel("race", { way: "back" });
                        // From the showroom: back to it, with the new car on show; from the Garage, to its setup
                        if (returnToRef.current === "showroom") openShowroom();
                        if (returnToRef.current === "garage") backToGarage();
                      }}
                      selectedLivery={props.selectedLivery}
                      onChangeLivery={props.onChangeLivery}
                      library={props.library}
                      lockedReason={carLocked ? t("carFixed") : undefined}
                      lobbyRestriction={lobbyCarRestriction}
                      raceEntered={props.races?.entry.state === "joined" || props.races?.entry.state === "joining"}
                      onLeaveRace={props.races?.onLeave}
                      onLeaveWithCar={props.onLeaveWithCar}
                    />
                  ) : null}
                  {panel === "garage" ? (
                    <EngineersGarage
                      {...props}
                      // Change car opens the Car panel, which comes back here
                      onOpenCarBrowser={() => openPanel("car", { returnTo: "garage" })}
                    />
                  ) : null}
                  {panel === "multiplayer" ? (
                    <MultiplayerPanel
                      {...props}
                      onPickCircuit={onSelectTrack ? () => openPanel("circuit", { returnTo: "multiplayer" }) : undefined}
                    />
                  ) : null}
                  {panel === "challenge" && props.challengePanel ? (
                    <ChallengePanel
                      {...props.challengePanel}
                      onOpenBoard={
                        props.leaderboardPanel
                          ? (jumpTrackId, jumpVehicle) => {
                              setLeaderboardJump((prev) => ({ trackId: jumpTrackId, vehicle: jumpVehicle, seq: (prev?.seq ?? 0) + 1 }));
                              openPanel("leaderboard");
                            }
                          : undefined
                      }
                    />
                  ) : null}
                  {panel === "leaderboard" && props.leaderboardPanel ? (
                    <LeaderboardPanel {...props.leaderboardPanel} jumpTarget={leaderboardJump} />
                  ) : null}
                  {panel === "credits" ? <Credits /> : null}
                  {panel === "whatsNew" ? <WhatsNewPanel days={whatsNew.days} /> : null}
                  {panel === "mods" && modsHere ? <ModsPanel /> : null}
                  {panel === "request" ? (
                    // The frame above names it, with Close beside the name: the panel leaves out its own heading
                    <RequestPanel
                      context={feedbackContext}
                      facts={props.reportFacts ? () => props.reportFacts!(false) : undefined}
                      heading={false}
                    />
                  ) : null}
                </PanelFrame>
              </ScreenTransition>
            </section>
          </div>
        ) : (
          <div className="flex flex-1 flex-col gap-5.5 short:gap-4">
          {/* The retired Electron app only: it gets no fixes and its force feedback doesn't work. Above the menu in a narrow
              window, where the setup column wraps under the menu out of sight; from lg up beside Up next, below */}
          <RetiredAppNotice spot="title" className="max-w-[460px] lg:hidden" />
          {/* Title screen: the menu bottom-left, what Drive launches bottom-right (a div: the /play page's <main> holds it) */}
          <div className="flex flex-1 flex-wrap items-end justify-between gap-8 compact:items-start short:gap-5">
            {/* Landscape phones put the setup beside the actions instead of under them, so it all fits one screen */}
            <nav
              className="flex w-full max-w-[460px] flex-col gap-1 xl:max-w-[500px] short:grid short:max-w-none short:grid-cols-2 short:items-start short:gap-x-5"
              data-nav-zone="rail"
              aria-label={t("mainMenu")}
            >
              <div className="flex flex-col gap-1 phone:gap-0.5">
                <HeroAction id={drive.id} label={drive.label} detail={drive.detail} onClick={drive.run!} sound="start" />
                {byId(["race", "career", "multiplayer", "challenge"]).map((item) => row(item, "lg"))}
              </div>
              <div className="flex flex-col gap-3 pt-4 compact:pt-2 short:pt-0">
                <div className="grid grid-cols-1 gap-1 min-[360px]:grid-cols-2">
                  {byId(["circuit", "garage", "conditions", "leaderboard", "settings", "showroom"]).map((item) => row(item, "md"))}
                </div>
                <div className="flex flex-wrap items-center gap-x-0.5 gap-y-0.5 border-t border-lc-line pt-2.5 short:pt-1.5">
                  {byId(["credits", "mods", "request", "support", "whatsNew"]).map((item) => row(item, "sm"))}
                </div>
              </div>
            </nav>

            <div className="flex w-full max-w-[380px] flex-col gap-3">
            {/* Drawing on the CPU (hardware acceleration off in the browser): said here until it is closed */}
            <SoftwareRenderNotice spot="title" />
            <RetiredAppNotice spot="title" className="max-lg:hidden" />
            {props.supportCard ? (
              <SupportCard offer={props.supportCard} className="w-full" />
            ) : props.supportNote?.length ? (
              <SupportNote items={props.supportNote} onClose={props.onCloseSupportNote} onThanked={props.onSupportThanked} />
            ) : null}
            <Sheet role="region" aria-label={tn("region")} className="flex w-full flex-col gap-4 short:hidden">
              <div className="flex items-center gap-4">
                {map ? <TrackOutline map={map} thin className="h-[84px] w-[104px] shrink-0" /> : null}
                <div className="flex min-w-0 flex-col gap-1">
                  <CutText as="h2" className="lc-h3 line-clamp-3 text-balance" text={track.name} />
                  <p className="lc-hint m-0 line-clamp-2">{[track.layout, track.city].filter(Boolean).join(" · ")}</p>
                  <p className="lc-hint m-0">
                    <span className="lc-mono text-lc-fog">{lengthOf(track, units.speed)}</span>
                    {" · "}
                    {tn.rich("turns", { count: track.turns, n: (chunks) => <span className="lc-mono text-lc-fog">{chunks}</span> })}
                  </p>
                  <div className="pt-1">
                    <TrackQualityBadge track={track} size="sm" />
                  </div>
                </div>
              </div>
              <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-2.5 border-t border-lc-line pt-3.5">
                <dt className="lc-hint">{tn("car")}</dt>
                <dd className="m-0 flex min-w-0 items-center justify-end gap-2 text-lc-ui font-semibold">
                  <CarClassTag car={vehicle} size="sm" />
                  <span className="line-clamp-2 text-end">{vehicle.title}</span>
                </dd>
                {livery ? (
                  <>
                    <dt className="lc-hint">{tn("livery")}</dt>
                    <dd className="m-0 flex min-w-0 items-center justify-end gap-2 text-lc-ui font-semibold">
                      {skin ? (
                        <>
                          <span
                            aria-hidden
                            className="h-3 w-7 shrink-0 rounded-full"
                            // A livery's own swatch is data
                            style={{ background: carSkinSwatchBackground(skin) }}
                          />
                          <span className="line-clamp-2 text-end">{skin.name}</span>
                        </>
                      ) : vehicle.modelUrl ? (
                        <span className="truncate">{tn("factory")}</span>
                      ) : (
                        <>
                          <span
                            aria-hidden
                            className="h-3 w-7 shrink-0 rounded-full"
                            style={{
                              // A livery's own colours are data
                              background: `linear-gradient(135deg, ${livery.primary} 0 50%, ${livery.secondary} 50% 62%, ${livery.accent} 62% 100%)`,
                            }}
                          />
                          <span className="line-clamp-2 text-end">{livery.name}</span>
                        </>
                      )}
                    </dd>
                  </>
                ) : null}
                <dt className="lc-hint">{tn("assists")}</dt>
                <dd className="m-0 line-clamp-2 text-end text-lc-ui font-semibold">
                  {(() => {
                    // A class without ABS runs the middle preset on TC alone
                    const assists =
                      props.assistPreset === "semi_pro" && props.telemetry.liveTuner?.absAllowed === false
                        ? tn("assistsTcOnly")
                        : (assistLabels[props.assistPreset] ?? props.assistPreset);
                    return props.showRacingLine ? tn("withRacingLine", { assists }) : assists;
                  })()}
                </dd>
                {hudPreset ? (
                  <>
                    <dt className="lc-hint">{tn("hud")}</dt>
                    <dd className="m-0 line-clamp-2 text-end text-lc-ui font-semibold">{hudLayout(hudPreset).label}</dd>
                  </>
                ) : null}
                <dt className="lc-hint">{tn("personalBest")}</dt>
                <dd className="m-0 flex min-w-0 items-center justify-end gap-2 text-lc-ui font-semibold">
                  {pb ? (
                    <>
                      {/* Only a lap from before the current physics: it says so, as the Circuits cards do */}
                      {pb.legacyPhysics ? (
                        <span className="truncate text-lc-caption font-normal text-lc-slate">{tn("oldPhysics")}</span>
                      ) : null}
                      <span className={cx("lc-mono", pb.legacyPhysics && "text-lc-fog")}>{formatLapTime(pb.lapTimeMs)}</span>
                    </>
                  ) : (
                    <span className="text-lc-fog">{tn("noTimeYet")}</span>
                  )}
                </dd>
              </dl>
            </Sheet>
            </div>
          </div>
          </div>
        )}
        </ScreenTransition>

        {/* The prompts on the left (touch screens have no keys to show: they come back with a pad); on the right the links
            out of the game, each in a new tab, and the music's control */}
        <footer className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t border-lc-line pt-3">
          <div className={`min-w-0 ${mode === "pad" ? "" : "pointer-coarse:hidden"}`}>
            <ShellPrompts prompts={prompts} phonePrompts={phonePrompts} />
          </div>
          <div className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-x-6 gap-y-2">
            {/* Six links: closer together on a phone, and where a language's longer words still don't fit, they wrap */}
            <div className="flex min-w-0 flex-wrap items-center justify-end gap-x-4 gap-y-1 text-lc-ui-sm font-semibold sm:gap-x-5">
              {(
                [
                  // The press kit offers the other platforms' downloads: not in the App Store app
                  ...(APPLE_APP ? [] : ([["press", t("press"), withBasePath("/press")]] as const)),
                  ["privacy", t("privacy"), withBasePath("/privacy")],
                  ["terms", t("terms"), withBasePath("/terms")],
                  ["docs", t("docs"), DOCS_URL],
                  // Where players talk to each other: the subreddit's name is its label in every language
                  ["reddit", SUBREDDIT_NAME, SUBREDDIT_URL],
                  ["github", "GitHub", REPO_URL],
                ] as const
              ).map(([id, label, href]) => (
                <a key={id} data-bar-link={id} href={href} target="_blank" rel="noopener" className={BAR_LINK}>
                  {label}
                  <span className="sr-only"> {tcommon("newTab")}</span>
                </a>
              ))}
            </div>
            {musicShown ? (
              <TitleMusic
                nowPlaying={props.nowPlaying ?? null}
                musicMuted={props.musicMuted === true}
                onSkip={props.onSkipTrack}
                onToggleMute={props.onToggleMusicMute!}
              />
            ) : null}
          </div>
        </footer>
      </div>
    </div>
    </>
  );
};
