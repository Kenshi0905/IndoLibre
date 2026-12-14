"use client";

/*
 * Driver profile modal (GitHub #170): opened when clicking a driver name on a lap board. Shows the driver's name,
 * badges, Bayesian-shrunk rating, circuits/boards counts, open race record, and per-circuit best laps across current
 * boards in the same timing-table style as OnlineBoard. Free of the simulator so the home page can load it too.
 */
import React, { useEffect, useMemo, useState } from "react";
import { useTranslations } from "use-intl/react";
import type { VehicleModelId } from "@/types/f1";
import { fetchBadges, hasSupporterBadge, type DriverBadge } from "@/lib/net/awards";
import { driverNameKey, formatCount } from "@/lib/net/board-client";
import { fetchDriverProfile, lapBoardPercentile, type DriverProfile, type DriverProfileLap } from "@/lib/net/driver-profile";
import { fetchDriverRecord, type DriverRecord } from "@/lib/net/race-results";
import { lapReportUrl } from "@/lib/site";
import { formatLapTime, formatSectorTime } from "@/components/hud/hud-format";
import { Badge, type PaletteColor } from "@/components/ui/Badge";
import { IconButton } from "@/components/ui/Button";
import { DriverBadges } from "@/components/ui/DriverBadges";
import { EmptyState } from "@/components/ui/EmptyState";
import { Modal } from "@/components/ui/Modal";
import { Segmented } from "@/components/ui/Segmented";
import { Skeleton } from "@/components/ui/Skeleton";
import { Card, Well } from "@/components/ui/Surface";
import { PlayerTag } from "@/components/ui/badges/PlayerTag";
import { PositionBadge } from "@/components/ui/badges/PositionBadge";
import { Icon } from "@/components/ui/icons/Icon";
import { InputIcon } from "./InputIcon";
import { LapFlagIcons } from "./LapFlagIcons";
import { LapConditionBadges } from "./LapConditionBadges";
import { BoardError, BoardSkeleton } from "./board-table";
import { safetyGrade } from "@/lib/net/safety-rating";
import { Clipped } from "./Clipped";

export interface ProfileCarTag {
  label: string;
  color: PaletteColor;
}

export interface DriverProfileModalProps {
  /** Driver display name to inspect; null keeps the modal closed */
  driverName: string | null;
  onClose: () => void;
  /** True when the opened driver is the local player */
  isMe?: boolean;
  /** Human-readable circuit name for a track id */
  circuitName: (trackId: string) => string;
  /** Short name and class colour for a vehicle model */
  carTag: (vehicle: VehicleModelId) => ProfileCarTag;
  /** Badges already fetched by the board, to avoid initial pop-in */
  initialBadges?: readonly DriverBadge[];
  /** Jumps to a lap's circuit & car board when clicked inside the profile */
  onOpenBoard?: (trackId: string, vehicle: VehicleModelId) => void;
}

type SortMode = "rank" | "circuit" | "recent";

const TH = "lc-lbl px-2 pb-2 text-start font-semibold whitespace-nowrap";
const SECTOR = "hidden text-end @2xl:table-cell";

export interface DriverProfileBodyProps {
  profile: DriverProfile | null;
  record: DriverRecord | null;
  loading: boolean;
  error: boolean;
  circuitName: (trackId: string) => string;
  carTag: (vehicle: VehicleModelId) => ProfileCarTag;
  onRetry: () => void;
  onOpenBoard?: (trackId: string, vehicle: VehicleModelId) => void;
  /** A link reporting the lap as a GitHub issue (site.ts `lapReportUrl`); absent on the player's own profile */
  reportUrl?: (lap: DriverProfileLap) => string;
}

/**
 * Pure body of the driver profile modal (exported separately so headless checks can render every state without a DOM
 * portal). No eyebrow headers: stat tiles lead with the figure and explain it underneath.
 */
