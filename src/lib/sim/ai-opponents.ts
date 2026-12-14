/**
 * AI opponents: full-physics LC26 cars driven by the racing-line AI, with a standing start behind
 * the five start lights, traffic awareness (follow or pass on the free side, give room alongside),
 * simple car-to-car contact and live race standings.
 *
 * The player's car (the LC26 or the f12026-car) is passed in so that it takes part in the start
 * procedure, contact and order; it is stepped by the caller (the field only steps its AI cars).
 */
import { steerAngleOf, wheelRpmOf } from './car-pose';
import { AI_DRIVERS, aiRaceCodes, type AiDriverDef } from './ai-drivers';
import { asFieldCar, RoomRemoteSim } from './room-remote-car';
import * as THREE from 'three';
import { F1Physics2026 } from '@/lib/f1-physics-2026';
import { LC25_CAR_CONFIG } from '@/lib/sim/f12025-car/Lc25Config';
import { createTrackSampleBuffer, DEFAULT_TRACK_ID, planCheckFor, type BuiltTrackData } from '@/lib/track-data';
import { resolveCarToCarObbCollision, type RigidBodyCollisionCar } from '@/lib/sim/track-evolution';
import { TrackEnvironment } from '@/lib/sim/track-environment';
import { AI_PIT_MOVE_OVER_M, AI_PIT_TAKEOVER_BEFORE_M, AiPitRun, lanePassesLine, ownStopWanted, pitBoxIndex, plannedStopLaps, type AiPitOrder } from '@/lib/sim/pit/ai-pit';
import { repairS } from '@/lib/sim/pit/pit-stop';
import { AiWeatherTyres } from '@/lib/sim/pit/ai-weather-tyres';
import type { PitLaneModel } from '@/lib/sim/pit/pit-lane';
import { text as tx } from '@/lib/text';
import { aiLineOffsetM, computeSpeedProfile, createLc26ProfileCarModel, withPlanningGrip } from '@/lib/sim/speed-profile';
import { RacingLineDriver } from '@/lib/sim/ai-mpc';
import { fillWheelFx } from '@/lib/sim/tyre-slide-fx';
import {
  AI_SKILL_DEFAULT,
  AiTrackTuning,
  aiSkillModifiers,
  buildTargetSpeedProfile,
  cornerSections,
  decelEnvelope,
  gaussian,
  hashString,
  inSection,
  resolveAiTuning,
  seededRng,
  type AiClassId,
  type AiSkillModifiers,
  type AiTuningLibrary,
  type TrackSection,
} from '@/lib/sim/ai-tuning';
import { AI_TUNING_LIBRARY } from '@/lib/sim/ai-tuning-data';
import { AiSectionLearner, loadLearnedCorners, saveLearnedCorners, type LearnedCorner } from '@/lib/sim/ai-learning';
import type { InterpolatedPeerState } from '@/lib/sim/multiplayer-sync';
import type { SimulatorCar } from '@/lib/sim/simulator-car';
import { rollingFormationStep } from '@/lib/sim/race-start';
import { carAheadOnRoad, earnedAtDetection, WetDrsLockout, type OvertakingRaceControl } from '@/lib/sim/overtaking-rules';
import { requiresTwoDryCompounds, twoDryCompoundRuleSatisfied } from '@/lib/sim/race-rules';
import { isRearFlapAllowedInWet } from '@/lib/sim/wet-tyres';
import type { DnfReason, RaceStatus, RacingLineId, TireCompound, TrackSamplePoint, VehicleModelId } from '@/types/f1';
import { AiCarControl, aiControlTraits, KNOCK_LATERAL_MS, KNOCK_WALL_MS, KNOCK_YAW_RADS, type AiControlCarState } from '@/lib/sim/ai-car-control';
import { CarDamage, worldToCarLocal, type CarDamageSnapshot, type DamageLevel, type DamageReport } from '@/lib/sim/car-damage';
import {
  brakingDistanceM,
  canStartDefenseMove,
  chooseAiErsIntent,
  chooseAttackSide,
  chooseDefenseTarget,
  coldTyrePlanShare,
  hazardGapLine,
  hazardHalfWidthM,
  type HazardSpan,
  inYellowZone,
  isHazardSpeed,
  mistakeModifiersAt,
  overlapNow,
  ownsCorner,
  passFeasible,
  pressureFactor,
  RacecraftMemory,
  racecraftStyleFor,
  rollPressureMistake,
  SessionCalmTracker,
  shouldStartSwitchback,
  switchbackTarget,
  tightCorridorFactor,
  travelM,
  type AiMistakeEvent,
  type AiMistakeKind,
} from '@/lib/sim/ai-racecraft';
import { RaceIncidents } from '@/lib/sim/race-incidents';
import { YellowPassJudge, type PassCar, type YellowLevel } from '@/lib/sim/yellow-passes';
import { BlueFlagJudge, blueFlagYieldTarget, type BlueFlagCar } from '@/lib/sim/blue-flags';
import { VSC_MAX_SPEED_MS, VSC_PACE_SHARE, VscController, vscReferenceSpeedMs } from '@/lib/sim/vsc';
import { ownPaceFor, ownSpeedAt, type OwnPace } from '@/lib/sim/own-pace';
import { finalLapsAt, raceTimeLimitS, TIMED_RACE_MAX_LAPS, timedRaceLapEstimate } from '@/lib/sim/race-length';
import { leadInLaps, raceFuelLaps, raceFuelNeedKg, type RaceFuelLap, type RaceFuelLoad } from '@/lib/sim/race-fuel';
import type { PenaltyReason } from '@/lib/sim/penalty-ledger';
import { aiQualifyingMs, qualifyingOrder, type QualifyingGridInput, type QualifyingResult } from '@/lib/sim/qualifying';
import { aiTrackFor, gridIndex, sampleGrid, type AiTrack } from '@/lib/sim/ai/ai-track';
import { buildSideLanes, type SideLanes } from '@/lib/sim/ai/side-lanes';
import { carLimitsFor, GGV_TABLES, type CarLimits } from '@/lib/sim/ai/ggv';
import { biasAccelMs2, ownCornerK, stepBias } from '@/lib/sim/ai/plan-bias';
import { tracksOwnPlanChecks } from '@/lib/sim/ai/plan-tracking';
import { drivePlanJob, driveLineOf, makeDrivePlan, type AiDrivePlan, type DriveLine } from '@/lib/sim/ai/drive-plan';
import { planCost } from '@/lib/sim/ai/speed-plan';
import { DEFAULT_PLANNER_WEIGHTS, PLAN_DT, PLAN_STEPS, planLocal, type PlannerResult, type PredictedCar } from '@/lib/sim/ai/local-planner';
import type { AiGridOrder, PlayerGridSlot } from '@/lib/sim/race-setup';
import type { AiRace, FieldCarRestorePose, RaceDriverLabel } from '@/lib/sim/ai-race';
import { F12026_CAR_CONFIG } from '@/lib/sim/f12026-car/F12026CarConfig';
import { AMG_GT3_CONFIG } from '@/lib/sim/gt3/AmgGt3Config';
import { LC_GT3_CONFIG } from '@/lib/sim/gt3/LcGt3Config';
import { BMW_M6_GT3_CONFIG } from '@/lib/sim/gt3/BmwM6Gt3Config';
import { MX5_GT4_CONFIG } from '@/lib/sim/gt3/Mx5Gt4Config';
import { ASTON_VANTAGE_GTE_CONFIG } from '@/lib/sim/gt3/AstonVantageGteConfig';
import { PORSCHE_911_RSR_CONFIG } from '@/lib/sim/gt3/Porsche911RsrConfig';
import { FERRARI_488_GTE_CONFIG } from '@/lib/sim/gt3/Ferrari488GteConfig';
import { NISSAN_GTR_GT1_CONFIG } from '@/lib/sim/gt3/NissanGtrGt1Config';
import { SUZUKI_LIANA_CONFIG } from '@/lib/sim/road/SuzukiLianaConfig';
import { MTR_496R_CONFIG } from '@/lib/sim/proto/Mtr496rConfig';
import { ZONDA_C12R_CONFIG } from '@/lib/sim/proto/ZondaC12rConfig';
import { LIGIER_JSP4_CONFIG } from '@/lib/sim/proto/LigierJsp4Config';
import { AUDI_R8_HIT_CONFIG } from '@/lib/sim/proto/AudiR8HitConfig';
import { ORECA_07_CONFIG } from '@/lib/sim/proto/Oreca07Config';
import { VANWALL_680_CONFIG } from '@/lib/sim/proto/Vanwall680Config';
import { LC_LMDH_CONFIG } from '@/lib/sim/proto/LcLmdhConfig';
import { NISSAN_R33_CONFIG } from '@/lib/sim/classic/NissanR33Config';
import { NISSAN_R32_CONFIG } from '@/lib/sim/classic/NissanR32Config';
import { BMW_M1_PROCAR_CONFIG } from '@/lib/sim/classic/BmwM1ProcarConfig';
import { CHAPARRAL_2D_67_CONFIG, CHAPARRAL_2D_CONFIG } from '@/lib/sim/classic/Chaparral2dConfig';
import { PORSCHE_934_RSR_CONFIG } from '@/lib/sim/classic/Porsche934RsrConfig';
import { COPA_MONTANA_CONFIG } from '@/lib/sim/stock/CopaMontanaConfig';
import { F12007_CONFIG } from '@/lib/sim/f1-2007/F12007Config';
import { CAT04_CONFIG } from '@/lib/sim/fs/Cat04Config';
import { KA100_KART_CONFIG } from '@/lib/sim/kart/Ka100Config';
import { VW_SCIROCCO_CONFIG } from '@/lib/sim/road/VwSciroccoConfig';
import { LC26_TUNED_CONFIG } from '@/lib/sim/f12026-car/Lc26Tune';
import type { CarPhysicsConfig } from '@/lib/sim/f12026-car/F12026CarConfig';
import { contactBoxOfConfig } from '@/lib/sim/f12026-car/body-outline';
import { AI_LITE_LEVERS } from '@/lib/sim/f12026-car/VehiclePhysics';
import { DEFAULT_CONTACT_BOX, type ContactBox } from '@/lib/sim/contact-box';
import {
  classificationClosed,
  classifiedTimeS,
  classify,
  timedCloseS,
  GapTimer,
  LapClock,
  lapPositionM,
  PlayerSplits,
  raceOrder,
  SplitTimer,
  type RacerProgress,
  wrapHalf,
} from '@/lib/sim/race-session';

const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);
const EMPTY_AI_INPUTS = Object.freeze({});

/**
 * An AI car on the grid of a race: off a qualifying tyre (`SimulatorCar.qualifyingCompound`, a lap or two of grip) and
 * onto the next dry compound its data fills
 */
function offQualifyingTyres(sim: SimulatorCar): void {
  const q = sim.qualifyingCompound;
  if (!q || sim.tireCompound !== q) return;
  const slots = sim.tyreCompounds ?? [];
  const next = slots[slots.indexOf(q) + 1];
  if (next && next !== 'intermediate' && next !== 'wet') sim.tireCompound = next;
}
const _aiSampleBuf = createTrackSampleBuffer();
/**
 * Samples read at once and dropped, one buffer per use so none overwrites a sample another still reads: planTraffic's
 * look-aheads, the path check, headings across the road, world velocities across it, and the learner and flag judges
 */
const _aiAheadBuf = createTrackSampleBuffer();
const _aiPathBuf = createTrackSampleBuffer();
const _aiHeadingBuf = createTrackSampleBuffer();
const _aiLateralBuf = createTrackSampleBuffer();
const _aiJudgeBuf = createTrackSampleBuffer();

// The drivers (a table the lobby reads too, without the field): ai-drivers.ts
export { AI_DRIVERS, AI_RESERVE_DRIVERS, aiDriversFor, aiRaceCodes, type AiDriverDef } from './ai-drivers';

/** The player's car in the field: its code (the field's key for it) and, without a driver of their own, what it shows */
const PLAYER_CODE = 'YOU';
const PLAYER_COLOR = '#E10600';
/**
 * Cars on a drive plan that defend within `planDefendReachM` of their line all the way to the corner, besides those that
 * track plans their own way. With the tow their attackers come up to them at the end of every long straight, and a GT3
 * covering the inside 4-6 m off its line held there to the braking zone, swept back across through the corner, apexed
 * early and ran off the exit (Istanbul T9: 6 of 9 offs, the same cars lap after lap; none in 16 races without the tow).
 * 16 races each at Spielberg and Istanbul Park, with the tow: GT3 offs 77 -> 38 (42 before the tow), LC26 offs 164 -> 20
 * and AI-v-AI contacts 87 -> 23. Other planned cars were not measured with it, so they keep the old rule.
 */
const PLAN_DEFEND_IDS = new Set(['amg-gt3', 'lc26']);
const defendsOnPlanLine = (vehicleId: string): boolean => tracksOwnPlanChecks(vehicleId) || PLAN_DEFEND_IDS.has(vehicleId);

/**
 * Car footprint the racecraft keeps its spacing by (m): length, width. Contact itself uses each car's own box
 * (`SimulatorCar.contactBox`)
 */
const CAR_LEN_M = 5.0;
const CAR_WID_M = 1.95;
/** Lateral spacing a passing car keeps from the car it passes (m) */
const PASS_SPACING_M = 2.5;
/**
 * Centre spacing two cars side by side keep (m): a car's width and ~0.9 m of air. At the passing spacing they ran
 * ~0.4 m apart, and with a few degrees of yaw between them the boxes rubbed for seconds
 */
const ALONGSIDE_SPACING_M = 2.9;

/**
 * The racecraft's tunable knobs (scripts/ai/tune-racecraft.ts searches them in headless races). The defaults are the
 * values the field races with.
 */
export interface RacecraftParams {
  /** Lateral spacing a passing car aims for beside the car it passes (m, at the shipped caution) */
  passSpacingM: number;
  /** Centre spacing two cars side by side keep (m) */
  alongsideSpacingM: number;
  /** A pass is set up within this many seconds of the car ahead (plus a closing-speed term) */
  reactGapS: number;
  /** Pull out of the tow this far behind (m) plus this many seconds of the closing speed */
  pullOutBaseM: number;
  pullOutClosingS: number;
  /** Extra pace once alongside in a pass (share, × 1 + aggression) */
  attackPush: number;
  /** How much harder than the car ahead a follower may brake (m/s²), and the distance its braking lead fades over (m) */
  followRelAccel: number;
  followFadeM: number;
  /** Corner speed given away per unit of front downforce lost in the wake (planned cars) */
  dirtyAirMargin: number;
  /** Local planner weights (when it is on) */
  plannerIntent: number;
  plannerLine: number;
  plannerProximity: number;
  plannerConsistency: number;
  /** Defending: a car this far behind (m) and closing by more than this (m/s) is an attacker */
  defendLookM: number;
  defendClosingMs: number;
  /** How far across a defensive move goes (m, × the driver's defend), and the room it needs to the attacker: half a
   * car length plus this many seconds of the closing speed */
  defendReachM: number;
  defendRoomS: number;
  /** Off the start an AI keeps its grid lane until a corner comes into view, or this far into the race at most (m) */
  startLaneMaxM: number;
  /**
   * Side by side into a corner, the room for the other car may take the car this much further off its line than the
   * corner otherwise lets it go (m; 0: the corner's reach is the limit, so a car that stays put is turned in on)
   */
  alongsideReachM: number;
  /**
   * Side by side with less than a car's width of room left on our side (the corner's reach or the road's edge used up)
   * and not clearly ahead: lift and drop in behind (1), or only when the road's edge is the limit (0)
   */
  squeezeYield: number;
  /**
   * How far ahead (s) each car checks its own path against the predicted paths of the cars around it: a car its line
   * will run into is followed, one alongside is given room, and no move is made across the nose of a car behind
   * (0: off)
   */
  predictS: number;
  /**
   * Extra margin against the player's car (m): a player keeps no racecraft rules (no tucking in, no room given, early or
   * late braking), so the AI follows a little further back and keeps a little more room beside it
   */
  playerMarginM: number;
  /**
   * The room past the corner's reach and the squeeze lift only for the player's car (1), or for every car (0). Between
   * two AI cars both make room, and taken past the reach by both they ran wide into the corners (GT3 offs at
   * Oschersleben up a third)
   */
  roomPlayerOnly: number;
  /**
   * The path check's room and lift beside a car only for the player's car (1), or for every car (0). Another AI car
   * beside us keeps the same rules; ahead and behind are checked for every car either way
   */
  pathSidePlayerOnly: number;
  /**
   * A car on each side: aim down the middle of the gap between them, past the corner's reach if need be, and, with
   * less room there than a car needs and not clearly ahead of both, lift to drop in behind (Speed Dreams' shadow and
   * simplix drivers). 0: off (the last car checked sets the room, and the middle car of three was turned in on)
   */
  sandwichMiddle: number;
  /**
   * Side by side, the room grows with the angle between the two cars, whose corners swing out: + (length − width) ·
   * |sin Δheading| × this (simplix / shadow). In a hairpin two cars 3 m apart along the road are 8° apart. 0: off
   */
  yawMargin: number;
  /**
   * The path check takes another AI car to move toward the offset it just chose, at its own rate, instead of holding
   * where it is off its line (Speed Dreams extrapolates every car's lateral motion). 0: off
   */
  predictAiLat: number;
  /**
   * The lateral prediction on a wet road too (1), or only in the dry (0). Off the racing line the road holds the full
   * water film (weather.ts waterAt), and the moves the prediction set off took the cars into it: in light rain spins
   * 53 -> 104 and offs 48 -> 93 with it, 50 / 55 without
   */
  predictAiLatWet: number;
  /**
   * Behind a braking car, the follower's own stopping distance × (1 + 0.3 × this) must fit in the gap plus the other
   * car's, both on the class's braking (TUM's follow mode, Speed Dreams usr: × 1.3). The default lead assumes the
   * follower can brake 6 m/s² harder than a car already on its limit. 0: off
   */
  followStop: number;
  /**
   * With followStop: the margin on the closing part only, (v² − v_ahead²) × (1 + 0.3 × followStop) ≤ 2a · gap, as
   * Speed Dreams' usr has it (its distance to slow to the other car's speed × 1.3). 0: on the whole stopping distance
   * (TUM's form with the margin), which keeps a time gap even at equal speeds and left a slower car unpassed
   */
  followClosingOnly: number;
  /**
   * A spun, crawling or sideways car is a hazard from 50 m off the grid (not after 10 s / 150 m), sideways from 0.6 rad
   * (not 1.2), and stays one for 2 s (simplix unitopponent.cpp). 0: off
   */
  earlyHazard: number;
  /** After a pass is called off, no new try on the same car for this long (s; Game AI Pro 38.5.2). 0: off */
  passCooldownS: number;
  /**
   * The follow rule's braking on a wet road: the class's × the grip the weather leaves (weather pace², at least 0.3).
   * At the dry figure it kept a dry gap in heavy rain, where stopping takes far longer. 0: the dry figure
   */
  followWet: number;
  /**
   * Side by side with another car into a corner (a dry road), each car takes its own side's lane (side-lanes.ts: the
   * line held to one half of the road, with its own speeds) at the lane's speed, instead of being held near its line.
   * A car already too fast for the lane there keeps the yield rules. 0: off
   */
  sideLanes: number;
  /**
   * The player's car on the autopilot (P) in a race keeps these rules too: room for a car beside it, the corner given up
   * when it doesn't own it, the path check, hazards, blue flags, and the yellow and VSC lifts (no passing or defending of
   * its own). 1: as an AI car keeps them; 2: with a player's caution toward every car on top (full room beside even
   * past the corner's reach, the lift when squeezed, the path check on cars beside it, a little more room). 0: it
   * drives its line blind with only the follow cap (#187). 96 stand-in races on 12 circuits, blind -> 2: contacts with
   * it 30 -> 24, its fault 24 -> 11 (mostly Turn 1 on lap 1, where the blind car swung back onto its line), AI v AI
   * 182 -> 154; 1 kept 23 of its 24
   */
  autopilotRacecraft: number;
  /**
   * The AI cars race the autopilot's car as one of their own while it keeps their rules (less room, its path guessed
   * along its line) instead of giving it a player's room. 0: off (with autopilotRacecraft 1, contacts with it 30 -> 65,
   * the AI's fault 5 -> 25)
   */
  autopilotRacedAsAi: number;
  /**
   * The racecraft below is for a car on a drive plan that tracks plans its own way (plan-tracking.ts: the road, classic
   * and prototype cars, with 8-20 m/s² of grip to the F1 cars' 21-34): the field's rates and marks were set on the F1
   * cars and the GT3, and on them the Liana field at RISE short spun 92 times and left the road 79 times in 15 races on
   * its plans (its own driver: 0 and 0). With all of them, 6 incidents in 25 races (own driver 0) and 0 in 15 held-out
   * races (1), none on lap 1, no car into the player's, 7.8 s a lap quicker (190.0 → 182.2 s).
   *
   * The traffic bias moves the car across with no more lateral acceleration than this share of its plan's lateral limit,
   * and no more than the limit leaves beside what its path takes there, at least `planBiasFloorMs2` (plan-bias.ts): a pass
   * or a give-room move started or reversed in RISE short's 150 km/h kink, where the plan already takes ~6.3 of the
   * Liana's 7.8 m/s², spun it. 0: the plain rate limit, the move starting and stopping at once
   */
  planBiasShare: number;
  planBiasFloorMs2: number;
  /**
   * The same cars give away this share of their pace per metre the traffic holds them off their plan's path, as their
   * own driver does: a pack at full plan speed off the line stayed side by side into the corners. 0: none
   */
  planOffLinePace: number;
  /**
   * The same cars race lap 1 on their own driver and take their plan from lap 2 (1), or race it from the grid (0). With
   * the rest and plans from the grid, the Liana field still spun 16 times on lap 1 in 15 races at RISE short (grid lanes
   * through the kink), none on its own driver
   */
  planLap1Own: number;
  /**
   * The same cars judge corners by their own grip: a stretch where their plan's path takes this share of their lateral
   * limit counts as a corner (0.006 1/m of centreline curvature, the field's mark, at this share; twice it, 0.012), and
   * a corner's speed for a pass is their plan's, not the circuit's (the fastest car's). 0: the centreline's curvature
   * and the circuit's speed, as for every car. At RISE short: 24 incidents in 25 races without it, 4 at 0.5 (0.6: 8,
   * 0.8: 19)
   */
  planCornerShare: number;
  /**
   * The same cars' urgent moves (giving room the path check found they need, passing a hazard, room for the player's car
   * beside them) may use this share of the lateral limit however little the corner leaves (`planBiasShare` otherwise):
   * held to the floor in a braking zone, a Liana told to make room for the player's car beside it did not move across
   */
  planUrgentShare: number;
  /**
   * The same cars keep this much more room to the player's car than `playerMarginM` (m): on its own plan's braking
   * point a road car has no braking in hand for a player who brakes early or moves across into its path, as its own
   * driver (braking at 85 %) has. Without the last two, 1 car in 40 races at RISE short hit a weaving player, own driver 0
   */
  planPlayerMarginM: number;
  /**
   * The same cars' defensive move stays within this much of their line (m), held against the line where they are all
   * the way to the corner. 0: as far as the defence takes them. A defence holds one spot across the road to the turn-in
   * (the inside door, up to ~10 m off the line on a 15 m road), while the plan's line swings out for the corner: on its
   * plan a Liana at Grobnik's back straight ended 10 m off its path, braked ~7 m/s early (the pace a car gives away
   * that far off its line, with or without `planOffLinePace`), had the attacker come round the outside on the plan's
   * later braking point, and was still on the inside, its bias coming back at the rate `planBiasShare` allows, when the
   * attacker's line cut across to the apex. On their own driver the same cars make the same move, but the attacker
   * follows them in and both brake at one point. At 0.5 m a plan car defending all but keeps its line.
   * 24 career-grid races of 4 laps (Liana at Grobnik, Sachsenring and VIR North, R32 at Grobnik, R33 at Sachsenring,
   * LMDh at RISE), the same seeds, no limit -> 2 m -> 0.5 m (own driver): AI v AI contacts 194 -> 65 -> 39 (57),
   * passes 203 -> 68 -> 65 (68), spins, offs and wall hits 30 -> 3 -> 1 (3), the leader's mean lap 116.7 -> 115.1 ->
   * 114.9 s (119.8). 8 races of 10-12 laps (two seeds: Liana and R32 at Grobnik, R33 at Sachsenring, LMDh at RISE):
   * contacts 146 -> 63 -> 26 (26), spins, offs and wall hits 24 -> 4 -> 5 (0)
   */
  planDefendReachM: number;
  /**
   * The same cars drive their plans with their Assisted TC and ABS (1) instead of the Semi-pro dials every AI car's
   * autopilot uses (0; the `pro` preset the field gives its cars is the driver's, which the autopilot never reads). The
   * player's car and its dials are never touched. 9 races of 8-10 laps (R32 at Chang, LMDh at Istanbul, Liana at
   * Okayama Piper), the same seeds: spins, offs and wall hits 9 -> 2, AI v AI contacts 35 -> 28 (all at Istanbul), the
   * leader's lap within 0.13 s. Too few races to ship on: off until a bigger A/B
   */
  planAids: number;
  /**
   * Under the VSC every car holds station behind the nearest car up the road, wherever that car is across it, at least
   * `VSC_HOLD_GAP_S` back, until the green flag (vsc.ts: no overtaking), and an AI car runs no quicker than its own VSC
   * reference pace (the one the player's delta is judged by). A hazard (stopped, spun, crawling, retired), a car in the
   * pit lane or past the flag holds no place, nor does the player's car against a car it owes a place back to. 0: off,
   * only a car in its path is followed, and the AI cars ran the straights over their reference: they caught and drove
   * past the player's car off their line, the player keeping a positive delta (#443)
   */
  vscHold: number;
  /**
   * From a yellow zone to its end (the green flag past the incident) every car holds station behind the nearest car up
   * the road holding its place, wherever that car is across it, as under the VSC (`vscHold`) but at the yellow's own
   * lifted pace (no VSC reference): no overtaking from the first yellow flag to the green (FIA Appendix H). The car the
   * flag is out for (a hazard), a car slowed with an obvious problem (`problemPass`), a car in the pit lane or past the
   * flag holds no place, nor does the player's car against a car it owes a place back to. 0: off, only a car in its path
   * is followed, and the AI drove past a car off its line inside the zone
   */
  yellowHold: number;
  /**
   * A car slowed with an obvious problem may be passed under the VSC (FIA 2026 F1 Sporting Regulations B5.12.2.c iv) and
   * in a yellow: a hazard (stopped, spun, crawling), or a car well under its own reference pace for a while without
   * being held up by another (`slowProblem`). The same test lets the player by without an order to give the place back
   * (`judgeYellowPasses`). 0: only a hazard may be passed, and a damaged car limping round at 60 % of its VSC pace held
   * the whole field behind it until the green flag
   */
  problemPass: number;
}

export const DEFAULT_RACECRAFT: RacecraftParams = {
  passSpacingM: PASS_SPACING_M,
  alongsideSpacingM: ALONGSIDE_SPACING_M,
  reactGapS: 0.42,
  pullOutBaseM: 3,
  pullOutClosingS: 0.9,
  attackPush: 0.017,
  followRelAccel: 6,
  followFadeM: 25,
  dirtyAirMargin: 0.12,
  plannerIntent: 4,
  plannerLine: 0.15,
  plannerProximity: 25,
  plannerConsistency: 0.4,
  defendLookM: 55,
  defendClosingMs: 0.6,
  defendReachM: 2.9,
  defendRoomS: 0.8,
  startLaneMaxM: 900,
  alongsideReachM: 2.5,
  squeezeYield: 1,
  predictS: 1.5,
  playerMarginM: 0.4,
  roomPlayerOnly: 1,
  pathSidePlayerOnly: 1,
  sandwichMiddle: 1,
  yawMargin: 1,
  predictAiLat: 1,
  predictAiLatWet: 0,
  followStop: 1,
  followClosingOnly: 0,
  earlyHazard: 0,
  passCooldownS: 0,
  followWet: 1,
  sideLanes: 0,
  autopilotRacecraft: 2,
  autopilotRacedAsAi: 0,
  planBiasShare: 0.25,
  planBiasFloorMs2: 0.5,
  planOffLinePace: 0.012,
  planLap1Own: 1,
  planCornerShare: 0.5,
  planUrgentShare: 0.5,
  planPlayerMarginM: 1,
  planDefendReachM: 0.5,
  planAids: 0,
  vscHold: 1,
  yellowHold: 1,
  problemPass: 1,
};
/** The path check's step (s) */
const PATH_STEP_S = 0.1;
/** How quickly a car moves across to give room the path check found it needs (m/s): a line sweeping to the apex crosses
 * the road at ~4 m/s, and at the usual rate the room came a second late */
const AVOID_RATE_MS = 4;
/** How much less sure the path check is of where a car will be along the road, and across it, per second ahead (m/s) */
const PATH_SPREAD_MS = 1;
const PATH_SPREAD_LAT_MS = 0.25;
/** How long a car's tracker takes to bring it onto the path it aims for (s) */
const PATH_TRACK_LAG_S = 0.35;
/** The most steps the path check ever walks, and how far up and down the road it looks (m) */
const MAX_PATH_STEPS = 64;
const PATH_AHEAD_M = 60;
const PATH_BEHIND_M = 30;
/** How far the traffic rules look up and down the road at the least (m): past this nothing below can fire */
const TRAFFIC_AHEAD_M = 90;
const TRAFFIC_BEHIND_M = 110;
/** exp(-t / PATH_TRACK_LAG_S) at step k, worked out once (index k - 1) */
const PATH_DECAY = new Float64Array(MAX_PATH_STEPS);
for (let k = 1; k <= MAX_PATH_STEPS; k++) PATH_DECAY[k - 1] = Math.exp(-(k * PATH_STEP_S) / PATH_TRACK_LAG_S);
/** The leader first: planTraffic's order, named so the sort makes no closure each tick */
const byDistDesc = (a: FieldCar, b: FieldCar): number => b.distM - a.distM;
/** Rate at which an AI moves off / back onto its line (m/s) */
const BIAS_RATE_MS = 2.2;
/** ... and out of the tow to pass (m/s): a quick move, made with the speed the tow gave */
const PULL_OUT_RATE_MS = 3.2;
const LIGHT_INTERVAL_S = 1.0;
const GAP_BUCKET_M = 10;
/** The overtake caution the passing rules below were written for (the shipped default): no change at this value */
const BASE_CAUTION = 0.3;
/** Speed scale of a "too hot into the corner" mistake */
const MISTAKE_APEX_SCALE = 1.06;

/**
 * The speed a car may carry toward the car ahead in its path at a nose-to-tail gap (m): the speed that car will have
 * once our brakes bite (~0.2 s on at its own deceleration), plus what we can take out braking a little harder than it,
 * with 2.5 m to spare. Without the lead for its braking, the car behind in a braking zone was always a step late.
 * `towLossMs2`: the braking our car has lost in that car's tow (`SimulatorCar.towBrakeLossMs2`), off both: in the wake
 * it has that much less drag to stop on, and counting on clean air's it ran into the gearbox ahead under braking
 */
export function followCapMs(
  ahead: SimulatorCar,
  gapM: number,
  rc: RacecraftParams = DEFAULT_RACECRAFT,
  classDecelMs2 = 32,
  dryDecelMs2 = classDecelMs2,
  towLossMs2 = 0
): number {
  const decelAhead = Math.max(0, -(ahead.telemetry.longitudinalG ?? 0) * 9.81);
  const vAhead = Math.max(0, ahead.vxMs);
  const wetGripRatio = clamp(classDecelMs2 / Math.max(1, dryDecelMs2), 0.3, 1);
  const wetFactor = clamp((1 - wetGripRatio) / 0.55, 0, 1);
  // The lead for the car ahead's braking and the extra gap into a braking zone matter close up; 25 m back they held a
  // quicker car off a slower one that braked early, and it never got close enough to try a pass
  const close = Math.max(0, Math.min(1, (rc.followFadeM - gapM) / Math.max(5, rc.followFadeM - 5)));
  const brakeThresh = 5 * wetGripRatio;
  const margin = 2.5 + 2.5 * wetFactor + (decelAhead > brakeThresh ? (0.12 + 0.12 * wetFactor) * vAhead * close : 0);
  const tow = Math.max(0, towLossMs2);
  const relAccel = Math.max(0.5, rc.followRelAccel * wetGripRatio - tow);
  const lead = Math.max(0, vAhead - (0.2 + 0.15 * wetFactor) * decelAhead * close) + Math.sqrt(2 * relAccel * Math.max(0, gapM - margin));
  if (rc.followStop <= 0 || decelAhead <= brakeThresh) return lead;
  // Both on the class's brakes: our stopping distance (with its margin) within the gap plus the other car's
  // (TUM calc_vel_profile_follow.py, LGPL-3.0; Speed Dreams usr driver.cpp, Daniel Schellhammer, GPL-2.0+)
  const room = 2 * Math.max(1, classDecelMs2 - tow) * Math.max(0, gapM - margin);
  // High-downforce open-wheelers keep the full 30 % stopping margin for close wheel-to-wheel braking duels; closed-wheel
  // GT3/road cars ease slightly to 25 % in the dry (and use measured braking decel instead of 16 m/s²) so midfield
  // packs don't accordion brake-check 100 m early while still leaving room in tight pack corners
  const dryMargin = dryDecelMs2 >= 28 ? 0.3 : 0.25;
  const k = 1 + (dryMargin + 0.2 * wetFactor) * rc.followStop;
  const stop = rc.followClosingOnly > 0 ? Math.sqrt(vAhead * vAhead + room / k) : Math.sqrt(Math.max(0, (room + vAhead * vAhead) / k));
  return Math.min(lead, stop);
}

/**
 * How much a planned car's speed over the road ahead (to `lookM`) is a corner's to set: 1 where the plan has it brake
 * or hold a corner's limit within that distance, 0 where the slowest point ahead is well above its speed (a straight,
 * a fast sweep it is still accelerating through). The plan's level-ground top speed is no corner: a car in a tow runs
 * past it
 */
function cornerLimitedShare(plan: AiDrivePlan, s: number, vMs: number, lookM: number): number {
  const ds = plan.track.ds;
  let vMin = Infinity;
  for (let d = 0; d <= lookM; d += 5) {
    const v = sampleGrid(plan.v, s + d, ds);
    if (sampleGrid(plan.vOpen, s + d, ds) > v + 0.05) continue;
    vMin = Math.min(vMin, v);
  }
  return clamp((1.15 - vMin / Math.max(1, vMs)) / 0.15, 0, 1);
}

/**
 * The share of its grip a damaged car still has to drive on (1 when pristine): the weaker axle's, as a car through a
 * corner is held by its worse end, with the weak tyre on the outside carrying 70 % of its axle, and never over
 * 1 − 0.35 × the damage overall. A drive plan's grip and the own driver's pace (√ of it) both take it
 */
export function damagedGrip(damage: CarDamage): number {
  if (damage.pristine) return 1;
  const g = damage.effects().wheelGripMult;
  const axle = (a: number, b: number) => 0.7 * Math.min(a, b) + 0.3 * Math.max(a, b);
  return Math.min(1 - 0.35 * damage.overall, axle(g[0], g[1]), axle(g[2], g[3]));
}

/**
 * Planned grip of an AI car at pace 1: the share of its measured limits the plan uses. A driver's pace (skill, the
 * lap's form, the weather) scales it as pace² (corner speed goes with √grip), so slower drivers are slower through
 * the corners and on the brakes, not down the straights
 */
const PLAN_GRIP = 0.97;
/** Below a circuit's checked grip ceiling, what the fastest level plans to (see refreshPlan) */
const RACE_GRIP_MARGIN = 0.04;

/**
 * The grip of the fastest plan an AI car builds here in the dry (`refreshPlan`'s ceiling: the circuit's line check one
 * step under its clean grip, else a little over the plan grip), which a car's lap of fuel is measured on (race-fuel.ts)
 */
export function raceFuelPlanGrip(vehicle: string | undefined, lineId: RacingLineId): number {
  const checked = planCheckFor(vehicle ?? '', lineId)?.maxGrip;
  return Math.max(PLAN_GRIP, checked !== undefined ? checked - RACE_GRIP_MARGIN : PLAN_GRIP + 0.03);
}

/** Drive plans a field keeps by car, line and grip (a plan is ~60 kB on a 4 km lap) */
const PLAN_MEMO_MAX = 48;
/**
 * A wet plan takes the water this far off the racing line where it is deeper than under the car (m): the half-width of
 * the groove the cars sweep (weather.ts `LINE_SIGMA_M`). Planned on the swept line alone (0.2 mm where the road beside
 * it still had 0.39), the GT3 started a corner on the line's grip, ran a metre or two wide into the deeper water and on
 * off the road
 */
const PLAN_WET_OFF_LINE_M = 2.1;

/**
 * Lights out to the car moving (s) for an AI skill 0..100 and two seeded draws 0..1: a reaction of 0.30 s for a rookie
 * to 0.17 s for an alien, ± 0.05 s from start to start, and now and then (1 start in 6 for a rookie, 1 in 25 for an
 * alien) a launch bogged by wheelspin or a slow clutch release, worth a few tenths. Real F1 starts react in 0.15-0.3 s
 */
export function launchReactionS(skill: number, draw: number, badDraw: number): number {
  const k = clamp(skill / 100, 0, 1);
  const react = 0.3 - 0.13 * k + (draw - 0.5) * 0.1;
  const badChance = 0.17 - 0.13 * k;
  const bogged = badDraw < badChance ? 0.2 + 0.3 * (badDraw / badChance) : 0;
  return react + bogged;
}

/** What a headless race reports per car */
export interface AiCarStats {
  offTracks: number;
  wallHits: number;
  stuckRecoveries: number;
  contacts: number;
  mistakes: number;
  /** Spins (a slide the driver could not catch) */
  spins: number;
  /** Times the marshals had to move the car */
  marshalRecoveries: number;
  /** Places gained on the road (a car's own retirement or another's doesn't count) */
  passes: number;
  lapTimesMs: number[];
  /** Running position at each completed lap (1 = leading) */
  lapPositions: number[];
}

/** How the field sets a car's target speed and steering gain (null: a car without an AI tuning hook) */
interface AiDriveHooks {
  base: ArrayLike<number>;
  env: Float32Array;
  setTarget(v: Float64Array | null): void;
  setSteerGain(g: number): void;
  /** Swaps `base` / `env` for the car's current planning grip (rain) or learnt profile; true when they changed */
  refresh?(): boolean;
}

const lc26Bases = new WeakMap<BuiltTrackData, Map<string, { base: Float64Array; env: Float32Array }>>();

function driveHooksFor(sim: SimulatorCar, track: BuiltTrackData): AiDriveHooks | null {
  const L = track.totalLengthM;
  if (typeof sim.aiBaseSpeedProfile === 'function') {
    const baseOf = sim.aiBaseSpeedProfile.bind(sim);
    const base = baseOf();
    const hooks: AiDriveHooks = {
      base,
      env: decelEnvelope(base, L),
      setTarget: (v) => (sim.aiTargetSpeedMs = v),
      setSteerGain: (g) => (sim.aiSteerGain = g),
      // A car's own driver learns its corners' grip as it laps (F12026CarSim's `OwnCornerLearning`): a new profile
      // when it has learnt something
      refresh: () => {
        const now = baseOf();
        if (now === hooks.base) return false;
        hooks.base = now;
        hooks.env = decelEnvelope(now, L);
        return true;
      },
    };
    return hooks;
  }
  // The LC26 drives on a RacingLineDriver over the profile it builds from this planning model; f1-physics-2026.ts has
  // no tuning setters of its own, so the tuning goes straight to its driver
  const driver = (sim as unknown as { aiDriver?: unknown }).aiDriver;
  if (driver instanceof RacingLineDriver) {
    let perTrack = lc26Bases.get(track);
    if (!perTrack) lc26Bases.set(track, (perTrack = new Map()));
    const cache = perTrack;
    // The limit profile on the tyres' grip on this road (the dry one unless it rains)
    const entryFor = (grip: number) => {
      const key = `${sim.aeroPreset}@${grip}`;
      let entry = cache.get(key);
      if (!entry) {
        const base = computeSpeedProfile(track.samples, withPlanningGrip(createLc26ProfileCarModel(sim.aeroPreset), grip)).speedMs;
        entry = { base, env: decelEnvelope(base, L) };
        cache.set(key, entry);
      }
      return entry;
    };
    let grip = sim.aiPlanGrip?.() ?? 1;
    const entry = entryFor(grip);
    const hooks: AiDriveHooks = {
      base: entry.base,
      env: entry.env,
      setTarget: (v) => (driver.targetSpeedMs = v),
      setSteerGain: (g) => (driver.steerGain = g),
      refresh: () => {
        const now = sim.aiPlanGrip?.() ?? 1;
        if (now === grip) return false;
        grip = now;
        const next = entryFor(grip);
        hooks.base = next.base;
        hooks.env = next.env;
        return true;
      },
    };
    return hooks;
  }
  return null;
}

/** Tuning class of a car: GT3 by its racing line or model, otherwise the 2026 open-wheelers */
// Every closed-wheel car (on the GT3's line or the road cars') races on the GT3's tuning
const classOf = (sim: SimulatorCar): AiClassId => (sim.vehicleId === 'amg-gt3' || (sim.racingLineId ?? 'f1') !== 'f1' ? 'gt3' : 'f1-2026');

/**
 * A driver's pace (share of the car's limit) at skill `skill` in a field of cars like `car` on circuit `trackId`: the
 * pace the field races it at (`applySkill`, the same sum), which a room's AI qualifying laps are taken from
 */
export function aiDriverPace(car: SimulatorCar, trackId: string, defPace: number, skill: number, library: AiTuningLibrary = AI_TUNING_LIBRARY): number {
  const tuning = resolveAiTuning({ classId: classOf(car), vehicleId: car.vehicleId, trackId }, library);
  const mods = aiSkillModifiers(clamp(skill, 0, 100));
  return Math.min(1.035, (1 - (1 - defPace) * mods.spread) * mods.paceMult * tuning.params.pace);
}

export interface AiFieldOptions {
  /** AI skill 0-100 (`AI_SKILL_DEFAULT`) */
  skill?: number;
  /** Circuit id for the per-track tuning files (default: the track data's id) */
  trackId?: string;
  /** Tuning class (default: from the player's car) */
  classId?: AiClassId;
  /** Race seed (lap-to-lap errors, mistakes, the start hold): a seed replays the same race in the headless runner */
  seed?: number;
  /** Each car learns per corner, lap to lap (default true) */
  learning?: boolean;
  /** Keep what was learnt per circuit, class and driver in localStorage (default false: every session starts fresh) */
  persistLearning?: boolean;
  /** No player in the field (headless races): `player` is only the car the AI cars are built like */
  spectate?: boolean;
  /** Tuning files (default: public/ai) */
  library?: AiTuningLibrary;
  /** Damage from contact and barriers (default 'reduced') */
  damage?: DamageLevel;
  /** AI grid order: by pace (the quickest on pole, as the field always lined up), a qualifying shuffle, or reversed */
  gridOrder?: AiGridOrder;
  /** The player's grid slot (default 'back') */
  playerGrid?: PlayerGridSlot;
  /** Racecraft knobs (default DEFAULT_RACECRAFT) */
  racecraft?: Partial<RacecraftParams>;
  /**
   * The local planner chooses how cars on drive plans approach and pass the cars ahead (default false: the racecraft
   * rules on the drive plans race cleaner until its weights are tuned)
   */
  localPlanner?: boolean;
  /**
   * AI cars already made with `player.createAiPeerCar()`, one per driver in order (a field built ahead makes them a
   * few at a time); any missing are made here
   */
  peers?: readonly SimulatorCar[];
}

export type { AiGridOrder, PlayerGridSlot } from '@/lib/sim/race-setup';

interface FieldCar {
  id: string;
  /** The driver's code as built: the key of the car's dice, learning, penalties and `carInfo` ('YOU' for the player) */
  code: string;
  /** The code the race shows: the player's own, and a driver's own unless it is the player's (`aiRaceCodes`) */
  label: string;
  /** The colour the race shows (the player's own) */
  teamColorHex: string;
  isPlayer: boolean;
  sim: SimulatorCar;
  /** The AI car's physics (null for the player) */
  ai: SimulatorCar | null;
  /** The driver's pace as written (default skill) */
  defPace: number;
  /** Pace before this lap's inconsistency: driver x skill x tuning */
  basePace: number;
  /** This lap's pace */
  pace: number;
  aggression: number;
  consistencyBias: number;
  hooks: AiDriveHooks | null;
  learner: AiSectionLearner | null;
  rng: () => number;
  /** This lap's braking-point error per corner (share of braking held back), and the corner of a mistake (-1: none) */
  cornerBrakeErr: Float32Array;
  mistakeCorner: number;
  mistakeKind: AiMistakeKind;
  /** Live pressure-driven driving mistake currently playing out (null when clean) */
  activeMistake: AiMistakeEvent | null;
  /** Earliest race time (s) this car may roll another live mistake */
  nextMistakeAtS: number;
  stats: AiCarStats;
  wasOff: boolean;
  lastWallMs: number;
  prevVx: number;
  /** Decelerating like a wall hit last frame (the LC26's impacts are counted from this) */
  inWallHit: boolean;
  /** Touched another car this frame */
  contact: boolean;
  /** The driver's hands off the autopilot: reaction to a knock, spin, stop and rejoin (AI cars only) */
  control: AiCarControl | null;
  damage: CarDamage;
  /** Out of the race (terminal damage or disqualification) */
  retired: boolean;
  /** Race time the car retired (s) */
  retiredAtS: number | null;
  /** Specific cause when retired or disqualified */
  retiredReason: DnfReason | null;
  /** Retired and stopped long enough ago that the marshals have taken it away: no longer on the track */
  removed: boolean;
  /** Barrier impact last counted for damage (the car's own event clock) */
  lastWallDamageMs: number;
  /** What the AI driver remembers for its racecraft (overlaps, defence count, pass commitment) */
  craft: RacecraftMemory;
  /** Grid slot of this race (0 = pole) */
  gridSlot: number;
  /** Grip its current drive plan was built on (the plan is rebuilt when it moves) */
  planGrip: number;
  /** The next drive plan, being built a slice per field update (`runPlanJobs`), and the grip it is for */
  planJob: { grip: number; job: Generator<number, AiDrivePlan, void> } | null;
  /** A plan built but not driven yet: the car races lap 1 on its own driver (`planLap1Own`) */
  heldPlan: AiDrivePlan | null;
  /** The local planner's last choice, and the race time it was made */
  local: PlannerResult | null;
  /** What the racecraft rules asked the planner for last (end offset from the line; null: race the line) */
  intentD: number | null;
  localAtS: number;
  /** Covering the inside against a car behind */
  defending: boolean;
  /** Lateral offset of its grid slot (m), held off the start until the first corner; null once it races its line */
  startLaneM: number | null;
  /** Time from lights out until it gets going (s): its reaction, now and then a bogged launch on top */
  launchReactS: number;
  /** Race time (s) when this AI car reacts to a rolling start's green flag (holds formation pace until then) */
  rollingGreenAtS: number;
  /** Laps, distance and flag of this car (the same clock a multiplayer race keeps) */
  readonly clock: LapClock;
  /** Race distance covered (m); negative on the grid behind the line */
  readonly distM: number;
  prevS: number;
  /** Its place in `cars`, and its place in this tick's cars-by-lap-distance (`precomputeTrafficTick`) */
  fieldIndex: number;
  tickSlot: number;
  biasM: number;
  /** The offset from the line this car last chose to move to, and how fast (the path check of the cars behind reads it) */
  biasTargetM: number;
  biasRateMs: number;
  /** The bias's speed across the road (m/s): moved with an acceleration limit for some cars (`moveBias`) */
  biasVelMs: number;
  /** Race time until which it stays a hazard (earlyHazard) */
  hazardUntilS: number;
  /** The planning pass `hazardMemo` was worked out in (`AiOpponentField.isHazard`) */
  hazardPass: number;
  hazardMemo: boolean;
  /** Off the start the car has got going (`hasLaunched`): until then being slow is no hazard */
  launched: boolean;
  /**
   * Time it has run slowed by a problem, under the VSC or with a yellow out (up while slowed, down while not, capped at
   * `SLOW_PROBLEM_S`), and whether that makes it a car slowed with an obvious problem (`slowProblem`): from the full
   * time until it is back to none
   */
  slowS: number;
  slowFlag: boolean;
  stuckS: number;
  peer: InterpolatedPeerState;
  /** Race time at the chequered flag (s); null while running */
  readonly finishTimeS: number | null;
  /** Laps completed at the flag (fewer than the race's when lapped) */
  readonly finishLaps: number | null;
  readonly bestLapMs: number | null;
  readonly lastLapMs: number | null;
  /** Down the pit lane on the field's own path (pit/ai-pit.ts): out of traffic, contacts and flags meanwhile */
  pitRun: AiPitRun | null;
  /** A stop it means to make at the next turn-off, and what for */
  pitWant: AiPitOrder | null;
  /** Laps of the race's required stops still ahead (pit during that lap) */
  pitLaps: number[];
  /** Stops made this race */
  pitStops: number;
  /** Tyre compounds this car has run during the race (starting compound + pit stops) */
  compoundsUsed: Set<TireCompound>;
  /** Completed laps when the current tyre stint began (0 at race start, updated on pit release for out-lap warmup) */
  stintStartLap: number;
  /** Its most worn tread band at the start of its last lap, as a share of the wear at its grip cliff (`planStop`) */
  lapStartTyreWear: number;
  /** Its pit box (index into the lane's boxes) */
  pitBox: number;
  /** The driver's full name for the results (AiDriverDef.name); absent: the label */
  displayName?: string;
  /**
   * Another player's car in a private room's race (room mode, `setRoomRemotes`): its pose set each frame from where that
   * player is drawn, never stepped, touched or classified here. The AI cars race it as they race the player's
   */
  /** Active 3-tier AI physics LOD and continuous Tier 3 eligibility dwell timer (s) */
  lodTier: 1 | 2 | 3;
  lodDwellS: number;
  remote: boolean;
}

/** A private room's race as the field runs it (room-ai.ts): on the room race's clock, round the players' cars */
export interface RoomFieldOptions {
  /** A standing start (else rolling) */
  standing: boolean;
  /** Cars on the room's grid (the rolling start's spacing counts them all) */
  fieldSize: number;
  /** Each AI car's slot on the room's grid (0 = pole), in driver order */
  aiSlots: readonly number[];
  /** The host's car's slot */
  hostSlot: number;
  /** Contact between an AI car and the host's car this frame: the room's rules (mp-contact.ts) for the pair */
  pairSolid: (ai: SimulatorCar) => boolean;
  /** Contact between two AI cars this frame (absent: always, as in an AI race) */
  aiPairSolid?: (a: SimulatorCar, b: SimulatorCar) => boolean;
  /** The host's car's side of a contact with an AI car (its damage is the room race's, not the field's) */
  onHostContact?: (impactMs: number, localX: number, localZ: number) => void;
}

/** Another player's car as the field sees it in a room's race (`setRoomRemotes`) */
export interface RoomRemoteInput {
  id: string;
  code: string;
  color: string;
  vehicle?: VehicleModelId;
  /** Where it is drawn now */
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  linearVelocity: THREE.Vector3;
  yawRateRadS: number;
  speedKmh: number;
  throttle: number;
  brake: number;
  /** Its race distance (m), when it reports one */
  distM: number | null;
  /** In the pit lane */
  pitLane: boolean;
  /** Its slot on the room's grid */
  slot: number;
}

/** What room-ai.ts reads of an AI car each frame */
export interface RoomCarState {
  readonly sim: SimulatorCar;
  readonly peer: InterpolatedPeerState;
  readonly clock: LapClock;
  readonly retired: boolean;
  readonly removed: boolean;
  /** Spun, stopped, retired or rejoining: no car to race, a hazard (others pass through it) */
  readonly incident: boolean;
  /** On the field's path through the pit lane */
  readonly inPit: boolean;
  readonly code: string;
}



/** Contact mass properties (an F1 car with driver and fuel) and the per-frame limits on what a contact may do */
const CONTACT_MASS_KG = 778;
const CONTACT_YAW_INERTIA_KGM2 = 1120;
const CONTACT_MAX_POS_M = 0.25;
const CONTACT_MAX_DV_MS = 6;
// A touch lasts tens of ms, and over that the still-gripping tyres (≈30 kN·m of yaw moment on an F1 car) resist about
// as much yaw as the contact gives, which the free-body impulse leaves out: a 2 m/s rear-quarter tap at 260 km/h
// otherwise kicks ~1 rad/s and spins the car
const CONTACT_MAX_DYAW_RADS = 0.25;
/**
 * Between the field's own cars the caps grow with the impact: a graze keeps the cap above, a real hit gets the yaw its
 * off-centre impulse gives (up to 2.5 rad/s per frame), so a rear-quarter tap at speed can spin a car, and the speed
 * change of the impulse itself (at most (1 + e) × the closing speed) is never cut, so a car can't drive through a
 * stopped one
 */
const fieldContactYawCap = (impactMs: number) => clamp(0.25 + 0.09 * impactMs, CONTACT_MAX_DYAW_RADS, 2.5);
const fieldContactDvCap = (impactMs: number) => Math.max(CONTACT_MAX_DV_MS, 2 + 1.3 * impactMs);
/** A car's contact box (`DEFAULT_CONTACT_BOX` for a car without one of its own) */
const contactBoxOf = (sim: SimulatorCar): ContactBox => sim.contactBox ?? DEFAULT_CONTACT_BOX;
/** After qualifying, the grid stands this long before the first red light, for its order to be read (s) */
export const QUALIFYING_GRID_SHOW_S = 8;

/** AI pace through a yellow zone and a double-yellow one (share of the car's own) */
export const YELLOW_PACE = 0.93;
export const DOUBLE_YELLOW_PACE = 0.72;
/** Under the VSC a car holds station at least this far behind the car ahead (s at its own speed; `vscHold`) */
const VSC_HOLD_GAP_S = 0.5;
/** The AI pace inside a yellow zone of `level` (share of the car's own) */
const yellowPaceShare = (level: YellowLevel): number => (level === 2 ? DOUBLE_YELLOW_PACE : level > 0 ? YELLOW_PACE : 1);
/**
 * Slowed with an obvious problem (`slowProblem`, FIA 2026 F1 Sporting Regulations B5.12.2.c iv): under this share of its
 * own reference pace where it is (its VSC pace, a yellow's lifted pace, braking zones eased: `ownSpeedMs(car, true)`),
 * not held up, for `SLOW_PROBLEM_S` (the time counts up while it is, back down while not); a car whose damage costs it
 * grip (`damagedGrip` under `SLOW_PROBLEM_DAMAGED_GRIP`: a puncture, a bent corner, a broken wing) under the higher
 * share. GT3 races with a VSC (RISE short, Grobnik, Spielberg, 12-20 cars): healthy cars' count peaked at 1.1 s under
 * 70 % and under 80 %; a car with a puncture that kept its pace at 1.05 s under 80 % (2.3 s under 85 %), one with two
 * front punctures at 4.7 s. Yellow zones staged at five circuits (16-20 cars, ~100 s of yellow each): healthy AI cars
 * at 0.8 s under 70 %, the player's car on its autopilot (slower through a yellow) at 0.6 s, but 7 s under 80 %. A car
 * limping at 60 % of its VSC pace counts 4.7 s after it slows (verify-race-rules-flags)
 */
const SLOW_PROBLEM_SHARE = 0.7;
const SLOW_PROBLEM_DAMAGED_SHARE = 0.8;
const SLOW_PROBLEM_DAMAGED_GRIP = 0.9;
const SLOW_PROBLEM_S = 3;
/**
 * Held up, not slowed for itself: a car no faster up the road within `QUEUE_GAP_M` + this long at the quicker of its
 * speed and its reference (s; the VSC's station gap is 0.5 s), or a hazard within the reach a car slows for one at
 * (`hazardLook`). A car held up never counts, or a queue behind one slow car would be passed car by car
 */
const SLOW_HELD_S = 1.5;
/**
 * Double yellow: a hazard stopped on the road (under this speed, m/s), going the wrong way, or two hazards within this
 * distance of each other (m); up once its cause has lasted `DOUBLE_ON_S`, down once it has been gone `DOUBLE_OFF_S`
 */
const DOUBLE_STOPPED_MS = 2;
/** Off the start a car is judged as a hazard once it has got going (`hasLaunched`), or after this long whatever (s) */
const HAZARD_LAUNCH_MAX_S = 40;
/** …and before that only if it sits stalled (under `DOUBLE_STOPPED_MS`) past the lights' reaction window (s) */
const HAZARD_STALL_AFTER_S = 8;
/** Off the start, got going: half its own speed there, or 12 m/s where that is slow (well clear of `isHazardSpeed`) */
export const hasLaunched = (speedMs: number, roadSpeedMs: number): boolean => speedMs >= Math.max(12, 0.5 * roadSpeedMs);
/**
 * Queuing, not crawling: a car alongside or this close ahead (m centre to centre, plus s of its speed), no faster by
 * this (m/s)
 */
const QUEUE_GAP_M = 12;
const QUEUE_GAP_S = 1;
const QUEUE_DV_MS = 3;
const DOUBLE_CLUSTER_M = 250;
const DOUBLE_ON_S = 0.5;
const DOUBLE_OFF_S = 2;
/** Blue flag: a car a lap up within this time behind the player on the road (s), and this close (m) */
const BLUE_FLAG_S = 1.2;
const BLUE_FLAG_M = 90;

/** A retired car stopped this long is taken away by the marshals (s): long enough to be a yellow-flag hazard */
const RETIRED_REMOVE_S = 20;
/** The weather's tyre calls are made this often (s of race time) */
const WEATHER_CALL_EVERY_S = 0.25;

/** Touches of a pair of cars this close together (s) are one contact, judged on its first touch */
const CONTACT_EPISODE_S = 0.3;

/** A contact's facts at its first touch, for field slots a < b (`reportContact`) */
interface ContactFacts {
  /** Race time of the pair's latest touch (s) */
  lastS: number;
  /** Road gap b − a (m), offsets (m, + right) and speeds across the road (m/s, + right) */
  dsAB: number;
  aLatM: number;
  bLatM: number;
  aLatSpeedMs: number;
  bLatSpeedMs: number;
}

/** What happened on track this frame, for race control (`race-incidents.ts`) and the HUD */
export type FieldIncident =
  | {
      kind: 'contact';
      /** Car codes; `a` is the car further back on the road when the contact began */
      a: string;
      b: string;
      aIsPlayer: boolean;
      bIsPlayer: boolean;
      /** Closing speed along the contact normal (m/s) */
      impactMs: number;
      /** Road gap b − a along the track (m) and lateral offsets (m, + right) at contact */
      dsM: number;
      aLatM: number;
      bLatM: number;
      /** Lateral speeds across the track (m/s, + right) at contact: who moved across into whom */
      aLatSpeedMs: number;
      bLatSpeedMs: number;
      /** Braking at contact */
      aBraking: boolean;
      bBraking: boolean;
      /** Lap distance of the contact (m) */
      s: number;
    }
  | { kind: 'damage'; code: string; isPlayer: boolean; report: DamageReport; source: 'car' | 'wall' }
  | { kind: 'spin'; code: string; isPlayer: boolean; s: number }
  | { kind: 'retired'; code: string; isPlayer: boolean; s: number };

const _obbA: RigidBodyCollisionCar = {
  x: 0, y: 0, z: 0, fwdX: 0, fwdZ: 1, vx: 0, vz: 0, yawRateRadS: 0,
  massKg: CONTACT_MASS_KG, yawInertiaKgM2: CONTACT_YAW_INERTIA_KGM2, halfLengthM: 0, halfWidthM: 0,
};
const _obbB: RigidBodyCollisionCar = { ..._obbA };
const _sep: [number, number] = [0, 0];

/** The car's contact box in the Three.js world (X, Z), heading from its quaternion's forward axis */
function fillObb(sim: SimulatorCar, out: RigidBodyCollisionCar): void {
  const q = sim.worldQuaternion;
  // Model +Z (forward) rotated by q, projected on the ground; left is (fz, −fx) (model +X)
  let fx = 2 * (q.x * q.z + q.w * q.y);
  let fz = 1 - 2 * (q.x * q.x + q.y * q.y);
  const fl = Math.hypot(fx, fz) || 1;
  fx /= fl;
  fz /= fl;
  out.x = sim.worldPosition.x;
  out.y = sim.worldPosition.y;
  out.z = sim.worldPosition.z;
  out.fwdX = fx;
  out.fwdZ = fz;
  // Body velocity (vx forward, vy + left) to world
  out.vx = sim.vxMs * fx + sim.vyMs * fz;
  out.vz = sim.vxMs * fz - sim.vyMs * fx;
  // OBB yaw rate is + counter-clockwise (turning left), the car's + turning right
  out.yawRateRadS = -sim.yawRateRadS;
  const box = contactBoxOf(sim);
  out.halfLengthM = box.halfLengthM;
  out.halfWidthM = box.halfWidthM;
  out.centreAheadM = box.centreAheadM;
  out.massKg = sim.contactMassKg ?? CONTACT_MASS_KG;
  out.yawInertiaKgM2 = sim.contactYawInertiaKgM2 ?? CONTACT_YAW_INERTIA_KGM2;
}

/** Hands the solver's deltas to the car, clamped per frame so a deep overlap can never launch it */
function applyObbDeltas(
  sim: SimulatorCar,
  pos: readonly [number, number],
  vel: readonly [number, number],
  yaw: number,
  maxDv = CONTACT_MAX_DV_MS,
  maxYaw = CONTACT_MAX_DYAW_RADS
): void {
  if (!sim.applyRigidBodyCollision) return;
  const pl = Math.hypot(pos[0], pos[1]);
  const ps = pl > CONTACT_MAX_POS_M ? CONTACT_MAX_POS_M / pl : 1;
  const vl = Math.hypot(vel[0], vel[1]);
  const vs = vl > maxDv ? maxDv / vl : 1;
  const y = clamp(yaw, -maxYaw, maxYaw);
  sim.applyRigidBodyCollision(pos[0] * ps, pos[1] * ps, vel[0] * vs, vel[1] * vs, y);
  _applied.dvx = vel[0] * vs;
  _applied.dvz = vel[1] * vs;
  _applied.dyaw = y;
}
/** The deltas the last applyObbDeltas handed over */
const _applied = { dvx: 0, dvz: 0, dyaw: 0 };

/**
 * Another player's car: its pose is a prediction a few cm out, so the contact is soft. Overlap is worked out at most
 * this fast (m/s) beyond a small slop, the closing speed is taken out by the impulse, with little bounce.
 */
const REMOTE_SEP_RATE_MS = 1.5;
const REMOTE_SLOP_M = 0.02;
/**
 * Overlap of the predicted boxes below which there is no contact (m): above the separation slop, as the remote pose
 * is a prediction off by ~0.1 m on average, yet low enough that a hit is still met before it digs in (at 5 cm the
 * contact came late and hard enough to spin the side-by-side duel in verify-multiplayer-contact)
 */
const REMOTE_CONTACT_SLOP_M = 0.03;
const REMOTE_RESTITUTION = 0.1;

/** Contact mass and yaw inertia of another player's car, from the model it drives */
function remoteContactMass(vehicle: VehicleModelId | undefined): [number, number] {
  if (vehicle === 'amg-gt3') return [AMG_GT3_CONFIG.chassis.totalMassKg, AMG_GT3_CONFIG.chassis.inertia.yaw];
  if (vehicle === 'bmw-m6-gt3') return [BMW_M6_GT3_CONFIG.chassis.totalMassKg, BMW_M6_GT3_CONFIG.chassis.inertia.yaw];
  if (vehicle === 'mx5-gt4') return [MX5_GT4_CONFIG.chassis.totalMassKg, MX5_GT4_CONFIG.chassis.inertia.yaw];
  if (vehicle === 'aston-vantage-gte') return [ASTON_VANTAGE_GTE_CONFIG.chassis.totalMassKg, ASTON_VANTAGE_GTE_CONFIG.chassis.inertia.yaw];
  if (vehicle === 'porsche-911-rsr') return [PORSCHE_911_RSR_CONFIG.chassis.totalMassKg, PORSCHE_911_RSR_CONFIG.chassis.inertia.yaw];
  if (vehicle === 'ferrari-488-gte') return [FERRARI_488_GTE_CONFIG.chassis.totalMassKg, FERRARI_488_GTE_CONFIG.chassis.inertia.yaw];
  if (vehicle === 'nissan-gtr-gt1') return [NISSAN_GTR_GT1_CONFIG.chassis.totalMassKg, NISSAN_GTR_GT1_CONFIG.chassis.inertia.yaw];
  if (vehicle === 'liana') return [SUZUKI_LIANA_CONFIG.chassis.totalMassKg, SUZUKI_LIANA_CONFIG.chassis.inertia.yaw];
  if (vehicle === 'mtr-496r') return [MTR_496R_CONFIG.chassis.totalMassKg, MTR_496R_CONFIG.chassis.inertia.yaw];
  if (vehicle === 'zonda-c12r') return [ZONDA_C12R_CONFIG.chassis.totalMassKg, ZONDA_C12R_CONFIG.chassis.inertia.yaw];
  if (vehicle === 'ligier-jsp4') return [LIGIER_JSP4_CONFIG.chassis.totalMassKg, LIGIER_JSP4_CONFIG.chassis.inertia.yaw];
  if (vehicle === 'audi-r8-hit') return [AUDI_R8_HIT_CONFIG.chassis.totalMassKg, AUDI_R8_HIT_CONFIG.chassis.inertia.yaw];
  if (vehicle === 'oreca-07') return [ORECA_07_CONFIG.chassis.totalMassKg, ORECA_07_CONFIG.chassis.inertia.yaw];
  if (vehicle === 'vanwall-680') return [VANWALL_680_CONFIG.chassis.totalMassKg, VANWALL_680_CONFIG.chassis.inertia.yaw];
  if (vehicle === 'lc-lmdh') return [LC_LMDH_CONFIG.chassis.totalMassKg, LC_LMDH_CONFIG.chassis.inertia.yaw];
  if (vehicle === 'nissan-r33-jgtc') return [NISSAN_R33_CONFIG.chassis.totalMassKg, NISSAN_R33_CONFIG.chassis.inertia.yaw];
  if (vehicle === 'nissan-r32-jtcc') return [NISSAN_R32_CONFIG.chassis.totalMassKg, NISSAN_R32_CONFIG.chassis.inertia.yaw];
  if (vehicle === 'bmw-m1-procar') return [BMW_M1_PROCAR_CONFIG.chassis.totalMassKg, BMW_M1_PROCAR_CONFIG.chassis.inertia.yaw];
  if (vehicle === 'vw-scirocco-gtx') return [VW_SCIROCCO_CONFIG.chassis.totalMassKg, VW_SCIROCCO_CONFIG.chassis.inertia.yaw];
  if (vehicle === 'chaparral-2d') return [CHAPARRAL_2D_CONFIG.chassis.totalMassKg, CHAPARRAL_2D_CONFIG.chassis.inertia.yaw];
  if (vehicle === 'chaparral-2d-67') return [CHAPARRAL_2D_67_CONFIG.chassis.totalMassKg, CHAPARRAL_2D_67_CONFIG.chassis.inertia.yaw];
  if (vehicle === 'porsche-934-rsr') return [PORSCHE_934_RSR_CONFIG.chassis.totalMassKg, PORSCHE_934_RSR_CONFIG.chassis.inertia.yaw];
  if (vehicle === 'copa-montana') return [COPA_MONTANA_CONFIG.chassis.totalMassKg, COPA_MONTANA_CONFIG.chassis.inertia.yaw];
  if (vehicle === 'f1-2007') return [F12007_CONFIG.chassis.totalMassKg, F12007_CONFIG.chassis.inertia.yaw];
  if (vehicle === 'cat04') return [CAT04_CONFIG.chassis.totalMassKg, CAT04_CONFIG.chassis.inertia.yaw];
  if (vehicle === 'ka100') return [KA100_KART_CONFIG.chassis.totalMassKg, KA100_KART_CONFIG.chassis.inertia.yaw];
  if (vehicle === 'f12026-car') return [F12026_CAR_CONFIG.chassis.totalMassKg, F12026_CAR_CONFIG.chassis.inertia.yaw];
  if (vehicle === 'lc25') return [LC25_CAR_CONFIG.chassis.totalMassKg, LC25_CAR_CONFIG.chassis.inertia.yaw];
  return [CONTACT_MASS_KG, CONTACT_YAW_INERTIA_KGM2];
}

/** Each vehicle model's own physics, whose body outline another player's car of that model is boxed by */
const MODEL_CONFIGS: Readonly<Record<VehicleModelId, CarPhysicsConfig>> = {
  lc26: LC26_TUNED_CONFIG,
  'f12026-car': F12026_CAR_CONFIG,
  'amg-gt3': AMG_GT3_CONFIG,
  'lc-gt3': LC_GT3_CONFIG,
  'bmw-m6-gt3': BMW_M6_GT3_CONFIG,
  'mx5-gt4': MX5_GT4_CONFIG,
  'aston-vantage-gte': ASTON_VANTAGE_GTE_CONFIG,
  'porsche-911-rsr': PORSCHE_911_RSR_CONFIG,
  'ferrari-488-gte': FERRARI_488_GTE_CONFIG,
  'nissan-gtr-gt1': NISSAN_GTR_GT1_CONFIG,
  liana: SUZUKI_LIANA_CONFIG,
  'mtr-496r': MTR_496R_CONFIG,
  'zonda-c12r': ZONDA_C12R_CONFIG,
  'ligier-jsp4': LIGIER_JSP4_CONFIG,
  'audi-r8-hit': AUDI_R8_HIT_CONFIG,
  'oreca-07': ORECA_07_CONFIG,
  'vanwall-680': VANWALL_680_CONFIG,
  'lc-lmdh': LC_LMDH_CONFIG,
  'nissan-r33-jgtc': NISSAN_R33_CONFIG,
  'nissan-r32-jtcc': NISSAN_R32_CONFIG,
  'bmw-m1-procar': BMW_M1_PROCAR_CONFIG,
  'vw-scirocco-gtx': VW_SCIROCCO_CONFIG,
  'chaparral-2d': CHAPARRAL_2D_CONFIG,
  'chaparral-2d-67': CHAPARRAL_2D_67_CONFIG,
  'porsche-934-rsr': PORSCHE_934_RSR_CONFIG,
  'copa-montana': COPA_MONTANA_CONFIG,
  lc25: LC25_CAR_CONFIG,
  'f1-2007': F12007_CONFIG,
  cat04: CAT04_CONFIG,
  ka100: KA100_KART_CONFIG,
};
const _remoteBoxes = new Map<VehicleModelId, ContactBox>();

/** Contact box of another player's car: its model's own body's (`DEFAULT_CONTACT_BOX` for an unknown model) */
export function remoteContactBox(vehicle: VehicleModelId | undefined): ContactBox {
  if (vehicle === undefined || !Object.hasOwn(MODEL_CONFIGS, vehicle)) return DEFAULT_CONTACT_BOX;
  let box = _remoteBoxes.get(vehicle);
  if (!box) _remoteBoxes.set(vehicle, (box = contactBoxOfConfig(MODEL_CONFIGS[vehicle])));
  return box;
}

/**
 * Contact between the player and another human's car (multiplayer). Each client resolves only its own car against
 * the other's state predicted to the present (`MultiplayerSyncManager.predictPeer`); both sides do the same, so the
 * pair separates and exchanges momentum as the field's contacts do. `dt` is the frame time (s), which paces the
 * position correction. Returns true when the cars touched.
 */
export function resolvePlayerVsRemoteCar(player: SimulatorCar, remote: InterpolatedPeerState, dt = 1 / 60): boolean {
  if (!player.applyRigidBodyCollision || remote.contactReady === false) return false;
  const dx = remote.position.x - player.worldPosition.x;
  const dz = remote.position.z - player.worldPosition.z;
  const dy = remote.position.y - player.worldPosition.y;
  // Broad phase: two boxes can only overlap with their centres of mass within both boxes' reach from them
  const remoteBox = remoteContactBox(remote.vehicle);
  const reach = contactBoxOf(player).reachM + remoteBox.reachM;
  if (dx * dx + dz * dz > reach * reach || Math.abs(dy) > 2) return false;
  fillObb(player, _obbA);
  const q = remote.quaternion;
  let fx = 2 * (q.x * q.z + q.w * q.y);
  let fz = 1 - 2 * (q.x * q.x + q.y * q.y);
  const fl = Math.hypot(fx, fz) || 1;
  fx /= fl;
  fz /= fl;
  _obbB.x = remote.position.x;
  _obbB.y = remote.position.y;
  _obbB.z = remote.position.z;
  _obbB.fwdX = fx;
  _obbB.fwdZ = fz;
  _obbB.vx = remote.linearVelocity.x;
  _obbB.vz = remote.linearVelocity.z;
  // + counter-clockwise for the solver, + turning right on the wire
  _obbB.yawRateRadS = -(remote.yawRateRadS ?? 0);
  _obbB.halfLengthM = remoteBox.halfLengthM;
  _obbB.halfWidthM = remoteBox.halfWidthM;
  _obbB.centreAheadM = remoteBox.centreAheadM;
  [_obbB.massKg, _obbB.yawInertiaKgM2] = remoteContactMass(remote.vehicle);
  const hit = resolveCarToCarObbCollision(_obbA, _obbB, REMOTE_RESTITUTION);
  // The remote box is a prediction, good to about a decimetre: an overlap within the slop is not contact. This,
  // not a tight broad phase, is what keeps prediction error from turning grazes into phantom hits
  if (!hit.collided || hit.penetrationM <= REMOTE_CONTACT_SLOP_M) return false;
  // This car's half of the overlap, paced so a few frames of it never snap the car sideways
  const sep = Math.min(Math.max(0, 0.5 * hit.penetrationM - REMOTE_SLOP_M), REMOTE_SEP_RATE_MS * Math.max(0, dt));
  _sep[0] = -hit.nx * sep;
  _sep[1] = -hit.nz * sep;
  applyObbDeltas(player, _sep, hit.velDeltaA, hit.yawDeltaA);
  return true;
}

const emptyStats = (): AiCarStats => ({
  offTracks: 0,
  wallHits: 0,
  stuckRecoveries: 0,
  contacts: 0,
  mistakes: 0,
  spins: 0,
  marshalRecoveries: 0,
  passes: 0,
  lapTimesMs: [],
  lapPositions: [],
});

export interface AiFieldReport {
  seed: number;
  skill: number;
  tuningSources: string[];
  cars: {
    code: string;
    isPlayer: boolean;
    gridPos: number;
    position: number;
    pace: number;
    distM: number;
    finishTimeS: number | null;
    bestLapMs: number | null;
    stats: AiCarStats;
    learnt: LearnedCorner[];
    retired: boolean;
    penaltyS: number;
    damage: number;
  }[];
  /** Race control's messages over the race */
  raceControl: { kind: string; text: string; detail?: string; atS: number }[];
}

export class AiOpponentField implements AiRace {
  public phase: RaceStatus['phase'] = 'racing';
  /**
   * False until startRace: the shell builds a spare field in the menus, and a field that never started is not a race
   * (its `phase` only says where a started race would be)
   */
  private started = false;
  /**
   * Race length; the player's flag ends their race (the AI cars finish their own lap and keep circulating). In a timed
   * race (`raceMinutes`) an estimate, worked out at the start from the field's own pace: the pit plans and stints read
   * it, no lap clock runs to it (race-length.ts)
   */
  public raceLaps = 5;
  /** A timed race's time (min, race-length.ts), read at the next `startRace`; undefined: a race over `raceLaps` */
  public raceMinutes: number | undefined = undefined;
  /** A timed race's lap count once its time is up (null before, and in a race over laps) */
  private finalLaps: number | null = null;
  /** The laps every lap clock runs to this frame (`lapsToRunNow`) */
  private lapsNow = 5;
  /** Pit stops every car has to make this race (RaceSetup.pitStops); each one missed is +30 s at the flag */
  public pitStopsRequired = 0;
  /** Open-wheel mandatory two-dry-compound rule (race-rules.ts); active when `pitStopsRequired >= 1` */
  public twoDryCompounds = false;
  /**
   * The race rule Fuel use (race-fuel.ts), read at the next `startRace`: every car on the fuel its own lap needs for
   * the distance and a reserve, burnt as it races. Off: each on its garage's fixed load, burning none
   */
  public fuelUse = false;
  /** Each car's measured lap of fuel (`raceFuelLapOf`), by car, line and grip: a restart measures nothing again */
  private readonly fuelLaps = new Map<string, RaceFuelLap | null>();
  /** Wet-to-dry 2-lap DRS re-enable lockout for rear-flap DRS races (2011–2025) */
  private readonly wetDrsLockout = new WetDrsLockout();
  /** The circuit's pit lane (null: none, and no stops) */
  private readonly pitLane: PitLaneModel | null;
  /** The weather's tyre calls and the pit entry the cars share (pit/ai-weather-tyres.ts); made a few times a second */
  private readonly weatherTyres = new AiWeatherTyres();
  private weatherCallAtS = 0;
  public lightsOn = 0;
  /** Track evolution and aero wake shared by every car on the track */
  public readonly environment: TrackEnvironment;
  /** True when the field updates `environment` itself (none was given); otherwise its owner does, every car included */
  private readonly ownsEnvironment: boolean;
  private readonly cars: FieldCar[] = [];
  /** The player's car among `cars` (set once with them; null when spectating) */
  private playerCar: FieldCar | null = null;
  /**
   * The status's copy of race control's calls on the player (`playerCalls`), made again only when they change: the
   * calls it was made from (the list's length and its last call) and the copy
   */
  private playerCallsSeen: { length: number; last: unknown; copy: { lap: number; reason: string }[] | undefined } = { length: 0, last: undefined, copy: undefined };
  /** Every car's physics, AI cars in grid order then the player */
  private readonly allSims: SimulatorCar[] = [];
  private lightsTimerS = 0;
  private holdS = 0;
  private raceTimeS = 0;
  /** True during a rolling start's formation approach before the green flag drops */
  private rollingFormation = false;
  /** Formation speed (m/s) held by the AI field during a rolling start */
  private rollingPaceMs = 0;
  /** Race time (s) when the green flag dropped on a rolling start */
  private rollingGreenAtS = 0;
  /** Seconds the P1 leader has been stalled during a rolling formation */
  private rollingLeaderStallS = 0;
  /** Maximum race time (s) for a rolling formation before safety green-flag release */
  private rollingMaxWaitS = 0;
  /** Monotonic stage order of the rolling start (0=formation, 1=ready, 2=3, 3=2, 4=1) */
  private rollingStageOrder = 0;
  /** Approximate distance remaining for P1 to reach Start/Finish during rolling formation (m) */
  private rollingDistanceToLineM = 0;
  /** Race time at which the first car reached each distance bucket (gap timing) */
  /** Time gaps to the leader at the same point of the track (finer buckets than a multiplayer race's) */
  private readonly gapTimer = new GapTimer(GAP_BUCKET_M);
  /** Every car's time at points of race distance (split gaps to the player's neighbours, DRS gaps) */
  private readonly splitTimer = new SplitTimer();
  private readonly playerSplits = new PlayerSplits();

  // ---- AI tuning, skill and learning
  public readonly classId: AiClassId;
  public readonly trackId: string;
  public readonly tuning: AiTrackTuning;
  /** The corners each car learns (each turn with its braking straight) */
  public readonly corners: readonly TrackSection[];
  private readonly cornerAt: Int16Array;
  private skillLevel: number;
  private mods: AiSkillModifiers;
  private readonly seed: number;
  private readonly learning: boolean;
  private readonly persistLearning: boolean;
  private readonly spectate: boolean;
  /** Last contact time per car pair (a touch is counted once) */
  /** Last contact time per pair of field slots (key: lower slot × 256 + higher slot) */
  private readonly contactAt = new Map<number, number>();
  /**
   * Where two touching cars were and how they moved across the road at the first touch, before any push of the
   * contact (same key as `contactAt`): race control judges a contact on these, not on the cars bouncing apart. A
   * touch within CONTACT_EPISODE_S of the last one is the same contact
   */
  private readonly firstTouch = new Map<number, ContactFacts>();
  private readonly rng: () => number;
  /** Damage from contact and barriers (from the next start) */
  public damageLevel: DamageLevel;
  /** Incidents this frame for race control: contacts (with who hit whom), damage, retirements */
  public readonly incidents: FieldIncident[] = [];
  /** Races started on this field (each one rolls its own damage dice) */
  private raceCount = 0;
  /** The local planner is on (cars on drive plans) */
  public localPlanner: boolean;
  /** Racecraft knobs */
  public readonly rc: RacecraftParams;
  /** Whether the car being planned predicts the other cars' moves across (predictAiLat, and in the wet predictAiLatWet) */
  private predictShare = 1;
  /** The braking the class's cars plan on behind traffic (m/s²) */
  private get classDecelMs2(): number {
    return this.classId === 'gt3' ? 16 : 32;
  }
  /** Cached dry GGV limits per vehicleId for closed-wheel follow-mode braking deceleration */
  private readonly followLimits = new Map<string, CarLimits>();
  private dryFollowCapDecelMs2(sim: SimulatorCar): number {
    if (this.classId === 'f1-2026') return 32;
    const id = sim.vehicleId;
    // Unknown/mod cars without a GGV table use a conservative 12 m/s² (~1.2 g) follow-braking cap
    if (!id || !(id in GGV_TABLES)) return 12;
    let lim = this.followLimits.get(id);
    if (!lim) {
      lim = carLimitsFor(id, 1);
      this.followLimits.set(id, lim);
    }
    return lim.braking(Math.max(15, sim.vxMs));
  }
  /** The braking the follow rule takes for the car being planned: class/car capability × weather grip (followWet) */
  private dryFollowDecelMs2 = 32;
  private followDecelMs2 = 32;
  /** Braking deceleration used for followCapMs (uses measured GT3/road braking so packs don't brake-check 100 m early) */
  private followStopDecelMs2 = 32;
  private dryFollowStopDecelMs2 = 32;
  /** The braking the tow takes from the car being planned (`towBrakeLossMs2`): followCapMs takes it off its brakes */
  private followTowLossMs2 = 0;
  /** The room to the player's car the car being planned keeps (`playerMarginM`, more for some, `planPlayerMarginM`) */
  private playerMarginNowM = DEFAULT_RACECRAFT.playerMarginM;
  /** Grid of the next race */
  public gridOrder: AiGridOrder;
  public playerGrid: PlayerGridSlot;
  /** Added to every driver's temperament (`RACE_AGGRESSION_OFFSET`): the race setup's clean / normal / hard */
  public aggressionAdd = 0;
  /** The player's code and colour, from the next start (`AiRace.playerDriver`); null: 'YOU' in red */
  public playerDriver: RaceDriverLabel | null = null;
  /** Race control: contacts judged, penalties, yellow flags, the messages for the HUD (with the codes the race shows) */
  public readonly raceControl = new RaceIncidents(PLAYER_CODE, (code) => this.labelOf(code));
  /** Decaying session-level incident heat that briefly calms field caution after crash clusters */
  private readonly sessionCalm = new SessionCalmTracker();
  /**
   * A private room's race (room-ai.ts, `startRoomRace`): the field drives its AI cars round the host's car (`player`) and
   * the other players' (`remote` cars) on the room race's clock. Its own lights, rolling start, flags, VSC, race
   * control and classification are off (the room race has its own), and it never touches the host's car beyond the
   * contact the room's rules allow. Null in an AI race
   */
  private room: (RoomFieldOptions & { raceTimeS: number; flagOut: boolean; finalLaps: number | null }) | null = null;

  constructor(
    private readonly track: BuiltTrackData,
    private readonly player: SimulatorCar,
    drivers: AiDriverDef[] = AI_DRIVERS,
    environment?: TrackEnvironment,
    options: AiFieldOptions = {}
  ) {
    this.damageLevel = options.damage ?? 'reduced';
    this.localPlanner = options.localPlanner ?? false;
    this.rc = { ...DEFAULT_RACECRAFT, ...(options.racecraft ?? {}) };
    this.gridOrder = options.gridOrder ?? 'pace';
    this.playerGrid = options.playerGrid ?? 'back';
    this.environment = environment ?? new TrackEnvironment(track);
    this.pitLane = track.pitLane ?? null;
    this.ownsEnvironment = !environment;
    this.spectate = options.spectate ?? false;
    this.classId = options.classId ?? classOf(player);
    this.trackId = options.trackId ?? track.id ?? DEFAULT_TRACK_ID;
    this.skillLevel = clamp(options.skill ?? AI_SKILL_DEFAULT, 0, 100);
    this.mods = aiSkillModifiers(this.skillLevel);
    this.seed = (options.seed ?? Math.floor(Math.random() * 2 ** 31)) >>> 0;
    this.rng = seededRng(this.seed);
    this.learning = options.learning ?? true;
    this.persistLearning = options.persistLearning ?? false;
    this.corners = cornerSections(track);
    const library = options.library ?? AI_TUNING_LIBRARY;
    let tuning: AiTrackTuning | null = null;
    for (const [i, d] of drivers.entries()) {
      const sim = options.peers?.[i] ?? (player.createAiPeerCar ? player.createAiPeerCar() : new F1Physics2026(track));
      sim.assistPreset = 'pro';
      // Pro starts a car on its own ABS and TC, a player's dials: the field drives its rejoins (`out.inputs`) without
      // them, as ever
      sim.setLiveTuner?.({ absLevel: 0, tcLevel: 0 });
      sim.aiAutopilot = true;
      // The field rejoins its own cars after a spin, by driving, not by the car's own teleport
      sim.aiSelfRecovery = false;
      sim.autoGearbox = true;
      // The road, classic and prototype cars kick down a gear out of a corner the auto box left them a gear high in
      // (VehiclePhysics `kickdownWanted`); the F1 cars and the GT3 drive their auto box as it is
      if ('aiKickdown' in sim) sim.aiKickdown = tracksOwnPlanChecks(sim.vehicleId ?? '');
      sim.aiPaceScale = d.pace;
      tuning ??= new AiTrackTuning(track, resolveAiTuning({ classId: this.classId, vehicleId: sim.vehicleId, trackId: this.trackId }, library));
      const car = this.makeCar(`ai_${d.code}`, d.code, d.teamColorHex, sim, sim, d.pace);
      car.aggression = clamp(d.aggression ?? 0, -1, 1);
      car.consistencyBias = clamp(d.consistencyBias ?? 0, -0.2, 0.2);
      car.displayName = d.name;
      car.hooks = driveHooksFor(sim, track);
      this.cars.push(car);
    }
    this.tuning = tuning ?? new AiTrackTuning(track, resolveAiTuning({ classId: this.classId, trackId: this.trackId }, library));
    this.cornerAt = new Int16Array(this.tuning.n);
    for (let i = 0; i < this.tuning.n; i++) {
      const s = (i * track.totalLengthM) / this.tuning.n;
      this.cornerAt[i] = this.corners.findIndex((c) => inSection(s, c.fromM, c.toM, track.totalLengthM));
    }
    if (!this.spectate) {
      this.playerCar = this.makeCar('player', PLAYER_CODE, PLAYER_COLOR, player, null, 1);
      this.cars.push(this.playerCar);
    }
    for (const car of this.cars) this.allSims.push(car.sim);
    // The AI cars' overtaking aids follow the race rules too (the player's are wired by the simulator)
    for (const car of this.cars) if (car.ai) car.ai.raceControl = this.raceControlFor(car.ai);
    this.applySkill();
  }

  /** AI skill 0-100 */
  get skill(): number {
    return this.skillLevel;
  }

  /** Changes the AI level mid-session: pace at once, braking points and corner speeds from a rebuilt target */
  public setSkill(skill: number): void {
    this.skillLevel = clamp(skill, 0, 100);
    this.mods = aiSkillModifiers(this.skillLevel);
    this.applySkill();
    for (const car of this.cars) if (car.ai) {
      this.rebuildTarget(car);
      this.refreshPlan(car);
    }
  }

  private applySkill(): void {
    for (const car of this.cars) {
      if (!car.ai) continue;
      car.ai.aiSkill = this.skillLevel;
      car.basePace = Math.min(1.035, (1 - (1 - car.defPace) * this.mods.spread) * this.mods.paceMult * this.tuning.params.pace);
      car.pace = car.basePace;
    }
  }

  private cornerIndex(s: number): number {
    const L = this.track.totalLengthM;
    const n = this.cornerAt.length;
    return this.cornerAt[Math.floor(((((s % L) + L) % L) / L) * n) % n];
  }

  /** A new lap for an AI car: this lap's inconsistency (pace, braking points, maybe a mistake), then its target speed */
  private newLap(car: FieldCar): void {
    const spread = 1 - clamp(this.tuning.params.consistency + car.consistencyBias, 0, 1);
    const m = this.mods;
    car.pace = car.basePace * (1 + clamp(gaussian(car.rng) * m.lapPaceSigma * spread, -0.03, 0.03));
    for (let k = 0; k < car.cornerBrakeErr.length; k++) {
      car.cornerBrakeErr[k] = Math.max(0, gaussian(car.rng) * m.cornerBrakeSigma * spread);
    }
    // A proper mistake (into one corner too hot, late lockup, or exit snap); its chance is rated at the default
    // consistency 0.85. None on the in-lap after the flag, which would otherwise still count in the race's mistake stats
    const mistake = car.finishTimeS === null && car.rng() < m.mistakesPerLap * (spread / 0.15);
    car.mistakeCorner = mistake && this.corners.length ? Math.floor(car.rng() * this.corners.length) : -1;
    if (car.mistakeCorner >= 0) {
      const r = car.rng();
      car.mistakeKind = r < 0.35 ? 'lockup' : r < 0.75 ? 'missed_apex' : 'exit_snap';
      car.stats.mistakes++;
    }
    this.rebuildTarget(car);
    this.refreshPlan(car);
    this.planStop(car);
  }

  /** An AI car's target speed: its limit profile with the tuning, the skill, what it learnt and this lap's errors */
  private rebuildTarget(car: FieldCar): void {
    const hooks = car.hooks;
    if (!hooks) return;
    const T = this.tuning;
    const m = this.mods;
    const learner = car.learner;
    const target = buildTargetSpeedProfile(
      hooks.base,
      this.track,
      (s) => {
        const k = this.cornerIndex(s);
        const learnt = learner ? learner.offsetsAt(s) : null;
        // Empty until startRace sizes it (setSkill can rebuild the target before that): no error rather than NaN
        const err = k >= 0 ? (car.cornerBrakeErr[k] ?? 0) : 0;
        const isMistakeCorner = k >= 0 && k === car.mistakeCorner;
        const hot = isMistakeCorner
          ? car.mistakeKind === 'exit_snap'
            ? 0.96
            : car.mistakeKind === 'lockup'
              ? 1.04
              : MISTAKE_APEX_SCALE
          : 1;
        const lockBrakeErr = isMistakeCorner && car.mistakeKind === 'lockup' ? -0.04 : 0;
        return {
          brakeMargin: Math.max(0, T.at('brakeMargin', s) + m.brakeMarginAdd + (learnt?.brakeMargin ?? 0) + err + lockBrakeErr),
          apexScale: T.at('apexSpeedScale', s) * m.apexMult * (1 + (learnt?.apex ?? 0)) * hot,
          bumpCaution: T.at('bumpCaution', s),
        };
      },
      hooks.env
    );
    if (car.ai?.vehicleId === 'lc26' && car.ai.aiPlan) return;
    hooks.setTarget(target);
  }

  /** The AI grid and the racing line per class, built on first use */
  private aiTrack: AiTrack | null = null;
  /** Side lanes per racing line and car (sideLanes); null where the car has no usable-road query */
  private readonly sideLanes = new Map<string, SideLanes | null>();

  private lanesFor(sim: SimulatorCar): SideLanes | null {
    if (this.track.pointToPoint) return null;
    const lineId = sim.racingLineId ?? 'f1';
    const key = `${lineId}|${sim.vehicleId ?? ''}`;
    let lanes = this.sideLanes.get(key);
    if (lanes !== undefined) return lanes;
    const rangeAt = (sim as unknown as { lateralRangeAt?: (s: number) => [number, number] }).lateralRangeAt;
    if (typeof rangeAt !== 'function') {
      this.sideLanes.set(key, null);
      return null;
    }
    const t = (this.aiTrack ??= aiTrackFor(this.track));
    lanes = buildSideLanes(t, this.driveLineFor(lineId).n, (s) => rangeAt.call(sim, s), carLimitsFor(sim.vehicleId, PLAN_GRIP), carLimitsFor(sim.vehicleId, PLAN_GRIP * 0.95));
    this.sideLanes.set(key, lanes);
    return lanes;
  }

  /** A driver's temperament in this race: its own, moved by the race setup's aggression */
  private aggressionOf(car: FieldCar): number {
    return clamp(car.aggression + this.aggressionAdd, -1, 1);
  }

  /**
   * Whether a car's autopilot tracks drive plans: where the circuit's line check (scripts/ai/check-lines.ts) found this
   * car can drive the line on the full physics. Elsewhere (a line through Monaco's barriers, an unchecked circuit) it
   * keeps its own driver
   */
  private static tracksPlans(sim: SimulatorCar): boolean {
    return 'aiPlan' in sim && planCheckFor(sim.vehicleId ?? '', sim.racingLineId ?? 'f1')?.ok === true;
  }

  /** Laps covered on the current set of tyres (0 at grid / pit release) */
  private stintLapsOf(car: FieldCar): number {
    const L = Math.max(1, this.track.totalLengthM);
    const lapFrac = clamp(car.sim.sMeters / L, 0, 1);
    return Math.max(0, car.clock.lapsDone - car.stintStartLap + lapFrac);
  }

  /**
   * A car's drive plan: its class's racing line with the speeds its own limits allow at its grip, which is the plan
   * grip times its pace² (skill, this lap's form) and the weather's grip. Rebuilt when that grip moves.
   */
  private refreshPlan(car: FieldCar): void {
    const sim = car.ai;
    if (!sim || !AiOpponentField.tracksPlans(sim)) return;
    // Lap 1 on its own driver: a plan already driven is held back for it, and driven again from lap 2
    const hold = this.holdsPlan(car);
    if (hold && sim.aiPlan) {
      car.heldPlan = sim.aiPlan;
      sim.aiPlan = null;
    } else if (!hold && car.heldPlan) {
      sim.aiPlan = car.heldPlan;
      car.heldPlan = null;
    }
    const weather = this.environment.weatherPaceScale(sim, PLAN_WET_OFF_LINE_M);
    // On a wet road or on rain tyres the weather's pace counts only the water: the tyres' own state takes more (cold
    // slicks the wet rubber's grip, rain tyres past their window their temperature grip), taken to the same 0.65 power
    // (`aiTyreGrip`, in 0.01 steps so a degree of tyre temperature is no new plan). In the dry, respect genuinely cold
    // rubber during opening laps and pit out-laps only, bounded by stint progress so slightly cool compounds are never
    // penalised all race.
    const rawTyreGrip = sim.aiTyreGrip?.() ?? 1;
    const tyreShare =
      weather < 0.999
        ? Math.round(clamp(rawTyreGrip, 0.5, 1) * 100) / 100
        : coldTyrePlanShare({ tyreGrip: rawTyreGrip, stintLaps: this.stintLapsOf(car) });
    const tyres = Math.pow(tyreShare, 0.65);
    // A damaged car (a broken wing, bent suspension) has less grip to plan with, and a puncture leaves its tyre under
    // half: the plan takes the weaker axle's grip too, as a car through a corner is held by its worse end, with the
    // weak tyre on the outside carrying 70 % of its axle (a puncture: 0.6)
    const damaged = damagedGrip(car.damage);
    // The fastest levels plan toward the most grip this car drove cleanly here (the circuit's line check), one step
    // (0.04) under it: the check is a flying lap alone, and a race adds traffic, dirty air and a pack on lap 1 (at
    // the full step the LC26 hit Okayama's barriers four times as often)
    const checked = planCheckFor(sim.vehicleId ?? '', sim.racingLineId ?? 'f1')?.maxGrip;
    const baseCeiling = checked !== undefined ? checked - RACE_GRIP_MARGIN : PLAN_GRIP + 0.03;
    const ceiling = Math.max(PLAN_GRIP, baseCeiling);
    // On a race's first lap the pack brakes into the corners together: hold back half of the extra grip in the dry
    // (and all of it in heavy rain) until lap 2 so the opening corners stay clean while Alien remains brisk off the start
    const reach =
      this.started && car.clock.lapsDone === 0 ? (weather < 0.92 ? 0 : 0.45 * this.mods.gripReach) : this.mods.gripReach;
    const wetLap1Margin = this.started && car.clock.lapsDone === 0 && weather < 0.88 ? 0.94 : 1;
    const planGrip = (PLAN_GRIP + (ceiling - PLAN_GRIP) * reach) * wetLap1Margin;
    const rawGrip = planGrip * car.pace * car.pace * weather * weather * tyres * tyres * damaged;
    // Never plan past a circuit's checked clean grip ceiling in dry conditions (keeps Alien fast without overshooting kerbs)
    const maxSafeGrip = checked !== undefined && weather >= 0.999 ? Math.max(0.85, checked - 0.01) : Infinity;
    const grip = Math.round(Math.min(rawGrip, maxSafeGrip) * 200) / 200;
    if ((sim.aiPlan ?? car.heldPlan) && grip === car.planGrip) {
      // Back on the grip it has: a plan still being built for another is dropped
      this.dropPlanJob(car);
      return;
    }
    const key = `${sim.vehicleId ?? ''}|${sim.racingLineId ?? 'f1'}|${grip}`;
    const known = this.planMemo.get(key);
    if (known) {
      this.dropPlanJob(car);
      this.installPlan(car, known, grip, key);
      return;
    }
    const line = this.driveLineFor(sim.racingLineId ?? 'f1');
    const t = this.aiTrack as AiTrack;
    // A car's first plan is built at once: it has nothing else to drive
    if (!(sim.aiPlan ?? car.heldPlan)) {
      this.installPlan(car, makeDrivePlan(t, line, carLimitsFor(sim.vehicleId, grip)), grip, key);
      return;
    }
    // A plan being built finishes first, even for a grip that has moved on since: restarting it on every change of
    // the weather could keep a car on its old plan for good. Its next refresh starts the one it wants then
    if (car.planJob) return;
    car.planJob = { grip, job: drivePlanJob(t, line, carLimitsFor(sim.vehicleId, grip), Math.ceil(this.planSliceWork(t) / 4)) };
    this.planQueue.push(car);
  }

  /**
   * The race rule Fuel use at the grid (race-fuel.ts): every car takes the fuel its own measured lap needs for the
   * race's laps (a timed race's, at that lap's pace), the run to the line from its grid spot and the reserve; the
   * player's moved by their garage's starting fuel. A car that cannot be measured, or one whose need is more than its
   * tank holds (no fuel goes in during a race), leaves every car on its garage's fixed load
   */
  private fillRaceFuel(): void {
    const L = this.track.totalLengthM;
    const minutes = this.timeLimitS === null ? undefined : this.raceMinutes;
    const loads: [SimulatorCar, RaceFuelLoad][] = [];
    for (const car of this.cars) {
      const lap = this.raceFuelLapOf(car.sim);
      if (!lap) return;
      const needKg = raceFuelNeedKg(lap, raceFuelLaps(this.raceLaps, minutes, lap.lapS), leadInLaps(car.sim.sMeters, L));
      if (needKg > lap.tankKg) return;
      loads.push([car.sim, { needKg, ownOffset: car.isPlayer }]);
    }
    for (const [sim, load] of loads) sim.setRaceFuel?.(load);
  }

  /**
   * A car's lap of fuel at race pace (race-fuel.ts): its copy driven a lap of its class's line on the fastest plan an AI
   * car builds here in the dry (`refreshPlan`'s grip ceiling). Null for a car that cannot measure one
   */
  private raceFuelLapOf(sim: SimulatorCar): RaceFuelLap | null {
    if (!sim.raceFuelLap || !sim.setRaceFuel) return null;
    const lineId = sim.racingLineId ?? 'f1';
    const grip = raceFuelPlanGrip(sim.vehicleId, lineId);
    const key = `${sim.vehicleId ?? ''}|${lineId}|${grip}`;
    if (!this.fuelLaps.has(key)) {
      const line = this.driveLineFor(lineId);
      const plan = makeDrivePlan(this.aiTrack as AiTrack, line, carLimitsFor(sim.vehicleId, grip));
      this.fuelLaps.set(key, sim.raceFuelLap(plan));
    }
    return this.fuelLaps.get(key) ?? null;
  }

  /**
   * Drive plans built a slice at a time, a fixed share of one per field update (the same on every run of a seed): a
   * plan is ~8 ms of work on a fast laptop and each car wants a new one most laps, which built at once was a hitch
   * every time a car crossed the line. Until its new plan is ready a car drives its last one
   */
  private readonly planQueue: FieldCar[] = [];
  private readonly planMemo = new Map<string, AiDrivePlan>();
  private readonly driveLines = new Map<string, DriveLine>();

  /** A plan's slices: about a sixteenth of a plan per field update */
  private planSliceWork(t: AiTrack): number {
    return Math.ceil(planCost(t) / 16);
  }

  /** The racing line of a class on the AI grid, with what every plan on it shares */
  private driveLineFor(lineId: RacingLineId): DriveLine {
    this.aiTrack ??= aiTrackFor(this.track);
    const t = this.aiTrack;
    let line = this.driveLines.get(lineId);
    if (!line) {
      const offsets = new Float64Array(t.n);
      for (let i = 0; i < t.n; i++) offsets[i] = aiLineOffsetM(this.track.getSampleAtDistance(i * t.ds), lineId);
      line = driveLineOf(t, offsets);
      this.driveLines.set(lineId, line);
    }
    return line;
  }

  private installPlan(car: FieldCar, plan: AiDrivePlan, grip: number, key: string): void {
    const sim = car.ai;
    if (!sim) return;
    // The plans of this field by car, line and grip, the most recent few: cars on the same grip share one
    this.planMemo.delete(key);
    this.planMemo.set(key, plan);
    if (this.planMemo.size > PLAN_MEMO_MAX) this.planMemo.delete(this.planMemo.keys().next().value as string);
    car.planGrip = grip;
    if (this.holdsPlan(car)) {
      car.heldPlan = plan;
      return;
    }
    sim.aiPlan = plan;
    // The LC26's driver takes a tuning target in place of its profile's speeds: with a plan, the plan's speeds rule
    if (sim.vehicleId === 'lc26') car.hooks?.setTarget(null);
  }

  /** A car that tracks plans its own way races lap 1 on its own driver (`planLap1Own`) */
  private holdsPlan(car: FieldCar): boolean {
    return this.rc.planLap1Own > 0 && this.started && car.clock.lapsDone === 0 && tracksOwnPlanChecks(car.ai?.vehicleId ?? '');
  }

  private dropPlanJob(car: FieldCar): void {
    if (!car.planJob) return;
    car.planJob = null;
    const i = this.planQueue.indexOf(car);
    if (i >= 0) this.planQueue.splice(i, 1);
  }

  /** This update's slice of the plans being built, first asked first served */
  private runPlanJobs(): void {
    if (!this.planQueue.length || !this.aiTrack) return;
    let budget = this.planSliceWork(this.aiTrack);
    while (budget > 0 && this.planQueue.length) {
      const car = this.planQueue[0];
      const pending = car.planJob;
      const sim = car.ai;
      if (!pending || !sim) {
        this.planQueue.shift();
        continue;
      }
      const r = pending.job.next();
      if (!r.done) {
        budget -= r.value;
        continue;
      }
      this.planQueue.shift();
      car.planJob = null;
      this.installPlan(car, r.value, pending.grip, `${sim.vehicleId ?? ''}|${sim.racingLineId ?? 'f1'}|${pending.grip}`);
    }
  }

  /**
   * Lines a private room's AI cars up on the room's grid (room-ai.ts): each in its slot, the host's car left where the
   * room race put it, the road's state and weather as they are. The cars hold there until `roomGo`
   */
  public startRoomRace(opts: RoomFieldOptions): void {
    this.room = { ...opts, raceTimeS: 0, flagOut: false, finalLaps: null };
    // A timed room race: its laps estimated from the field's own pace, for the stints (the room race fixes the count)
    if (this.raceMinutes !== undefined && this.timeLimitS !== null) this.raceLaps = timedRaceLapEstimate(this.raceMinutes, this.estimatedLapS());
    this.finalLaps = null;
    const L = this.track.totalLengthM;
    this.raceCount++;
    for (const car of this.planQueue) car.planJob = null;
    this.planQueue.length = 0;
    const ai = this.cars.filter((c) => c.ai !== null);
    ai.forEach((c, i) => (c.gridSlot = opts.aiSlots[i] ?? opts.fieldSize - ai.length + i));
    for (const car of this.cars) {
      if (car.isPlayer) {
        car.gridSlot = opts.hostSlot;
        car.prevS = car.sim.sMeters;
        car.clock.reset(car.sim.sMeters);
        car.craft.reset();
        continue;
      }
      if (!car.ai) continue;
      const sim = car.ai;
      if (car.pitRun) sim.endPitDrive?.();
      car.pitRun = null;
      car.lodTier = 1;
      car.lodDwellS = 0;
      sim.aiPhysicsLod?.(1);
      sim.resetToStartGrid(!opts.standing, car.gridSlot, opts.standing ? undefined : opts.fieldSize, true);
      offQualifyingTyres(sim);
      sim.aiLineBiasM = 0;
      sim.aiSpeedCapMs = Infinity;
      sim.aiErsIntent = null;
      car.rng = seededRng(this.seed ^ hashString(car.code));
      car.cornerBrakeErr = new Float32Array(this.corners.length);
      car.mistakeCorner = -1;
      car.mistakeKind = 'missed_apex';
      car.activeMistake = null;
      car.nextMistakeAtS = 0;
      car.stats = emptyStats();
      car.wasOff = false;
      car.lastWallMs = sim.telemetry.f12026?.wallImpact?.atMs ?? 0;
      car.prevVx = 0;
      car.contact = false;
      car.defending = false;
      car.inWallHit = false;
      car.learner = this.learning ? new AiSectionLearner(this.corners, L) : null;
      car.damage.level = this.damageLevel;
      car.damage.rng = seededRng((this.seed + this.raceCount * 0x9e37) ^ hashString(car.code) ^ 0x5bd1e995);
      car.damage.reset();
      sim.setDamageEffects?.(null);
      car.retired = false;
      car.retiredAtS = null;
      car.retiredReason = null;
      car.removed = false;
      car.pitWant = null;
      car.pitStops = 0;
      car.compoundsUsed.clear();
      car.compoundsUsed.add(sim.tireCompound);
      car.stintStartLap = 0;
      car.lapStartTyreWear = 0;
      car.pitLaps = [];
      car.lastWallDamageMs = sim.telemetry.f12026?.wallImpact?.atMs ?? 0;
      car.craft.reset();
      if (car.control) {
        const traits = aiControlTraits(this.skillLevel, car.rng());
        car.control.reactionS = traits.reactionS;
        car.control.catchSlipRad = traits.catchSlipRad;
        car.control.reset();
      }
      const launchDraw = launchReactionS(this.skillLevel, car.rng(), car.rng());
      car.launchReactS = opts.standing ? launchDraw : 0;
      car.rollingGreenAtS = 0;
      car.startLaneM = sim.lateralOffsetM;
      car.biasM = clamp(sim.lateralOffsetM - aiLineOffsetM(this.track.getSampleAtDistance(sim.sMeters), sim.racingLineId), -6, 6);
      car.biasVelMs = 0;
      sim.aiLineBiasM = car.biasM;
      car.stuckS = 0;
      car.launched = !opts.standing;
      car.slowS = 0;
      car.slowFlag = false;
      car.prevS = sim.sMeters;
      car.clock.reset(sim.sMeters);
    }
    // The weather on the AI cars (and rain tyres fitted) before their first plans: the road's own state is the room's
    this.environment.update(0, this.aiSims());
    for (const car of this.cars) {
      if (car.ai) this.newLap(car);
      this.syncPeer(car);
    }
    if (this.pitLane) {
      let slot = 1;
      for (const c of this.cars) if (!c.remote) c.pitBox = pitBoxIndex(this.pitLane, c.isPlayer ? 0 : slot++, this.cars.length);
      this.environment.aiTyresByField = (sim) => this.callsTyres(sim);
    }
    this.weatherTyres.reset(this.seed + this.raceCount * 0x9e37);
    this.weatherCallAtS = 0;
    this.raceTimeS = 0;
    this.gapTimer.reset();
    this.splitTimer.reset();
    this.contactAt.clear();
    this.firstTouch.clear();
    this.started = true;
    this.incidents.length = 0;
    this.raceControl.reset();
    this.sessionCalm.reset();
    this.yellowS.length = 0;
    this.yellowDouble.length = 0;
    this.yellowCar.length = 0;
    this.doubleState.clear();
    this.vsc.reset();
    for (const car of this.cars) this.ownPace(car.sim);
    this.passOrder = [];
    this.passTimerS = 0;
    this.damageHistory.length = 0;
    this.lastDamageHistoryS = -Infinity;
    this.phase = 'lights';
    this.lightsOn = 0;
    this.preStartS = 0;
    this.rollingFormation = false;
    this.rollingPaceMs = 0;
    this.rollingGreenAtS = 0;
  }

  /**
   * The room race's lights went out (or its rolling start began): the AI cars race. `rollingPaceMs`: the formation pace
   * they hold until `roomGreen` (null: a standing start, or no formation)
   */
  public roomGo(rollingPaceMs: number | null): void {
    if (!this.room || this.phase !== 'lights') return;
    this.phase = 'racing';
    this.lightsOn = 0;
    if (rollingPaceMs !== null && rollingPaceMs > 5) {
      this.rollingFormation = true;
      this.rollingPaceMs = rollingPaceMs;
      for (const car of this.cars) {
        if (!car.ai) continue;
        car.ai.aiSpeedCapMs = rollingPaceMs;
        car.ai.aiTopSpeedOpen = false;
      }
    }
  }

  /** The room race's rolling start went green */
  public roomGreen(): void {
    if (this.room) this.releaseRollingStart();
  }

  /**
   * The room race's clock before each update: its race time (s), whether anyone took the flag, and the laps the race
   * ends at once that is fixed short of its own: a timed race's count once its time is up, an early chequered flag's
   * (race-session.ts `endLaps`; null while neither)
   */
  public setRoomClock(raceTimeS: number, flagOut: boolean, finalLaps: number | null = null): void {
    if (!this.room) return;
    this.room.raceTimeS = raceTimeS;
    this.room.flagOut = flagOut;
    this.room.finalLaps = finalLaps;
    // (a count that came in lower than the laps an AI car ran on: it took the flag at that crossing)
    if (finalLaps !== null) for (const car of this.cars) if (car.ai) car.clock.finishAtLap(finalLaps);
  }

  /**
   * Race control's calls on the player for the status: copied again only when the list changed since the last copy (its
   * length or its last call: a reset and as many new calls between two statuses still reads as a change)
   */
  private playerCallsCopy(): { lap: number; reason: string }[] | undefined {
    const calls = this.raceControl.playerCalls;
    const last = calls[calls.length - 1];
    const seen = this.playerCallsSeen;
    if (seen.length !== calls.length || seen.last !== last) {
      this.playerCallsSeen = { length: calls.length, last, copy: calls.length ? calls.map(({ lap, reason }) => ({ lap, reason })) : undefined };
    }
    return this.playerCallsSeen.copy;
  }

  /** A timed race's time (s from the lights); null in a race over laps */
  private get timeLimitS(): number | null {
    return raceTimeLimitS({ raceMinutes: this.raceMinutes });
  }

  /**
   * The laps every lap clock runs to now: the race's laps, or in a timed race none a car could reach before the time is
   * up, then one more than the most laps any car still running had done when it ran out (exact here: every car's
   * clock is this field's). A rewind to before the time un-fixes it; a room's race takes the room race's count
   */
  private lapsToRunNow(): number {
    const limitS = this.timeLimitS;
    // (a room's race over laps ends sooner under an early chequered flag)
    if (limitS === null) return Math.min(this.raceLaps, this.room?.finalLaps ?? Infinity);
    if (this.room) return this.room.finalLaps ?? TIMED_RACE_MAX_LAPS;
    if (this.phase === 'lights' || this.raceTimeS < limitS) {
      this.finalLaps = null;
      return TIMED_RACE_MAX_LAPS;
    }
    if (this.finalLaps === null) {
      const running = this.cars.filter((c) => !c.removed && !(c.retired && (c.retiredAtS ?? 0) < limitS));
      this.finalLaps = finalLapsAt(running.map((c) => c.clock.lapsDoneAt(limitS)));
    }
    return this.finalLaps;
  }

  /** The most laps a car of this race runs: the race's, a timed race's count once fixed, the cap before */
  private get lapCap(): number {
    return this.timeLimitS === null ? this.raceLaps : (this.finalLaps ?? this.room?.finalLaps ?? TIMED_RACE_MAX_LAPS);
  }

  /**
   * A lap at the field's own pace (s), for a timed race's lap estimate: an AI car's own speeds round the lap (or the
   * circuit's ideal ones), a few per cent off for a race lap
   */
  private estimatedLapS(): number {
    const L = this.track.totalLengthM;
    const car = this.cars.find((c) => c.ai) ?? this.cars[0];
    const pace = car ? this.ownPace(car.sim) : null;
    const step = 10;
    let t = 0;
    for (let s = 0; s < L; s += step) {
      const v = pace ? ownSpeedAt(pace, s, false) : this.track.getSampleAtDistance(s).optimalSpeedKmh / 3.6;
      t += Math.min(step, L - s) / Math.max(5, v);
    }
    return t * 1.04;
  }

  /**
   * The other players' cars where they are drawn now (each frame, before the update). A car not listed is off the road
   * until it is listed again, its race distance then taken afresh
   */
  public setRoomRemotes(remotes: readonly RoomRemoteInput[]): void {
    if (!this.room) return;
    const seen = new Set<string>();
    for (const r of remotes) {
      const id = `remote:${r.id}`;
      seen.add(id);
      let car = this.cars.find((c) => c.id === id);
      const sim = car ? (car.sim as unknown as RoomRemoteSim) : new RoomRemoteSim(this.track, r.vehicle);
      sim.setPose(r);
      if (!car) {
        car = this.makeCar(id, r.code, r.color, asFieldCar(sim), null, 1, true);
        car.removed = true;
        this.cars.push(car);
      }
      car.gridSlot = r.slot;
      if (car.removed) {
        // Back on the road: its race distance from what it reports (else from where it is)
        car.removed = false;
        car.clock.rewindTo(sim.sMeters, this.raceTimeS, r.distM ?? undefined);
        car.prevS = sim.sMeters;
        car.craft.reset();
      }
    }
    for (const car of this.cars) if (car.remote && !seen.has(car.id)) car.removed = true;
  }

  /** The host's car is off the road for the AI cars (paused: not driven, a ghost to everyone) */
  public setRoomHostOff(off: boolean): void {
    if (!this.room) return;
    const me = this.cars.find((c) => c.isPlayer);
    if (!me || me.removed === off) return;
    me.removed = off;
    if (!off) {
      me.prevS = me.sim.sMeters;
      me.craft.reset();
    }
  }

  /** Each AI car, in driver order: live views, read every frame (room-ai.ts) */
  public roomCars(): RoomCarState[] {
    return this.cars.flatMap((c) => {
      const sim = c.ai;
      if (!sim) return [];
      return [
        {
          sim,
          peer: c.peer,
          clock: c.clock,
          code: c.code,
          get retired() {
            return c.retired;
          },
          get removed() {
            return c.removed;
          },
          get incident() {
            return c.retired || c.control?.incident === true;
          },
          get inPit() {
            return c.pitRun !== null;
          },
        },
      ];
    });
  }

  /** An AI car's side of a contact with another player's car (room-ai.ts resolves it): its damage, and the knock */
  public roomCarHit(sim: SimulatorCar, impactMs: number, localX: number, localZ: number): void {
    const car = this.cars.find((c) => c.ai === sim);
    if (!this.room || !car || impactMs <= 1) return;
    car.contact = true;
    car.stats.contacts++;
    const report = car.damage.registerImpact({ localX, localZ, speedMs: impactMs, source: 'car' });
    if (report) this.incidents.push({ kind: 'damage', code: car.code, isPlayer: false, report, source: 'car' });
  }

  public attachTrackRoot(root: THREE.Object3D): void {
    for (const car of this.cars) {
      car.ai?.attachTrackRoot?.(root);
    }
  }

  private makeCar(
    id: string,
    code: string,
    teamColorHex: string,
    sim: SimulatorCar,
    ai: SimulatorCar | null,
    pace: number,
    remote = false
  ): FieldCar {
    const clock = new LapClock(this.track.totalLengthM);
    const box = contactBoxOf(sim);
    return {
      clock,
      get distM() {
        return clock.distM;
      },
      get finishTimeS() {
        return clock.finishTimeS;
      },
      get finishLaps() {
        return clock.finishLaps;
      },
      get bestLapMs() {
        return clock.bestLapMs;
      },
      get lastLapMs() {
        return clock.lastLapMs;
      },
      id,
      code,
      label: code,
      teamColorHex,
      isPlayer: ai === null && !remote,
      lodTier: 1,
      lodDwellS: 0,
      remote,
      sim,
      ai,
      defPace: pace,
      basePace: pace,
      pace,
      aggression: 0,
      consistencyBias: 0,
      hooks: null,
      learner: null,
      rng: Math.random,
      cornerBrakeErr: new Float32Array(0),
      mistakeCorner: -1,
      mistakeKind: 'missed_apex',
      activeMistake: null,
      nextMistakeAtS: 0,
      stats: emptyStats(),
      wasOff: false,
      lastWallMs: 0,
      prevVx: 0,
      inWallHit: false,
      contact: false,
      control: ai ? new AiCarControl() : null,
      damage: new CarDamage(this.damageLevel, box.halfLengthM, box.halfWidthM, seededRng(hashString(code) ^ 0x5bd1e995), box.centreAheadM),
      retired: false,
      retiredAtS: null,
      retiredReason: null,
      removed: false,
      lastWallDamageMs: 0,
      pitRun: null,
      pitWant: null,
      pitLaps: [],
      pitStops: 0,
      compoundsUsed: new Set<TireCompound>([sim.tireCompound]),
      stintStartLap: 0,
      lapStartTyreWear: 0,
      pitBox: 0,
      craft: new RacecraftMemory(),
      gridSlot: 0,
      planGrip: 0,
      planJob: null,
      heldPlan: null,
      local: null,
      localAtS: -Infinity,
      intentD: null,
      defending: false,
      startLaneM: null,
      launchReactS: 0,
      rollingGreenAtS: 0,
      prevS: 0,
      fieldIndex: 0,
      tickSlot: -1,
      biasM: 0,
      biasTargetM: 0,
      biasRateMs: 0,
      biasVelMs: 0,
      hazardUntilS: 0,
      hazardPass: 0,
      hazardMemo: false,
      launched: false,
      slowS: 0,
      slowFlag: false,
      stuckS: 0,
      peer: {
        peerId: id,
        driverCode: code,
        teamColorHex,
        vehicle: sim.vehicleId ?? this.player.vehicleId,
        position: sim.worldPosition.clone(),
        quaternion: sim.worldQuaternion.clone(),
        linearVelocity: new THREE.Vector3(),
        steerAngle: 0,
        wheelRPMs: [0, 0, 0, 0],
        throttle: 0,
        brake: 0,
        trackS: sim.sMeters,
        speedKmh: 0,
        isAiPeer: true,
      },
    };
  }

  /**
   * The codes and colours this race shows: the player's driver (or 'YOU' in red), and each AI driver's own code unless
   * it is the player's. Set at every start: a field built ahead or raced again may have another player's driver
   */
  private applyLabels(): void {
    const player = this.cars.find((c) => c.isPlayer);
    if (player) {
      player.label = player.peer.driverCode = this.playerDriver?.code || PLAYER_CODE;
      player.teamColorHex = player.peer.teamColorHex = this.playerDriver?.color || PLAYER_COLOR;
    }
    const ai = this.cars.filter((c) => !c.isPlayer);
    const codes = aiRaceCodes(ai.map((c) => c.code), player?.label ?? '');
    ai.forEach((c, i) => (c.label = c.peer.driverCode = codes[i]));
  }

  /** The code the race shows for a car's code */
  private labelOf(code: string): string {
    return this.cars.find((c) => c.code === code)?.label ?? code;
  }

  /** The player is held on the grid until the lights go out */
  get playerFrozen(): boolean {
    return this.phase === 'lights';
  }

  get gridStanding(): boolean {
    return this.phase === 'lights' && this.preStartS > 0;
  }

  /** True while a rolling start is holding formation pace before the green flag */
  get isRollingFormation(): boolean {
    return this.rollingFormation;
  }

  /** Compact key of the active rolling-start stage/countdown for immediate worker-to-page status push */
  get rollingCueKey(): string {
    return this.rollingFormation ? String(this.rollingStageOrder) : '';
  }

  /**
   * Lines the field up: AI cars in grid order, the player behind them. A standing start runs the
   * light sequence (five reds one second apart, then a random 0.2–3 s hold); a rolling start
   * queues the cars on the approach at one formation speed and holds formation pace until the
   * leader crosses Start/Finish (or accelerates in the final acceleration zone).
   */
  public startRace(standing: boolean): void {
    const L = this.track.totalLengthM;
    this.raceCount++;
    // A timed race: its laps estimated from the field's pace, for the pit plans and the stints (never a finish line)
    this.finalLaps = null;
    if (this.raceMinutes !== undefined && this.timeLimitS !== null && !this.room) {
      this.raceLaps = timedRaceLapEstimate(this.raceMinutes, this.estimatedLapS());
      this.pitStopsRequired = Math.min(this.pitStopsRequired, Math.max(0, this.raceLaps - 2));
    }
    this.lapsNow = this.lapsToRunNow();
    this.wetDrsLockout.reset();
    this.applyLabels();
    this.environment.reset();
    this.assignGrid();
    // Plans the last race was still building are for its grips
    for (const car of this.planQueue) car.planJob = null;
    this.planQueue.length = 0;
    this.cars.forEach((car) => {
      // A car mid-stop is out of the lane first: the grid places it
      if (car.pitRun) car.ai?.endPitDrive?.();
      car.pitRun = null;
      car.lodTier = 1;
      car.lodDwellS = 0;
      car.ai?.aiPhysicsLod?.(1);
      car.sim.resetToStartGrid(!standing, car.gridSlot, standing ? undefined : this.cars.length, true);
      if (car.ai) {
        offQualifyingTyres(car.ai);
        car.ai.aiLineBiasM = 0;
        car.ai.aiSpeedCapMs = Infinity;
        car.ai.aiErsIntent = null;
        car.rng = seededRng(this.seed ^ hashString(car.code));
        car.cornerBrakeErr = new Float32Array(this.corners.length);
        car.mistakeCorner = -1;
        car.mistakeKind = 'missed_apex';
        car.activeMistake = null;
        car.nextMistakeAtS = 0;
        car.stats = emptyStats();
        car.wasOff = false;
        car.lastWallMs = car.ai.telemetry.f12026?.wallImpact?.atMs ?? 0;
        car.prevVx = 0;
        car.contact = false;
        car.defending = false;
        car.inWallHit = false;
        car.learner = this.learning
          ? new AiSectionLearner(
              this.corners,
              L,
              this.persistLearning ? loadLearnedCorners(this.trackId, this.classId, car.code, this.corners.length) : undefined
            )
          : null;
      }
      car.damage.level = this.damageLevel;
      car.damage.rng = seededRng((this.seed + this.raceCount * 0x9e37) ^ hashString(car.code) ^ 0x5bd1e995);
      car.damage.reset();
      car.sim.setDamageEffects?.(null);
      car.retired = false;
      car.retiredAtS = null;
      car.retiredReason = null;
      car.removed = false;
      car.pitWant = null;
      car.pitStops = 0;
      car.compoundsUsed.clear();
      car.compoundsUsed.add(car.sim.tireCompound);
      car.stintStartLap = 0;
      car.lapStartTyreWear = 0;
      car.pitLaps = car.ai && this.pitLane ? plannedStopLaps(this.raceLaps, this.pitStopsRequired, car.rng) : [];
      car.lastWallDamageMs = car.sim.telemetry.f12026?.wallImpact?.atMs ?? 0;
      car.craft.reset();
      if (car.control) {
        const traits = aiControlTraits(this.skillLevel, car.rng());
        car.control.reactionS = traits.reactionS;
        car.control.catchSlipRad = traits.catchSlipRad;
        car.control.reset();
      }
      // A standing start only: a rolling one holds formation pace until green flag, then reacts smoothly
      const launchDraw = car.ai ? launchReactionS(this.skillLevel, car.rng(), car.rng()) : 0;
      car.launchReactS = standing ? launchDraw : 0;
      car.rollingGreenAtS = 0;
      // Start from the grid slot's lane, not the racing line, so neither AI nor player autopilot swerves across rows off the grid
      car.startLaneM = standing ? car.sim.lateralOffsetM : car.ai ? car.sim.lateralOffsetM : null;
      car.biasM = car.ai ? clamp(car.sim.lateralOffsetM - aiLineOffsetM(this.track.getSampleAtDistance(car.sim.sMeters), car.ai.racingLineId), -6, 6) : 0;
      car.biasVelMs = 0;
      if (car.ai) car.ai.aiLineBiasM = car.biasM;
      car.stuckS = 0;
      car.launched = !standing;
      car.slowS = 0;
      car.slowFlag = false;
      car.prevS = car.sim.sMeters;
      car.clock.reset(car.sim.sMeters);
    });
    // Fuel use: each car's load goes in on its grid spot (the placement above put the garage's back)
    if (this.fuelUse) this.fillRaceFuel();
    // Push the starting weather sample to every car and fit AI rain tyres BEFORE building Lap 1 drive plans,
    // so wet starts never build their initial plan on dry slicks or launch with stale waterMm = 0
    this.environment.update(0, this.allSims);
    for (const car of this.cars) {
      // After the per-race state above is cleared (newLap reads finishTimeS) and rain tyres are fitted
      if (car.ai) this.newLap(car);
      this.syncPeer(car);
    }
    this.player.aiAutopilot = false;
    // Pit boxes: the player's near the middle of the lane (the page works out the same one), the AI cars' spread over
    // the rest; and with a pit lane, rain tyres go on through a stop
    if (this.pitLane) {
      let slot = 1;
      for (const c of this.cars) c.pitBox = pitBoxIndex(this.pitLane, c.isPlayer ? 0 : slot++, this.cars.length);
      this.environment.aiTyresByField = (sim) => this.callsTyres(sim);
    }
    this.weatherTyres.reset(this.seed + this.raceCount * 0x9e37);
    this.weatherCallAtS = 0;
    this.playerPenaltyS = 0;
    this.playerDq = false;
    this.raceTimeS = 0;
    this.gapTimer.reset();
    this.splitTimer.reset();
    this.playerSplits.reset();
    this.contactAt.clear();
    this.firstTouch.clear();
    this.started = true;
    this.incidents.length = 0;
    this.raceControl.reset();
    this.sessionCalm.reset();
    this.yellowS.length = 0;
    this.yellowDouble.length = 0;
    this.yellowCar.length = 0;
    this.doubleState.clear();
    this.yellowPasses.reset();
    this.blueFlags.reset();
    this.vsc.reset();
    // Each car's own pace, built now rather than at its first hazard check mid-race (~10 ms a model)
    for (const car of this.cars) this.ownPace(car.sim);
    this.passOrder = [];
    this.passTimerS = 0;
    this.damageHistory.length = 0;
    this.lastDamageHistoryS = -Infinity;
    this.phase = standing ? 'lights' : 'racing';
    this.lightsOn = 0;
    this.lightsTimerS = 0;
    // After qualifying the grid stands a few seconds before the lights, for its order to be read (unless a show has
    // just gone down it pair by pair)
    this.preStartS = standing && this.qualiResults && !this.qualifying?.gridShown ? QUALIFYING_GRID_SHOW_S : 0;
    this.holdS = 0.2 + this.rng() * 2.8;
    // Rolling start: hold the AI field at the circuit's pit-lane speed limit (default 60 km/h) until P1 crosses Start/Finish
    const leader = this.cars.find((c) => c.gridSlot === 0) ?? this.cars[0];
    const spawnSpeeds = this.cars.map((c) => c.sim.vxMs).filter((v) => v > 5);
    const wetRollingScale = leader ? clamp(this.environment.weatherPaceScale(leader.sim), 0.72, 1) : 1;
    const pitLimitMs = (this.track.pitLane?.limitKmh ?? 60) / 3.6;
    const paceMs = spawnSpeeds.length > 0 ? Math.min(pitLimitMs * wetRollingScale, Math.min(...spawnSpeeds)) : 0;
    this.rollingFormation =
      !standing && !this.track.pointToPoint && paceMs > 5 && leader !== undefined && leader.clock.distM < -5;
    this.rollingPaceMs = this.rollingFormation ? paceMs : 0;
    this.rollingGreenAtS = 0;
    this.rollingLeaderStallS = 0;
    this.rollingDistanceToLineM = this.rollingFormation ? Math.max(0, -(leader?.clock.distM ?? 0)) : 0;
    this.rollingStageOrder = this.rollingFormation
      ? rollingFormationStep(this.rollingDistanceToLineM, leader?.sim.vxMs ?? paceMs, this.rollingPaceMs, 0).stageOrder
      : 0;
    this.rollingMaxWaitS = this.rollingFormation
      ? Math.max(12, this.rollingDistanceToLineM / Math.max(5, paceMs) + 8)
      : 0;
    if (this.rollingFormation) {
      for (const car of this.cars) {
        if (car.ai) {
          car.ai.aiSpeedCapMs = this.rollingPaceMs;
          car.ai.aiTopSpeedOpen = false;
        }
      }
    }
    this.recordDamageHistory();
  }

  /**
   * Grid slots for the race: the AI cars by pace, or by a qualifying session's worth of scatter (each driver's pace
   * with a lap's spread of luck), and the player's slot among them
   */
  private assignGrid(): void {
    const ai = this.cars.filter((c) => c.ai);
    const rng = seededRng(this.seed ^ 0x9e3779b9);
    const quali = new Map<FieldCar, number>();
    const q = this.qualifying;
    // After qualifying every AI car has its session's pace: its own, with a lap's worth of luck
    for (const c of ai) quali.set(c, this.gridOrder === 'qualifying' || q ? c.basePace * (1 + gaussian(rng) * 0.012) : c.basePace);
    ai.sort((a, b) => (quali.get(b) as number) - (quali.get(a) as number));
    if (this.gridOrder === 'reversed' && !q) ai.reverse();
    const player = this.cars.find((c) => c.isPlayer);
    this.qualiResults = null;
    if (q && q.refLapMs !== null) {
      // The AI cars' laps from the reference at their session's pace, the player's own best clean lap among them
      const refLapMs = q.refLapMs;
      const entries = ai.map((c) => ({ id: c.id, car: c, lapMs: aiQualifyingMs(refLapMs, q.refBase, quali.get(c) as number) }));
      const all: { id: string; car: FieldCar; lapMs: number | null }[] = player ? [...entries, { id: player.id, car: player, lapMs: q.playerMs }] : entries;
      const order = qualifyingOrder(all);
      order.forEach((e, i) => (e.car.gridSlot = i));
      this.qualiResults = order.map((e) => ({ code: e.car.label, isPlayer: e.car.isPlayer, lapMs: e.lapMs }));
      return;
    }
    const n = ai.length + (player ? 1 : 0);
    let playerSlot = n - 1;
    if (this.playerGrid === 'front') playerSlot = 0;
    else if (this.playerGrid === 'middle') playerSlot = Math.floor((n - 1) / 2);
    else if (this.playerGrid === 'random') playerSlot = Math.floor(rng() * n);
    let slot = 0;
    for (const c of ai) {
      if (player && slot === playerSlot) slot++;
      c.gridSlot = slot++;
    }
    if (player) player.gridSlot = playerSlot;
  }

  /** Advances the start procedure and steps the AI cars. Call after the player's physics step. */
  public update(dt: number): void {
    if (!(dt > 0)) return;
    this.runPlanJobs();
    // A room's grid holds until its race says go (`roomGo`)
    if (this.room && this.phase === 'lights') {
      for (const car of this.cars) this.syncPeer(car);
      return;
    }
    if (this.phase === 'lights' && this.preStartS > 0) {
      this.preStartS = Math.max(0, this.preStartS - dt);
      this.capPlayerAutopilot(this.track.totalLengthM, dt);
      for (const car of this.cars) this.syncPeer(car);
      return;
    }
    if (this.phase === 'lights') {
      this.lightsTimerS += dt;
      this.lightsOn = Math.min(5, 1 + Math.floor(this.lightsTimerS / LIGHT_INTERVAL_S));
      if (this.lightsTimerS >= 4 * LIGHT_INTERVAL_S + LIGHT_INTERVAL_S + this.holdS) {
        this.phase = 'racing';
        this.lightsOn = 0;
      }
      // Keep player autopilot capped & aligned to its grid lane through the lights and on the exact lights-out tick
      this.capPlayerAutopilot(this.track.totalLengthM, dt);
      for (const car of this.cars) this.syncPeer(car);
      return;
    }

    // A room's race runs on its own clock (never backwards); its rolling start goes green on the room's word
    if (this.room) this.raceTimeS = Math.max(this.raceTimeS, this.room.raceTimeS);
    else this.raceTimeS += dt;
    this.incidents.length = 0;
    if (!this.room) this.updateRollingFormation(dt);
    if (this.ownsEnvironment) this.environment.update(dt, this.allSims);
    this.callWeatherStops();
    this.updateYellows(dt);
    if (!this.room) this.updateVsc(dt);
    if (!this.room) this.updateWetDrs();
    this.updateSlowCars(dt);
    this.sessionCalm.update(dt);
    // Every car asks about every other whether it is a hazard: in the planning pass, where no car moves, the answer is
    // worked out once per car (`isHazard`)
    this.hazardMemoPass = ++this.hazardPasses;
    try {
      this.planTraffic(dt);
    } finally {
      this.hazardMemoPass = 0;
    }
    const L = this.track.totalLengthM;
    for (const car of this.cars) {
      const hadContact = car.contact;
      car.contact = false;
      const sim = car.ai;
      if (!sim || car.removed) continue;
      if (car.pitRun || this.turnIntoPits(car)) {
        if (car.lodTier !== 1) {
          car.lodTier = 1;
          car.lodDwellS = 0;
          sim.aiPhysicsLod?.(1);
        }
        this.stepPit(car, dt);
        continue;
      }
      const ctl = car.control as AiCarControl;
      const wasSpinning = ctl.mode === 'spinning';
      const wasDriving = ctl.mode === 'racing' || ctl.mode === 'rejoining';
      const out = ctl.update(dt, this.controlState(car), this.clearBehind(car));
      // Back on the autopilot after a knock or a spin: its line starts where the car is and eases back (the traffic
      // bias is rate-limited), rather than the tracker snatching it back across metres of road
      if (!wasDriving && (ctl.mode === 'racing' || ctl.mode === 'rejoining')) {
        const line = aiLineOffsetM(this.track.getSampleAtDistance(sim.sMeters), sim.racingLineId);
        car.biasM = clamp(sim.lateralOffsetM - line, -8, 8);
        car.biasVelMs = 0;
        sim.aiLineBiasM = car.biasM;
      }
      if (!wasSpinning && ctl.mode === 'spinning') {
        car.stats.spins++;
        car.learner?.interrupt();
        this.incidents.push({ kind: 'spin', code: car.code, isPlayer: false, s: sim.sMeters });
      }
      // Deterministic 3-tier AI physics LOD (never reads wall clock, camera frustum, or FPS -> bit-exact worker/page parity).
      // Human guests in private rooms (`other.remote`) count the same as the host player so an AI car battling a guest
      // never drops to Tier 3 just because the host is > 600 m away.
      const dsPlayer = (((sim.sMeters - this.player.sMeters) % L) + 1.5 * L) % L - 0.5 * L;
      let humanGapM = Math.abs(dsPlayer);
      if (this.spectate) {
        car.lodTier = 1;
        car.lodDwellS = 0;
      } else {
        let nearestAiGapM = Infinity;
        for (const other of this.cars) {
          if (other === car || other.removed || other.retired || other.pitRun) continue;
          if (!other.ai && !other.remote) continue;
          const dsOther = (((sim.sMeters - other.sim.sMeters) % L) + 1.5 * L) % L - 0.5 * L;
          const gap = Math.abs(dsOther);
          if (other.remote) {
            if (gap < humanGapM) humanGapM = gap;
          } else if (gap < nearestAiGapM) {
            nearestAiGapM = gap;
          }
        }
        let nearPitEntry = false;
        if (car.pitWant !== null && this.pitLane) {
          const toTurn = ((((this.pitLane.entryTrackS(AI_PIT_TAKEOVER_BEFORE_M) - sim.sMeters) % L) + L) % L);
          if (toTurn <= AI_PIT_MOVE_OVER_M + 100) nearPitEntry = true;
        }
        const farEnter = AI_LITE_LEVERS.farDistanceM;
        const farExit = farEnter - 50;
        const railEnter = AI_LITE_LEVERS.railDistanceM;
        const railExit = AI_LITE_LEVERS.railExitDistanceM;
        const battleEnter = AI_LITE_LEVERS.battlePromoteM;
        const battleExit = battleEnter + 15;
        const launchWindow = this.raceTimeS < 12 || (car.clock.lapsDone === 0 && car.distM < 400);
        const mustTier1 =
          ctl.mode !== 'racing' ||
          !out.autopilot ||
          hadContact ||
          car.pitRun !== null ||
          this.rollingFormation ||
          launchWindow ||
          nearPitEntry ||
          car.damage.overall > 0.25 ||
          this.environment.weather.lineWaterMm > 0.8 ||
          !sim.aiPlan;
        if (mustTier1 || humanGapM < farExit || (car.lodTier === 1 && humanGapM <= farEnter)) {
          car.lodTier = 1;
          car.lodDwellS = 0;
        } else if (car.lodTier === 3) {
          if (!AI_LITE_LEVERS.tier3Kinematic || humanGapM < railExit || nearestAiGapM < battleEnter) {
            car.lodTier = 2;
            car.lodDwellS = 0;
          }
        } else {
          car.lodTier = 2;
          if (AI_LITE_LEVERS.tier3Kinematic && humanGapM > railEnter && nearestAiGapM > battleExit) {
            car.lodDwellS += dt;
            if (car.lodDwellS >= AI_LITE_LEVERS.railDwellS) car.lodTier = 3;
          } else {
            car.lodDwellS = 0;
          }
        }
      }
      if (sim.aiPhysicsLod) {
        sim.aiPhysicsLod(car.lodTier);
      } else if (sim.aiPlayerGap) {
        sim.aiPlayerGap(this.spectate ? 0 : humanGapM);
      }
      if (out.autopilot) {
        sim.aiAutopilot = true;
        if (out.speedCapMs < (sim.aiSpeedCapMs ?? Infinity)) sim.aiSpeedCapMs = out.speedCapMs;
        // Lights out: on the brakes until the driver reacts
        if (this.raceTimeS < car.launchReactS) sim.aiSpeedCapMs = 0;
        // Rolling start green flag: keep holding formation pace until this driver reacts (no braking!)
        if (this.rollingPaceMs > 0 && this.raceTimeS < car.rollingGreenAtS) {
          sim.aiSpeedCapMs = Math.min(sim.aiSpeedCapMs ?? Infinity, this.rollingPaceMs);
        }
        sim.step(dt, EMPTY_AI_INPUTS);
      } else {
        sim.aiAutopilot = false;
        sim.step(dt, out.inputs);
      }
    }
    this.resolveContacts();
    this.recoverStuckCars(dt);
    this.lapsNow = this.lapsToRunNow();
    for (const car of this.cars) {
      // (a room's host's car takes its damage in the room race; another player's car is theirs)
      if (!this.room || car.ai) this.observeDamage(car);
      if (car.ai && !car.removed && !car.pitRun) this.observe(car, dt);
      if (!car.remote || !car.removed) this.trackDistance(car);
      this.syncPeer(car);
    }
    for (const inc of this.incidents) {
      if (inc.kind === 'spin' || inc.kind === 'retired') this.sessionCalm.noteIncident(1.0);
      else if (inc.kind === 'contact') this.sessionCalm.noteIncident(inc.impactMs >= 3.5 ? 0.75 : inc.impactMs >= 1.5 ? 0.3 : 0);
      else if (inc.kind === 'damage' && inc.source === 'wall') this.sessionCalm.noteIncident(0.6);
    }
    if (!this.room) {
      // Check again right after trackDistance so an AI leader crossing S/F drops green on the exact same frame
      if (this.rollingFormation) this.updateRollingFormation(0);
      const me = this.playerCar;
      if (me) this.raceControl.playerLap = Math.max(1, Math.min(this.lapCap, Math.floor(me.distM / this.track.totalLengthM) + 1));
      this.raceControl.update(this.raceTimeS, this.incidents, this.playerYellowLevel());
      this.judgeYellowPasses(dt);
      this.judgeBlueFlags(dt);
    }
    this.countPasses();
    this.recordDamageHistory();
  }

  /**
   * Monitors a rolling-start formation approach, advances the monotonic 3-2-1 countdown as P1
   * approaches Start/Finish, keeps the player's formation speed limiter engaged, and drops the green flag when:
   *  1. The P1 leader (AI or player) crosses Start/Finish (`distM >= 0`),
   *  2. Safety fallback: P1 stalls for > 6 s or the overall formation exceeds `rollingMaxWaitS`.
   * Also silently releases if a car was teleported mid-lap (headless test setups).
   */
  private updateRollingFormation(dt: number): void {
    if (!this.rollingFormation) return;
    const L = this.track.totalLengthM;
    for (const car of this.cars) {
      if (!car.removed && Math.abs(wrapHalf(car.sim.sMeters - car.prevS, L)) > 40) {
        this.releaseRollingStart(true);
        return;
      }
    }
    const leader = this.cars.find((c) => c.gridSlot === 0) ?? this.cars[0];
    if (!leader || leader.removed || leader.retired) {
      this.releaseRollingStart();
      return;
    }
    const leaderDistNow = leader.distM + wrapHalf(leader.sim.sMeters - leader.prevS, L);
    this.rollingDistanceToLineM = Math.max(0, -leaderDistNow);
    if (leaderDistNow >= 0) {
      this.releaseRollingStart();
      return;
    }
    this.rollingStageOrder = rollingFormationStep(
      this.rollingDistanceToLineM,
      leader.sim.vxMs,
      this.rollingPaceMs,
      this.rollingStageOrder
    ).stageOrder;
    if (dt > 0) {
      if (leader.sim.vxMs < Math.max(4, 0.35 * this.rollingPaceMs)) {
        this.rollingLeaderStallS += dt;
      } else {
        this.rollingLeaderStallS = 0;
      }
    }
    if (this.rollingLeaderStallS >= 6 || this.raceTimeS >= this.rollingMaxWaitS) {
      this.releaseRollingStart();
    }
  }

  private releaseRollingStart(silent = false): void {
    if (!this.rollingFormation) return;
    this.rollingFormation = false;
    this.rollingGreenAtS = this.raceTimeS;
    this.rollingLeaderStallS = 0;
    this.rollingStageOrder = 0;
    this.rollingDistanceToLineM = 0;
    for (const car of this.cars) {
      if (!car.ai) continue;
      car.startLaneM = silent ? null : car.sim.lateralOffsetM;
      if (silent) {
        car.rollingGreenAtS = 0;
        car.ai.aiSpeedCapMs = Infinity;
        car.ai.aiTopSpeedOpen = true;
      } else {
        // Slight staggered green-flag reaction down the field (P1 nearly instant, pack reacts smoothly behind)
        const skillFactor = 1 - this.skillLevel / 100;
        const rowDelay = 0.045 * Math.min(car.gridSlot, 8);
        const react = rowDelay + (0.04 + 0.14 * skillFactor) * car.rng();
        car.rollingGreenAtS = this.raceTimeS + react;
      }
    }
  }

  /** Running order on the road a few times a second, for the passes made (retired cars are left out) */
  private passOrder: FieldCar[] = [];
  private passTimerS = 0;
  private countPasses(): void {
    if (this.rollingFormation) return;
    if (this.raceTimeS - this.passTimerS < 0.25) return;
    this.passTimerS = this.raceTimeS;
    const running = this.cars.filter((c) => !c.retired && c.finishTimeS === null);
    const order = [...running].sort((a, b) => b.distM - a.distM);
    const prev = this.passOrder.filter((c) => running.includes(c));
    if (prev.length === order.length) {
      for (let i = 0; i < order.length; i++) {
        const was = prev.indexOf(order[i]);
        if (was > i) order[i].stats.passes += was - i;
      }
    }
    this.passOrder = order;
  }

  /** The player is coming up on a yellow flag (someone else's incident ahead) */
  public playerUnderYellow(): boolean {
    return this.playerYellowLevel() > 0;
  }

  /** The flag where the player is (someone else's incident ahead): green, yellow or double yellow */
  public playerYellowLevel(): YellowLevel {
    const me = this.cars.find((c) => c.isPlayer);
    if (!me || this.phase !== 'racing') return 0;
    return this.yellowLevelAt(me.sim.sMeters, me);
  }

  private readonly ctlStateBuf: AiControlCarState = {
    vxMs: 0,
    vyMs: 0,
    yawRateRadS: 0,
    roadYawRateRadS: 0,
    headingErrRad: 0,
    lateralM: 0,
    steer: 0,
    throttle: 0,
    brake: 0,
  };
  private readonly trafficOrderBuf: FieldCar[] = [];

  // -------------------------------------------------------------------------------------------
  // What every car's traffic rules read, worked out once a tick (`precomputeTrafficTick`)
  //
  // A car's racecraft and its path check both ask the same things of the cars round it: where each
  // one is round the lap, how fast it is going, which way it points, where its line runs and where
  // the road's edges are a few tenths of a second along it. Asked car by car that is the same
  // question N times over, and the circuit sampling behind it (`sampleInto`) grew with the square
  // of the field: a 20-car pack spent over two thousand samples a tick on it. Asked once a tick for
  // every car, it is N × K, and a pack costs what a thin field does. Nothing below is a decision:
  // every number is the one the car-by-car code worked out, read from an array instead.
  // -------------------------------------------------------------------------------------------
  /** Every car in lap order (circular `sMeters`), for the neighbour windows */
  private readonly tickOrderBuf: FieldCar[] = [];
  /** The neighbours of one car, read back in the field's own order */
  private readonly pathWindowBuf: FieldCar[] = [];
  private tickCapacity = 0;
  /** Steps of the path check this tick (0: it does not run) */
  private tickSteps = 0;
  /** Whether the buffers below hold this tick's cars */
  private tickFilled = false;
  private tickS = new Float64Array(0);
  private tickHeading = new Float64Array(0);
  private tickV = new Float64Array(0);
  private tickLatSpeed = new Float64Array(0);
  private tickLine0 = new Float64Array(0);
  private tickStepTravel = new Float64Array(0);
  private tickStepLine = new Float64Array(0);
  private tickStepEdge = new Float64Array(0);
  /** 1 where a car has a neighbour near enough for any path check to reach it, so its path was worked out */
  private tickHasPath = new Uint8Array(0);
  /** The path check's answer and its worst overlap, handed back without a new object each call */
  private readonly pathCheckBuf: { capMs: number; biasM: number | null; rateMs: number | null } = { capMs: Infinity, biasM: null, rateMs: null };
  private readonly pathConflictBuf = { k: 0, need: 0 };
  /** The flag judges' cars, kept and refilled rather than built again each tick */
  private readonly passCarPool: PassCar[] = [];
  private readonly passCarsBuf: PassCar[] = [];
  private readonly blueFlagCarPool: BlueFlagCar[] = [];
  private readonly blueFlagCarsBuf: BlueFlagCar[] = [];

  private ensureTickBuffers(count: number): void {
    if (count <= this.tickCapacity) return;
    const cap = Math.max(count, this.tickCapacity * 2, 16);
    this.tickCapacity = cap;
    this.tickS = new Float64Array(cap);
    this.tickHeading = new Float64Array(cap);
    this.tickV = new Float64Array(cap);
    this.tickLatSpeed = new Float64Array(cap);
    this.tickLine0 = new Float64Array(cap);
    this.tickStepTravel = new Float64Array(cap * MAX_PATH_STEPS);
    this.tickStepLine = new Float64Array(cap * MAX_PATH_STEPS);
    this.tickStepEdge = new Float64Array(cap * MAX_PATH_STEPS);
    this.tickHasPath = new Uint8Array(cap);
  }

  /**
   * Puts the field in lap order and works out, for each car, its heading, how fast it is going, how fast it is moving
   * across the road, where its line runs, and where its line and the road's edges will be at each step of the path
   * check. The last of those is the expensive part, so it is only done for a car with another near enough that some
   * path check could reach it: `PATH_BEHIND_M` back and `PATH_AHEAD_M` plus the fastest car's reach up the road covers
   * every pair either check ever looks at, so a car alone on its stretch of the circuit costs nothing.
   */
  private precomputeTrafficTick(L: number): void {
    const order = this.tickOrderBuf;
    const cars = this.cars;
    const n = cars.length;
    order.length = n;
    this.ensureTickBuffers(n);
    const tickS = this.tickS;
    // In lap order by insertion sort: the field barely changes order between ticks, so this is a walk, not a sort,
    // and it allocates nothing. (Off the racing road counts here too: those cars are passed over where they are read)
    for (let i = 0; i < n; i++) {
      const car = cars[i];
      car.fieldIndex = i;
      const s = ((car.sim.sMeters % L) + L) % L;
      let j = i - 1;
      while (j >= 0 && tickS[j] > s) {
        order[j + 1] = order[j];
        tickS[j + 1] = tickS[j];
        j--;
      }
      order[j + 1] = car;
      tickS[j + 1] = s;
    }
    const steps = !this.rollingFormation && this.rc.predictS > 0 ? Math.min(MAX_PATH_STEPS, Math.max(1, Math.round(this.rc.predictS / PATH_STEP_S))) : 0;
    this.tickSteps = steps;
    const yawed = this.rc.yawMargin > 0;
    const tickHeading = this.tickHeading;
    const tickV = this.tickV;
    const tickHasPath = this.tickHasPath;
    let fastestMs = 0;
    for (let i = 0; i < n; i++) {
      const car = order[i];
      car.tickSlot = i;
      const sim = car.sim;
      const v = Math.max(0, sim.vxMs);
      tickV[i] = v;
      tickHeading[i] = yawed ? this.worldHeading(sim) : 0;
      if (v > fastestMs) fastestMs = v;
      tickHasPath[i] = 0;
    }
    if (steps <= 0 || n < 2) {
      this.tickFilled = true;
      return;
    }
    // One metre of slack, because the order above is on a lap distance wrapped into [0, L) and the checks below
    // measure the same gap the other way round: no car either check would look at is ever left without its path
    const nearM = Math.max(PATH_BEHIND_M, PATH_AHEAD_M + fastestMs * this.rc.predictS) + 1;
    const tickLatSpeed = this.tickLatSpeed;
    const tickLine0 = this.tickLine0;
    const tickStepTravel = this.tickStepTravel;
    const tickStepLine = this.tickStepLine;
    const tickStepEdge = this.tickStepEdge;
    for (let i = 0; i < n; i++) {
      // The nearest car either way round the lap: in lap order those are the slots on each side
      const ahead = i + 1 < n ? tickS[i + 1] - tickS[i] : tickS[0] + L - tickS[n - 1];
      const behind = i > 0 ? tickS[i] - tickS[i - 1] : tickS[0] + L - tickS[n - 1];
      if (ahead > nearM && behind > nearM) continue;
      tickHasPath[i] = 1;
      const sim = order[i].sim;
      const s0 = sim.sMeters;
      const sample0 = this.sampleInto(s0, _aiPathBuf);
      tickLine0[i] = aiLineOffsetM(sample0, sim.racingLineId);
      const wv = sim.worldVelocity;
      if (wv) {
        const b = sample0.binormal;
        const bl = Math.hypot(b.x, b.z) || 1;
        tickLatSpeed[i] = (wv.x * b.x + wv.z * b.z) / bl;
      } else {
        tickLatSpeed[i] = 0;
      }
      const v = tickV[i];
      const a = (sim.telemetry.longitudinalG ?? 0) * 9.81;
      const base = i * MAX_PATH_STEPS;
      for (let k = 1; k <= steps; k++) {
        const travel = travelM(v, a, k * PATH_STEP_S);
        tickStepTravel[base + k - 1] = travel;
        const sampleK = this.sampleInto((s0 + travel) % L, _aiPathBuf);
        const lineT = aiLineOffsetM(sampleK, sim.racingLineId);
        tickStepLine[base + k - 1] = lineT;
        tickStepEdge[base + k - 1] = Math.max(2, sampleK.width / 2 - 0.5, Math.abs(lineT));
      }
    }
    this.tickFilled = true;
  }

  /** What the driver feels of the car, for its hands (`AiCarControl`) */
  private controlState(car: FieldCar): AiControlCarState {
    const sim = car.sim;
    const sample = this.track.getSampleAtDistanceInto
      ? this.track.getSampleAtDistanceInto(sim.sMeters, _aiSampleBuf)
      : this.track.getSampleAtDistance(sim.sMeters);
    const q = sim.worldQuaternion;
    const heading = Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));
    const err = heading - Math.atan2(sample.tangent.x, sample.tangent.z);
    const t = sim.telemetry;
    const out = this.ctlStateBuf;
    out.vxMs = sim.vxMs;
    out.vyMs = sim.vyMs;
    out.yawRateRadS = sim.yawRateRadS;
    out.roadYawRateRadS = sim.vxMs * sample.curvature;
    out.headingErrRad = Math.atan2(Math.sin(err), Math.cos(err));
    out.lateralM = sim.lateralOffsetM;
    out.steer = sim.steerAngleNorm;
    out.throttle = t.throttle;
    out.brake = t.brake;
    return out;
  }

  /** No car is coming up on this stretch for the next few seconds: a stopped car may rejoin */
  private clearBehind(car: FieldCar): boolean {
    const L = this.track.totalLengthM;
    const me = car.sim;
    for (const other of this.cars) {
      if (other === car || this.offRoad(other)) continue;
      const o = other.sim;
      const ds = wrapHalf(o.sMeters - me.sMeters, L);
      // Overlapping right here and moving, or closing from behind within ~3.5 s. A car stopped or crawling close by
      // (stuck too, or waiting itself) doesn't count: two cars that each waited for the other never moved again
      if (Math.abs(ds) < CAR_LEN_M && Math.abs(o.lateralOffsetM - me.lateralOffsetM) < 3 && Math.abs(o.vxMs) > 3) return false;
      if (ds < 0 && o.vxMs > 3 && -ds < Math.max(40, o.vxMs * 3.5)) return false;
    }
    return true;
  }

  /**
   * Damage from barrier hits (the rigid-body cars report each impact and where on the car it landed), and what
   * the damage does: the car's aero, grip and toe, and retirement
   */
  private observeDamage(car: FieldCar): void {
    if (car.removed || car.pitRun) return;
    const sim = car.sim;
    const wall = sim.telemetry.f12026?.wallImpact;
    if (wall && wall.atMs !== car.lastWallDamageMs) {
      car.lastWallDamageMs = wall.atMs;
      if (wall.speedMs >= KNOCK_WALL_MS) car.control?.knock(this.controlState(car));
      const report = car.damage.registerImpact({ localX: wall.localX ?? 0, localZ: wall.localZ ?? CAR_LEN_M / 2, speedMs: wall.speedMs, source: 'wall' });
      if (report) this.incidents.push({ kind: 'damage', code: car.code, isPlayer: car.isPlayer, report, source: 'wall' });
    }
    this.applyDamage(car);
  }

  /** Hands the damage to the car's physics, and retires a car whose damage is terminal */
  private applyDamage(car: FieldCar): void {
    if (car.damage.pristine) return;
    car.sim.setDamageEffects?.(car.damage.effects());
    // Wrecked (no pit lane to fix it in): an AI driver parks it rather than spin round on three good corners
    const wrecked = car.ai !== null && car.damage.overall >= 0.85;
    if ((car.damage.terminal || wrecked) && !car.retired) {
      car.retired = true;
      car.retiredAtS = this.raceTimeS;
      car.retiredReason = car.damage.terminalReason ?? 'damage';
      car.control?.retire();
      this.incidents.push({ kind: 'retired', code: car.code, isPlayer: car.isPlayer, s: car.sim.sMeters });
      if (car.isPlayer) this.phase = 'finished';
    }
    // Stopped for a while: the marshals take the car away (the player's own car stays where it is)
    if (car.retired && car.ai && !car.removed && car.retiredAtS !== null && this.raceTimeS - car.retiredAtS > RETIRED_REMOVE_S && Math.abs(car.sim.vxMs) < 1) {
      car.removed = true;
    }
  }

  /** Incidents for the report, and what the car's learning sees this frame */
  private observe(car: FieldCar, dt: number): void {
    const sim = car.ai as SimulatorCar;
    const t = sim.telemetry;
    const off = t.offTrack;
    if (off && !car.wasOff) car.stats.offTracks++;
    car.wasOff = off;
    // A wall hit: the rigid-body cars report their impacts; on the LC26 it is a deceleration no brake can give
    const wall = t.f12026?.wallImpact;
    if (t.f12026) {
      if (wall && wall.atMs !== car.lastWallMs && wall.speedMs > 2) car.stats.wallHits++;
      car.lastWallMs = wall?.atMs ?? car.lastWallMs;
    } else {
      // One impact lasts several frames: count it once
      const hit = !car.contact && (sim.vxMs - car.prevVx) / dt < -75;
      if (hit && !car.inWallHit) car.stats.wallHits++;
      car.inWallHit = hit;
    }
    car.prevVx = sim.vxMs;
    // A jump along the track this frame is the car's own stuck recovery
    if (Math.abs(wrapHalf(sim.sMeters - car.prevS, this.track.totalLengthM)) > Math.max(15, Math.abs(sim.vxMs) * dt * 3 + 5)) {
      car.stats.stuckRecoveries++;
      car.learner?.interrupt();
    }
    const learner = car.learner;
    if (!learner) return;
    const sample = this.sampleInto(sim.sMeters, _aiJudgeBuf);
    let maxSlip = 0;
    for (const w of sim.wheels) maxSlip = Math.max(maxSlip, w.combinedSlipNorm);
    const sr = t.wheelSlipRatios;
    const ownTarget = !sim.aiPlan
      ? (sim as { aiOwnTargetAt?: (s: number) => number }).aiOwnTargetAt?.(sim.sMeters)
      : undefined;
    const expectedLat = ownTarget !== undefined ? ownTarget : aiLineOffsetM(sample, sim.racingLineId) + car.biasM;
    learner.observe({
      s: sim.sMeters,
      offTrack: off,
      lineErrorM: Math.abs(sim.lateralOffsetM - expectedLat),
      maxSlip,
      lockup: t.brake > 0.2 && Math.min(sr[0], sr[1], sr[2], sr[3]) < -0.2,
      trafficBiasM: car.biasM,
      contact: car.contact,
    });
  }

  // ---------------------------------------------------------------------------------------------
  // Traffic: give room to cars alongside, pass a slower car ahead on the side with more room, or
  // follow it when there is no room
  // ---------------------------------------------------------------------------------------------
  private planTraffic(dt: number): void {
    const L = this.track.totalLengthM;
    const decel = this.classDecelMs2;
    this.dryFollowDecelMs2 = decel;
    this.followDecelMs2 = decel;
    this.dryFollowStopDecelMs2 = decel;
    this.followStopDecelMs2 = decel;
    this.precomputeTrafficTick(L);
    // Whether each car is a hazard, asked once for the whole field. Every car used to ask it about every other, so
    // every car on the road was asked whatever happened; now only the cars near enough to matter are, and the marks
    // `hazardNow` leaves on the way past (a car counted as having got going off the start, a dangerous one kept
    // flagged for two seconds) would otherwise come and go with whoever happened to be beside it
    if (!this.rollingFormation) {
      for (let i = 0; i < this.cars.length; i++) {
        const c = this.cars[i];
        if (!this.offRoad(c)) this.isHazard(c);
      }
    }
    // (a room's host drives its own car)
    if (!this.room) this.capPlayerAutopilot(L, dt);
    // Leader first: each follower then plans against the paths the cars ahead have just chosen
    const order = this.trafficOrderBuf;
    order.length = this.cars.length;
    for (let i = 0; i < this.cars.length; i++) order[i] = this.cars[i];
    order.sort(byDistDesc);
    for (const car of order) {
      // (the player's car too while the autopilot races it by these rules)
      const pilot = car.ai === null && this.pilotRacing(car);
      const me = car.ai ?? (pilot ? car.sim : null);
      if (!me || this.offRoad(car)) continue;
      const weatherPace = this.environment.weatherPaceScale(me);
      const wetLevel = clamp((1 - weatherPace) / 0.25, 0, 1);
      const wetScale = this.rc.followWet > 0 ? clamp(Math.pow(weatherPace, 2), 0.3, 1) : 1;
      this.dryFollowDecelMs2 = this.classDecelMs2;
      this.followDecelMs2 = this.classDecelMs2 * wetScale;
      this.dryFollowStopDecelMs2 = this.dryFollowCapDecelMs2(me);
      this.followStopDecelMs2 = this.dryFollowStopDecelMs2 * wetScale;
      this.followTowLossMs2 = me.towBrakeLossMs2?.() ?? 0;
      const effDecel = this.followDecelMs2;
      this.playerMarginNowM = this.rc.playerMarginM + (me.aiPlan && tracksOwnPlanChecks(me.vehicleId ?? '') ? this.rc.planPlayerMarginM : 0);
      const craft = car.craft;
      const sample = this.track.getSampleAtDistanceInto
        ? this.track.getSampleAtDistanceInto(me.sMeters, _aiSampleBuf)
        : this.track.getSampleAtDistance(me.sMeters);
      const line = aiLineOffsetM(sample, me.racingLineId);
      const half = sample.width / 2 - 1.2;
      if (this.rollingFormation) {
        // Hold tight staggered formation pace up to Start/Finish: no racing, passing or defending before green.
        const stagger = car.gridSlot === 0 ? 0 : car.gridSlot % 2 === 1 ? -2.6 : 2.6;
        let formationCap = this.rollingPaceMs;
        let targetLat = clamp(line + stagger, -half, half);
        for (const other of this.cars) {
          if (other === car || this.offRoad(other)) continue;
          const ds = wrapHalf(other.sim.sMeters - me.sMeters, L);
          const dLat = other.sim.lateralOffsetM - me.lateralOffsetM;
          const extraLat = other.isPlayer || other.remote ? 0.5 * this.rc.playerMarginM : 0;
          if (Math.abs(ds) < CAR_LEN_M + 1.5 && Math.abs(dLat) < this.rc.alongsideSpacingM + extraLat) {
            const away = me.lateralOffsetM >= other.sim.lateralOffsetM ? 1 : -1;
            targetLat = clamp(other.sim.lateralOffsetM + away * (this.rc.alongsideSpacingM + extraLat), -half, half);
          }
          if (ds > 0 && ds < 80 && Math.abs(dLat) < CAR_WID_M + 0.35 + extraLat) {
            formationCap = Math.min(formationCap, followCapMs(other.sim, ds - CAR_LEN_M - (other.isPlayer || other.remote ? this.rc.playerMarginM : 0), this.rc, this.followStopDecelMs2, this.dryFollowStopDecelMs2, this.followTowLossMs2));
          }
          // Never jump a rolling car that started ahead in grid order before the green flag drops
          if (other.gridSlot < car.gridSlot && !other.retired && other.sim.vxMs > 5 && ds > -15 && ds < 35) {
            const minGapM = other.gridSlot === car.gridSlot - 1 ? 10 : 12;
            if (ds < minGapM + 8) {
              const matchCap = Math.max(0, other.sim.vxMs + Math.min(0, (ds - minGapM) * 0.5));
              formationCap = Math.min(formationCap, matchCap);
            }
          }
        }
        car.defending = false;
        car.local = null;
        car.craft.passTargetId = null;
        car.craft.backOffId = null;
        car.craft.commitSide = 0;
        const biasTarget = clamp(targetLat - line, -6, 6);
        const formRate = BIAS_RATE_MS * (1 - 0.45 * wetLevel);
        car.biasM += clamp(biasTarget - car.biasM, -formRate * dt, formRate * dt);
        car.biasVelMs = 0;
        me.aiLineBiasM = car.biasM;
        this.refreshPlan(car);
        const ownWeatherPace = !me.aiPlan && typeof me.aiPlanGrip === 'function' ? this.environment.weatherPaceMargin(me) : weatherPace;
        const planned = me.aiPlan ? 1 : car.pace * ownWeatherPace;
        me.aiPaceScale = Math.min(me.aiPlan ? 1.03 : 0.999, planned);
        me.aiSpeedCapMs = formationCap;
        me.aiTopSpeedOpen = false;
        car.hooks?.setSteerGain(this.tuning.at('steerGain', me.sMeters));
        if (car.hooks?.refresh?.()) this.rebuildTarget(car);
        continue;
      }
      let targetLat: number | null = null;
      let speedCap = Infinity;
      const wetBiasScale = 1 - 0.45 * wetLevel;
      let biasRate = BIAS_RATE_MS * wetBiasScale;
      // Racecraft here: the tuning (with its section overrides), the skill level and the driver's temperament.
      // At the shipped caution the passing rules are exactly the ones this field always raced with.
      const T = this.tuning;
      const vscActive = this.vsc.active;
      const yellowFlag = this.yellowLevelAt(me.sMeters);
      const yellow = yellowFlag > 0 || vscActive;
      const wetLap1Caution = car.clock.lapsDone === 0 && wetLevel > 0.5 ? 0.25 * wetLevel : 0;
      const aheadSample = this.sampleInto((me.sMeters + Math.max(12, me.vxMs * 0.6)) % L, _aiAheadBuf);
      const tightCorridor = Math.max(
        tightCorridorFactor({ halfWidthM: sample.width / 2, curvatureAbs: Math.abs(sample.curvature), refSpeedMs: sample.optimalSpeedKmh / 3.6 }),
        tightCorridorFactor({ halfWidthM: aheadSample.width / 2, curvatureAbs: Math.abs(aheadSample.curvature), refSpeedMs: aheadSample.optimalSpeedKmh / 3.6 })
      );
      const corridorCaution = tightCorridor >= 0.25 ? 0.35 * tightCorridor : 0;
      const corridorNoPass = tightCorridor >= 0.35 && Math.min(sample.width, aheadSample.width) < 2 * CAR_WID_M + 2.2;
      const calmCaution = this.sessionCalm.cautionBoost(false);
      const caution = clamp(
        T.at('overtakeCaution', me.sMeters) +
          this.mods.cautionAdd -
          0.25 * this.aggressionOf(car) +
          this.raceControl.cautionOf(car.code, this.raceTimeS) +
          wetLap1Caution +
          corridorCaution +
          calmCaution,
        0,
        1
      );
      const dc = caution - BASE_CAUTION;
      // Keep passSpacing wider than the in-path / passBlocked threshold (CAR_WID_M + 0.35) even for bold Alien drivers
      let passSpacing = Math.max(CAR_WID_M + 0.45, this.rc.passSpacingM * (1 + 0.5 * dc));
      let minClosing = -1 + 3 * dc;
      const followGap = Math.max(12 + 10 * dc + 4 * wetLevel, tightCorridor >= 0.25 ? me.vxMs * (0.45 * tightCorridor) : 0);
      const alongsideSpace = this.rc.alongsideSpacingM + 0.35 * wetLevel;
      // (the autopilot with a player's caution toward every car: room and margins as for a player's car)
      const wary = pilot && this.rc.autopilotRacecraft >= 2;
      const classStyle = racecraftStyleFor(this.classId, me.vehicleId);
      // (the autopilot covers no inside line)
      const defend = pilot ? 0 : clamp((T.params.defend * this.mods.defendMult + 0.2 * this.aggressionOf(car)) * classStyle.defendScale, 0, 1);

      let ahead: FieldCar | null = null;
      let aheadGap = Infinity;
      let attacker: FieldCar | null = null;
      let attackerGap = Infinity;
      let rivalBehindGap = Infinity;
      let rivalBehindClosing = -Infinity;
      let anyAlongside = false;
      let alongsideAhead: FieldCar | null = null;
      let squeezedBy: FieldCar | null = null;
      let hazard: FieldCar | null = null;
      let hazardGap = Infinity;
      const hazards = this.hazardsAhead;
      hazards.length = 0;
      let lapper: FieldCar | null = null;
      let lapperGap = Infinity;
      // Under the VSC, and from a yellow flag to the green past its incident (someone else's: `except`), nobody passes:
      // the nearest car up the road holding its place, wherever it is across it, is the one to hold station behind
      // (`vscHold`, `yellowHold`)
      const yellowHold = yellowFlag > 0 && this.rc.yellowHold > 0 && this.yellowLevelAt(me.sMeters, car) > 0;
      const stationHold = ((vscActive && this.rc.vscHold > 0) || yellowHold) && !me.telemetry.pitLane;
      let stationOn: FieldCar | null = null;
      let stationGap = Infinity;
      // The car beside us the room below is made for, and where that room puts us
      let roomFor: FieldCar | null = null;
      let roomLat = 0;
      // The nearest car beside us on each side, and the room each asks for (sandwichMiddle)
      let leftBy: FieldCar | null = null, rightBy: FieldCar | null = null;
      let leftRoom = 0, rightRoom = 0;
      // (`me` is this car's own sim, so the heading worked out for it this tick is the one this rule wants)
      const meHeading = this.rc.yawMargin > 0 ? this.tickHeading[car.tickSlot] : 0;
      const hazardLook = 40 + me.vxMs * 3;
      // Every rule below is about a car within `hazardLook` or 90 m up the road and `defendLookM` or 110 m back down
      // it, so past that stretch there is nothing left to work out. Whether a car is alongside is still remembered for
      // the whole field: that answer carries over from tick to tick (`overlapNow`'s hysteresis), and a car that drops
      // out of the stretch has to be told it is no longer beside us
      const aheadSpan = Math.max(TRAFFIC_AHEAD_M, hazardLook);
      const behindSpan = Math.max(TRAFFIC_BEHIND_M, this.rc.defendLookM);
      for (const other of this.cars) {
        if (other === car || this.offRoad(other)) continue;
        const ds = wrapHalf(other.sim.sMeters - me.sMeters, L);
        const dLat = other.sim.lateralOffsetM - me.lateralOffsetM;
        const along = overlapNow(craft.alongside.get(other.id) ?? false, ds, dLat, CAR_LEN_M, CAR_WID_M);
        craft.alongside.set(other.id, along);
        if (along) anyAlongside = true;
        if (ds > aheadSpan || ds < -behindSpan) continue;
        // A car spun, stopped or crawling: an obstacle to pass, not a car to race (and never one to follow in)
        if (this.isHazard(other)) {
          if (ds > -CAR_LEN_M && ds < hazardLook) {
            hazards.push(other);
            if (ds < hazardGap) {
              hazard = other;
              hazardGap = ds;
            }
          }
          continue;
        }
        // (beside us with its nose ahead of ours counts: we drop back behind it)
        if (stationHold && ds > 0 && ds < stationGap && this.holdsPlace(car, other)) {
          stationOn = other;
          stationGap = ds;
        }
        // Alongside: keep a car's width of room
        // (the player keeps no racecraft rules: a little more room beside it)
        const extraLat = wary || this.humanDriven(other) ? 0.5 * this.playerMarginNowM : 0;
        // (the angle between two cars side by side asks for more room beside: only beside. Counted for the car ahead
        // too, a car angled out to pass still had it in its path and was held to following it, half out)
        if (Math.abs(ds) < CAR_LEN_M + 1.5) {
          const sideLat = extraLat + this.yawRoomM(meHeading, this.tickHeading[other.tickSlot]);
          if (Math.abs(dLat) < alongsideSpace + sideLat) {
            const away = me.lateralOffsetM >= other.sim.lateralOffsetM ? 1 : -1;
            targetLat = other.sim.lateralOffsetM + away * (alongsideSpace + sideLat);
            if (away > 0 && (!leftBy || other.sim.lateralOffsetM > leftBy.sim.lateralOffsetM)) {
              leftBy = other;
              leftRoom = alongsideSpace + sideLat;
            } else if (away < 0 && (!rightBy || other.sim.lateralOffsetM < rightBy.sim.lateralOffsetM)) {
              rightBy = other;
              rightRoom = alongsideSpace + sideLat;
            }
            // Squeezed against the edge with no room left on that side and not clearly ahead: back out of it
            if (Math.abs(targetLat) > half && ds > -0.5 * CAR_LEN_M) squeezedBy = other;
            roomFor = other;
            roomLat = targetLat;
          }
        }
        // Side by side with its nose behind the other car's: the one that yields if a corner comes and it doesn't own it
        // (wider lateral window catches a defender who covered deep inside while the attacker approaches on the outside line,
        // without treating a car directly in front as alongside)
        if (ds > 0.5 && ds < CAR_LEN_M * 1.1 && Math.abs(dLat) < alongsideSpace + 2.2 && (along || Math.abs(dLat) >= CAR_WID_M * 0.85)) {
          alongsideAhead = other;
        }
        if (ds > 0 && ds < 90 && Math.abs(dLat) < CAR_WID_M + 0.4 + extraLat && ds < aheadGap) {
          ahead = other;
          aheadGap = ds;
        }
        // A pass under way: the car being passed stays the one to pass once we are out of its wake, until we are by
        if (craft.passTargetId === other.id && ds > 0 && ds < 90 && ds < aheadGap) {
          ahead = other;
          aheadGap = ds;
        }
        // Closing in from behind, not yet alongside. Only a car that is closing: one sitting behind at our speed or
        // dropping back can't strike, and covering it spent the one move on nothing
        const closingOnMe = other.sim.vxMs - me.vxMs;
        if (ds < -CAR_LEN_M && ds > -this.rc.defendLookM && closingOnMe > this.rc.defendClosingMs && -ds < attackerGap) {
          attacker = other;
          attackerGap = -ds;
        }
        // Same-lap rival right behind: feeds nerves-under-pressure error odds (excludes lapped cars)
        if (ds < 0 && ds > -26 && -ds < rivalBehindGap && Math.abs(other.distM - car.distM) < 0.5 * L) {
          rivalBehindGap = -ds;
          rivalBehindClosing = closingOnMe;
        }
        // Blue flag: a car a lap (or more) up, coming up behind (closest lapper within 110 m)
        if (ds < 0 && ds > -110 && -ds < lapperGap && other.distM > car.distM + 0.5 * L && !other.retired && other.finishTimeS === null) {
          lapper = other;
          lapperGap = -ds;
        }
        // A car in our path: never closer than we could still stop behind it if it braked now (the pack into a
        // braking zone, each car on its own braking point, otherwise ran into each other's gearboxes). Once actively
        // passing and clear of the car's body width, tighten the path band so followCap doesn't abort a clean overtake
        const inPathLat = craft.passTargetId === other.id ? CAR_WID_M + 0.15 : CAR_WID_M + 0.35;
        if (ds > 0 && ds < 80 && Math.abs(dLat) < inPathLat + extraLat) {
          speedCap = Math.min(speedCap, followCapMs(other.sim, ds - CAR_LEN_M - (wary || this.humanDriven(other) ? this.playerMarginNowM : 0), this.rc, this.followStopDecelMs2, this.dryFollowStopDecelMs2, this.followTowLossMs2));
        }
      }

      // A car on each side: down the middle of the gap, and with no room for us there, the car not clearly ahead of
      // both lifts to drop in behind (Speed Dreams shadow Avoidance.cpp, Tim Foden; simplix unitcollision.cpp)
      let sandwiched = false;
      if (this.rc.sandwichMiddle > 0 && leftBy && rightBy) {
        sandwiched = true;
        const lo = leftBy.sim.lateralOffsetM + leftRoom;
        const hi = rightBy.sim.lateralOffsetM - rightRoom;
        targetLat = 0.5 * (lo + hi);
        roomFor = null;
        if (lo > hi) {
          const dsL = wrapHalf(leftBy.sim.sMeters - me.sMeters, L);
          const dsR = wrapHalf(rightBy.sim.sMeters - me.sMeters, L);
          // Not clearly ahead of the one further up the road of the two: drop in behind it
          const front = dsL >= dsR ? leftBy : rightBy;
          const dsF = Math.max(dsL, dsR);
          if (dsF > -0.5 * CAR_LEN_M) {
            const overlapM = Math.max(0, CAR_LEN_M + 0.5 - dsF);
            speedCap = Math.min(speedCap, Math.min(leftBy.sim.vxMs, rightBy.sim.vxMs, front.sim.vxMs) - clamp(1.5 * overlapM, 1.5, 5));
          }
        }
      }

      // Tight corners leave little room to run off-line, so look as far ahead as the car needs to
      // brake: a pass started on the straight must not reach the hairpin off-line. Look a little further
      // for defensive positioning so the defender protects the inside BEFORE the braking zone starts.
      // (a car judging corners by its own grip: the curvature that is as much of a corner for it, `planCornerShare`)
      const ownCorners = this.ownCornerPlan(me);
      const kHere = ownCorners ? this.ownCornerK(ownCorners, me.sMeters, sample.curvature) : sample.curvature;
      let kAbs = Math.abs(kHere);
      let kNext = kHere;
      let distToCorner = Math.abs(kHere) > 0.006 ? 0 : Infinity;
      let defKAbs = kAbs;
      let defKNext = kNext;
      let distToDefCorner = distToCorner;
      const lookM = 30 + (me.vxMs * me.vxMs) / 60;
      const defLookM = lookM + 130;
      const sampleK = this.track.sampleCurvatureAtDistance;
      for (let d = 10; d <= defLookM; d += 10) {
        const sAhead = (me.sMeters + d) % L;
        const kc = sampleK ? sampleK(sAhead) : this.track.getSampleAtDistance(sAhead).curvature;
        const k = ownCorners ? this.ownCornerK(ownCorners, sAhead, kc) : kc;
        if (d <= lookM) {
          if (Math.abs(k) > 0.006 && !Number.isFinite(distToCorner)) distToCorner = d;
          if (Math.abs(k) > kAbs) {
            kAbs = Math.abs(k);
            kNext = k;
          }
        }
        if (Math.abs(k) > 0.006 && !Number.isFinite(distToDefCorner)) distToDefCorner = d;
        if (Math.abs(k) > defKAbs) {
          defKAbs = Math.abs(k);
          defKNext = k;
        }
      }
      let maxBias = kAbs > 0.012 ? 1.2 : kAbs > 0.006 ? 2.5 : 6;
      const insideSign = Math.sign(kNext);
      const defInsideSign = Math.sign(defKNext);
      const inCorner = Math.abs(kHere) > 0.004;
      const exitedCorner = craft.wasInCorner && !inCorner;
      // A new straight after exiting a corner: the single-move defence count resets cleanly
      if (exitedCorner) craft.defendMoves = 0;
      craft.wasInCorner = inCorner;
      if (craft.commitSide !== 0 && wrapHalf(me.sMeters - craft.commitUntilS, L) > 0) craft.commitSide = 0;

      // Under the VSC or in a yellow no pass is started, but on a car slowed with an obvious problem (B5.12.2.c iv: a
      // hazard is passed as one, never `ahead`)
      const noPass = yellow && !(ahead !== null && this.rc.problemPass > 0 && this.slowProblem(ahead));
      let switchbackPaceMult = 1;
      if (
        craft.switchbackTargetId !== null &&
        (pilot ||
          noPass ||
          corridorNoPass ||
          anyAlongside ||
          roomFor !== null ||
          !ahead ||
          ahead.id !== craft.switchbackTargetId ||
          wrapHalf(me.sMeters - craft.switchbackUntilS, L) > 0)
      ) {
        craft.switchbackTargetId = null;
        craft.switchbackPhase = null;
        craft.switchbackInsideSign = 0;
      }
      if (ahead && targetLat === null) {
        const closing = me.vxMs - ahead.sim.vxMs;
        // About half a second at speed: the slipstream reaches that far, and a pass is set up from there
        const reactGap = 8 + Math.max(0, closing) * 2.2 + me.vxMs * this.rc.reactGapS;
        // Lapping a backmarker: go by readily (it is told to let us through)
        const lapping = ahead.distM < car.distM - 0.5 * L;
        if (lapping) {
          minClosing = Math.min(minClosing, -2);
          passSpacing *= 0.85;
        }
        if (aheadGap < reactGap) {
          const aLat = ahead.sim.lateralOffsetM;
          // Its wake runs down its line: where it is off its own line, carried onto ours here. The line swings across the
          // road between two cars 15 m apart, and the raw offset pulled the follower off its line through a kink and
          // read as "out of the wake" when it wasn't, so it pulled out far too early and lost the tow
          const aLatHere = line + aLat - aiLineOffsetM(this.sampleInto(ahead.sim.sMeters, _aiAheadBuf), me.racingLineId);
          const roomRight = half - aLat;
          const roomLeft = aLat + half;
          // A pass that can't draw alongside before the corner is a lunge: wait for the next straight
          const cornerV = !Number.isFinite(distToCorner)
            ? me.vxMs
            : ownCorners
              ? sampleGrid(ownCorners.v, me.sMeters + distToCorner, ownCorners.track.ds)
              : (this.sampleInto((me.sMeters + distToCorner) % L, _aiAheadBuf).optimalSpeedKmh / 3.6) * car.pace;
          const brakingZone = brakingDistanceM(me.vxMs, cornerV, effDecel);
          const insideRoom = insideSign > 0 ? roomRight : insideSign < 0 ? roomLeft : Math.max(roomLeft, roomRight);
          const outsideRoom = insideSign > 0 ? roomLeft : insideSign < 0 ? roomRight : Math.min(roomLeft, roomRight);
          if (
            !pilot &&
            !noPass &&
            !corridorNoPass &&
            !anyAlongside &&
            !lapping &&
            craft.passTargetId === null &&
            closing < 6 &&
            car.clock.lapsDone >= 1 &&
            wetLevel < 0.5 &&
            craft.switchbackTargetId === null &&
            shouldStartSwitchback({
              insideSign,
              distToCornerM: distToCorner,
              brakingZoneM: brakingZone,
              cornerSpeedMs: cornerV,
              insideRoomM: insideRoom,
              outsideRoomM: outsideRoom,
              passSpacingM: passSpacing,
              aheadGapM: aheadGap,
              carLenM: CAR_LEN_M,
              skill: this.skillLevel,
              switchbackBias: classStyle.switchbackBias,
            })
          ) {
            craft.switchbackTargetId = ahead.id;
            craft.switchbackPhase = 'wide';
            craft.switchbackInsideSign = insideSign;
            craft.switchbackUntilS = (me.sMeters + distToCorner + 110) % L;
          }
          if (craft.switchbackTargetId === ahead.id && craft.switchbackPhase !== null) {
            const sb = switchbackTarget({
              phase: craft.switchbackPhase,
              insideSign: craft.switchbackInsideSign,
              halfRoadM: half,
              aheadLatM: aLat,
              aheadGapM: aheadGap,
              carLenM: CAR_LEN_M,
              passSpacingM: passSpacing,
              inCorner,
              distToCornerM: distToCorner,
            });
            craft.switchbackPhase = sb.phase;
            targetLat = sb.targetLatM;
            switchbackPaceMult = sb.paceMult;
            if (sb.phase === 'wide') {
              speedCap = Math.min(speedCap, followCapMs(ahead.sim, aheadGap - CAR_LEN_M, this.rc, this.followStopDecelMs2, this.dryFollowStopDecelMs2, this.followTowLossMs2));
            } else {
              const insideClear = Math.abs(sb.targetLatM - aLat) >= passSpacing;
              if (insideClear) {
                craft.passTargetId = ahead.id;
                craft.passSide = craft.switchbackInsideSign;
                biasRate = Math.max(biasRate, PULL_OUT_RATE_MS * wetBiasScale);
              } else {
                speedCap = Math.min(speedCap, followCapMs(ahead.sim, aheadGap - CAR_LEN_M, this.rc, this.followStopDecelMs2, this.dryFollowStopDecelMs2, this.followTowLossMs2));
              }
            }
          } else {
          let side: number = chooseAttackSide({
            roomLeftM: roomLeft,
            roomRightM: roomRight,
            passSpacingM: passSpacing,
            insideSign,
            distToCornerM: distToCorner,
            brakingZoneM: brakingZone,
            myLatM: me.lateralOffsetM,
            aheadLatM: aLat,
          });
          if (craft.passTargetId === ahead.id && craft.passSide !== 0) side = craft.passSide;
          if (craft.commitSide !== 0) side = craft.commitSide;
          const room = side > 0 ? roomRight : roomLeft;
          // The car ahead on less grip brakes earlier for a slower corner (its speeds go with its pace, its braking with
          // pace²): the metres that buys a later braker
          const paceRatio = clamp(ahead.pace / Math.max(0.5, car.pace), 0.8, 1.25);
          const itsZone = brakingDistanceM(ahead.sim.vxMs, cornerV * paceRatio, effDecel * paceRatio * paceRatio);
          // Holding a pass already under way needs less than starting one: the tow is gone once out of it
          const holding = craft.passTargetId === ahead.id;
          // A committed pass not alongside by the turn-in is over: the corner is the other car's. Held on into it, the
          // passing car ran down the inside a few metres behind and the other car turned in across its nose
          if (craft.commitSide !== 0 && holding && (inCorner || distToCorner <= 10) && aheadGap > 0.5 * CAR_LEN_M) craft.commitSide = 0;
          const feasible =
            craft.commitSide !== 0 ||
            passFeasible({
              gapM: aheadGap,
              closingMs: closing,
              speedMs: me.vxMs,
              distToCornerM: distToCorner,
              brakingZoneM: brakingZone,
              // A bold driver (and GT/touring classes) will finish the pass deeper into the braking zone
              brakingShare: clamp(0.35 + 0.3 * Math.max(0, this.aggressionOf(car)) + classStyle.brakingShareAdd, 0.15, 0.85),
              brakeGainM: itsZone - brakingZone,
            });
          const coolingDown = this.rc.passCooldownS > 0 && craft.passRetryId === ahead.id && this.raceTimeS < craft.passRetryAtS;
          // (the autopilot follows: it makes no pass of its own; tight single-lane corridors hold position)
          if (!pilot && !noPass && !corridorNoPass && !coolingDown && room >= passSpacing && (closing > minClosing || (holding && closing > minClosing - 2.5)) && feasible) {
            // Use the tow first: stay in the car's wake until close, then pull out with the speed it gave. Out of
            // the wake too early, the passing car lost the tow and never had the speed to get by. Already out (or
            // alongside), the move is held
            const noseToTail = aheadGap - CAR_LEN_M;
            // The move across takes time, the gap closing all the while: it starts that much sooner. Started at the
            // pull-out distance alone, the car was still in line when it ran up to the gearbox, and the follow cap took
            // its speed away
            const moveS = passSpacing / PULL_OUT_RATE_MS;
            const pullOut =
              (this.rc.pullOutBaseM + Math.max(0, closing) * (this.rc.pullOutClosingS + moveS) + (Number.isFinite(distToCorner) ? 6 : 0)) *
              classStyle.pullOutScale;
            const out = Math.abs(me.lateralOffsetM - aLatHere) > CAR_WID_M * 0.75;
            if (noseToTail > pullOut && !out && !holding) {
              targetLat = aLatHere;
            } else {
              targetLat = aLat + side * passSpacing;
              craft.passTargetId = ahead.id;
              craft.passSide = side;
              if (!out) biasRate = PULL_OUT_RATE_MS * wetBiasScale;
            }
            // Committed once the braking zone for the corner is near: no switching sides on the brakes
            if (craft.commitSide === 0 && Number.isFinite(distToCorner) && distToCorner < brakingZone + 80) {
              craft.commitSide = side;
              craft.commitUntilS = (me.sMeters + distToCorner + 120) % L;
            }
          } else {
            // No room, no time or a yellow: sit in the tow and wait. A pass called off with the car already out beside
            // the other's gearbox backs off first (below)
            const outBeside = Math.abs(me.lateralOffsetM - aLatHere) > CAR_WID_M * 0.75;
            // (a pass called off: no new try on the same car for a while, Game AI Pro 38.5.2)
            if (holding && this.rc.passCooldownS > 0) {
              craft.passRetryId = ahead.id;
              craft.passRetryAtS = this.raceTimeS + this.rc.passCooldownS;
            }
            if (holding && outBeside) {
              craft.backOffId = ahead.id;
              craft.backOffSide = Math.sign(me.lateralOffsetM - aLatHere);
            }
            craft.passTargetId = null;
            speedCap = Math.min(speedCap, Math.max(0, ahead.sim.vxMs + Math.max(-4, (aheadGap - followGap) * 0.5)));
          }
          }
        }
      }
      // The pass is done (the other car is behind) or off (it is far ahead again)
      if (craft.passTargetId !== null && (!ahead || ahead.id !== craft.passTargetId)) craft.passTargetId = null;
      // Under the VSC or in a yellow: station behind the car ahead, wherever it is across the road, half a second back at
      // least. Held to a car in its path only, a car at its own (quicker) VSC pace drove past the player's car off its line
      // (#443), and a car in a yellow past any car off its line
      if (stationOn) {
        const keepM = Math.max(followGap, CAR_LEN_M + VSC_HOLD_GAP_S * me.vxMs);
        speedCap = Math.min(speedCap, Math.max(0, stationOn.sim.vxMs + Math.max(-4, (stationGap - keepM) * 0.5)));
      }
      // Backing off a pass called off: stay out beside the other car's line and drop back behind it before moving back
      // across. Moving back at once, with the run's speed and the corner's braking under way, put the nose into its
      // gearbox. Done once a few metres behind it and no quicker, or once it is gone, alongside or a hazard
      let holdingOut = false;
      if (craft.backOffId !== null) {
        const o = this.cars.find((c) => c.id === craft.backOffId);
        const dsO = o && !this.offRoad(o) ? wrapHalf(o.sim.sMeters - me.sMeters, L) : -Infinity;
        const behindBy = dsO - CAR_LEN_M;
        // (a car spun or stopped is a hazard, passed as one: no backing off behind it)
        if (!o || this.isHazard(o) || dsO <= 0 || dsO > 60 || (behindBy > 4 && me.vxMs <= o.sim.vxMs + 1)) {
          craft.backOffId = null;
        } else {
          const oLatHere = line + o.sim.lateralOffsetM - aiLineOffsetM(this.track.getSampleAtDistance(o.sim.sMeters), me.racingLineId);
          if (targetLat === null) {
            targetLat = oLatHere + craft.backOffSide * Math.max(Math.abs(me.lateralOffsetM - oLatHere), CAR_WID_M + 0.5);
            holdingOut = true;
          }
          // ... and never closer than it could stop behind the other car if that braked now: held beside it, the corner's
          // room took the car back across onto its line while the other braked for the turn-in
          speedCap = Math.min(speedCap, Math.max(0, o.sim.vxMs - 1), followCapMs(o.sim, behindBy, this.rc, this.followStopDecelMs2, this.dryFollowStopDecelMs2, this.followTowLossMs2));
        }
      }

      // Off the start: run down the grid lane, side by side, until the first corner comes into view
      if (car.startLaneM !== null) {
        if (kAbs > 0.006 || car.distM - car.clock.startDistM > this.rc.startLaneMaxM) car.startLaneM = null;
        else if (targetLat === null) targetLat = car.startLaneM;
      }
      // Two cars can't take one corner side by side: the one behind on the way in gives the place up and tucks in
      // behind, unless the corner is its own (on the inside, nose at least at the other's middle)
      if (alongsideAhead && kAbs > 0.006) {
        const dsA = wrapHalf(alongsideAhead.sim.sMeters - me.sMeters, L);
        const owns = ownsCorner(dsA, me.lateralOffsetM, alongsideAhead.sim.lateralOffsetM, insideSign, CAR_LEN_M);
        // Tuck in behind: drop back by the overlap before the turn-in, not just ease off (1.5 m/s slower took a second
        // to clear a part overlap while the car ahead moved across onto its line, into the front wheel)
        const overlapM = Math.max(0, CAR_LEN_M + 0.5 - dsA);
        if (!owns) speedCap = Math.min(speedCap, alongsideAhead.sim.vxMs - clamp(1.5 * overlapM, 1.5, 5));
      }
      if (squeezedBy) speedCap = Math.min(speedCap, squeezedBy.sim.vxMs - 2);
      // FIA-style single-move defence: when an attacker is within striking distance approaching a braking zone,
      // protect the inside line early (before braking, never while passing or with a car already alongside, never
      // in heavy rain on Lap 1). Once committed, hold the locked defensive line straight through the braking zone
      // (no weaving under braking!) until turn-in, always yielding a car's width if the attacker gets alongside.
      const onStartLane = car.startLaneM !== null && targetLat === car.startLaneM;
      const brakingNow = me.telemetry.brake >= 0.05;
      const wetLap1 = car.clock.lapsDone === 0 && wetLevel > 0.5;
      const cornerAheadForDef = defKAbs > 0.006 && defInsideSign !== 0 && distToDefCorner <= defLookM;
      const canDefendEnv = (targetLat === null || onStartLane) && craft.passTargetId === null && defend > 0 && !inCorner && !lapper && !yellow && !corridorNoPass && !wetLap1 && roomFor === null && !anyAlongside;
      const attackerClosing = attacker ? Math.max(0, attacker.sim.vxMs - me.vxMs) : 0;
      // Where the move would go, fixed when it starts so it never mirrors the attacker
      const chosenInside = cornerAheadForDef ? defInsideSign : insideSign;
      const defendTo =
        attacker && canDefendEnv && !car.defending
          ? chooseDefenseTarget({
              lineLatM: line,
              myLatM: me.lateralOffsetM,
              attackerLatM: attacker.sim.lateralOffsetM,
              halfRoadM: half,
              insideSign: chosenInside,
              defendReachM: this.rc.defendReachM,
              defendStrength: defend,
              onStartLane,
            })
          : 0;
      // Only start a defensive move with room to complete it before the braking point (at the defence's rate + 0.3 s)
      const defCornerV = !Number.isFinite(distToDefCorner)
        ? me.vxMs
        : ownCorners
          ? sampleGrid(ownCorners.v, me.sMeters + distToDefCorner, ownCorners.track.ds)
          : (this.sampleInto((me.sMeters + distToDefCorner) % L, _aiAheadBuf).optimalSpeedKmh / 3.6) * car.pace;
      const moveRunM = me.vxMs * (Math.abs(defendTo - me.lateralOffsetM) / (3.2 * wetBiasScale) + 0.3);
      const roomToMove = onStartLane || distToDefCorner - brakingDistanceM(me.vxMs, defCornerV, effDecel) > moveRunM;
      // Off the grid, wait until the car has got going (`hasLaunched`) so launch acceleration isn't scrubbed by early swerves
      const launchedOff = !onStartLane || hasLaunched(me.vxMs, this.ownSpeedMs(car));
      const startsDefence =
        canDefendEnv &&
        attacker !== null &&
        (cornerAheadForDef || onStartLane) &&
        roomToMove &&
        launchedOff &&
        canStartDefenseMove({
          alreadyDefending: car.defending,
          defendMoves: craft.defendMoves,
          brake: me.telemetry.brake,
          anyAlongside: anyAlongside || roomFor !== null || alongsideAhead !== null,
          attackerGapM: attackerGap,
          attackerClosingMs: attackerClosing,
          carLenM: CAR_LEN_M,
          defendRoomS: this.rc.defendRoomS,
        });
      // Hold an active defence straight through braking (no weaving back onto the racing line under braking!)
      // and on the run-in while the attacker remains nearby or the corner is imminent; yield immediately if a car
      // gets alongside (`roomFor !== null`) or at corner turn-in (`inCorner`).
      const holdDefence =
        car.defending &&
        !inCorner &&
        !lapper &&
        !yellow &&
        roomFor === null &&
        (targetLat === null || onStartLane) &&
        (brakingNow || attacker !== null || (cornerAheadForDef && distToDefCorner < lookM + 40));
      const wasDefending = car.defending;
      car.defending = holdDefence || startsDefence;
      if (car.defending && !wasDefending && attacker) {
        craft.defendMoves++;
        const to = defendTo;
        craft.defendOffLine = true;
        craft.defendTargetLatM = to;
        craft.defendLatM = to;
        craft.defendSide = chosenInside || Math.sign(to - me.lateralOffsetM);
        // The new lane is the one held to the first corner: going back to the grid slot's would be a second move
        if (onStartLane) car.startLaneM = to;
      }
      if (car.defending) {
        // FIA no-moving-under-braking: once heavy braking begins, hold the current line straight until turn-in
        if (me.telemetry.brake > 0.25 && Math.abs(craft.defendTargetLatM - me.lateralOffsetM) > 0.35) {
          craft.defendTargetLatM = clamp(me.lateralOffsetM, -half, half);
        }
        targetLat = clamp(craft.defendTargetLatM, -half, half);
        // (`planDefendReachM`: against the line here, all the way in, as the line swings across for the turn-in)
        if (this.rc.planDefendReachM > 0 && !onStartLane && me.aiPlan && defendsOnPlanLine(me.vehicleId ?? '')) {
          targetLat = clamp(targetLat, line - this.rc.planDefendReachM, line + this.rc.planDefendReachM);
        }
        biasRate = Math.max(biasRate, 3.2 * wetBiasScale);
      }
      // Blue flag: pull decisively off the racing line (outside of next corner, or clear side on a straight) and lift.
      // (not under the VSC's or a yellow's hold: the car a lap up holds station behind, and the lift slowed the pair to a
      // crawl)
      let blueLift = 1;
      if (lapper && targetLat === null && !stationHold) {
        const y = blueFlagYieldTarget({
          lineLatM: line,
          halfRoadM: half,
          insideSign,
          lapperLatM: lapper.sim.lateralOffsetM,
          myLatM: me.lateralOffsetM,
          gapM: lapperGap,
          lapperSpeedMs: lapper.sim.vxMs,
          carWidthM: CAR_WID_M,
        });
        targetLat = y.targetLatM;
        blueLift = y.paceScale;
        if (Number.isFinite(y.speedCapMs)) speedCap = Math.min(speedCap, y.speedCapMs);
        maxBias = Math.max(maxBias, Math.min(half, 3.2));
        biasRate = Math.max(biasRate, 3.6);
      }
      // A hazard ahead: pass it on the side with room, quicker off the line than for traffic; slowly if the gap
      // is tight, and stop short of it if the road is blocked
      if (hazard) {
        const hs = hazard.sim;
        // The nearest hazard and any abreast of it (within two car lengths up the road): one gap to find between them
        // all. Looking at the nearest alone, a car passed it on its roomier side into another stopped there
        const spans: HazardSpan[] = [];
        // Whether this car's body is clear of them all across the road, as it stands
        let bodyClear = true;
        for (const h of hazards) {
          if (wrapHalf(h.sim.sMeters - me.sMeters, L) > hazardGap + 2 * CAR_LEN_M) continue;
          const halfM = hazardHalfWidthM(this.headingErr(h.sim), CAR_LEN_M, CAR_WID_M);
          spans.push({ latM: h.sim.lateralOffsetM, halfM });
          if (Math.abs(me.lateralOffsetM - h.sim.lateralOffsetM) < halfM + CAR_WID_M / 2) bodyClear = false;
        }
        const hl = hazardGapLine(spans, sample.width / 2 - 0.3, CAR_WID_M, line);
        const gap = Math.max(0, hazardGap - CAR_LEN_M);
        if (hl) {
          targetLat = hl.latM;
          maxBias = Math.max(maxBias, sample.width / 2);
          biasRate = 5;
          // Not on the clear line yet, or little room beside it: slow enough to stop short if it goes wrong. Clear of
          // the hazard across the road it creeps past at 6 m/s over the hazard's speed; still behind it, that floor
          // let it arrive at the hazard 6 m/s faster than it (into a stopped car at 22 km/h), so there the floor runs
          // out with the gap, a metre short of it: it stops behind what it can't get round
          const offLine = Math.abs(me.lateralOffsetM - hl.latM) > 1;
          const stopCap = Math.sqrt(2 * 0.6 * effDecel * Math.max(0, gap - 4));
          if (!bodyClear) speedCap = Math.min(speedCap, Math.max(Math.max(0, hs.vxMs) + clamp(gap - 1, 0, 6), stopCap));
          else if (offLine || hl.roomM < CAR_WID_M + 1.5) speedCap = Math.min(speedCap, Math.max(hs.vxMs + 6, stopCap));
        } else {
          speedCap = Math.min(speedCap, Math.max(0, Math.sqrt(2 * 0.6 * effDecel * Math.max(0, gap - 6))));
        }
      }
      let pos = targetLat === null ? null : clamp(targetLat, -half, half);
      // Corner margins from the tuning: keep the car's centre this far inside the inside / outside edge
      const intM = T.at('intMarginM', me.sMeters);
      const extM = T.at('extMarginM', me.sMeters);
      if (intM > 0 || extM > 0) {
        const k = this.track.getSampleAtDistance((me.sMeters + Math.max(5, me.vxMs * 0.4)) % L).curvature;
        if (Math.abs(k) > 0.002) {
          const edge = sample.width / 2;
          // + curvature is a right-hander: its inside is the + (right) side
          const rightM = k > 0 ? intM : extM;
          const leftM = k > 0 ? extM : intM;
          const hi = rightM > 0 ? Math.max(0, edge - rightM) : Infinity;
          const lo = leftM > 0 ? -Math.max(0, edge - leftM) : -Infinity;
          const want = pos ?? line;
          const kept = clamp(want, lo, hi);
          if (Math.abs(kept - want) > 1e-3) pos = kept;
        }
      }
      // Side by side into a corner on a dry road: our own side's lane, at its speed (sideLanes; Speed Dreams' usr keeps
      // each car on its own side when an opponent is alongside)
      // (a two-car battle after the first lap: on lap 1 and with a third car near, a car moving out to its lane was
      // pushed into the third car or hit from behind on the slower inside lane, lap-1 contacts at Spielberg 15 -> 27)
      const other = roomFor;
      if (
        this.rc.sideLanes > 0 &&
        !pilot &&
        other &&
        car.clock.lapsDone >= 1 &&
        !sandwiched &&
        kAbs > 0.006 &&
        !yellow &&
        this.environment.weatherPaceScale(me) >= 0.999 &&
        this.cars.every((o) => o === car || o === other || this.offRoad(o) || Math.abs(wrapHalf(o.sim.sMeters - me.sMeters, L)) > 10)
      ) {
        const lanes = this.lanesFor(me);
        const t = this.aiTrack;
        if (lanes && t) {
          const side = me.lateralOffsetM >= other.sim.lateralOffsetM ? 1 : -1;
          const lane = side > 0 ? lanes.right : lanes.left;
          const gi = gridIndex(me.sMeters, t.ds, t.n);
          // ... usable here and through the next 40 m
          let usable = true;
          for (let k = 0; k <= Math.round(40 / t.ds) && usable; k += 2) usable = lane.ok[(gi + k) % t.n] === 1;
          if (usable) {
            const laneN = sampleGrid(lane.n, me.sMeters, t.ds);
            const ratio = sampleGrid(lane.ratio, me.sMeters, t.ds);
            const planV = me.aiPlan ? sampleGrid(me.aiPlan.v, me.sMeters, t.ds) : (sample.optimalSpeedKmh / 3.6) * car.pace;
            const laneV = planV * ratio;
            // Only at a speed the lane takes here: a car moving onto it under braking was suddenly 10 m/s over the
            // lane's speed, braked flat out and was hit by the car beside it on its own braking point. Too fast for the
            // lane (on it or not), it keeps the yield rules
            // (how far across to it the car is: its bias against the lane's offset from the line)
            const toLane = Math.abs(laneN - line) > 0.3 ? clamp(car.biasM / (laneN - line), 0, 1) : 1;
            if (me.vxMs <= laneV + 1) {
              const want = side > 0 ? Math.max(laneN, roomLat) : Math.min(laneN, roomLat);
              pos = clamp(want, -half, half);
              maxBias = Math.max(maxBias, Math.abs(pos - line));
              speedCap = Math.min(speedCap, planV * (1 - toLane * (1 - ratio)));
            }
          }
        }
      }
      // (backing off beside a car, the corner's room is no limit: held to it, the car was taken back across into the other)
      if (holdingOut) maxBias = Math.max(maxBias, sample.width / 2);
      // (between two cars, the middle of the gap is the place, wherever the corner's reach ends: clamped to the reach, the
      // car was taken across into one of them)
      if (sandwiched && pos !== null) maxBias = Math.max(maxBias, Math.abs(pos - line));
      // How far off its line the corner lets this car go before the room for a car alongside or an active inside defence
      // (keeping `cornerReach` at the natural reach ensures a defending car slows appropriately for the tighter inside apex)
      const cornerReach = maxBias;
      if (car.defending && pos !== null) {
        maxBias = Math.max(maxBias, Math.min(half * 2, Math.abs(pos - line)));
      }
      // Side by side: the room for the other car may take us past the corner's reach (and costs speed there, below).
      // Held to the reach, a car alongside that stays where it is was turned in on: another AI car moves over too, so
      // between them they made the room, but a player doesn't
      const roomRules = roomFor !== null && (wary || this.humanDriven(roomFor) || !this.rc.roomPlayerOnly || wetLevel > 0.5);
      if (roomFor && roomRules && targetLat === roomLat && this.rc.alongsideReachM > 0) {
        maxBias = Math.max(maxBias, Math.min(Math.abs((pos ?? line) - line), maxBias + this.rc.alongsideReachM));
      }
      let biasTarget = pos === null ? 0 : clamp(pos - line, -maxBias, maxBias);
      // ... and with less than a car's width of room left on our side, not clearly ahead: lift and drop in behind
      if (roomFor && roomRules && this.rc.squeezeYield > 0) {
        const dsR = wrapHalf(roomFor.sim.sMeters - me.sMeters, L);
        const sep = Math.abs(line + biasTarget - roomFor.sim.lateralOffsetM);
        // (another AI car makes room on its side too: only the one behind lifts, or both did and stayed side by side)
        if (sep < CAR_WID_M + 0.4 && dsR > (wary || this.humanDriven(roomFor) ? -0.5 * CAR_LEN_M : 0)) {
          const overlapM = Math.max(0, CAR_LEN_M + 0.5 - dsR);
          speedCap = Math.min(speedCap, roomFor.sim.vxMs - clamp(1.5 * overlapM, 1.5, 5));
        }
      }
      // A car whose path ours will run into, or one beside it that ours will squeeze: checked ahead of time
      // (a car spun or rejoining keeps to its rejoin: steered round the others as well, it was run across the grass)
      // (a wet road: only with predictAiLatWet)
      this.predictShare = this.rc.predictAiLatWet > 0 || this.environment.weatherPaceScale(me) >= 0.999 ? 1 : 0;
      if (this.rc.predictS > 0 && car.control?.racing !== false) {
        const check = this.pathCheck(car, biasTarget, biasRate, half, line);
        speedCap = Math.min(speedCap, check.capMs);
        if (check.biasM !== null) biasTarget = check.biasM;
        if (check.rateMs !== null) biasRate = Math.max(biasRate, check.rateMs);
      }
      // A pass the corner ahead has no room for: held to its line there, the passing car is back in the other car's path,
      // so it follows it in. With a run from the tow and a later braking point, it went on and ran into its rear corner
      let passBlocked = false;
      if (craft.passTargetId !== null && ahead && ahead.id === craft.passTargetId && aheadGap > 0.5 * CAR_LEN_M) {
        // (both off their lines: where we will be against where it is, carried onto our line here)
        const aheadOff = ahead.sim.lateralOffsetM - aiLineOffsetM(this.sampleInto(ahead.sim.sMeters, _aiAheadBuf), me.racingLineId);
        if (Math.abs(biasTarget - aheadOff) < Math.min(CAR_WID_M + 0.35, passSpacing - 0.1)) {
          passBlocked = true;
          speedCap = Math.min(speedCap, followCapMs(ahead.sim, aheadGap - CAR_LEN_M, this.rc, this.followStopDecelMs2, this.dryFollowStopDecelMs2, this.followTowLossMs2));
        }
      }
      // Pressure-driven visible mistakes (lockup / missed apex / exit snap): never on opening lap, under yellow,
      // in pits, or when recovering; lateral drift is suppressed when alongside another car or avoiding a hazard.
      if (
        !pilot &&
        !yellow &&
        car.clock.lapsDone >= 1 &&
        car.finishTimeS === null &&
        car.control?.racing !== false &&
        !car.activeMistake &&
        this.raceTimeS >= car.nextMistakeAtS
      ) {
        const pressure = pressureFactor(rivalBehindGap, rivalBehindClosing);
        if (pressure > 0.15) {
          const ev = rollPressureMistake({
            dt,
            nowS: this.raceTimeS,
            pressure,
            consistency: clamp(T.params.consistency + car.consistencyBias, 0, 1),
            skill: this.skillLevel,
            inCorner,
            approachingCorner: Number.isFinite(distToCorner) && distToCorner < 140,
            braking: me.telemetry.brake > 0.25,
            acceleratingExit: (exitedCorner || (inCorner && Math.abs(kHere) < 0.008)) && me.telemetry.throttle > 0.6 && me.telemetry.brake < 0.05,
            speedMs: me.vxMs,
            highDownforce: this.classId === 'f1-2026' || me.racingLineId === 'f1',
            insideSign: insideSign || Math.sign(kHere),
            rng: car.rng,
          });
          if (ev) {
            car.activeMistake = ev;
            car.nextMistakeAtS = this.raceTimeS + 14;
            car.stats.mistakes++;
          }
        }
      }
      let mistakePaceMult = 1;
      let mistakeLatM = 0;
      if (car.activeMistake) {
        const mm = mistakeModifiersAt(car.activeMistake, this.raceTimeS);
        if (!mm.active) {
          car.activeMistake = null;
        } else {
          mistakePaceMult = mm.paceMult;
          if (!anyAlongside && !hazard && roomFor === null && !sandwiched) {
            mistakeLatM = mm.latOffsetM;
          }
        }
      }
      if (mistakeLatM !== 0 && !pilot) {
        const wantLat = clamp(line + biasTarget + mistakeLatM, -(half - 0.55), half - 0.55);
        biasTarget = wantLat - line;
      }
      // (an urgent move for a car whose moves are held to its tyres: room the path check asks for, a hazard, the player)
      const urgent = biasRate >= AVOID_RATE_MS || (roomFor !== null && (roomFor.isPlayer || roomFor.remote) && targetLat === roomLat);
      if (!pilot && this.localPlanner && me.aiPlan && car.control?.racing !== false && this.trafficNear(car)) {
        // The local planner chooses the path among the cars around: the behaviour above is its intent
        car.intentD = pos === null && !hazard ? null : biasTarget;
        const capped = this.planAround(car, car.intentD, speedCap);
        speedCap = Math.min(speedCap, capped);
        // The planner says where to be; the bias moves there at the usual rate (quicker for a hazard). Handing over the
        // planned offset a moment ahead instead never converged: a smooth move starts slowly, so each replan from the
        // car's own position left it where it was
        const goal = car.local ? car.local.endD : biasTarget;
        this.moveBias(car, me, goal, biasRate, urgent, dt);
        car.biasTargetM = goal;
      } else {
        car.local = null;
        this.moveBias(car, me, biasTarget, biasRate, urgent, dt);
        car.biasTargetM = biasTarget;
      }
      car.biasRateMs = biasRate;
      // Never let a decaying traffic or start-lane bias push the car off the tarmac when the racing line sweeps toward it
      if (car.control?.racing !== false) {
        const clampedBias = clamp(car.biasM, Math.min(0, -half - line), Math.max(0, half - line));
        if (clampedBias !== car.biasM) {
          car.biasM = clampedBias;
          car.biasVelMs = 0;
        }
      }
      // On its way to a stop: over to the pit side of the road before the turn-off
      const pitBias = this.pitSideBias(car, me, dt);
      if (pitBias !== null) {
        car.biasM = pitBias;
        car.biasVelMs = 0;
      }
      me.aiLineBiasM = car.biasM;
      if (pilot) {
        // The autopilot's pace is the game's (the page sets it every frame, weather included): a yellow's, the VSC's and a
        // lapping car's lifts are caps at that share of the speed the circuit asks for here at that pace
        const lift = Math.min(vscActive ? VSC_PACE_SHARE : 1, yellowFlag === 2 ? DOUBLE_YELLOW_PACE : yellowFlag > 0 ? YELLOW_PACE : 1) * blueLift;
        if (lift < 1) speedCap = Math.min(speedCap, (sample.optimalSpeedKmh / 3.6) * clamp(me.aiPaceScale ?? 1, 0.3, 1.1) * lift);
        // Under the VSC: the car's own VSC pace, the one its delta is judged by (`updateVsc`), not a share of the circuit's
        // (the fastest car's) speed, which is over a slow car's top end
        if (vscActive) speedCap = Math.min(speedCap, vscReferenceSpeedMs(this.ownSpeedMs(car) * 3.6));
        me.aiSpeedCapMs = speedCap;
        continue;
      }
      // Off-line and in dirty air the corner is tighter than planned: give a little speed away for it
      const wakeFrontMult = me.telemetry.aeroWakeDownforceMult ?? 1;
      // (the physics lose the downforce; this is the driver's margin for it: a car on a drive plan runs at its real limit
      // and spun in the wake at a smaller one). A planned car gives it away only where a corner sets its speed: on the
      // straights it scaled the whole plan, and the car in the tow ran 2 % under its own top speed and never got by
      const cornerShare = me.aiPlan ? cornerLimitedShare(me.aiPlan, me.sMeters, me.vxMs, lookM) : 0;
      const dirtyAirShare = me.aiPlan ? this.rc.dirtyAirMargin * cornerShare : 0.05;
      // In a tow the car has less drag to stop on (`followTowLossMs2`): a planned car brakes for it where a corner sets its
      // speed, a braking zone's speed going with √ of the deceleration (its plan's is clean air's). Braking on clean air's
      // from the tow's speed, GT3s ran off at the end of the long straights (Istanbul T9: 0 offs in 16 races → 19)
      const towBrake =
        cornerShare > 0 && this.followTowLossMs2 > 0
          ? 1 - cornerShare * (1 - Math.sqrt(Math.max(0.5, 1 - this.followTowLossMs2 / Math.max(10, this.followStopDecelMs2))))
          : 1;
      const dirtyAirPenalty = (1 - dirtyAirShare * Math.max(0, 1 - wakeFrontMult)) * towBrake;
      // Rain: the pace the tyres' grip on this much water allows (already computed above)
      // Yellow flag / VSC: lift through the zone (VSC holds the whole field at ~65 % reference pace)
      const vscPace = vscActive ? VSC_PACE_SHARE : 1;
      const yellowLift = Math.min(vscPace, yellowFlag === 2 ? DOUBLE_YELLOW_PACE : yellowFlag > 0 ? YELLOW_PACE : 1);
      if (vscActive) speedCap = Math.min(speedCap, vscReferenceSpeedMs(sample.optimalSpeedKmh));
      // ... and no quicker than its own VSC pace, the one the player's delta is judged by (`updateVsc`). At the share of its
      // plan's limit alone it ran the straights at the share of its top speed, its limit there, while the player's
      // reference climbs with the car's real speed out of the corner: 10-25 % over it, closing on a player who kept a
      // positive delta (#443)
      if (vscActive && this.rc.vscHold > 0) speedCap = Math.min(speedCap, vscReferenceSpeedMs(this.ownSpeedMs(car) * 3.6));
      // Making a pass stick: a little more into the corner (a later brake, more speed) once pulling alongside
      const passing = craft.passTargetId !== null && ahead !== null && aheadGap < CAR_LEN_M * 1.6 && !passBlocked;
      const attackPush = passing ? 1 + this.rc.attackPush * (1 + Math.max(0, this.aggressionOf(car))) : 1;
      // A car on a drive plan has its pace and the weather in the plan's grip already
      this.refreshPlan(car);
      if ('aiAssistedAids' in me) me.aiAssistedAids = this.rc.planAids > 0 && !!me.aiPlan && tracksOwnPlanChecks(me.vehicleId ?? '');
      // The own driver slows for damage and cold dry tyres on Lap 1 / out-laps as a plan does: corner speed goes with √ grip
      const coldDryPace =
        weatherPace >= 0.999
          ? Math.sqrt(coldTyrePlanShare({ tyreGrip: me.aiTyreGrip?.() ?? 1, stintLaps: this.stintLapsOf(car) }))
          : 1;
      const ownWeatherPace = !me.aiPlan && typeof me.aiPlanGrip === 'function' ? this.environment.weatherPaceMargin(me) : weatherPace;
      const planned = me.aiPlan ? 1 : car.pace * ownWeatherPace * coldDryPace * Math.sqrt(damagedGrip(car.damage));
      // (a planned car's speed off the line is the planner's, from its path: no blanket slow-down per metre, but for a car
      // that tracks plans its own way, `planOffLinePace`)
      // Past the corner's reach for a car alongside: that line is tighter than the plan's, so a little slower
      const pastReach = this.rc.alongsideReachM > 0 ? Math.max(0, Math.abs(car.biasM) - cornerReach) : 0;
      const planOffLine = me.aiPlan && this.rc.planOffLinePace > 0 && tracksOwnPlanChecks(me.vehicleId ?? '') ? 1 - this.rc.planOffLinePace * Math.abs(car.biasM) : 1;
      const offLine = (me.aiPlan ? planOffLine : 1 - 0.012 * Math.abs(car.biasM)) * (1 - 0.015 * pastReach);
      me.aiPaceScale = Math.min(me.aiPlan ? 1.03 : 1.035, planned * attackPush * switchbackPaceMult) * offLine * dirtyAirPenalty * yellowLift * blueLift * mistakePaceMult;
      me.aiSpeedCapMs = speedCap;
      me.aiTopSpeedOpen = yellowLift === 1 && blueLift === 1;
      // Tactical ERS / battery intent: conserve under yellow, low SoC, or clear air when depleted;
      // attack during battles after the opening lap (opening lap runs balanced deployment to keep starts clean)
      const ersBattleOk = car.clock.lapsDone >= 1;
      const nextErsIntent = chooseAiErsIntent({
        soc: clamp((me.telemetry.ersBatteryPercent ?? 100) / 100, 0, 1),
        attacking: ersBattleOk && (craft.passTargetId !== null || craft.switchbackTargetId !== null || (ahead !== null && aheadGap < 25)),
        defending: ersBattleOk && (car.defending || (attacker !== null && attackerGap < 25)),
        isolated: !ahead && !attacker && !anyAlongside && rivalBehindGap > 50,
        yellow,
        prevIntent: craft.ersIntent,
        holdElapsedS: this.raceTimeS - craft.ersChangedAtS,
      });
      if (nextErsIntent !== craft.ersIntent) {
        craft.ersIntent = nextErsIntent;
        craft.ersChangedAtS = this.raceTimeS;
      }
      me.aiErsIntent = nextErsIntent;
      car.hooks?.setSteerGain(T.at('steerGain', me.sMeters));
      // Rain changed the grip the car plans on: new corner speeds and braking points
      if (car.hooks?.refresh?.()) this.rebuildTarget(car);
    }
    this.tickFilled = false;
  }

  /** Whether the player's car raced by the field's rules last time it was looked at (`pilotRacing`) */
  private pilotWas = false;

  /**
   * The player's car on the autopilot in the race, raced by the field's rules (`autopilotRacecraft`): planTraffic drives
   * it with the AI cars' racecraft (no passes or defence of its own)
   */
  private pilotRacing(car: FieldCar): boolean {
    return (
      // (a room's host drives its own car, always)
      !this.room &&
      car.isPlayer &&
      this.rc.autopilotRacecraft > 0 &&
      car.sim.aiAutopilot &&
      this.phase === 'racing' &&
      !this.rollingFormation &&
      !car.retired &&
      !car.removed
    );
  }

  /**
   * A car the racecraft treats as a human's (more room, its path guessed from its motion): the player's, unless the
   * autopilot races it by the field's rules and the AI cars race it as their own (`autopilotRacedAsAi`)
   */
  private humanDriven(car: FieldCar): boolean {
    // (another player's car in a room's race is a human's always)
    return car.remote || (car.isPlayer && !(this.rc.autopilotRacedAsAi > 0 && this.pilotRacing(car)));
  }

  /**
   * The player's car on autopilot drives its line blind to traffic: in a race it gets the same grid-lane hold off the
   * start, "never closer than it could stop" cap and path check as the AI cars, or it swerves across rows / runs into
   * the back of them.
   */
  private capPlayerAutopilot(L: number, dtS: number): void {
    const me = this.cars.find((c) => c.isPlayer);
    if (!me) return;
    const sim = me.sim;
    // Taken up or handed back by the field's racecraft: what it remembered (a car alongside, a move under way) starts over
    const pilot = this.pilotRacing(me);
    if (pilot !== this.pilotWas) {
      this.pilotWas = pilot;
      me.craft.reset();
      me.defending = false;
      me.local = null;
    }
    // Always retire the opening grid-lane lock once the opening run ends, even while driving manually
    if (me.startLaneM !== null && this.phase === 'racing') {
      const ahead = this.track.getSampleAtDistance((sim.sMeters + Math.max(40, sim.vxMs * 2)) % L);
      if (Math.abs(ahead.curvature) > 0.006 || me.distM - me.clock.startDistM > this.rc.startLaneMaxM || this.raceTimeS > 6) {
        me.startLaneM = null;
      }
    }
    if (!sim.aiAutopilot) {
      if (sim.aiSpeedCapMs !== undefined && sim.aiSpeedCapMs !== Infinity) sim.aiSpeedCapMs = Infinity;
      if (me.biasM !== 0) {
        me.biasM = 0;
        if (sim.aiLineBiasM !== undefined) sim.aiLineBiasM = 0;
      }
      return;
    }
    // Racing by the field's rules: planTraffic drives it with the AI cars' racecraft
    if (pilot) return;
    const sample = this.track.getSampleAtDistance(sim.sMeters);
    const line = aiLineOffsetM(sample, sim.racingLineId);
    // The path check the AI cars run (`pathCheck`): where its line takes it over the next moments against where each
    // car near it will be. A car its line closes onto is followed, one beside it would squeeze is given room (or, with
    // none, a lift to drop in behind). Looking only down its own lane, it came down the outside into a pack braking for
    // a hairpin at racing speed and turned in across the car beside it (GT3s at RISE short's Turn 3, on lap 1)
    let check: { capMs: number; biasM: number | null; rateMs: number | null } | null = null;
    if (this.phase === 'racing' && !this.rollingFormation && me.startLaneM === null && this.rc.predictS > 0) {
      this.predictShare = this.rc.predictAiLatWet > 0 || this.environment.weatherPaceScale(sim) >= 0.999 ? 1 : 0;
      this.playerMarginNowM = this.rc.playerMarginM;
      check = this.pathCheck(me, me.biasM, AVOID_RATE_MS, sample.width / 2 - 1.2, line);
    }
    // Hold the grid lane through the lights and off the start until a corner arrives or the opening run is done
    if (me.startLaneM !== null) {
      me.biasM = clamp(me.startLaneM - line, -6, 6);
      if (sim.aiLineBiasM !== undefined) sim.aiLineBiasM = me.biasM;
    } else if (check && check.biasM !== null) {
      const rate = check.rateMs ?? AVOID_RATE_MS;
      me.biasM += clamp(check.biasM - me.biasM, -rate * dtS, rate * dtS);
      if (sim.aiLineBiasM !== undefined) sim.aiLineBiasM = me.biasM;
    } else if (me.biasM !== 0) {
      // Ease back to the racing line at a frame-rate-independent rate (τ ≈ 0.25 s)
      const decay = Math.exp(-Math.max(0, dtS) / 0.25);
      me.biasM = Math.abs(me.biasM) < 0.05 ? 0 : me.biasM * decay;
      if (sim.aiLineBiasM !== undefined) sim.aiLineBiasM = me.biasM;
    }

    if (this.phase === 'lights') {
      sim.aiSpeedCapMs = 0;
      return;
    }

    let cap = this.rollingFormation ? this.rollingPaceMs : Infinity;
    if (this.vsc.active) {
      // The car's own VSC pace, the one its delta is judged by (`updateVsc`)
      cap = Math.min(cap, vscReferenceSpeedMs(this.ownSpeedMs(me) * 3.6));
    }
    const targetLat = line + (sim.aiLineBiasM ?? 0);
    const corridor = CAR_WID_M + 0.55;
    // Under the VSC or a yellow the autopilot holds its place as the player must: it follows the car ahead wherever it
    // is on the road (race control doesn't judge the autopilot, so it must not pass). A stopped or crashed car (the
    // incident itself), a car slowed with an obvious problem or one in the pit lane may still be passed
    const noPassing = this.vsc.active || this.playerYellowLevel() > 0;
    for (const other of this.cars) {
      if (other === me || this.offRoad(other)) continue;
      const ds = wrapHalf(other.sim.sMeters - sim.sMeters, L);
      if (ds <= 0 || ds >= 80) continue;
      const otherLat = other.sim.lateralOffsetM;
      const inCurrentLane = Math.abs(otherLat - sim.lateralOffsetM) < corridor;
      const inTargetLane = Math.abs(otherLat - targetLat) < corridor;
      const crossingPath =
        (otherLat - sim.lateralOffsetM) * (otherLat - targetLat) <= 0 &&
        Math.abs(targetLat - sim.lateralOffsetM) > 0.25;
      const holdBehind = noPassing && !other.retired && other.finishTimeS === null && !other.sim.telemetry.pitLane && !this.slowProblem(other);
      if (inCurrentLane || inTargetLane || crossingPath || holdBehind) {
        const gapM = ds - CAR_LEN_M;
        const follow = gapM <= 2.0 ? Math.max(0, other.sim.vxMs - 1) : followCapMs(other.sim, gapM, this.rc, this.followStopDecelMs2, this.dryFollowStopDecelMs2);
        cap = Math.min(cap, follow);
      }
    }
    if (check) cap = Math.min(cap, check.capMs);
    sim.aiSpeedCapMs = cap;
  }

  /** Usable offsets per AI grid point for each racing line class (from a car's own usable road), built once */
  private readonly classBounds = new Map<string, { lo: Float64Array; hi: Float64Array }>();

  private boundsFor(sim: SimulatorCar): { lo: Float64Array; hi: Float64Array } {
    const id = sim.racingLineId ?? 'f1';
    let b = this.classBounds.get(id);
    if (b) return b;
    const t = (this.aiTrack ??= aiTrackFor(this.track));
    const rangeAt = (sim as unknown as { lateralRangeAt?: (s: number) => [number, number] }).lateralRangeAt?.bind(sim);
    const lo = new Float64Array(t.n), hi = new Float64Array(t.n);
    for (let i = 0; i < t.n; i++) {
      const [a, c] = rangeAt ? rangeAt(i * t.ds) : [-(t.width[i] / 2 - 1.2), t.width[i] / 2 - 1.2];
      lo[i] = a;
      hi[i] = c;
    }
    b = { lo, hi };
    this.classBounds.set(id, b);
    return b;
  }

  /**
   * The first step of the path check at which this car's footprint and `o`'s would overlap (0: none), and, side by
   * side, how far short of a car's width of room on our side of it the path comes at its worst (m). Both are left in
   * `pathConflictBuf`, read straight after: a car is asked this twice, and neither answer outlives the question.
   * Everything about where the two cars will be was worked out for the whole field this tick
   * (`precomputeTrafficTick`): this walks it, and samples nothing.
   */
  private findPathConflict(
    steps: number,
    myBase: number,
    oBase: number,
    oSlot: number,
    o: FieldCar,
    human: boolean,
    meN: number,
    meLat: number,
    line: number,
    b0: number,
    b1: number,
    biasRate: number,
    dsNow: number,
    lenGap: number,
    widGap: number,
    spreadS: number,
    spreadN: number,
    away: number
  ): boolean {
    const tickStepTravel = this.tickStepTravel;
    const tickStepLine = this.tickStepLine;
    const tickStepEdge = this.tickStepEdge;
    const oLatM = o.sim.lateralOffsetM;
    const oLat = human ? this.tickLatSpeed[oSlot] : 0;
    const oLine0 = human ? 0 : this.tickLine0[oSlot];
    const oBiasDiff = o.biasTargetM - o.biasM;
    const oBiasRate = o.biasRateMs;
    const predictAiLat = this.rc.predictAiLat;
    const predictShare = this.predictShare;
    const bDiff = b1 - b0;
    let first = 0;
    let need = 0;
    for (let k = 1; k <= steps; k++) {
      const idx = k - 1;
      const t = k * PATH_STEP_S;
      const dsT = dsNow + tickStepTravel[oBase + idx] - tickStepTravel[myBase + idx];
      // (where the player's car will be is less sure further ahead: a metre along the road per second. Held to the
      // footprints alone, a player a few metres behind flickered in and out of the check and the room closed again)
      if (Math.abs(dsT) >= lenGap + spreadS * t) continue;
      // (another AI car: down its own line, and with predictAiLat on its way to the offset it chose, at its rate;
      // Speed Dreams' drivers extrapolate every car's lateral motion. Clamped to the road's usable width so a car
      // already at the edge is not extrapolated metres off the track when the racing line sweeps toward that edge)
      const oMove = !human && predictAiLat > 0 ? predictAiLat * predictShare * clamp(oBiasDiff, -oBiasRate * t, oBiasRate * t) : 0;
      let oN: number;
      if (human) {
        oN = oLatM + oLat * Math.min(t, 0.5);
      } else {
        const oLineT = tickStepLine[oBase + idx];
        const oEdge = tickStepEdge[oBase + idx];
        const rawON = oLatM + oLineT - oLine0 + oMove;
        oN = clamp(rawON, Math.min(-oEdge, oLatM), Math.max(oEdge, oLatM));
      }
      // Where we will be across the road: on our way to the line and bias, from where the car is heading now (the
      // tracker takes a moment to bring it back: on a corner exit a car moving across at 4 m/s was a metre past its
      // line, into the car beside it, before its own path said so)
      const planned = meN + (tickStepLine[myBase + idx] - line) + clamp(bDiff, -biasRate * t, biasRate * t);
      const myN = planned + (meN + meLat * t - planned) * PATH_DECAY[idx];
      // (crossing to its other side is running through it: measured on our side of it)
      const short = widGap + spreadN * t - away * (myN - oN);
      if (short > 0) {
        if (!first) first = k;
        need = Math.max(need, short);
      }
    }
    if (!first) return false;
    this.pathConflictBuf.k = first;
    this.pathConflictBuf.need = need;
    return true;
  }

  /**
   * The path check (`RacecraftParams.predictS`): where this car will be over the next moments (its line, the bias it is
   * heading for, its speed and acceleration now) against where each car near it will be. Another AI car runs down its
   * own line from where it is; the player's car holds its offset and carries on its sideways move for half a second (a
   * human keeps no line of ours). The first moment two footprints would overlap decides:
   *  - a car ahead whose path ours runs into (our line closing onto it, or it braking early): followed, as a car in our
   *    path is (it was only followed once already in line, too late through a turn-in)
   *  - a car beside us that our path squeezes: given room, or, with no road left for it and not clearly ahead, a lift to
   *    drop in behind
   *  - a car behind whose path our move across would cut: the move waits
   * Returns a speed cap (Infinity: none) and a bias to aim for instead (null: keep the one chosen), in a scratch object
   * that the next call writes over
   */
  private pathCheck(
    car: FieldCar,
    biasTarget: number,
    biasRate: number,
    half: number,
    line: number
  ): { capMs: number; biasM: number | null; rateMs: number | null } {
    // (the AI car's own physics, or the player's car on its autopilot: `capPlayerAutopilot`; while the autopilot races
    // it by the field's rules with a player's caution toward every car, the cars beside it are checked as a player's are)
    const out = this.pathCheckBuf;
    out.capMs = Infinity;
    out.biasM = null;
    out.rateMs = null;
    const L = this.track.totalLengthM;
    if (!this.tickFilled) this.precomputeTrafficTick(L);
    const steps = this.tickSteps;
    const mySlot = car.tickSlot;
    const order = this.tickOrderBuf;
    const n = order.length;
    // (no paths on a rolling formation lap: neither caller runs the check there)
    if (steps <= 0 || n < 2 || mySlot < 0 || this.tickHasPath[mySlot] === 0) return out;
    const me = car.sim;
    const wary = car.ai === null && this.rc.autopilotRacecraft >= 2;
    const halfL = 0.5 * L;
    const meS = me.sMeters;
    const meN = me.lateralOffsetM;
    const meV = this.tickV[mySlot];
    const meLat = this.tickLatSpeed[mySlot];
    const meHeading = this.tickHeading[mySlot];
    const myBase = mySlot * MAX_PATH_STEPS;
    const aheadSpan = PATH_AHEAD_M + meV * this.rc.predictS;
    const playerBlind = car.isPlayer && !this.pilotRacing(car);

    // The cars worth checking, taken from the field in lap order: out from this car each way until the stretch it
    // looks over ends, instead of the whole field every time (a 20-car pack checked 380 pairs a tick, and sampled the
    // circuit down every one of them). A metre of slack each way, because the lap order is on a wrapped distance and
    // the gap below is measured the other way round; the check's own bounds then decide. They are read back in the
    // field's own order, the one this check has always read them in: each car's answer depends on the ones before it
    const window = this.pathWindowBuf;
    window.length = 0;
    const tickS = this.tickS;
    const ringS = tickS[mySlot];
    let fwd = 0;
    for (let pass = 0; pass < 2; pass++) {
      const dir = pass === 0 ? 1 : -1;
      const maxSteps = pass === 0 ? n - 1 : n - 1 - fwd;
      for (let step = 1; step <= maxSteps; step++) {
        let j = mySlot + dir * step;
        if (j >= n) j -= n;
        else if (j < 0) j += n;
        let ring = tickS[j] - ringS;
        if (ring < -halfL) ring += L;
        else if (ring >= halfL) ring -= L;
        if (pass === 0) {
          if (ring < 0 || ring > aheadSpan + 1) break;
          fwd++;
        } else if (ring > 0 || ring < -(PATH_BEHIND_M + 1)) {
          break;
        }
        window.push(order[j]);
      }
    }
    if (window.length === 0) return out;
    for (let i = 1; i < window.length; i++) {
      const c = window[i];
      const key = c.fieldIndex;
      let j = i - 1;
      while (j >= 0 && window[j].fieldIndex > key) {
        window[j + 1] = window[j];
        j--;
      }
      window[j + 1] = c;
    }

    let capMs = Infinity;
    let biasM: number | null = null;
    let rateMs: number | null = null;
    for (let w = 0; w < window.length; w++) {
      const o = window[w];
      if (this.offRoad(o) || this.isHazard(o)) continue;
      const os = o.sim;
      const oSlot = o.tickSlot;
      const oBase = oSlot * MAX_PATH_STEPS;
      const dsNow = wrapHalf(os.sMeters - meS, L);
      if (dsNow < -PATH_BEHIND_M || dsNow > aheadSpan) continue;
      const human = this.humanDriven(o);
      const lenGap = CAR_LEN_M + 0.6 + (human ? this.playerMarginNowM : 0);
      // (the room for the angle between the cars only for a car beside us: see the alongside rule)
      const besideNow = Math.abs(dsNow) < lenGap;
      const widGap = CAR_WID_M + 0.2 + (human ? 0.5 * this.playerMarginNowM : 0) + (besideNow ? this.yawRoomM(meHeading, this.tickHeading[oSlot]) : 0);
      // Another AI car already beside us keeps the racecraft rules too (room on its side, the corner yielded): those
      // rules deal with it. The player's car is checked all the way: it keeps none of them (nor does it keep them against
      // the AI cars on its autopilot, unless the autopilot races it by the field's rules without a player's caution)
      const keepsRules = !human && !wary && !playerBlind;
      if (keepsRules && besideNow && Math.abs(os.lateralOffsetM - meN) < widGap) continue;
      // (the guess grows less sure further ahead for the player's car only: another AI car runs down its own line, and
      // with the margin grown for it too, a car pulling out to pass at the passing spacing saw a conflict and gave up)
      const spreadS = human ? PATH_SPREAD_MS : 0;
      const spreadN = human ? PATH_SPREAD_LAT_MS : 0;
      const away = Math.sign(meN - os.lateralOffsetM) || 1;
      const hit = this.findPathConflict(steps, myBase, oBase, oSlot, o, human, meN, meLat, line, car.biasM, biasM ?? biasTarget, biasRate, dsNow, lenGap, widGap, spreadS, spreadN, away);
      if (!hit) continue;
      const hitK = this.pathConflictBuf.k;
      const hitNeed = this.pathConflictBuf.need;
      if (dsNow >= lenGap) {
        // Ahead: slot in behind it
        capMs = Math.min(capMs, followCapMs(os, dsNow - CAR_LEN_M - (human ? this.playerMarginNowM : 0), this.rc, this.followStopDecelMs2, this.dryFollowStopDecelMs2));
      } else if (dsNow > -lenGap) {
        if (keepsRules && this.rc.pathSidePlayerOnly) continue;
        // Beside: room on our side of it, made quickly, if the road has it; and, not clearly ahead, a lift to drop in
        // behind when it doesn't or the move can't be made in time
        let want: number = (biasM ?? biasTarget) + away * (hitNeed + 0.1);
        // ... and, close beside the player's car, no move toward it at all: where we are now is the least we keep (the
        // tracker runs a little past where it aims, and a car moving across onto its exit line touched the player's)
        const hold = meN - line;
        if ((human || wary) && away * (meN - os.lateralOffsetM) < widGap + 1.5 && away * (hold - want) > 0) want = hold;
        const inTime = Math.abs(want - car.biasM) <= AVOID_RATE_MS * hitK * PATH_STEP_S + 0.3;
        const onRoad = Math.abs(line + want) <= half;
        if (onRoad) {
          biasM = want;
          rateMs = AVOID_RATE_MS;
        }
        if ((!onRoad || !inTime) && dsNow > (human || wary ? -0.5 * CAR_LEN_M : 0)) {
          capMs = Math.min(capMs, this.tickV[oSlot] - clamp(1.5 * Math.max(0, CAR_LEN_M + 0.5 - dsNow), 1.5, 5));
        }
      } else if (!this.findPathConflict(steps, myBase, oBase, oSlot, o, human, meN, meLat, line, car.biasM, car.biasM, biasRate, dsNow, lenGap, widGap, spreadS, spreadN, away)) {
        // Behind: our move across would cut its nose; hold where we are until it is clear
        biasM = car.biasM;
      }
    }
    out.capMs = capMs;
    out.biasM = biasM;
    out.rateMs = rateMs;
    return out;
  }

  /** A car's speed across the road (m/s, + right) */
  private lateralSpeedMs(sim: SimulatorCar): number {
    const v = sim.worldVelocity;
    return v ? this.lateralSpeedOf(sim.sMeters, v.x, v.z) : 0;
  }

  /** A world velocity's part across the road at lap distance `s` (m/s, + right) */
  private lateralSpeedOf(s: number, vx: number, vz: number): number {
    const b = this.sampleInto(s, _aiLateralBuf).binormal;
    const bl = Math.hypot(b.x, b.z) || 1;
    return (vx * b.x + vz * b.z) / bl;
  }

  /**
   * Whether the local planner runs: a car (or a hazard) ahead within 120 m, and nobody alongside. Side by side the
   * car keeps to the racecraft rules (a car's width of room, yielding a corner it doesn't own), which hold the space
   * the other driver is owed; the planner chooses how to approach and pass the cars ahead
   */
  private trafficNear(car: FieldCar): boolean {
    const L = this.track.totalLengthM;
    const me = car.sim;
    let ahead = false;
    for (const o of this.cars) {
      if (o === car || this.offRoad(o)) continue;
      const ds = wrapHalf(o.sim.sMeters - me.sMeters, L);
      if (Math.abs(ds) < CAR_LEN_M + 1.5 && Math.abs(o.sim.lateralOffsetM - me.lateralOffsetM) < 4.5) return false;
      if (ds >= CAR_LEN_M + 1.5 && ds < 120) ahead = true;
    }
    return ahead;
  }

  /** Where another car will be over the planner's horizon: its own fresh plan if it has one, else steady as it goes */
  private predict(other: FieldCar): PredictedCar {
    const s = new Float64Array(PLAN_STEPS), n = new Float64Array(PLAN_STEPS);
    const o = other.sim;
    const loc = other.local;
    const age = this.raceTimeS - other.localAtS;
    if (loc && age < 0.35 && other.control?.racing !== false) {
      for (let k = 1; k <= PLAN_STEPS; k++) {
        const x = Math.min(PLAN_STEPS, Math.max(1, k + age / PLAN_DT)) - 1;
        const i0 = Math.floor(x), i1 = Math.min(PLAN_STEPS - 1, i0 + 1), f = x - i0;
        s[k - 1] = loc.s[i0] + (loc.s[i1] - loc.s[i0]) * f;
        n[k - 1] = loc.n[i0] + (loc.n[i1] - loc.n[i0]) * f;
      }
    } else {
      const v = Math.max(0, o.vxMs);
      for (let k = 1; k <= PLAN_STEPS; k++) {
        s[k - 1] = o.sMeters + v * k * PLAN_DT;
        n[k - 1] = o.lateralOffsetM;
      }
    }
    const haz = this.isHazard(other);
    // A car sideways across the road is wider than its width
    return { s, n, halfLenM: CAR_LEN_M / 2, halfWidM: haz ? hazardHalfWidthM(this.headingErr(o), CAR_LEN_M, CAR_WID_M) : CAR_WID_M / 2, hazard: haz };
  }

  /**
   * Runs the local planner for a car (every 0.1 s; in between, the last plan is followed) and hands its path to the
   * tracker as the line bias a little ahead. Returns the speed cap the plan asks for (Infinity: none beyond the
   * path's limit)
   */
  private planAround(car: FieldCar, intentD: number | null, speedCap: number): number {
    const me = car.ai as SimulatorCar;
    const plan = me.aiPlan;
    if (!plan) return Infinity;
    const L = this.track.totalLengthM;
    if (!car.local || this.raceTimeS - car.localAtS >= 0.1) {
      const others: PredictedCar[] = [];
      for (const o of this.cars) {
        if (o === car || this.offRoad(o)) continue;
        const ds = wrapHalf(o.sim.sMeters - me.sMeters, L);
        if (ds > -40 && ds < 220) others.push(this.predict(o));
      }
      const smp = this.track.getSampleAtDistance(me.sMeters);
      const vel = me.worldVelocity;
      const bl = Math.hypot(smp.binormal.x, smp.binormal.z) || 1;
      const nDot = vel ? (vel.x * smp.binormal.x + vel.z * smp.binormal.z) / bl : 0;
      const b = this.boundsFor(me);
      car.local = planLocal({
        track: plan.track,
        line: plan.n,
        lineKappa: plan.kappa,
        // (past the top speed in a tow, as the tracker: `F12026CarSim.planSpeedTarget`)
        vLimit: me.aiTopSpeedOpen ? plan.vOpen : plan.v,
        limits: plan.limits,
        lo: b.lo,
        hi: b.hi,
        s: me.sMeters,
        n: me.lateralOffsetM,
        nDot,
        v: Math.max(1, me.vxMs),
        halfLenM: CAR_LEN_M / 2,
        halfWidM: CAR_WID_M / 2,
        others,
        intentD,
        speedCapMs: speedCap,
        // With no intent, the line is home: leaving it has to buy real progress
        weights: {
          ...DEFAULT_PLANNER_WEIGHTS,
          intent: this.rc.plannerIntent,
          proximity: this.rc.plannerProximity,
          consistency: this.rc.plannerConsistency,
          line: intentD === null ? this.rc.plannerLine : DEFAULT_PLANNER_WEIGHTS.line,
        },
        prevEndD: car.local?.endD ?? car.biasM,
      });
      car.localAtS = this.raceTimeS;
    }
    const loc = car.local;
    const tAhead = this.raceTimeS - car.localAtS + 0.3;
    const i1 = Math.min(PLAN_STEPS - 1, Math.ceil(Math.max(1, tAhead / PLAN_DT)) - 1);
    // The path's own aim a little ahead: its corner limit off the line, a slower version's scale, a boxed-in car's
    // braking (on the line at full scale this is the line's envelope, which the tracker follows anyway)
    const aim = loc.vAim[Math.min(PLAN_STEPS - 1, i1)] + 0.5;
    return Math.abs(loc.endD) > 0.4 || loc.speedScale < 1 || loc.boxedIn ? aim : Infinity;
  }

  /**
   * A car the others treat as an obstacle (`hazardNow`). In the planning pass (`hazardMemoPass`) each car's answer is
   * worked out once: nothing there moves a car or changes what makes one a hazard, and asking again only marks the
   * same `launched` and `hazardUntilS` it already did
   */
  private isHazard(car: FieldCar): boolean {
    const pass = this.hazardMemoPass;
    if (pass === 0) return this.hazardNow(car);
    if (car.hazardPass !== pass) {
      car.hazardMemo = this.hazardNow(car);
      car.hazardPass = pass;
    }
    return car.hazardMemo;
  }
  /**
   * Under the VSC or in a yellow `other` holds its place against `car` (`vscHold`, `yellowHold`): it races on the road
   * (the caller leaves hazards out), not slowed with an obvious problem, not in the pit lane or past the flag, and it is
   * not the player's car owing `car` a place it took under the flag
   */
  private holdsPlace(car: FieldCar, other: FieldCar): boolean {
    if (other.retired || other.finishTimeS !== null || other.sim.telemetry.pitLane || other.slowFlag) return false;
    return !(other.isPlayer && this.yellowPasses.owes(car.code));
  }

  /**
   * A car slowed with an obvious problem (FIA 2026 F1 Sporting Regulations B5.12.2.c iv): passing it under the VSC or a
   * yellow is no overtake. A hazard (stopped, spun, crawling, retired), or a car well under its own reference pace for a
   * while without being held up (`updateSlowCars`)
   */
  private slowProblem(car: FieldCar): boolean {
    return car.slowFlag || this.isHazard(car);
  }

  /**
   * Each car's time slowed by a problem (`slowS`, `slowFlag`), worked out once a frame before the plans: the same answer
   * for every car that asks. Only under the VSC or with a yellow out somewhere: under a green flag nobody asks, and the
   * marks are cleared
   */
  private updateSlowCars(dt: number): void {
    const judge = this.rc.problemPass > 0 && !this.rollingFormation && (this.vsc.active || this.yellowS.length > 0);
    if (!judge) {
      for (let i = 0; i < this.cars.length; i++) {
        this.cars[i].slowS = 0;
        this.cars[i].slowFlag = false;
      }
      return;
    }
    // Every car judged against the others' marks from the frame before, then all marked: in any order the same
    const now = this.slowNowBuf;
    now.length = this.cars.length;
    for (let i = 0; i < this.cars.length; i++) now[i] = this.slowedNow(this.cars[i]);
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      c.slowS = now[i] ? Math.min(SLOW_PROBLEM_S, c.slowS + dt) : Math.max(0, c.slowS - dt);
      c.slowFlag = c.slowFlag ? c.slowS > 0 : c.slowS >= SLOW_PROBLEM_S;
    }
  }
  private readonly slowNowBuf: boolean[] = [];

  /**
   * Running slowed by a problem right now: on the road, got going off the start, under its share of its own reference
   * pace where it is (`SLOW_PROBLEM_SHARE`, the higher `SLOW_PROBLEM_DAMAGED_SHARE` with damage that costs it grip) and
   * not held up by a car or a hazard ahead (`SLOW_HELD_S`). Crawling (at a hazard's speed), only a car racing on ahead
   * holds it up: one crawling along behind a hazard or a car slowed with an obvious problem, not passing it, is slowed
   * too (the yellow zone of a car crawling round moves with it, and the cars behind the pair never got by). Never on a
   * point-to-point road (no pace of its own there)
   */
  private slowedNow(car: FieldCar): boolean {
    if (this.offRoad(car) || car.sim.telemetry.pitLane || car.retired || car.finishTimeS !== null) return false;
    // Off the start, and right after a rolling start's green, everyone is slow (as for `hazardNow`)
    if (this.rollingGreenAtS > 0 && this.raceTimeS - this.rollingGreenAtS < 8) return false;
    const fromStartM = car.distM - car.clock.startDistM;
    if (this.rc.earlyHazard > 0 ? fromStartM < 50 : this.raceTimeS < 10 || fromStartM < 150 || !car.launched) return false;
    if (!this.ownPace(car.sim)) return false;
    // Its reference here: its VSC pace, the share of its own the field runs at (the VSC reference's floor is over what
    // any car takes a hairpin at under the VSC), or a yellow's lift
    const own = this.ownSpeedMs(car, true);
    const refMs = this.vsc.active ? Math.min(VSC_MAX_SPEED_MS, VSC_PACE_SHARE * own) : own * yellowPaceShare(this.yellowLevelAt(car.sim.sMeters, car));
    const v = Math.max(0, car.sim.vxMs);
    const share = damagedGrip(car.damage) < SLOW_PROBLEM_DAMAGED_GRIP ? SLOW_PROBLEM_DAMAGED_SHARE : SLOW_PROBLEM_SHARE;
    if (v >= share * refMs) return false;
    // Held up: a car no faster close up the road, wherever it is across it (a queue, holding station), or a hazard near
    // enough ahead to slow for
    const L = this.track.totalLengthM;
    const fast = Math.max(v, refMs);
    const reachM = QUEUE_GAP_M + SLOW_HELD_S * fast;
    const crawling = isHazardSpeed(v, own * (this.vsc.active ? VSC_PACE_SHARE : 1));
    for (const o of this.cars) {
      if (o === car || this.offRoad(o) || o.sim.telemetry.pitLane) continue;
      if (crawling && (o.slowFlag || this.yellowCar.includes(o))) continue;
      const ds = wrapHalf(o.sim.sMeters - car.sim.sMeters, L);
      if (ds > -CAR_LEN_M / 2 && ds < reachM && o.sim.vxMs < v + QUEUE_DV_MS) return false;
    }
    if (crawling) return true;
    const hazardReachM = 40 + 3 * fast;
    for (const h of this.yellowCar) {
      if (h === car) continue;
      const ds = wrapHalf(h.sim.sMeters - car.sim.sMeters, L);
      if (ds > -CAR_LEN_M / 2 && ds < hazardReachM) return false;
    }
    return true;
  }

  /** The planning pass under way (0: none) and the passes so far */
  /** The hazards up the road of the car being planned for (`planTraffic`'s scratch list) */
  private readonly hazardsAhead: FieldCar[] = [];
  private hazardMemoPass = 0;
  private hazardPasses = 0;

  /** A car the others treat as an obstacle: spinning, stopped or crawling, or retired and not yet taken away */
  private hazardNow(car: FieldCar): boolean {
    // A car in the pit lane is slow by rule, behind the pit wall: no hazard (the player's own stop either)
    if (this.offRoad(car) || car.sim.telemetry.pitLane) return false;
    if (this.rollingFormation) return car.retired;
    if (car.retired || car.control?.incident) return true;
    // Right after a rolling start's green flag drops, the pack is still accelerating away from formation pace
    if (this.rollingGreenAtS > 0 && this.raceTimeS - this.rollingGreenAtS < 8) return false;
    // Off the start everyone is slow; and a finished car on its in-lap is no obstacle anyone races
    const early = this.rc.earlyHazard > 0;
    if (early ? car.distM - car.clock.startDistM < 50 : this.raceTimeS < 10 || car.distM - car.clock.startDistM < 150) return false;
    // Slow for this car, at its own pace here (`ownSpeedMs`); under the VSC the whole field runs at its share of it
    const road = this.ownSpeedMs(car, true) * (this.vsc.active ? VSC_PACE_SHARE : 1);
    // A slow car (a road car, the back of a long grid) is still getting up to speed well past 10 s: not a hazard until it
    // has got going, unless it is really stalled once the lights' reaction window is over; judged as any other after
    // HAZARD_LAUNCH_MAX_S whatever
    if (!early && !car.launched) {
      if (hasLaunched(Math.abs(car.sim.vxMs), road) || this.raceTimeS > HAZARD_LAUNCH_MAX_S) car.launched = true;
      else if (!(Math.abs(car.sim.vxMs) < DOUBLE_STOPPED_MS && this.raceTimeS > HAZARD_STALL_AFTER_S)) return false;
    }
    const crawling = isHazardSpeed(Math.abs(car.sim.vxMs), road) && !this.queuing(car);
    const now = crawling || Math.abs(this.headingErr(car.sim)) > (early ? 0.6 : 1.2);
    if (!early) return now;
    // (simplix keeps a dangerous car flagged for 2 s: a car sliding back to straight is still where it went wrong)
    if (now) car.hazardUntilS = this.raceTimeS + 2;
    return now || this.raceTimeS < car.hazardUntilS;
  }

  /**
   * A slow car close behind or alongside a car no faster, still rolling: held up in a queue (a lap-1 jam into a
   * corner), not crawling for itself. The car holding the queue up is judged as any, and a stopped one is a hazard
   * wherever it is (the jam behind a car stopped is under its yellow). Each car of a jam was a hazard, two of them a
   * double yellow (and one alongside flickered in and out of it as the two swapped a metre)
   */
  private queuing(car: FieldCar): boolean {
    const v = car.sim.vxMs;
    if (v < DOUBLE_STOPPED_MS) return false;
    const L = this.track.totalLengthM;
    for (const o of this.cars) {
      if (o === car || this.offRoad(o)) continue;
      const ds = wrapHalf(o.sim.sMeters - car.sim.sMeters, L);
      if (ds > -CAR_LEN_M / 2 && ds < QUEUE_GAP_M + QUEUE_GAP_S * v && o.sim.vxMs < v + QUEUE_DV_MS) return true;
    }
    return false;
  }

  /** Each car's own pace (`ownPace`), looked up once per car (a car's model and line never change) */
  private readonly ownPaceOf = new WeakMap<SimulatorCar, OwnPace | null>();

  /** A car's own pace round the lap (own-pace.ts): its model's plan on its line. Null on a point-to-point road */
  private ownPace(sim: SimulatorCar): OwnPace | null {
    let pace = this.ownPaceOf.get(sim);
    if (pace !== undefined) return pace;
    pace = ownPaceFor(this.track, sim.vehicleId, sim.racingLineId ?? 'f1');
    this.ownPaceOf.set(sim, pace);
    return pace;
  }

  /**
   * The speed a car is expected to carry where it is at its own pace (m/s): what its VSC pace is a share of, and
   * (`hazard`: with its braking zones eased) what its slowness is judged by. The circuit's own off a point-to-point road
   */
  private ownSpeedMs(car: FieldCar, hazard = false): number {
    const pace = this.ownPace(car.sim);
    if (!pace) return this.track.getSampleAtDistance(car.sim.sMeters).optimalSpeedKmh / 3.6;
    return ownSpeedAt(pace, car.sim.sMeters, hazard);
  }

  /** A car's heading in the world (rad, about +y) */
  private worldHeading(sim: SimulatorCar): number {
    const q = sim.worldQuaternion;
    return Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));
  }

  /**
   * Extra room beside a car at an angle to ours (m): its corners and ours swing out by (length − width) · |sin Δheading|
   * (simplix unitopponent.cpp, Wolf-Dieter Beelitz; shadow Opponent.cpp, Tim Foden). 0 with yawMargin off
   */
  private yawRoomM(meHeading: number, otherHeading: number): number {
    if (this.rc.yawMargin <= 0) return 0;
    return this.rc.yawMargin * (CAR_LEN_M - CAR_WID_M) * Math.abs(Math.sin(otherHeading - meHeading));
  }

  /**
   * The track's sample at lap distance `s`, written into `out` where the circuit can (no new sample each call): read
   * it before the next lookup into the same buffer
   */
  private sampleInto(s: number, out: TrackSamplePoint): TrackSamplePoint {
    return this.track.getSampleAtDistanceInto ? this.track.getSampleAtDistanceInto(s, out) : this.track.getSampleAtDistance(s);
  }

  /** Heading against the track direction (rad, ±π) */
  private headingErr(sim: SimulatorCar): number {
    const sample = this.sampleInto(sim.sMeters, _aiHeadingBuf);
    const q = sim.worldQuaternion;
    const heading = Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));
    const err = heading - Math.atan2(sample.tangent.x, sample.tangent.z);
    return Math.atan2(Math.sin(err), Math.cos(err));
  }

  /** The hazards on the road (yellow flags), refreshed each frame: lap distance, double yellow or not, and the car */
  private readonly yellowS: number[] = [];
  private readonly yellowDouble: boolean[] = [];
  private readonly yellowCar: FieldCar[] = [];
  /** Each hazard's double-yellow cause: how long it has lasted or been gone, and whether its double yellow is up */
  private readonly doubleState = new Map<FieldCar, { onS: number; offS: number; up: boolean }>();

  private updateYellows(dt: number): void {
    this.yellowS.length = 0;
    this.yellowDouble.length = 0;
    this.yellowCar.length = 0;
    if (this.rollingFormation) {
      this.doubleState.clear();
      return;
    }
    const L = this.track.totalLengthM;
    for (const c of this.cars) {
      if (!this.isHazard(c)) continue;
      const sample = this.track.getSampleAtDistance(c.sim.sMeters);
      // On or by the road: a car far out in a run-off area needs no yellow
      if (Math.abs(c.sim.lateralOffsetM) < sample.width / 2 + 4) {
        this.yellowS.push(c.sim.sMeters);
        this.yellowCar.push(c);
      }
    }
    for (const [car] of this.doubleState) if (!this.yellowCar.includes(car)) this.doubleState.delete(car);
    for (let i = 0; i < this.yellowCar.length; i++) {
      const c = this.yellowCar[i];
      const sample = this.track.getSampleAtDistance(c.sim.sMeters);
      const stoppedOnRoad = Math.abs(c.sim.vxMs) < DOUBLE_STOPPED_MS && Math.abs(c.sim.lateralOffsetM) < sample.width / 2;
      const wrongWay = Math.abs(this.headingErr(c.sim)) > Math.PI / 2;
      const cluster = this.yellowS.some((s, j) => j !== i && Math.abs(wrapHalf(s - this.yellowS[i], L)) < DOUBLE_CLUSTER_M);
      const st = this.doubleState.get(c) ?? { onS: 0, offS: 0, up: false };
      if (stoppedOnRoad || wrongWay || cluster) {
        st.onS += dt;
        st.offS = 0;
        if (st.onS >= DOUBLE_ON_S) st.up = true;
      } else {
        st.offS += dt;
        st.onS = 0;
        if (st.offS >= DOUBLE_OFF_S) st.up = false;
      }
      this.doubleState.set(c, st);
      this.yellowDouble.push(st.up);
    }
  }

  /** The flag at lap distance `s`: green, yellow or double yellow; `except` leaves a car's own incident out */
  public yellowLevelAt(s: number, except?: FieldCar): YellowLevel {
    const L = this.track.totalLengthM;
    let level: YellowLevel = 0;
    for (let i = 0; i < this.yellowS.length; i++) {
      if (this.yellowCar[i] === except || !inYellowZone(s, this.yellowS[i], L)) continue;
      if (this.yellowDouble[i]) return 2;
      level = 1;
    }
    return level;
  }

  /** Inside a yellow flag zone at lap distance `s` */
  public underYellow(s: number): boolean {
    return this.yellowLevelAt(s) > 0;
  }

  /** Virtual Safety Car controller for persistent severe hazards or retirements on track */
  private readonly vsc = new VscController();

  public get vscActive(): boolean {
    return this.vsc.active;
  }

  private updateVsc(dt: number): void {
    const L = this.track.totalLengthM;
    const racing = this.phase === 'racing' && !this.rollingFormation;
    let hasRetiredOnTrack = false;
    let hasDoubleYellow = false;
    for (let i = 0; i < this.yellowCar.length; i++) {
      if (this.yellowCar[i].retired && !this.yellowCar[i].removed) hasRetiredOnTrack = true;
      if (this.yellowDouble[i]) hasDoubleYellow = true;
    }
    const leaderDistM = this.cars.reduce((m, c) => (c.removed ? m : Math.max(m, c.distM)), 0);
    // (a timed race's last lap only once its time is up and its count fixed)
    const raceTotalM = (this.timeLimitS === null ? this.raceLaps : (this.finalLaps ?? 0)) * L;
    const finalLapClosing = raceTotalM > 0 && leaderDistM >= raceTotalM - 0.4 * L;
    const me = this.cars.find((c) => c.isPlayer);
    // The VSC pace is a share of the car's own (a road car at full pace kept a positive delta against the circuit's)
    const playerOptimalKmh = me ? this.ownSpeedMs(me) * 3.6 : 180;
    const judgePlayer = Boolean(me && !me.retired && me.finishTimeS === null && !this.player.aiAutopilot);
    const events = this.vsc.update({
      dt,
      raceTimeS: this.raceTimeS,
      racing,
      finalLapClosing,
      hasRetiredOnTrack,
      hasDoubleYellow,
      playerSpeedMs: me ? Math.max(0, me.sim.vxMs) : 0,
      playerOptimalKmh,
      judgePlayer,
      rng: this.rng,
    });
    const t = this.raceTimeS;
    for (const e of events) {
      if (e.kind === 'deployed') {
        this.raceControl.announce(t, 'yellow', 'Virtual Safety Car', e.detail, true);
      } else if (e.kind === 'ending') {
        this.raceControl.announce(t, 'yellow', 'VSC ending', e.detail, true);
      } else if (e.kind === 'green') {
        this.raceControl.announce(t, 'green', 'Green flag', e.detail, true);
      } else if (e.kind === 'penalty' && me) {
        this.raceControl.penalise(t, me.code, e.seconds ?? 5, 'vsc_delta', e.detail ?? 'VSC delta infringement', true);
      }
    }
  }

  /** Passes the player makes under yellow, and the places owed back */
  private readonly yellowPasses = new YellowPassJudge();

  private judgeYellowPasses(dt: number): void {
    if (this.rollingFormation) return;
    const me = this.playerCar;
    if (!me) return;
    const active = this.phase === 'racing' && !me.retired && me.finishTimeS === null && !this.player.aiAutopilot;
    const flagLevel: YellowLevel = this.vsc.active ? 2 : this.playerYellowLevel();
    // Under a green flag with no place owed back, the judge only remembers who was ahead: whether a car is off the
    // road, pointing the wrong way or a hazard decides nothing, so it is not worked out (and the circuit is not
    // sampled for it, every tick of a race that is almost all green)
    const quiet = flagLevel === 0 && !this.yellowPasses.hasOrders;
    // In the pit entry road, the pit lane or the pit exit road the player may pass any car, as any car may pass one in
    // there (B5.12.2.c i-iii): a car there was never racing the other on the track
    const mePits = !quiet && !!me.sim.telemetry.pitLane;
    const all = this.cars;
    const cars = this.passCarsBuf;
    const pool = this.passCarPool;
    cars.length = 0;
    for (let i = 0; i < all.length; i++) {
      const c = all[i];
      if (c === me) continue;
      let slot = pool[cars.length];
      if (!slot) {
        slot = { code: '', distM: 0, exempt: false, gone: false };
        pool[cars.length] = slot;
      }
      slot.code = c.code;
      slot.distM = c.distM;
      if (quiet) {
        slot.exempt = false;
        slot.gone = false;
      } else {
        const sample = this.sampleInto(c.sim.sMeters, _aiJudgeBuf);
        const gone = this.offRoad(c) || c.retired || c.finishTimeS !== null;
        const off = Math.abs(c.sim.lateralOffsetM) > sample.width / 2 + 1;
        const wrongWay = Math.abs(this.headingErr(c.sim)) > Math.PI / 2;
        // (a car slowed with an obvious problem may be passed: B5.12.2.c iv)
        slot.exempt = gone || off || wrongWay || this.isHazard(c) || c.slowFlag || mePits || !!c.sim.telemetry.pitLane;
        slot.gone = gone;
      }
      cars.push(slot);
    }
    const t = this.raceTimeS;
    for (const e of this.yellowPasses.update(dt, me.distM, cars, flagLevel, active)) {
      const flag = this.vsc.active ? 'VSC' : e.double ? 'double yellow' : 'yellow';
      if (e.kind === 'order') {
        this.raceControl.announce(t, 'investigation', `Overtake under ${flag}`, `Give the place back to ${this.labelOf(e.code)}`);
      } else if (e.kind === 'returned') {
        this.raceControl.announce(t, 'nfa', 'Position handed back', 'No further action');
      } else if (e.kind === 'penalty') {
        this.raceControl.penalise(t, me.code, e.seconds ?? 5, 'yellow_overtake', `Overtaking under ${flag} · ${this.labelOf(e.code)}`, true);
      }
    }
  }

  /** The place the player owes back after passing under yellow, under the code the race shows for that car */
  private giveBackStatus(): RaceStatus['giveBack'] {
    const owed = this.yellowPasses.owed;
    return owed ? { ...owed, code: this.labelOf(owed.code) } : undefined;
  }

  /** Blue-flag enforcement for the player's car */
  private readonly blueFlags = new BlueFlagJudge();

  private judgeBlueFlags(dt: number): void {
    if (this.rollingFormation) {
      this.blueFlags.reset();
      return;
    }
    const me = this.playerCar;
    if (!me) return;
    const L = this.track.totalLengthM;
    const active = this.phase === 'racing' && !this.vsc.active && !me.retired && me.finishTimeS === null && !this.player.aiAutopilot;
    // The judge only looks at a car at least half a lap up the road (one lapping us). The rest it drops, so they are
    // never built: for most of a race that is the whole field, and the circuit is not sampled for any of them
    const halfLapM = 0.5 * L;
    const all = this.cars;
    const cars = this.blueFlagCarsBuf;
    const pool = this.blueFlagCarPool;
    cars.length = 0;
    for (let i = 0; i < all.length; i++) {
      const c = all[i];
      if (c === me || c.distM - me.distM < halfLapM) continue;
      const sample = this.sampleInto(c.sim.sMeters, _aiJudgeBuf);
      const gone = this.offRoad(c) || c.retired || c.finishTimeS !== null;
      const off = Math.abs(c.sim.lateralOffsetM) > sample.width / 2 + 1;
      const behindM = (((me.sim.sMeters - c.sim.sMeters) % L) + L) % L;
      let slot = pool[cars.length];
      if (!slot) {
        slot = { code: '', distM: 0, behindM: 0, speedMs: 0, exempt: false };
        pool[cars.length] = slot;
      }
      slot.code = c.code;
      slot.distM = c.distM;
      slot.behindM = behindM;
      slot.speedMs = Math.max(0, c.sim.vxMs);
      slot.exempt = gone || off || this.isHazard(c);
      cars.push(slot);
    }
    const t = this.raceTimeS;
    for (const e of this.blueFlags.update(dt, me.distM, L, cars, active)) {
      const label = this.labelOf(e.code);
      if (e.kind === 'warning') {
        this.raceControl.announce(t, 'warning', 'Blue flag warning', `Let ${label} through`, true);
      } else if (e.kind === 'penalty') {
        this.raceControl.penalise(t, me.code, e.seconds ?? 5, 'blue_flag', `Ignoring blue flag · ${label}`, true);
      }
    }
  }

  /**
   * The car lapping the player, close behind it on the road (the blue flag), under the code the race shows; null when
   * there is none
   */
  private playerBlueFlag(): string | null {
    const me = this.cars.find((c) => c.isPlayer);
    if (!me || this.phase !== 'racing' || me.retired || me.finishTimeS !== null) return null;
    const L = this.track.totalLengthM;
    for (const c of this.cars) {
      if (c === me || c.removed || c.retired || c.finishTimeS !== null || c.distM - me.distM < 0.5 * L) continue;
      const behindM = (((me.sim.sMeters - c.sim.sMeters) % L) + L) % L;
      if (behindM > 0 && behindM <= BLUE_FLAG_M && behindM / Math.max(5, c.sim.vxMs) <= BLUE_FLAG_S) return c.label;
    }
    return null;
  }

  /**
   * The race's rules close the overtaking aids inside a yellow zone (race-rules.ts `lockAidsInYellow`); set before the
   * start, read every frame
   */
  public lockAidsInYellow = true;

  /** A car's overtaking aids are closed: the rules say so and it is inside someone else's yellow zone, or before a rolling start's green flag */
  public aidsLockedFor(sim: SimulatorCar): boolean {
    if (this.rollingFormation) return true;
    if (sim.overtakingRules === 'drs-rear' && this.phase === 'racing' && this.wetDrsLockout.locked) return true;
    if (!this.lockAidsInYellow || this.phase !== 'racing') return false;
    if (this.vsc.active) return true;
    if (this.yellowS.length === 0) return false;
    const car = this.cars.find((c) => c.sim === sim);
    return this.yellowLevelAt(sim.sMeters, car) > 0;
  }

  /** Tracks wet-to-dry DRS re-enable countdown for 2011–2025 rear-flap DRS races */
  private updateWetDrs(): void {
    if (this.phase !== 'racing' || this.rollingFormation) return;
    const player = this.cars.find((c) => c.isPlayer);
    if (player?.sim.overtakingRules !== 'drs-rear') return;
    const dryEnough = isRearFlapAllowedInWet(this.environment.weather.wetness);
    const ev = this.wetDrsLockout.update(dryEnough, this.leaderLapsCompleted());
    if (!ev) return;
    if (ev.kind === 'disabled_wet') {
      this.raceControl.announce(this.raceTimeS, 'warning', 'DRS disabled', 'Wet track', true);
    } else if (ev.kind === 'reenable_countdown') {
      this.raceControl.announce(this.raceTimeS, 'info', `DRS enabled in ${ev.laps} laps`, 'Track drying', true);
    } else if (ev.kind === 'enabled') {
      this.raceControl.announce(this.raceTimeS, 'green', 'DRS enabled', 'Track clear', true);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Contact: 3D OBB SAT rigid-body collision impulse (P7), with the rectangles in track coordinates as the fallback
  // (side-by-side overlap pushes the cars apart laterally; a nose-to-tail hit exchanges speed, restitution 0.2)
  // ---------------------------------------------------------------------------------------------
  private resolveContacts(): void {
    const L = this.track.totalLengthM;
    for (let a = 0; a < this.cars.length; a++) {
      // (another player's car in a room's race: each side resolves its own half, room-ai.ts)
      if (this.offRoad(this.cars[a]) || this.cars[a].remote) continue;
      for (let b = a + 1; b < this.cars.length; b++) {
        if (this.offRoad(this.cars[b]) || this.cars[b].remote) continue;
        const A = this.cars[a].sim;
        const B = this.cars[b].sim;
        // A room's AI car and its host's car touch as the room's rules say for the pair, and two AI cars as its rule
        // says for two players' cars (room-ai.ts)
        if (this.room) {
          if (this.cars[a].isPlayer || this.cars[b].isPlayer) {
            if (!this.room.pairSolid(this.cars[a].isPlayer ? B : A)) continue;
          } else if (this.room.aiPairSolid && !this.room.aiPairSolid(A, B)) continue;
        }
        const ds = wrapHalf(B.sMeters - A.sMeters, L);
        const dLat = B.lateralOffsetM - A.lateralOffsetM;

        if (A.applyRigidBodyCollision && B.applyRigidBodyCollision) {
          // Broad phase in the world, not along the track: a car spun across the road is ~5 m wide in track terms
          const dx = B.worldPosition.x - A.worldPosition.x;
          const dz = B.worldPosition.z - A.worldPosition.z;
          const reach = contactBoxOf(A).reachM + contactBoxOf(B).reachM;
          if (dx * dx + dz * dz > reach * reach || Math.abs(B.worldPosition.y - A.worldPosition.y) > 2) continue;
          // 3D OBB SAT contact with the off-centre yaw moment and energy loss
          fillObb(A, _obbA);
          fillObb(B, _obbB);
          const hit = resolveCarToCarObbCollision(_obbA, _obbB);
          if (!hit.collided) continue;
          // Before the deltas below: the boxes still carry the cars' own velocities
          const touch = this.touchFacts(a, b, ds);
          this.noteContact(a, b);
          const yawCap = fieldContactYawCap(hit.impactSpeedMs);
          const dvCap = fieldContactDvCap(hit.impactSpeedMs);
          const stateA = this.cars[a].control ? this.controlState(this.cars[a]) : null;
          const stateB = this.cars[b].control ? this.controlState(this.cars[b]) : null;
          applyObbDeltas(A, hit.posDeltaA, hit.velDeltaA, hit.yawDeltaA, dvCap, yawCap);
          this.afterContact(this.cars[a], _obbA, stateA, hit.impactSpeedMs, hit.contactX, hit.contactZ);
          applyObbDeltas(B, hit.posDeltaB, hit.velDeltaB, hit.yawDeltaB, dvCap, yawCap);
          this.afterContact(this.cars[b], _obbB, stateB, hit.impactSpeedMs, hit.contactX, hit.contactZ);
          if (hit.impactSpeedMs > 0.5) this.reportContact(this.cars[a], this.cars[b], touch, hit.impactSpeedMs);
          continue;
        }

        // A car without rigid-body contact: rectangles in track coordinates (side-by-side overlap pushes the cars
        // apart laterally; a nose-to-tail hit exchanges speed, restitution 0.2)
        const overLong = CAR_LEN_M - Math.abs(ds);
        const overLat = CAR_WID_M - Math.abs(dLat);
        if (overLong <= 0 || overLat <= 0) continue;
        this.noteContact(a, b);
        if (overLat < overLong * 0.55) {
          const push = (overLat / 2 + 0.02) * (dLat >= 0 ? 1 : -1);
          A.lateralOffsetM -= push;
          B.lateralOffsetM += push;
          A.vxMs *= 0.995;
          B.vxMs *= 0.995;
        } else {
          const [back, front] = ds >= 0 ? [A, B] : [B, A];
          const closing = back.vxMs - front.vxMs;
          if (closing > 0) {
            const e = 0.2;
            back.vxMs -= (closing * (1 + e)) / 2;
            front.vxMs += (closing * (1 + e)) / 2;
          }
          back.sMeters = (((back.sMeters - overLong - 0.02) % L) + L) % L;
        }
      }
    }
  }

  /**
   * One car's side of a contact, after its deltas were applied (`_applied`): a knock big enough startles the driver,
   * and the impact damages the car where it landed
   */
  private afterContact(car: FieldCar, box: RigidBodyCollisionCar, before: AiControlCarState | null, impactMs: number, cx: number, cz: number): void {
    if (car.control && before) {
      // The lateral part of the speed change, in the car's own frame (left = (fwdZ, −fwdX))
      const dvLat = Math.abs(_applied.dvx * box.fwdZ - _applied.dvz * box.fwdX);
      if (Math.abs(_applied.dyaw) > KNOCK_YAW_RADS || dvLat > KNOCK_LATERAL_MS || impactMs > 3) {
        car.control.knock(before, Math.abs(_applied.dyaw) > 2 * KNOCK_YAW_RADS || dvLat > 2 * KNOCK_LATERAL_MS || impactMs > 4);
      }
    }
    // A contact the driver feels (the pad's impact pulse)
    if (car.isPlayer && impactMs > 1.5) {
      const prev = car.sim.telemetry.carContact;
      car.sim.telemetry.carContact = { speedMs: impactMs, seq: (prev?.seq ?? 0) + 1 };
    }
    if (impactMs > 1) {
      const local = worldToCarLocal(cx, cz, box.x, box.z, box.fwdX, box.fwdZ);
      if (this.room && car.isPlayer) {
        // A room's host's car: the room race keeps its damage
        this.room.onHostContact?.(impactMs, local.x, local.z);
        return;
      }
      const report = car.damage.registerImpact({ localX: local.x, localZ: local.z, speedMs: impactMs, source: 'car' });
      if (report) this.incidents.push({ kind: 'damage', code: car.code, isPlayer: car.isPlayer, report, source: 'car' });
    }
  }

  /**
   * The facts of a contact between field slots `ia` < `ib` as they were at its first touch: road gap, offsets and
   * speeds across the road, read from the contact boxes (`_obbA`, `_obbB`) before the contact's push is applied
   */
  private touchFacts(ia: number, ib: number, dsAB: number): ContactFacts {
    const key = ia * 256 + ib;
    const prev = this.firstTouch.get(key);
    const since = prev ? this.raceTimeS - prev.lastS : Infinity;
    if (prev && since >= 0 && since <= CONTACT_EPISODE_S) {
      prev.lastS = this.raceTimeS;
      return prev;
    }
    const A = this.cars[ia].sim;
    const B = this.cars[ib].sim;
    const facts: ContactFacts = {
      lastS: this.raceTimeS,
      dsAB,
      aLatM: A.lateralOffsetM,
      bLatM: B.lateralOffsetM,
      aLatSpeedMs: this.lateralSpeedOf(A.sMeters, _obbA.vx, _obbA.vz),
      bLatSpeedMs: this.lateralSpeedOf(B.sMeters, _obbB.vx, _obbB.vz),
    };
    this.firstTouch.set(key, facts);
    return facts;
  }

  /** The facts of a contact for race control's judgement: who was where, moving which way, at its first touch */
  private reportContact(carA: FieldCar, carB: FieldCar, touch: ContactFacts, impactMs: number): void {
    // `a` is the car further back
    const aBack = touch.dsAB >= 0;
    const [back, front] = aBack ? [carA, carB] : [carB, carA];
    this.incidents.push({
      kind: 'contact',
      a: back.code,
      b: front.code,
      aIsPlayer: back.isPlayer,
      bIsPlayer: front.isPlayer,
      impactMs,
      dsM: Math.abs(touch.dsAB),
      aLatM: aBack ? touch.aLatM : touch.bLatM,
      bLatM: aBack ? touch.bLatM : touch.aLatM,
      aLatSpeedMs: aBack ? touch.aLatSpeedMs : touch.bLatSpeedMs,
      bLatSpeedMs: aBack ? touch.bLatSpeedMs : touch.aLatSpeedMs,
      aBraking: back.sim.telemetry.brake > 0.2,
      bBraking: front.sim.telemetry.brake > 0.2,
      s: back.sim.sMeters,
    });
  }

  /** Counts a touch between two cars once (a new one after 1 s apart) */
  private noteContact(ia: number, ib: number): void {
    const a = this.cars[ia];
    const b = this.cars[ib];
    a.contact = b.contact = true;
    // A number, not a string built per overlapping pair per frame
    const key = Math.min(ia, ib) * 256 + Math.max(ia, ib);
    const last = this.contactAt.get(key);
    if (last === undefined || this.raceTimeS - last > 1) {
      a.stats.contacts++;
      b.stats.contacts++;
    }
    this.contactAt.set(key, this.raceTimeS);
  }

  /**
   * A car stalled while racing (pinned against a wall, beached without a spin) stops and waits to rejoin like a spun
   * one; one that cannot get going again (`AiCarControl.needsMarshal`) is put back on its line by the marshals once
   * the road behind is clear
   */
  private recoverStuckCars(dt: number): void {
    for (const car of this.cars) {
      const sim = car.ai;
      const ctl = car.control;
      if (!sim || !ctl || car.retired || car.pitRun) continue;
      car.stuckS = ctl.mode === 'racing' && Math.abs(sim.vxMs) < 2 ? car.stuckS + dt : 0;
      if (car.stuckS > 3) {
        car.stuckS = 0;
        ctl.stall();
      }
      if (ctl.needsMarshal && this.clearBehind(car)) {
        const sample = this.track.getSampleAtDistance(sim.sMeters);
        const lineLat = aiLineOffsetM(sample, sim.racingLineId);
        // Stopped behind a hazard it had no room left to steer round (it stops short of one now, rather than run
        // into it): the marshals set it down beside the hazard, on the line that clears it, not back behind it
        const spans: HazardSpan[] = [];
        for (const other of this.cars) {
          if (other === car || this.offRoad(other) || !this.isHazard(other)) continue;
          const ds = wrapHalf(other.sim.sMeters - sim.sMeters, this.track.totalLengthM);
          if (ds > -CAR_LEN_M && ds < 3 * CAR_LEN_M) spans.push({ latM: other.sim.lateralOffsetM, halfM: hazardHalfWidthM(this.headingErr(other.sim), CAR_LEN_M, CAR_WID_M) });
        }
        const lat = hazardGapLine(spans, sample.width / 2 - 0.3, CAR_WID_M, lineLat)?.latM ?? lineLat;
        // On the tyres it had: the marshals move the car, they don't fit it a new set
        sim.teleportToDistance(sim.sMeters, 0, lat, true);
        sim.lateralOffsetM = lat;
        car.biasM = lat - lineLat;
        car.biasVelMs = 0;
        car.stats.stuckRecoveries++;
        car.stats.marshalRecoveries++;
        car.learner?.interrupt();
        ctl.marshalled();
      }
    }
  }

  /** Off the racing road: taken away by the marshals, or down the pit lane on the field's path */
  private offRoad(car: FieldCar): boolean {
    return car.removed || car.pitRun !== null;
  }

  /** Laps still to run for a car (the one under way included) */
  private lapsLeft(car: FieldCar): number {
    return (this.finalLaps ?? this.raceLaps) - car.clock.lapsDone;
  }

  /**
   * The laps in which the car can still come in for a stop: not its last where the lane runs past the line
   * (`lanePassesLine`), since it would take its flag in the lane
   */
  private stopLapsLeft(car: FieldCar): number {
    const left = this.lapsLeft(car);
    return this.pitLane && lanePassesLine(this.pitLane) ? left - 1 : left;
  }

  /**
   * The tyres for a stop: the kind the weather calls for when it calls for another (pit/ai-weather-tyres.ts); else rain
   * tyres stay on, a slick goes to the next harder one with most of the race left, else softer (a super soft, which
   * only some cars have, goes to the medium or the soft as the hard does)
   */
  private stopCompound(car: FieldCar): TireCompound {
    const now = car.sim.tireCompound;
    const weather = this.pitLane ? this.weatherTyres.stopCompound(car.code, now) : null;
    if (weather) return weather;
    if (now === 'intermediate' || now === 'wet') return now;
    const longStint = this.lapsLeft(car) > this.raceLaps * 0.4;
    let pick: TireCompound =
      now === 'soft' ? 'medium' : now === 'medium' ? (longStint ? 'hard' : 'soft') : longStint ? 'medium' : 'soft';
    if (requiresTwoDryCompounds(this.twoDryCompounds, this.pitStopsRequired) && !twoDryCompoundRuleSatisfied(car.compoundsUsed) && car.compoundsUsed.has(pick)) {
      const alt: TireCompound[] = longStint ? ['hard', 'medium', 'soft'] : ['soft', 'medium', 'hard'];
      const fresh = alt.find((c) => !car.compoundsUsed.has(c));
      if (fresh) pick = fresh;
    }
    // Never its qualifying tyre for a stint
    return pick === car.sim.qualifyingCompound ? 'medium' : pick;
  }

  /**
   * At a lap's start: a required stop due this lap, or worn tyres; a damaged car any time (`stepPit`'s caller). Worn
   * tyres are judged by the most worn tread band (a cambered tyre's inner one) against where its compound's grip cliff
   * starts, as it will be at the end of the lap, where the car turns in: worn by as much again as over the last lap
   */
  private planStop(car: FieldCar): void {
    const tyreWear = car.sim.tyreWearToCliff?.() ?? Math.max(0, ...(car.sim.telemetry.tireWearPct ?? [0])) / 70;
    const lapWear = Math.max(0, tyreWear - car.lapStartTyreWear);
    car.lapStartTyreWear = tyreWear;
    if (!this.pitLane || !car.ai || car.pitRun || car.pitWant || car.finishTimeS !== null || car.retired) return;
    const lap = car.clock.lapsDone + 1;
    const left = this.lapsLeft(car);
    if (car.pitLaps.length && car.pitLaps[0] <= lap && this.stopLapsLeft(car) >= 1) {
      car.pitLaps.shift();
      car.pitWant = { compound: this.stopCompound(car), repairS: car.damage.pristine ? 0 : repairS(car.damage.overall, 0) };
      return;
    }
    const why = ownStopWanted(tyreWear + lapWear, car.damage.overall, left, this.damageLevel !== 'off');
    if (why) {
      // A stop of its own counts towards the required ones
      if (car.pitLaps.length) car.pitLaps.shift();
      car.pitWant = { compound: this.stopCompound(car), repairS: why === 'damage' ? repairS(car.damage.overall, 0) : 0 };
    }
  }

  /**
   * Whether the field makes this car's tyre calls itself (`TrackEnvironment.aiTyresByField`): its own AI cars in a race
   * with a pit lane, from the lights to their flag (`callWeatherStops`); the others keep the environment's instant change
   */
  private callsTyres(sim: SimulatorCar): boolean {
    if (!this.pitLane || this.phase === 'lights') return false;
    const car = this.cars.find((c) => c.ai === sim);
    return car !== undefined && car.finishTimeS === null;
  }

  /**
   * The weather's tyre calls (pit/ai-weather-tyres.ts), a few times a second of race time: in running order, a car told
   * to come in for other tyres; a stop it makes anyway takes them; a stop for the weather alone is called off once the
   * conditions no longer ask for it
   */
  private callWeatherStops(): void {
    if (!this.pitLane || this.raceTimeS < this.weatherCallAtS) return;
    this.weatherCallAtS = this.raceTimeS + WEATHER_CALL_EVERY_S;
    const water = this.environment.weather.lineWaterMm;
    const order = raceOrder(this.cars.map((c) => this.progressOf(c)), this.track.totalLengthM);
    for (let rank = 0; rank < order.length; rank++) {
      const car = this.cars.find((c) => c.id === order[rank].id);
      if (!car?.ai || car.retired || car.removed || car.finishTimeS !== null) continue;
      const call = this.weatherTyres.update(this.raceTimeS, water, {
        id: car.code,
        compound: car.sim.tireCompound,
        rank,
        lapsDone: car.clock.lapsDone,
        lapsLeft: this.lapsLeft(car),
        racing: car.pitRun === null && car.control?.mode === 'racing',
      });
      const run = car.pitRun;
      if (run) {
        // On its way to the box: the tyres the conditions ask for now (a stop for the weather alone, its own slick)
        if (run.phase === 'in' && (call.change || run.order.weather)) run.order.compound = call.compound;
      } else if (!call.change) {
        if (car.pitWant?.weather) car.pitWant = null;
      } else if (car.pitWant) car.pitWant.compound = call.compound;
      else if (call.due) car.pitWant = { compound: call.compound, repairS: 0, weather: true };
    }
  }

  /** The plan a car judges corners by when it judges them by its own grip (`planCornerShare`), else null */
  private ownCornerPlan(me: SimulatorCar): AiDrivePlan | null {
    const plan = me.aiPlan;
    return plan && this.rc.planCornerShare > 0 && tracksOwnPlanChecks(me.vehicleId ?? '') ? plan : null;
  }

  /** The curvature this stretch of the plan is as much of a corner as for the car (plan-bias.ts `ownCornerK`) */
  private ownCornerK(plan: AiDrivePlan, s: number, kc: number): number {
    const ds = plan.track.ds;
    const v = sampleGrid(plan.vExpected, s, ds);
    return ownCornerK(kc, sampleGrid(plan.kappa, s, ds), v, plan.limits.lateral(Math.max(5, v)), this.rc.planCornerShare);
  }

  /**
   * The traffic bias one step toward `goal` (m off the line) at `rate` (m/s). A car on a drive plan that tracks plans its
   * own way moves with the lateral acceleration its tyres have to spare over the next 0.6 s of its path
   * (`planBiasShare`, plan-bias.ts); every other car at the plain rate
   */
  private moveBias(car: FieldCar, me: SimulatorCar, goal: number, rate: number, urgent: boolean, dt: number): void {
    const plan = me.aiPlan;
    let accel = Infinity;
    if (plan && this.rc.planBiasShare > 0 && tracksOwnPlanChecks(me.vehicleId ?? '')) {
      const v = Math.max(5, me.vxMs);
      const ds = plan.track.ds;
      let k = 0;
      for (let d = 0; d <= v * 0.6; d += ds) k = Math.max(k, Math.abs(sampleGrid(plan.kappa, me.sMeters + d, ds)));
      const lat = plan.limits.lateral(v);
      accel = biasAccelMs2(lat, v, k, this.rc.planBiasShare, this.rc.planBiasFloorMs2);
      if (urgent) accel = Math.max(accel, this.rc.planUrgentShare * lat);
    }
    const r = stepBias(car.biasM, car.biasVelMs, goal, rate, accel, dt);
    car.biasM = r.bias;
    car.biasVelMs = r.vel;
  }

  /**
   * Over to the pit side of the road on the way to a stop: the bias (m off its line) that puts it near the edge the lane
   * leaves from, eased in over `AI_PIT_MOVE_OVER_M` before the turn-off; null when it is not on its way in
   */
  private pitSideBias(car: FieldCar, me: SimulatorCar, dt: number): number | null {
    const lane = this.pitLane;
    if (!lane || !car.pitWant || car.pitRun) return null;
    const L = this.track.totalLengthM;
    const toTurn = ((((lane.entryTrackS(AI_PIT_TAKEOVER_BEFORE_M) - me.sMeters) % L) + L) % L);
    if (toTurn > AI_PIT_MOVE_OVER_M) return null;
    // Not when it will reach the turn-off too soon after the last car in (`turnIntoPits`): it stays on its line
    if (!this.weatherTyres.entryOpen(car.code, this.raceTimeS + toTurn / Math.max(10, me.vxMs), this.stopLapsLeft(car) <= 1)) return null;
    const sample = this.track.getSampleAtDistance(me.sMeters);
    const edge = lane.side * Math.max(0, sample.width / 2 - 1.6);
    const want = edge - aiLineOffsetM(sample, me.racingLineId);
    return car.biasM + clamp(want - car.biasM, -2.5 * dt, 2.5 * dt);
  }

  /** A car that means to stop turns off the road at the lane's turn-off: the field drives it from here (`stepPit`) */
  private turnIntoPits(car: FieldCar): boolean {
    const lane = this.pitLane;
    const sim = car.ai;
    // After the player's flag (phase 'finished') the others are still racing to theirs, and still make their stops
    if (!lane || !sim || !car.pitWant || car.pitRun || this.phase === 'lights') return false;
    if (car.finishTimeS !== null || car.retired || car.control?.mode !== 'racing') return false;
    if (this.stopLapsLeft(car) < 1) {
      car.pitWant = null;
      return false;
    }
    const L = this.track.totalLengthM;
    const past = ((((sim.sMeters - lane.entryTrackS(AI_PIT_TAKEOVER_BEFORE_M)) % L) + L) % L);
    if (past > 40) return false;
    // One car at a time into the lane: one too soon after the last car in stays out a lap, unless this is its last
    // chance to stop
    if (!this.weatherTyres.entryOpen(car.code, this.raceTimeS, this.stopLapsLeft(car) <= 1)) {
      this.weatherTyres.turnedAway(car.code, this.raceTimeS);
      return false;
    }
    this.weatherTyres.noteEntry(car.code, this.raceTimeS);
    // The crew repairs the damage the car comes in with, whatever the stop was called for: a stop for the weather's
    // tyres sent out a car with a broken wing, and it came back in for the repair a few laps later
    if (car.pitWant.repairS <= 0 && !car.damage.pristine) car.pitWant.repairS = repairS(car.damage.overall, 0);
    const box = lane.boxes[car.pitBox] ?? null;
    car.pitRun = new AiPitRun(lane, box, { x: sim.worldPosition.x, z: sim.worldPosition.z, speedMs: sim.vxMs }, car.pitWant, car.rng);
    car.pitWant = null;
    car.learner?.interrupt();
    return true;
  }

  /** No car close behind at the lane's rejoin point: a car leaving the pits may go */
  private pitExitClear(car: FieldCar): boolean {
    const lane = this.pitLane;
    if (!lane) return true;
    const L = this.track.totalLengthM;
    for (const o of this.cars) {
      if (o === car || this.offRoad(o) || o.retired) continue;
      const behind = ((((lane.rejoinTrackS - o.sim.sMeters) % L) + L) % L);
      if (behind < 140 && o.sim.vxMs > 8) return false;
    }
    return true;
  }

  /** One step down the pit lane: the car placed on its path; the crew's work; back to its physics past the rejoin */
  private stepPit(car: FieldCar, dt: number): void {
    const run = car.pitRun;
    const sim = car.ai;
    if (!run || !sim) return;
    const r = run.step(dt, this.pitExitClear(car));
    const p = r.pose;
    sim.aiAutopilot = true;
    sim.driveInPitLane?.(p.x, p.z, p.yawRad, p.speedMs, p.laneM, p.offsetM);
    if (r.serviced) {
      sim.tireCompound = run.order.compound;
      sim.rechargeInPits?.();
      if (run.order.repairS > 0) {
        car.damage.reset();
        sim.setDamageEffects?.(null);
      }
      car.pitStops++;
      car.compoundsUsed.add(run.order.compound);
      // A stop for the weather counts as one of the race's required stops: the next planned one is not made
      if (run.order.weather) car.pitLaps.shift();
      this.weatherTyres.noteStop(car.code, this.raceTimeS, car.clock.lapsDone, run.order.compound);
    }
    if (r.release) {
      car.pitRun = null;
      car.stintStartLap = car.clock.lapsDone;
      sim.leavePitLane?.(p.x, p.z, p.yawRad, p.speedMs);
      sim.aiSpeedCapMs = Infinity;
      car.control?.reset();
      const line = aiLineOffsetM(this.track.getSampleAtDistance(sim.sMeters), sim.racingLineId);
      car.biasM = clamp(sim.lateralOffsetM - line, -8, 8);
      car.biasVelMs = 0;
      sim.aiLineBiasM = car.biasM;
      car.stuckS = 0;
      car.prevVx = sim.vxMs;
      this.refreshPlan(car);
    }
  }

  private trackDistance(car: FieldCar): void {
    const s = car.sim.sMeters;
    car.prevS = s;
    const clock = car.clock;
    const lapsBefore = clock.lapsDone;
    const running = clock.finishTimeS === null;
    // The last lap done, or the winner already in: the flag is out, and every car finishes at its next crossing (in a
    // room's race the room race says, with the AI cars' own finishes)
    const flagOut = running && (this.room ? this.room.flagOut || this.cars.some((c) => c.ai !== null && c.finishTimeS !== null) : this.cars.some((c) => c.finishTimeS !== null));
    const finished = clock.update(s, this.raceTimeS, this.lapsNow, flagOut);
    if (running && clock.lapsDone > lapsBefore) {
      if (car.ai) {
        car.stats.lapTimesMs.push(Math.round(clock.lastCrossingLapMs ?? 0));
        car.stats.lapPositions.push(this.positionOf(car));
      }
      if (finished) {
        if (car.isPlayer && !this.room) this.phase = 'finished';
        // (a private room's host judges every car's stops itself, mandatory-stops.ts)
        const missed = this.pitLane && car.ai && !this.room ? this.pitStopsRequired - car.pitStops : 0;
        if (missed > 0) {
          this.raceControl.penalise(this.raceTimeS, car.code, 30 * missed, 'pit_stop_missed', tx('game.pit.stopMissed', { count: missed }), false);
        } else if (
          this.pitLane &&
          car.ai &&
          !this.room &&
          requiresTwoDryCompounds(this.twoDryCompounds, this.pitStopsRequired) &&
          !twoDryCompoundRuleSatisfied(car.compoundsUsed)
        ) {
          this.raceControl.penalise(this.raceTimeS, car.code, 30, 'compound_rule_missed', tx('game.pit.compoundRuleMissed'), false);
        }
        if (car.ai && this.persistLearning && car.learner) saveLearnedCorners(this.trackId, this.classId, car.code, car.learner.snapshot());
        if (this.spectate && this.cars.every((c) => c.finishTimeS !== null)) this.phase = 'finished';
      }
      if (car.ai) this.newLap(car);
    }
    this.splitTimer.record(car.id, this.raceTimeS, car.distM);
    this.gapTimer.recordOne(this.raceTimeS, car.distM);
  }

  /** Running position of a car now (1 = leading) */
  private positionOf(car: FieldCar): number {
    const ordered = raceOrder(this.cars.map((c) => this.progressOf(c)), this.track.totalLengthM);
    return ordered.findIndex((p) => p.id === car.id) + 1;
  }

  private progressOf(c: FieldCar): RacerProgress {
    return {
      id: c.id,
      code: c.label,
      name: c.displayName ?? c.label,
      color: c.teamColorHex,
      isPlayer: c.isPlayer,
      distM: c.distM,
      speedMs: c.sim.vxMs,
      finishTimeS: c.finishTimeS,
      finishLaps: c.finishLaps ?? undefined,
      grid: c.gridSlot,
      bestLapMs: c.bestLapMs,
      lastLapMs: c.lastLapMs,
      penaltyS: (c.isPlayer ? this.playerPenaltyS : 0) + this.raceControl.penaltyOf(c.code),
      compound: c.sim.tireCompound,
      dnf: c.retired || undefined,
      dq: (c.isPlayer && this.playerDq) || undefined,
      dnfReason: c.retiredReason ?? undefined,
    };
  }

  /** Race time since the lights went out (s) */
  get timeS(): number {
    return this.raceTimeS;
  }

  /** Everything a headless race reports: running order, laps, incidents and what each car learnt (grid order) */
  public report(): AiFieldReport {
    const ordered = raceOrder(this.cars.map((c) => this.progressOf(c)), this.track.totalLengthM);
    return {
      seed: this.seed,
      skill: this.skillLevel,
      tuningSources: this.tuning.resolved.sources,
      cars: this.cars.map((c, i) => ({
        code: c.code,
        isPlayer: c.isPlayer,
        gridPos: c.gridSlot + 1,
        position: ordered.findIndex((p) => p.id === c.id) + 1,
        pace: c.basePace,
        distM: c.distM,
        finishTimeS: c.finishTimeS,
        bestLapMs: c.bestLapMs,
        stats: c.stats,
        learnt: c.learner?.snapshot() ?? [],
        retired: c.retired,
        penaltyS: this.raceControl.penaltyOf(c.code),
        damage: c.damage.overall,
      })),
      raceControl: this.raceControl.messages.map((m) => ({ kind: m.kind, text: m.text, detail: m.detail, atS: m.atS })),
    };
  }

  private syncPeer(car: FieldCar): void {
    if (car.remote) return;
    const sim = car.sim;
    const p = car.peer;
    p.linearVelocity.set(sim.vyMs, 0, sim.vxMs).applyQuaternion(sim.worldQuaternion);
    // Drawn at the frame's time, as the player's car is: the fixed-step physics leaves up to 2 ms unstepped each frame,
    // and the last whole step drawn as is lurched every few frames (#65). A field in the worker steps whole steps: none
    p.position.copy(sim.worldPosition).addScaledVector(sim.worldVelocity ?? p.linearVelocity, sim.renderLeadS ?? 0);
    p.quaternion.copy(sim.worldQuaternion);
    // The rig seats the wheels on the road under each corner, as the player's: the body keeps its heave
    if (sim.tyreVisuals) {
      p.wheels ??= { tyres: sim.tyreVisuals, ground: null };
      p.wheels.ground = sim.groundQuery ?? null;
    }
    p.steerAngle = steerAngleOf(sim.steerAngleNorm);
    for (let i = 0; i < 4; i++) p.wheelRPMs[i] = wheelRpmOf(sim.wheels[i].spinVel);
    // The skid marks and the surface each tyre is on, for the track's state map (read only)
    fillWheelFx(sim.wheels, (p.wheelFx ??= { mark: [0, 0, 0, 0], surface: [0, 0, 0, 0] }));
    p.throttle = sim.telemetry.throttle;
    p.brake = sim.telemetry.brake;
    p.trackS = sim.sMeters;
    p.speedKmh = sim.telemetry.speedKmh;
    p.rpm = sim.telemetry.rpm;
    p.gear = sim.telemetry.gear;
    p.contact = car.contact;
  }

  /** Physics of every car in the field, AI cars in grid order then the player (for the shared track environment) */
  public sims(): readonly SimulatorCar[] {
    return this.allSims;
  }

  /** Physics of the AI cars, in grid order */
  public aiSims(): SimulatorCar[] {
    return this.cars.flatMap((c) => (c.ai ? [c.ai] : []));
  }

  /** Short history of per-car damage & retirement state (4 Hz + immediate on any damage/state change, 125 s window matching ReplayBuffer) */
  private readonly damageHistory: Array<{
    timeS: number;
    cars: ReadonlyMap<
      string,
      { damage: CarDamageSnapshot; version: number; retired: boolean; retiredAtS: number | null; retiredReason: DnfReason | null; removed: boolean }
    >;
  }> = [];
  private lastDamageHistoryS = -Infinity;

  private recordDamageHistory(): void {
    const prev = this.damageHistory[this.damageHistory.length - 1];
    let stateChanged = prev === undefined;
    if (!stateChanged && prev) {
      for (const car of this.cars) {
        const key = car.isPlayer ? 'player' : car.id;
        const p = prev.cars.get(key);
        if (
          !p ||
          p.version !== car.damage.version ||
          p.retired !== car.retired ||
          p.retiredReason !== car.retiredReason ||
          p.removed !== car.removed ||
          p.damage.terminal !== car.damage.terminal
        ) {
          stateChanged = true;
          break;
        }
      }
    }
    if (!stateChanged) return;
    this.lastDamageHistoryS = this.raceTimeS;
    const cars = new Map<
      string,
      { damage: CarDamageSnapshot; version: number; retired: boolean; retiredAtS: number | null; retiredReason: DnfReason | null; removed: boolean }
    >();
    for (const car of this.cars) {
      cars.set(car.isPlayer ? 'player' : car.id, {
        damage: car.damage.snapshot(),
        version: car.damage.version,
        retired: car.retired,
        retiredAtS: car.retiredAtS,
        retiredReason: car.retiredReason,
        removed: car.removed,
      });
    }
    this.damageHistory.push({ timeS: this.raceTimeS, cars });
    // Keep damage/retirement history for the full 20-minute replay horizon (change-only snapshots stay tiny)
    const cutoffS = this.raceTimeS - 1260;
    while (this.damageHistory.length > 2 && this.damageHistory[1].timeS < cutoffS) {
      this.damageHistory.shift();
    }
  }

  /**
   * Flashback rewind: puts every AI car back at its recorded replay pose, restores per-car damage & retirement state
   * for the rewound timestamp (keeping already-retired cars retired so they never revive into zombie hazards), rewinds
   * the race clock, every car's `LapClock`, and yellow-flag pass orders cleanly, and invalidates the player's current lap.
   */
  public restoreField(poses: readonly FieldCarRestorePose[], rewindS: number): void {
    if (this.phase !== 'racing') return;
    const byId = new Map<string, FieldCarRestorePose>();
    for (const p of poses) byId.set(p.id, p);
    this.raceTimeS = Math.max(0, this.raceTimeS - Math.max(0, rewindS));
    this.passTimerS = this.raceTimeS;
    this.gapTimer.reset();
    this.splitTimer.reset();
    this.yellowPasses.rewind(rewindS);
    this.weatherTyres.rewind(this.raceTimeS);
    this.weatherCallAtS = this.raceTimeS;
    this.blueFlags.reset();
    this.vsc.reset();

    // Find the latest damage/retirement snapshot at or before the rewound raceTimeS and drop future snapshots
    // (keep the earliest t=0 anchor if rewinding all the way to the start)
    while (this.damageHistory.length > 1 && this.damageHistory[this.damageHistory.length - 1].timeS > this.raceTimeS) {
      this.damageHistory.pop();
    }
    const histSnap = this.damageHistory[this.damageHistory.length - 1];
    this.lastDamageHistoryS = histSnap?.timeS ?? -Infinity;

    for (const car of this.cars) {
      const key = car.isPlayer ? 'player' : car.id;
      const snap = histSnap?.cars.get(key);
      if (snap) {
        car.damage.restore(snap.damage);
        car.retired = snap.retired;
        car.retiredAtS = snap.retiredAtS;
        car.retiredReason = snap.retiredReason;
        car.removed = snap.removed;
        car.sim.setDamageEffects?.(car.damage.effects());
      }
      const p = byId.get(key);
      // A car rewound out of a stop goes back to where the recording has it. Before its service it means to stop again
      // (the stop's order is its want again); on the way out the stop was made and counted, so it is not made twice
      if (car.pitRun) {
        if (car.pitRun.phase !== "out") car.pitWant = car.pitRun.order;
        car.pitRun = null;
        car.ai?.endPitDrive?.();
      }
      car.lodTier = 1;
      car.lodDwellS = 0;
      car.slowS = 0;
      car.slowFlag = false;
      car.ai?.aiPhysicsLod?.(1);
      if (car.ai && !car.removed && p) {
        const target = { x: p.x, z: p.z, yawRad: p.yawRad, speedMs: Math.max(0, p.speedMs), s: p.s, pitLane: p.pitLane === true };
        if (car.ai.restorePose) car.ai.restorePose(target);
        else car.ai.teleportToDistance(p.s ?? car.ai.sMeters, target.speedMs);
        if (car.retired) {
          // Keep already-retired cars retired/parked — never reset AiCarControl back to 'racing'
          car.control?.retire();
        } else {
          car.control?.reset();
        }
        car.craft.reset();
        car.stuckS = 0;
        car.contact = false;
        car.wasOff = false;
        car.inWallHit = false;
        car.prevVx = car.ai.vxMs;
        car.local = null;
        car.localAtS = -Infinity;
        car.intentD = null;
      } else if (car.ai && car.retired) {
        car.control?.retire();
      }
      if (car.isPlayer) car.clock.invalidateCurrentLap();
      car.clock.rewindTo(car.sim.sMeters, this.raceTimeS, p?.distM);
      car.prevS = car.sim.sMeters;
      if (car.ai) car.rollingGreenAtS = 0;
      this.syncPeer(car);
    }
    if (this.rollingPaceMs > 0) {
      const leader = this.cars.find((c) => c.gridSlot === 0) ?? this.cars[0];
      const rewoundBeforeGreen = this.rollingFormation || (this.rollingGreenAtS > 0 && this.raceTimeS < this.rollingGreenAtS);
      this.rollingFormation = Boolean(rewoundBeforeGreen && leader && leader.distM < -5);
      this.rollingLeaderStallS = 0;
      this.rollingDistanceToLineM = this.rollingFormation ? Math.max(0, -(leader?.distM ?? 0)) : 0;
      this.rollingStageOrder = this.rollingFormation
        ? rollingFormationStep(this.rollingDistanceToLineM, leader?.sim.vxMs ?? this.rollingPaceMs, this.rollingPaceMs, 0).stageOrder
        : 0;
    }
  }

  /**
   * Time to the car directly ahead of the player on the road (s), from the race distances and the
   * player's speed; null before the start or when the player leads.
   */
  public playerGapAheadS(): number | null {
    if (!this.started || this.phase !== 'racing') return null;
    const me = this.cars.find((c) => c.isPlayer);
    if (!me) return null;
    let gapM = Infinity;
    let ahead: FieldCar | null = null;
    for (const c of this.cars) {
      if (c !== me && c.distM > me.distM && c.distM - me.distM < gapM) {
        gapM = c.distM - me.distM;
        ahead = c;
      }
    }
    if (!ahead) return null;
    // The time since that car passed this point (distance over speed only before there is timing there)
    return this.splitTimer.gapS(this.raceTimeS, ahead.id, me.distM) ?? gapM / Math.max(5, me.sim.vxMs);
  }

  /**
   * The race rules for the player's overtaking aids apply (the start lights included); after the player's flag they
   * are free, and never before the race has started
   */
  public get raceRulesActive(): boolean {
    return this.started && (this.phase === 'lights' || this.phase === 'racing');
  }

  /**
   * The race rules for one car of the field: from the start until that car's own flag. The player taking the flag
   * ends the race for the player only; the AI cars still running stay under the rules until they finish.
   */
  private raceRulesActiveFor(sim: SimulatorCar): boolean {
    if (!this.started) return false;
    const car = this.cars.find((c) => c.sim === sim);
    return car ? car.finishTimeS === null : this.raceRulesActive;
  }

  /** Race laps the leader has completed */
  public leaderLapsCompleted(): number {
    let lead = -Infinity;
    for (const c of this.cars) if (c.distM > lead) lead = c.distM;
    return Number.isFinite(lead) ? Math.max(0, Math.floor(lead / this.track.totalLengthM)) : 0;
  }

  /**
   * Time to the car directly ahead of `car` on the road (s), a lapped car or a leader a lap up included, as a timing
   * loop sees it: the time since that car passed this point. Finished cars do not count; null when there is none.
   */
  public gapAheadOnRoadS(car: FieldCar): number | null {
    const others = this.cars.filter((c) => c !== car && c.finishTimeS === null);
    const ahead = carAheadOnRoad(car.distM, others, this.track.totalLengthM);
    if (!ahead) return null;
    return this.splitTimer.gapS(this.raceTimeS, ahead.car.id, ahead.passedHereAtDistM) ?? ahead.roadGapM / Math.max(5, car.sim.vxMs);
  }

  /** Race control's call at a detection point: within 1 s of the car ahead, and for DRS once the leader has done two laps */
  public detectionEarnedFor(sim: SimulatorCar): boolean {
    const car = this.cars.find((c) => c.sim === sim);
    const rules = sim.overtakingRules;
    if (!car || !rules) return false;
    if (rules === 'drs-rear' && this.wetDrsLockout.locked) return false;
    return earnedAtDetection({ rules, gapAheadS: this.gapAheadOnRoadS(car), leaderLapsCompleted: this.leaderLapsCompleted() });
  }

  /** Race control for a car of this field */
  public raceControlFor(sim: SimulatorCar): OvertakingRaceControl {
    const field = this;
    return {
      get racing() {
        return field.raceRulesActiveFor(sim);
      },
      get aidsLocked() {
        return field.aidsLockedFor(sim);
      },
      earnedAtDetection: () => field.detectionEarnedFor(sim),
    };
  }

  /**
   * One car's state by its code as built ('YOU' for the player, whatever the race shows): the driver's mode, damage,
   * retirement, incidents
   */
  public carInfo(code: string): {
    mode: AiCarControl['mode'];
    damage: CarDamage;
    retired: boolean;
    removed: boolean;
    sim: SimulatorCar;
    stats: AiCarStats;
  } | null {
    const c = this.cars.find((x) => x.code === code);
    return c ? { mode: c.control?.mode ?? 'racing', damage: c.damage, retired: c.retired, removed: c.removed, sim: c.sim, stats: c.stats } : null;
  }

  /** Race control's messages for the HUD: the player's own, and the race's retirements and penalties */
  private raceControlFeed(): RaceStatus['raceControl'] {
    const live = this.raceControl.live(this.raceTimeS).filter((m) => m.player || m.kind === 'retired' || m.kind === 'penalty');
    return live.length ? live.slice(0, 2).map(({ id, kind, text, detail }) => ({ id, kind, text, detail })) : undefined;
  }

  private playerDamageStatus(): RaceStatus['damage'] {
    const d = this.cars.find((c) => c.isPlayer)?.damage;
    // A scuff that costs nothing isn't worth a HUD panel
    if (!d || d.pristine || (d.overall < 0.03 && !d.terminal && !d.punctured.some(Boolean))) return undefined;
    return {
      front: d.front,
      rear: d.rear,
      left: d.left,
      right: d.right,
      suspension: [...d.suspension],
      punctured: [...d.punctured],
      overall: d.overall,
      terminal: d.terminal,
      steerPull: d.steeringPull(),
    };
  }

  /** The player's damage (for the HUD) */
  public playerDamage(): CarDamage | null {
    return this.cars.find((c) => c.isPlayer)?.damage ?? null;
  }

  /**
   * The AI cars in grid order: their render state, their physics, and whether the marshals have taken them away
   * (the simulation worker sends every one, `runtime/field-frame.ts`)
   */
  public aiSlots(): readonly { readonly peer: InterpolatedPeerState; readonly sim: SimulatorCar; readonly removed: boolean }[] {
    return (this.aiCarsInGridOrder ??= this.cars.filter((c) => c.ai !== null));
  }
  private aiCarsInGridOrder: FieldCar[] | null = null;

  /** Render / HUD states of the AI cars (the player is drawn by the caller) */
  public peers(): InterpolatedPeerState[] {
    return this.cars.filter((c) => c.ai !== null && !c.removed).map((c) => c.peer);
  }

  /** Time penalties the player serves at the flag (track limits), in seconds */
  public playerPenaltyS = 0;
  public manualStart = false;
  /** The grid from qualifying (qualifying.ts); undefined: none. Read at `startRace` */
  public qualifying: QualifyingGridInput | undefined = undefined;
  /** The qualifying classification the race lined up in; null without qualifying */
  private qualiResults: QualifyingResult[] | null = null;
  /** The grid's pause before the first red light after qualifying (s left) */
  private preStartS = 0;

  private playerDq = false;

  public penalisePlayer(seconds: number, reason: PenaltyReason, detail: string): void {
    const me = this.cars.find((c) => c.isPlayer);
    if (me) this.raceControl.penalise(this.raceTimeS, me.code, seconds, reason, detail, true);
  }

  /** The pit crew repaired the player's car: the field's damage model starts over, and so do its effects on the car */
  public repairPlayerDamage(): void {
    const me = this.cars.find((c) => c.isPlayer);
    if (!me) return;
    me.damage.reset();
    me.sim.setDamageEffects?.(null);
  }

  public get playerDisqualified(): boolean {
    return this.playerDq;
  }

  /** Race control's black flag: the player is out, classified last (the cool-down takes the car, as on a retirement) */
  public set playerDisqualified(dq: boolean) {
    if (!dq || this.playerDq) return;
    this.playerDq = true;
    const car = this.cars.find((c) => c.isPlayer);
    if (!car || car.retired || car.finishTimeS !== null) return;
    car.retired = true;
    car.retiredAtS = this.raceTimeS;
    car.retiredReason = 'track_limits';
    this.phase = 'finished';
    this.raceControl.announce(this.raceTimeS, 'penalty', `${car.label} disqualified`, 'Track limits');
  }

  private rollingFormationStatus(): RaceStatus['rollingFormation'] {
    if (!this.rollingFormation) return undefined;
    const step = rollingFormationStep(this.rollingDistanceToLineM, this.rollingPaceMs, this.rollingPaceMs, this.rollingStageOrder);
    return {
      paceMs: this.rollingPaceMs,
      stage: step.stage,
      countdown: step.countdown,
      limiterActive: !this.player.aiAutopilot && (this.player.speedLimiterMs ?? 0) > 0,
      distanceToLineM: Math.round(this.rollingDistanceToLineM),
    };
  }

  public status(): RaceStatus {
    const L = this.track.totalLengthM;
    const progress = new Map<FieldCar, RacerProgress>();
    for (const c of this.cars) progress.set(c, this.progressOf(c));
    const orderedProgress = raceOrder([...progress.values()], L);
    const byId = new Map(this.cars.map((c) => [c.id, c]));
    const order = orderedProgress.map((p) => byId.get(p.id) as FieldCar);
    // Time since the first car reached this car's distance
    const gapTo = (car: FieldCar) => this.gapTimer.gapS(this.raceTimeS, car.distM, car.sim.vxMs);
    const leader = order[0];
    let gapFloor = 0;
    let prevGap = 0;
    const playerIdx = order.findIndex((c) => c.isPlayer);
    // A spectated (headless) field has no player: report on its leader
    const player = order[playerIdx] ?? leader;
    // Out of the race counts as done: the classification shows the retirement
    const playerFinished = player.finishTimeS !== null || player.retired;
    const timeLimitS = this.timeLimitS;
    const final = playerFinished && classificationClosed(orderedProgress, this.raceTimeS, timeLimitS !== null ? timedCloseS(leader?.bestLapMs) : undefined);
    return {
      phase: this.phase,
      lightsOn: this.lightsOn,
      countdownS: this.phase === 'lights' && this.preStartS > 0 ? this.preStartS : undefined,
      rollingFormation: this.rollingFormationStatus(),
      qualifying: this.qualiResults ?? undefined,
      position: playerIdx + 1,
      fieldSize: order.length,
      lap: Math.max(1, Math.min(this.lapCap, Math.floor(player.distM / L) + 1)),
      // A timed race: its lap count once the time is up, and the time left until then
      totalLaps: timeLimitS === null ? this.raceLaps : (this.finalLaps ?? undefined),
      ...(timeLimitS !== null
        ? { timeLimitS, timeLeftS: this.phase === 'lights' ? timeLimitS : Math.max(0, timeLimitS - this.raceTimeS) }
        : {}),
      standings: order.map((c, i) => {
        const p = progress.get(c) as RacerProgress;
        // Keep the gaps ordered like the positions (bucket timing is coarse at launch speeds)
        if (this.phase !== 'lights') {
          const ct = classifiedTimeS(p);
          const lt = classifiedTimeS(progress.get(leader) as RacerProgress);
          const gap = ct !== null && lt !== null ? ct - lt : gapTo(c);
          gapFloor = Math.max(gapFloor, gap);
        }
        const intervalS = i > 0 ? gapFloor - prevGap : undefined;
        prevGap = gapFloor;
        return {
          driverCode: c.label,
          teamColorHex: c.teamColorHex,
          isPlayer: c.isPlayer,
          vehicle: c.sim.vehicleId ?? this.player.vehicleId,
          lap: Math.max(1, Math.min(this.lapCap, Math.floor(c.distM / L) + 1)),
          gapToLeaderS: gapFloor,
          intervalS,
          finished: c.finishTimeS !== null,
          retired: c.retired || undefined,
          dq: (c.isPlayer && this.playerDq) || undefined,
          dnfReason: c.retiredReason ?? undefined,
          damage: c.damage.pristine ? undefined : Math.round(c.damage.overall * 100) / 100,
          bestLapMs: c.bestLapMs,
          lastLapMs: c.lastLapMs,
          trackS: lapPositionM(c.distM, L),
          raceDistM: c.distM,
          compound: c.sim.tireCompound,
          penaltyS: p.penaltyS || undefined,
          inPit: c.pitRun !== null || Boolean(c.isPlayer && c.sim.telemetry.pitLane) || undefined,
          pitStops: c.pitStops || undefined,
          // The crew's clock while it stands in its box (the towers' live pit clock, the pit stop's card)
          pitBox:
            c.pitRun?.phase === 'service'
              ? { elapsedS: Math.round((c.pitRun.serviceTotalS - c.pitRun.serviceLeftS) * 100) / 100, totalS: c.pitRun.serviceTotalS }
              : undefined,
        };
      }),
      // polish:B each row's place on the grid (classify keeps the order it is given)
      results: playerFinished
        ? classify(orderedProgress, L, this.lapCap, final).map((r, i) => ({ ...r, gridPosition: (orderedProgress[i].grid ?? 0) + 1 }))
        : undefined,
      resultsFinal: final,
      splits: this.phase === 'racing' ? this.playerSplits.compute(this.splitTimer, this.raceTimeS, orderedProgress) : undefined,
      raceControl: this.raceControlFeed(),
      // Race control's calls on the player by lap (career scoring reads them); absent while there are none
      playerCalls: this.playerCallsCopy(),
      yellow: this.playerUnderYellow() || undefined,
      doubleYellow: this.playerYellowLevel() === 2 || undefined,
      blueFlag: (this.blueFlags.active ? this.labelOf(this.blueFlags.active.code) : this.playerBlueFlag()) ?? undefined,
      blueFlagWarn: this.blueFlags.active?.warned || undefined,
      vsc: this.vsc.status(),
      giveBack: this.giveBackStatus(),
      damage: this.playerDamageStatus(),
    };
  }
}