export const DriverProfileBody: React.FC<DriverProfileBodyProps> = ({
  profile,
  record,
  loading,
  error,
  circuitName,
  carTag,
  onRetry,
  onOpenBoard,
  reportUrl,
}) => {
  const tx = useTranslations("board.profile");
  const tt = useTranslations("board.table");
  const [sort, setSort] = useState<SortMode>("rank");

  const sortedLaps = useMemo<DriverProfileLap[]>(() => {
    if (!profile) return [];
    const list = [...profile.laps];
    if (sort === "circuit") {
      list.sort(
        (a, b) =>
          circuitName(a.trackId).localeCompare(circuitName(b.trackId)) ||
          a.position - b.position ||
          a.lapTimeMs - b.lapTimeMs,
      );
    } else if (sort === "recent") {
      list.sort((a, b) => b.recordedAt - a.recordedAt || a.position - b.position);
    } else {
      list.sort(
        (a, b) =>
          lapBoardPercentile(b.position, b.boardSize) - lapBoardPercentile(a.position, a.boardSize) ||
          a.position - b.position ||
          b.boardSize - a.boardSize ||
          circuitName(a.trackId).localeCompare(circuitName(b.trackId)),
      );
    }
    return list;
  }, [profile, sort, circuitName]);

  if (loading && !profile) {
    return (
      <>
        <div role="status" aria-busy="true" aria-label={tx("loadingStats")} className="grid grid-cols-3 gap-2.5 phone:gap-2">
          {[0, 1, 2].map((i) => (
            <Well key={i} className="flex flex-col gap-2 px-4 py-3 phone:px-3 phone:py-2.5">
              <Skeleton shape="line" className="h-7 w-16" />
              <Skeleton shape="line" className="h-3 w-14" />
            </Well>
          ))}
        </div>
        <Card title={tx("bestLaps")} bodyClassName="gap-2">
          <BoardSkeleton rows={5} label={tx("loadingBestLaps")} />
        </Card>
      </>
    );
  }

  if (error && !profile) {
    return (
      <Card title={tx("driverStats")}>
        <BoardError onRetry={onRetry}>{tx("loadFailed")}</BoardError>
      </Card>
    );
  }

  if (!profile) return null;

  return (
    <>
      {error ? (
        <p role="alert" className="m-0 flex items-center gap-2 text-lc-ui-sm font-medium text-lc-caution">
          <Icon name="warning" />
          {tx("refreshFailed")}
        </p>
      ) : null}

      {/* Headline figures: value first, plain sentence-case label below */}
      <div className="grid grid-cols-3 gap-2.5 phone:gap-2">
        <Well
          className="flex min-w-0 flex-col gap-1 px-4 py-3 phone:px-3 phone:py-2.5"
          title={tx("ratingTitle")}
        >
          {/* ui-allow: text-arbitrary a figure sized as a stat value; the text roles stop at 14 px */}
          <span className="lc-data text-[28px] leading-none text-lc-chalk phone:text-[22px]">
            {profile.rating !== null ? profile.rating.toFixed(1) : "–"}
            {profile.rating !== null ? <span className="sr-only"> {tx("outOf100")}</span> : null}
          </span>
          <span className="lc-hint truncate">{tx("rating")}</span>
        </Well>
        <Well className="flex min-w-0 flex-col gap-1 px-4 py-3 phone:px-3 phone:py-2.5">
          {/* ui-allow: text-arbitrary a figure sized as a stat value; the text roles stop at 14 px */}
          <span className="lc-data text-[28px] leading-none text-lc-chalk phone:text-[22px]">
            {formatCount(profile.circuitsDriven)}
          </span>
          <span className="lc-hint truncate">{tx("circuits", { count: profile.circuitsDriven })}</span>
        </Well>
        <Well className="flex min-w-0 flex-col gap-1 px-4 py-3 phone:px-3 phone:py-2.5">
          {/* ui-allow: text-arbitrary a figure sized as a stat value; the text roles stop at 14 px */}
          <span className="lc-data text-[28px] leading-none text-lc-chalk phone:text-[22px]">
            {formatCount(profile.boardsEntered)}
          </span>
          <span className="lc-hint truncate">{tx("boards", { count: profile.boardsEntered })}</span>
        </Well>
      </div>

      {/* Open races record from /api/drivers/record */}
      {record !== null ? (
        <Card title={tx("openRaces")} bodyClassName="gap-2.5">
          {record.starts === 0 ? (
            <p className="lc-hint m-0">{tx("noOpenRaces")}</p>
          ) : (
            <div className="grid grid-cols-4 gap-2.5 phone:grid-cols-2 phone:gap-2">
              <Well className="flex min-w-0 flex-col gap-1 px-3.5 py-2.5 phone:px-3">
                {/* ui-allow: text-arbitrary a figure sized as a stat value; the text roles stop at 14 px */}
                <span className="lc-data text-[20px] leading-none text-lc-chalk">{formatCount(record.starts)}</span>
                <span className="lc-hint truncate">{tx("races", { count: record.starts })}</span>
              </Well>
              <Well className="flex min-w-0 flex-col gap-1 px-3.5 py-2.5 phone:px-3">
                {/* ui-allow: text-arbitrary a figure sized as a stat value; the text roles stop at 14 px */}
                <span className="lc-data text-[20px] leading-none text-lc-chalk">{formatCount(record.wins)}</span>
                <span className="lc-hint truncate">{tx("wins", { count: record.wins })}</span>
              </Well>
              <Well className="flex min-w-0 flex-col gap-1 px-3.5 py-2.5 phone:px-3">
                {/* ui-allow: text-arbitrary a figure sized as a stat value; the text roles stop at 14 px */}
                <span className="lc-data text-[20px] leading-none text-lc-chalk">{formatCount(record.podiums)}</span>
                <span className="lc-hint truncate">{tx("podiums", { count: record.podiums })}</span>
              </Well>
              <Well className="flex min-w-0 flex-col gap-1 px-3.5 py-2.5 phone:px-3">
                {/* ui-allow: text-arbitrary a figure sized as a stat value; the text roles stop at 14 px */}
                <span className="lc-data text-[20px] leading-none text-lc-chalk">
                  {record.bestFinish !== null ? `P${formatCount(record.bestFinish)}` : "–"}
                </span>
                <span className="lc-hint truncate">{tx("bestFinish")}</span>
              </Well>
            </div>
          )}
          {record.safety ? (
            <p className="lc-hint m-0" title={tx("safetyTitle")}>
              {tx("safety", { grade: safetyGrade(record.safety.sr), rating: record.safety.sr.toFixed(1), count: record.safety.races })}
            </p>
          ) : null}
        </Card>
      ) : null}

      {/* Per-circuit best laps */}
      <Card
        title={tx("bestLaps")}
        description={
          profile.laps.length > 0
            ? tx("bestLapsNote")
            : undefined
        }
        action={
          profile.laps.length > 1 ? (
            <Segmented
              aria-label={tx("sortLabel")}
              size="sm"
              value={sort}
              onChange={setSort}
              options={[
                { id: "rank", label: tx("sortRank") },
                { id: "circuit", label: tx("sortCircuit") },
                { id: "recent", label: tx("sortRecent") },
              ]}
            />
          ) : undefined
        }
        bodyClassName="gap-2"
      >
        {sortedLaps.length === 0 ? (
          <EmptyState icon={<Icon name="lapTimes" />}>{tx("noLaps")}</EmptyState>
        ) : (
          <div className="@container min-w-0">
            <table className="w-full border-collapse" aria-label={tx("tableLabel", { name: profile.name })}>
              <thead>
                <tr className="border-b border-lc-line">
                  <th scope="col" className={`${TH} w-24 phone:w-16`}>
                    {tt("pos")}
                  </th>
                  <th scope="col" className={`${TH} w-full`}>
                    {tx("colCircuit")}
                  </th>
                  <th scope="col" className={`${TH} text-end`}>
                    {tt("lap")}
                  </th>
                  <th scope="col" className={`${TH} ${SECTOR}`}>
                    {tt("sector", { n: 1 })}
                  </th>
                  <th scope="col" className={`${TH} ${SECTOR}`}>
                    {tt("sector", { n: 2 })}
                  </th>
                  <th scope="col" className={`${TH} ${SECTOR}`}>
                    {tt("sector", { n: 3 })}
                  </th>
                  {reportUrl ? (
                    <th scope="col" className="w-0 p-0">
                      <span className="sr-only">{tx("colReport")}</span>
                    </th>
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {sortedLaps.map((lap) => {
                  const trackLabel = circuitName(lap.trackId);
                  const tag = carTag(lap.vehicle);
                  const fastest = lap.position === 1;
                  return (
                    <tr key={`${lap.trackId}-${lap.vehicle}-${lap.id}`} className="h-13 border-b border-white/5 last:border-b-0">
                      <td className="px-2 py-1.5">
                        <span className="flex flex-col items-start gap-0.5 @sm:flex-row @sm:items-center @sm:gap-1.5">
                          <PositionBadge position={lap.position} size="sm" className="min-w-10" />
                          <span className="lc-mono text-lc-micro text-lc-slate whitespace-nowrap">
                            {tx("ofBoard", { total: formatCount(lap.boardSize) })}
                          </span>
                        </span>
                      </td>
                      <td className="max-w-0 px-2 py-1.5">
                        <span className="flex min-w-0 items-center gap-1.5">
                          {onOpenBoard ? (
                            <button
                              type="button"
                              onClick={() => onOpenBoard(lap.trackId, lap.vehicle)}
                              title={tx("openBoard", { circuit: trackLabel, car: tag.label })}
                              className="min-w-0 cursor-pointer truncate rounded-lc-nub border-0 bg-transparent px-1 -mx-1 py-0.5 text-start text-lc-ui font-semibold text-lc-chalk decoration-lc-slate/70 underline-offset-4 transition-colors duration-lc-fast ease-lc hover:underline"
                            >
                              {trackLabel}
                            </button>
                          ) : (
                            <span className="min-w-0 truncate text-lc-ui font-semibold text-lc-chalk" title={trackLabel}>
                              {trackLabel}
                            </span>
                          )}
                        </span>
                        <span className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
                          <Badge tone={{ color: tag.color }} size="sm" className="max-w-[9.5rem] truncate">
                            {tag.label}
                          </Badge>
                          <InputIcon input={lap.conditions.input} className="text-lc-fog" />
                          <LapFlagIcons damage={lap.conditions.damage} className="text-lc-fog" />
                          <LapConditionBadges
                            assists={lap.conditions.assists}
                            realism={lap.conditions.realism}
                            surface={lap.conditions.surface}
                          />
                          <span className="lc-hint hidden @md:inline" title={new Date(lap.recordedAt).toLocaleString()}>
                            {new Date(lap.recordedAt).toLocaleDateString()}
                          </span>
                        </span>
                      </td>
                      <td className="px-2 text-end">
                        <span
                          // ui-allow: text-arbitrary a figure sized as a stat value; the text roles stop at 14 px
                          className={`lc-mono text-[15px] font-bold whitespace-nowrap phone:text-lc-ui ${
                            fastest ? "text-lc-best underline decoration-2 underline-offset-4" : "text-lc-chalk"
                          }`}
                          title={fastest ? tt("fastestHere") : undefined}
                        >
                          {formatLapTime(lap.lapTimeMs)}
                          {fastest ? <span className="sr-only"> {tt("fastest")}</span> : null}
                        </span>
                      </td>
                      {[0, 1, 2].map((k) => (
                        <td key={k} className={`px-2 ${SECTOR}`}>
                          {lap.sectorTimesMs[k] > 0 ? (
                            <span className="lc-mono text-lc-ui-sm font-bold whitespace-nowrap text-lc-fog">
                              {formatSectorTime(lap.sectorTimesMs[k])}
                            </span>
                          ) : null}
                        </td>
                      ))}
                      {reportUrl ? (
                        <td className="w-0 py-1.5 ps-1 pe-0 text-end">
                          <IconButton
                            size="sm"
                            variant="ghost"
                            icon={<Icon name="report" />}
                            href={reportUrl(lap)}
                            aria-label={tx("reportLabel", { name: profile.name, circuit: trackLabel, car: tag.label })}
                            title={tx("report")}
                            className="text-lc-slate"
                          />
                        </td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
};

export const DriverProfileModal: React.FC<DriverProfileModalProps> = ({
  driverName,
  onClose,
  isMe = false,
  circuitName,
  carTag,
  initialBadges,
  onOpenBoard,
}) => {
  const tx = useTranslations("board.profile");
  const open = Boolean(driverName && driverName.trim());
  const targetKey = driverName ? driverNameKey(driverName) : "";
  const [refresh, setRefresh] = useState<{ key: string; seq: number }>({ key: "", seq: 0 });
  const reload = refresh.key === targetKey ? refresh.seq : 0;
  const triggerRefresh = () => setRefresh((r) => ({ key: targetKey, seq: r.key === targetKey ? r.seq + 1 : 1 }));
  const [state, setState] = useState<{
    key: string;
    reload: number;
    profile: DriverProfile | null;
    record: DriverRecord | null;
    badges: DriverBadge[];
    error: boolean;
  } | null>(null);

  useEffect(() => {
    if (!open || !driverName) return;
    let live = true;
    const fresh = reload > 0;
    void Promise.all([
      fetchDriverProfile(driverName, { fresh }).catch(() => null),
      fetchDriverRecord(driverName).catch(() => null),
      fetchBadges([driverName]).catch((): Record<string, DriverBadge[]> => ({})),
    ]).then(([profile, record, badgeMap]) => {
      if (!live) return;
      const driverBadges = Object.hasOwn(badgeMap, targetKey) ? badgeMap[targetKey] : [];
      setState((prev) => {
        const sameDriver = prev && prev.key === targetKey;
        return {
          key: targetKey,
          reload,
          profile: profile ?? (sameDriver ? prev.profile : null),
          record: record ?? (sameDriver ? prev.record : null),
          badges: driverBadges.length > 0 ? driverBadges : sameDriver ? prev.badges : [],
          error: profile === null,
        };
      });
    });
    return () => {
      live = false;
    };
  }, [open, driverName, targetKey, reload]);

  const same = state !== null && state.key === targetKey;
  const settled = same && state.reload === reload;
  const loading = open && !settled;
  const profile = same ? state.profile : null;
  const record = same ? state.record : null;
  const error = settled && Boolean(state?.error);
  const badges = same && state.badges.length > 0 ? state.badges : (initialBadges ?? []);
  const displayName = profile && profile.boardsEntered > 0 ? profile.name : (driverName?.trim() ?? "");
  const code = profile?.code ?? null;

  const reportUrl =
    !isMe && profile
      ? (lap: DriverProfileLap) =>
          lapReportUrl({
            driver: profile.name,
            circuit: circuitName(lap.trackId),
            car: carTag(lap.vehicle).label,
            lapTime: formatLapTime(lap.lapTimeMs),
            lapId: lap.id,
          })
      : undefined;

  const handleOpenBoard = onOpenBoard
    ? (trackId: string, vehicle: VehicleModelId) => {
        onOpenBoard(trackId, vehicle);
        onClose();
      }
    : undefined;

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      ariaLabel={displayName ? tx("ariaNamed", { name: displayName }) : tx("aria")}
      // ui-allow: text-arbitrary a display heading stepped down for a short screen or a long name
      titleClassName="text-[24px] leading-tight font-bold text-lc-chalk phone:text-[20px]"
      title={
        <span className="flex min-w-0 items-center gap-2.5">
          {code ? (
            <span className="lc-mono shrink-0 text-lc-ui font-bold tracking-[0.08em] text-lc-slate">{code.slice(0, 3)}</span>
          ) : null}
          <Clipped dir="auto" text={displayName} className={`min-w-0 truncate ${hasSupporterBadge(badges) ? "text-lc-green" : ""}`} />
          {isMe ? <PlayerTag size="sm" /> : null}
        </span>
      }
      subtitle={
        badges.length > 0 ? (
          <DriverBadges
            badges={badges}
            context={{ scope: "all" }}
            driverName={displayName}
            circuitName={circuitName}
            onOpenBoard={handleOpenBoard}
          />
        ) : undefined
      }
      headerAction={
        <IconButton
          size="sm"
          variant="ghost"
          icon={<Icon name="refresh" />}
          aria-label={tx("refreshLabel")}
          title={tx("refresh")}
          disabled={loading}
          aria-busy={loading || undefined}
          onClick={triggerRefresh}
        />
      }
    >
      <DriverProfileBody
        profile={profile}
        record={record}
        loading={loading}
        error={error}
        circuitName={circuitName}
        carTag={carTag}
        onRetry={triggerRefresh}
        onOpenBoard={handleOpenBoard}
        reportUrl={reportUrl}
      />
    </Modal>
  );
};
