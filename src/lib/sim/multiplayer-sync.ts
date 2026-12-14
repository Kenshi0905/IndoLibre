/**
 * Serverless Peer-to-Peer WebRTC + BroadcastChannel Multiplayer & Dead-Reckoning Engine
 *
 * Implements:
 * - The car state packet: binary, about 80 bytes, 60 a second on a fixed schedule (src/lib/net/state-codec.ts), with
 *   a protocol version: a room's host and the race server refuse another version of the game
 * - 3 P2P Transports (the first two free forever on a static host):
 *   1. Room Code P2P Mode: WebRTC `RTCPeerConnection` + unreliable/unordered `RTCDataChannel`
 *      (`ordered: false, maxRetransmits: 0`) using Google Public STUN (`stun:stun.l.google.com:19302`) with a
 *      6-character Room Code. The players of a code are introduced by this site's room server when it has one
 *      switched on (cloudflare/api/room.ts, which also hands out relay servers for networks that block a direct
 *      link), else by the public PeerJS Cloud Signaling Broker (`wss://0.peerjs.com/peerjs`).
 *   2. Manual Copy-Paste SDP Offer/Answer Mode: 100% brokerless WebRTC P2P connection via base64 SDP tokens.
 *   3. Local Same-Machine Mode: Zero-config `BroadcastChannel` across browser tabs/windows.
 * - Dead-reckoning state buffer with Cubic Hermite position/velocity spline interpolation
 *   and Quaternion `slerp` orientation interpolation at variable render frame rate (`requestAnimationFrame`).
 * - Autonomous AI grid peers that publish 25 Hz state packets into the same dead-reckoning pipeline.
 */

import * as THREE from 'three';
import { text as tx } from '@/lib/text';
import { DEFAULT_TRACK_ID } from '@/lib/track-data';
import type { CustomLiveryColors, VehicleModelId } from '@/types/f1';
import type { WeatherSyncState } from './weather';
import type { TyreVisualState } from './simulator-car';
import type { GroundQuery } from './f12026-car/TrackColliderQuery';
import { getOnlineConfig, onlineApiBase, onlineSocketUrl, readOnlineConfig } from '@/lib/net/online-config';
import { EntryList, entryFields, numberHolder, type Entry } from '@/lib/net/entry-list';
import {
  buildRaceGrid,
  helloRoomAiLimit,
  isRoomAiId,
  isVehicleAllowed,
  isVehicleRestricted,
  isBundle,
  MAX_BUNDLE_BYTES,
  MAX_ROOM_AI,
  MAX_START_COUNTDOWN_MS,
  MAX_STATE_PACKETS_PER_S,
  MIN_QUALIFYING_LAP_MS,
  MP_QUALIFYING_MINUTES,
  PEER_ID_RE,
  PROTOCOL_VERSION,
  RACE_SERVER_STATE_SEND_HZ,
  sanitizeControl,
  sanitizeLobbySettings,
  sanitizePacket,
  sortQualifyingTimes,
  STATE_SEND_HZ,
  StateInfoMemory,
  decodeState,
  dedupeDriverCodes,
  encodeState,
  normalizeDriverCode,
  startTypeForClass,
  stateInfoJson,
  statePacketsOf,
  vehicleClassOf,
  withLobbyDefaults,
  type CarClassRule,
  type CollisionMode,
  type ControlEnvelope,
  type ControlMessage,
  type DirectorAction,
  type FlagPenaltyWhy,
  type RejoinRecord,
  type LobbyPlayer,
  type LobbySettings,
  type LobbyState,
  type MpGridOrder,
  type MpQualifyingMinutes,
  type MpRaceRules,
  type MpStartType,
  type NetworkVehiclePacket,
  type PeerRaceProgress,
  type QualifyingTime,
  type RaceFlagRequest,
  type RaceFlagState,
  type RaceStartInfo,
  type RoomAiDriver,
  type RoomKind,
  type RoomPhase,
  type RoomSessionInfo,
  type VehicleRule,
} from '@/lib/net/wire';
import { roomAiRoster } from '@/lib/sim/room-ai-roster';
import { getOrCreateDriverKey } from '@/lib/net/driver-key';
import { carPhysicsVersion } from '@/lib/sim/lap-types';
import { roomModRefOf, roomTrackStatus } from '@/lib/mods/room-content';
import { MP_HEAVY_JITTER_MS, MP_HEAVY_LOSS_PCT } from '@/lib/sim/mp-contact';
import type { FinishMessage, ResultMessage } from '@/lib/net/official-result';
import { RACE_SCHEDULE_VERSION, START_GRID_MS } from '@/lib/net/race-schedule';
import { parseScheduledRace, type ScheduledRaceInfo } from '@/lib/net/race-results';
import { StateRelay } from '@/lib/net/state-relay';
import { CUSTOM_ROOM_CODE_RE, normalizeRoomCode, roomKeyFor } from '@/lib/net/room-key';
import { maxCarsOn } from '@/lib/net/grid-slots';
import { loadRoomConfig, saveRoomConfig } from '@/lib/net/room-config';
import { timedRaceLapEstimate } from './race-length';

// What goes over the wire, and the checks on it, live in a module of their own (the race server reads them too)
export { isVehicleAllowed, isVehicleRestricted, MP_QUALIFYING_MINUTES, sanitizePacket, vehicleClassOf, withLobbyDefaults };
export type {
  CarClassRule,
  CollisionMode,
  LobbyPlayer,
  LobbySettings,
  LobbyState,
  MpGridOrder,
  MpQualifyingMinutes,
  MpRaceRules,
  MpStartType,
  NetworkVehiclePacket,
  PeerRaceProgress,
  QualifyingTime,
  RaceStartInfo,
  RoomAiDriver,
  RoomKind,
  RoomPhase,
  RoomSessionInfo,
  VehicleRule,
};

export interface InterpolatedPeerState {
  peerId: string;
  driverCode: string;
  teamColorHex: string;
  /** Selected livery id (absent from older clients: falls back to driverCode) */
  liveryId?: string | null;
  /** Custom livery colours when liveryId === "custom" */
  customLivery?: CustomLiveryColors;
  /** Car model to render (undefined: the AMR / F1Physics2026 car, as the AI field drives) */
  vehicle?: VehicleModelId;
  /** Sender's circuit, when it reports one */
  trackId?: string;
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  linearVelocity: THREE.Vector3;
  steerAngle: number;
  wheelRPMs: [number, number, number, number];
  throttle: number;
  brake: number;
  trackS: number;
  speedKmh: number;
  isAiPeer: boolean;
  /**
   * A private room's AI driver (src/lib/sim/room-ai.ts): a reserved id its host's lobby lists. Only a label (the AI tag
   * on the nameplate, the tower and the results): on a guest it is a car like any player's, predicted, solid and
   * flagged; on the host its car is local (`isAiPeer` too)
   */
  bot?: boolean;
  /**
   * How far the car as drawn is ahead of its newest packet on the lap (m), with `trackS` its drawn lap position: set
   * by `placePeersWhereDrawn` (race-session.ts) each frame on the circuit the player drives
   */
  aheadM?: number;
  /** Remote player's name */
  name?: string;
  race?: PeerRaceProgress;
  /** Drawn translucent and never collides (the personal-best ghost) */
  ghost?: boolean;
  /** Yaw rate (rad/s, + turning right), for car-to-car contact */
  yawRateRadS?: number;
  /** False while the pose is a guess (packets stale, just appeared, just jumped): no contact then */
  contactReady?: boolean;
  /** Nothing heard from the car for a while (STALE_GHOST_MS): drawn see-through, and never touched */
  stale?: boolean;
  /** Severe packet loss or arrival jitter: drawn see-through and never collides until the link recovers */
  desync?: boolean;
  /** The car reports itself a hazard (an open race's fair-play rule, contact-guard.ts) */
  hazard?: boolean;
  /** The car reports itself in the pit lane, or with every wheel off the track (its packets' `pit` and `off`) */
  inPit?: boolean;
  offTrack?: boolean;
  /** The car is flashing its headlights */
  flash?: boolean;
  /** Passing through the player's car for now (a hazard, or a ram): drawn translucent, still a car in every other way */
  passThrough?: boolean;
  /** Engine rpm and gear, when the car reports them (the AI field; remote players' are estimated from wheel speed) */
  rpm?: number;
  gear?: number;
  /** Touched another car this frame (the AI field's contact solver) */
  contact?: boolean;
  /**
   * The car's track collider and, from the AI field, its own tyres: the rig seats its wheels per corner at the drawn
   * pose as it does the player's, so the body keeps its heave (a replayed AI car, without tyres, rests its wheels on
   * the road). Absent (remote players, the ghost): the wheels stay on the car frame's origin plane.
   */
  wheels?: { tyres?: readonly TyreVisualState[]; ground: GroundQuery | null };
  /**
   * From the AI field, per wheel (FR, FL, RR, RL), for the track's state map (render/track-state-map.ts): the skid
   * mark the tyre lays (0..1, `tyreMarkLevel`) and what it stands on (`wheelSurfaceCode`, -1 off the ground). Visual
   * only. Absent (remote players, replays): the map works it out from the pose.
   */
  wheelFx?: { mark: [number, number, number, number]; surface: [number, number, number, number] };
}

export interface PeerNetStats {
  peerId: string;
  name: string;
  code: string;
  /** Round trip (ms); null before the first pong */
  rttMs: number | null;
  /** Lost state packets over the last ~5 s (%) */
  lossPct: number;
  /** Packet arrival jitter (ms) */
  jitterMs: number;
  /** Reaches us through the host rather than directly */
  relayed: boolean;
}

export interface DriverIdentity {
  name: string;
  code: string;
  color: string;
}

const TURN_STORAGE_KEY = 'bugesera.turn';

/** A TURN server the player entered (multiplayer → advanced), or null */
export function loadUserTurnServer(): RTCIceServer | null {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(TURN_STORAGE_KEY) : null;
    if (!raw) return null;
    const v = JSON.parse(raw) as { urls?: unknown; username?: unknown; credential?: unknown };
    if (typeof v.urls !== 'string' || !/^turns?:/i.test(v.urls)) return null;
    return {
      urls: v.urls.slice(0, 256),
      username: typeof v.username === 'string' ? v.username.slice(0, 128) : undefined,
      credential: typeof v.credential === 'string' ? v.credential.slice(0, 256) : undefined,
    };
  } catch {
    return null;
  }
}

/** Saves (or with null clears) the player's TURN server; used by connections made after this */
export function saveUserTurnServer(server: { urls: string; username?: string; credential?: string } | null): void {
  try {
    if (server && /^turns?:/i.test(server.urls.trim())) {
      localStorage.setItem(TURN_STORAGE_KEY, JSON.stringify({ ...server, urls: server.urls.trim() }));
    } else {
      localStorage.removeItem(TURN_STORAGE_KEY);
    }
  } catch {
    // Storage unavailable: no TURN server
  }
}

/** Connection servers a room server sent: only well-formed stun / turn entries are kept */
export function sanitizeIceServers(raw: unknown): RTCIceServer[] {
  if (!Array.isArray(raw)) return [];
  const out: RTCIceServer[] = [];
  for (const entry of raw.slice(0, 8)) {
    if (typeof entry !== 'object' || entry === null) continue;
    const e = entry as Record<string, unknown>;
    const urls = (Array.isArray(e.urls) ? e.urls : [e.urls]).filter(
      (u): u is string => typeof u === 'string' && u.length <= 256 && /^(stun|turns?):/i.test(u)
    );
    if (urls.length === 0) continue;
    const server: RTCIceServer = { urls };
    if (typeof e.username === 'string') server.username = e.username.slice(0, 512);
    if (typeof e.credential === 'string') server.credential = e.credential.slice(0, 512);
    out.push(server);
  }
  return out;
}

/**
 * STUN, plus relays for networks that block a direct link: the room server's (`room`), one from the build
 * (NEXT_PUBLIC_TURN_*) and / or the player's own
 */
function iceServers(room: readonly RTCIceServer[] = []): RTCIceServer[] {
  const servers: RTCIceServer[] = [...GOOGLE_STUN_SERVERS, ...room];
  const envUrls = process.env.NEXT_PUBLIC_TURN_URLS;
  if (envUrls) {
    const urls = envUrls.split(',').map((u) => u.trim()).filter((u) => /^turns?:/i.test(u));
    if (urls.length > 0) {
      servers.push({
        urls,
        username: process.env.NEXT_PUBLIC_TURN_USERNAME,
        credential: process.env.NEXT_PUBLIC_TURN_CREDENTIAL,
      });
    }
  }
  const user = loadUserTurnServer();
  if (user) servers.push(user);
  return servers;
}

const hasRelay = (servers: readonly RTCIceServer[]): boolean =>
  servers.some((s) => (Array.isArray(s.urls) ? s.urls : [s.urls]).some((u) => /^turns?:/i.test(u)));

/** True when a TURN relay is configured in the build or by the player */
export function hasTurnServer(): boolean {
  return hasRelay(iceServers());
}

export interface P2PConnectionStatus {
  mode: 'local' | 'room_host' | 'room_guest' | 'manual_sdp' | 'race_server';
  roomCode: string;
  state: 'idle' | 'signaling' | 'connected' | 'error';
  connectedWebRtcPeers: number;
  statusText: string;
  /** A join was refused for the room's password: none given, or a wrong one (room-key.ts) */
  passwordRefused?: 'needed' | 'wrong';
  /** The room that asked for the password, to join again with it */
  passwordRoom?: string;
  /**
   * Why this player is out of a room or a race, until dismissed (`dismissLeft`) or the next room or race is hosted or
   * joined: the Multiplayer panel shows it as a dialog
   */
  left?: LeftNotice;
}

/**
 * Why a player is out: taken out of a room by its host; taken out of a race by race control (`rule`: the
 * auto-moderation rule, src/lib/net/steward/auto-moderation.ts, or another call); another version of the game than the
 * host's or the race server's; the connection to the host lost; this device's graphics context lost
 */
export type LeftReason =
  | { why: 'kicked' }
  | { why: 'race_control'; rule: 'wrong_way' | 'blocking' | 'other' }
  | { why: 'version' }
  | { why: 'lost_host' }
  | { why: 'graphics' };
/** A reason with a number of its own (a later one is a new notice) */
export type LeftNotice = LeftReason & { id: number };

/** Where this player stands with the scheduled races (the race server, cloudflare/api/race.ts) */
export interface ScheduledRaceStatus {
  /** idle: not entered. joining: asking the server. joined: in the next race's lobby, or racing it */
  state: 'idle' | 'joining' | 'joined' | 'error';
  /** When the entered race's lights start, on this device's clock (epoch ms) */
  startsMs: number | null;
  /** Why entering failed, or the entry was lost */
  text: string;
}

interface PeerSnapshotBuffer {
  peerId: string;
  driverCode: string;
  teamColorHex: string;
  isAiPeer: boolean;
  /** Packet statistics: sequence numbers seen, arrivals and jitter */
  lastSeq: number;
  seqWindow: { received: number; expected: number; startMs: number };
  lossPct: number;
  lastArrivalMs: number;
  hasArrivalSample: boolean;
  jitterMs: number;
  /** Per-peer adaptive interpolation delay (ms), driven by observed arrival jitter (~60–180 ms) */
  adaptiveDelayMs: number;
  snapshots: NetworkVehiclePacket[];
  lastReceivedMs: number;
  /**
   * The sender's stamps on this client's clock: stamp + mapMs is when the pose was true here. The fastest gap between
   * a packet leaving and arriving over the last GAP_WINDOW_S (the fastest trip plus the clocks' offset), less half the
   * fastest round trip of the last minute (the fastest trip), slid at most TIMING_SLEW_MS_PER_S. Null before a packet
   */
  mapMs: number | null;
  /** When mapMs last moved (ms), and whether a round trip was known then */
  mapAtMs: number;
  mapHadRtt: boolean;
  /** The smallest gap (arrival less send time, ms) of each second of arrivals, oldest first */
  gapMins: { sec: number; gapMs: number }[];
  /** Newest sender timestamp accepted (ms, the sender's clock): older packets arrived out of order */
  lastSenderTimestampMs: number;
  /**
   * Candidate sender clock restart (e.g. a guest tab reload keeping peerId in sessionStorage):
   * consecutive strictly increasing timestamps on a lower timeline within CLOCK_RESTART_WINDOW_MS.
   */
  clockRestart: {
    lastTs: number;
    lastSeq: number;
    count: number;
    firstArrivalMs: number;
    lastArrivalMs: number;
  } | null;
  renderedState: InterpolatedPeerState;
  /** Present-time prediction (human peers): the blended-out correction, the newest snapshot used, the last frame */
  predict: {
    corrPos: THREE.Vector3;
    corrQuat: THREE.Quaternion;
    newestTs: number;
    lastMs: number;
    graceUntilMs: number;
    primed: boolean;
    hidden: boolean;
    /**
     * The car was last drawn before a local stall (`LOCAL_STALL_MS`) and no fresh packet has come since: its first
     * fresh one places it outright, as on its first appearance but with no grace, since the jump is this page's
     */
    overStall: boolean;
  };
}

interface WebRtcPeerEntry {
  remoteId: string;
  pc: RTCPeerConnection;
  /** Unreliable, unordered state channel */
  dc: RTCDataChannel | null;
  /** Reliable, ordered control channel (lobby, start, pings); absent with older clients */
  ctl?: RTCDataChannel | null;
  /**
   * Game peer id behind this connection. On the host: bound by the guest's first message, and every later message on
   * the connection must carry it. On a guest (whose one connection is the host): the host's id, once its lobby arrives.
   */
  gamePeerId?: string;
  /** Host: messages accepted from this guest in the current one-second window (flood limit) */
  rate?: { windowStartMs: number; state: number; control: number };
  /** Host: a guest on another version of the game, told so; nothing more from it is taken */
  refused?: boolean;
  /**
   * Host: when this guest's state last came over WebRTC (clock ms). In a room relayed by its server that means the
   * guest's socket to the server is down for now: it gets every car over WebRTC until it is back
   */
  p2pStateMs?: number;
  /** True when ICE selected a TURN relay candidate pair (throttled from 60 Hz to 20 Hz to cut TURN egress 3x) */
  viaTurn?: boolean;
  /** Host: last clock ms a state bundle was sent over this TURN-relayed peer */
  lastTurnSendMs?: number;
}

/** Who a car state the host passes on came from: a guest's connection, the host itself (its car, its AI cars), or the room server */
type RelaySource = WebRtcPeerEntry | 'host' | 'server';
/** Host of a server-relayed room: a guest whose state came over WebRTC this recently is sent every car that way */
const P2P_FALLBACK_MS = 1000;

/** Host: a guest sending more control messages than this per second is flooding (state: MAX_STATE_PACKETS_PER_S) */
const MAX_CONTROL_MESSAGES_PER_S = 20;
/** Only these control messages are passed between guests; the lobby, start and abort come from the host alone */
const RELAYED_CONTROL: ReadonlySet<ControlMessage['type']> = new Set(['hello', 'ready', 'ping', 'pong']);
/**
 * What a spectator who sees the room late (LobbySettings.watchDelayS) gets late along with the cars: the race as it
 * was then. Pings and pongs stay live (they set its clock), and so does a refusal
 */
const DELAYED_CONTROL: ReadonlySet<ControlMessage['type']> = new Set(['lobby', 'start', 'abort', 'result', 'steward']);
/** A spectator's late queue never holds more than this (a minute of 60 Hz bundles and the race's messages) */
const WATCH_QUEUE_MAX = 6000;
/** A guest follows a different host only after its own has sent no lobby for this long (ms) */
const HOST_SILENT_MS = 8000;
/** How long a WebRTC connection may sit in `disconnected` (often a brief ICE blip) before the peer is dropped */
const DISCONNECT_GRACE_MS = 5000;

const STATE_CHANNEL = 'f1-telemetry';
const CONTROL_CHANNEL = 'f1-control';

/** The public PeerJS broker that pairs room codes (it only passes the connection offers; races run peer to peer) */
const BROKER_URL = 'wss://0.peerjs.com/peerjs?key=peerjs';
/**
 * The broker drops a socket that sends nothing for about 90 s (measured: 99 s), and says nothing to the players: a
 * host waiting for a friend vanished from it while the panel still read "ready". PeerJS's own client pings every 5 s.
 */
const BROKER_HEARTBEAT_MS = 5000;
const BROKER_HEARTBEAT = JSON.stringify({ type: 'HEARTBEAT' });
/** Host: waits before putting the room back on the broker after losing it (ms, then the last one each time) */
const BROKER_RETRY_MS = [1000, 3000, 5000, 10000];
/** Guest: an offer with no answer in this long means no host is there (the broker doesn't reliably say so) */
const JOIN_TIMEOUT_MS = 15000;

/** How often a lost race-server socket is reopened during a race before giving up, and the pauses between (ms) */
const RACE_RECONNECT_MS = [500, 1500, 3000, 5000];
/**
 * A race server's socket with no welcome in this long is given up (ms): closed and opened once more, then the entry
 * fails (playtest 4 Dec 2026 #2: the Races card sat on its spinner with nothing said)
 */
export const RACE_WELCOME_TIMEOUT_MS = 10_000;
/** Sockets opened again for an entry that got no welcome, before it fails */
const RACE_WELCOME_RETRIES = 1;
/** The race server's refusals by their code, said in the current language when they come */
const RACE_REFUSALS = {
  closed: 'game.connection.raceClosed',
  full: 'game.connection.raceFull',
  started: 'game.connection.raceStarted',
  taken: 'game.connection.raceTaken',
  bad: 'game.connection.raceBad',
  update: 'game.connection.raceUpdate',
  banned: 'game.connection.raceBanned',
} as const;
const raceRefusal = (code: string): string =>
  tx(Object.prototype.hasOwnProperty.call(RACE_REFUSALS, code) ? RACE_REFUSALS[code as keyof typeof RACE_REFUSALS] : RACE_REFUSALS.bad);
/** A guest refused for its version is disconnected this long after being told (ms), so the refusal reaches it first */
const REFUSED_CLOSE_MS = 1500;
/** A lap (s) for a timed room race's lap estimate: a typical circuit's; only a build's stints read it (race-length.ts) */
const ROOM_TIMED_LAP_GUESS_S = 100;
/** A room whose host and guest run different versions of the game (protocol or physics) */
const VERSION_MISMATCH = () => tx('game.connection.versionMismatch');
/** A car's name, colour, car and race progress go with its state this often (ms), and with every change */
const STATE_INFO_EVERY_MS = 250;


/** The room server answers a literal "ping" without waking up; sent this often to keep the socket alive (ms) */
const ROOM_SERVER_PING_MS = 30000;
/**
 * Edge auto-response "ping" interval on a scheduled-race socket (ms): under RaceServer's GONE_AFTER_MS (12 s) so a
 * waiting lobby car stays counted alive while the RaceServer Durable Object hibernates between joins
 */
const RACE_SERVER_KEEPALIVE_MS = 8000;
/** Reduced state-send rate (Hz) over Cloudflare DO relays when solo, parked/on-grid, or already finished */
const SERVER_IDLE_STATE_SEND_HZ = 2;
/** How long a car must stay stationary before a server-relayed socket throttles its rate to SERVER_IDLE_STATE_SEND_HZ (ms) */
const SERVER_STATIONARY_IDLE_MS = 2000;
/** Connection ids of a room server's players: the host as seen by a guest, a guest (with its server id) by the host */
const ROOM_HOST_ID = 'room_host';
const ROOM_GUEST_PREFIX = 'room_guest_';
const HOST_TOKEN_KEY = 'lc.roomHostToken';
/** A guest's room token, per tab (sessionStorage) */
const GUEST_TOKEN_KEY = 'lc.roomGuestToken';
/** A guest's peer id, per tab (sessionStorage): a reload is the same driver to the host, its car in a race kept for it */
const GUEST_PEER_KEY = 'lc.roomGuestPeer';
const KEPT_PEER_RE = /^peer_[a-z0-9]{1,16}$/;
/** A guest waiting for its car back in a race (`rejoin`) asks again this often (ms) */
const REJOIN_RETRY_MS = 3000;
/** A host answers one guest's `rejoin` at most this often (ms): the answer sends every call of the race */
const REJOIN_ANSWER_MS = 2000;

const BROKER_UNREACHABLE = () => tx('game.connection.roomServerUnreachable');

/** A room's host pressed Start: everyone in the lobby is told the race is starting for this long first (ms) */
export const LAUNCH_COUNTDOWN_MS = 5000;

/**
 * What a guest is told when a room refused its join for the password: it needs one, or the one typed is wrong. A
 * wrong one also says passwords are case-sensitive (room-key.ts hashes the password as typed), the usual slip
 */
export function roomPasswordRefusalText(wrong: boolean, roomCode: string): string {
  if (!wrong) return tx('game.connection.roomPasswordNeeded', { code: roomCode });
  return `${tx('game.connection.roomPasswordWrong', { code: roomCode })} ${tx('game.connection.passwordCaseSensitive')}`;
}

const GOOGLE_STUN_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
];

/**
 * Mapping a sender's stamps to this clock (`updateTiming`): the fastest trip is looked for over this long (s), long
 * enough to catch a quick packet, short enough to follow the clocks' drift. Round trips count for RTT_WINDOW_MS
 */
const GAP_WINDOW_S = 15;
const RTT_WINDOW_MS = 60_000;
/** The mapping slides at most this fast (ms per s), so it never reads as the car surging; a change over TIMING_SNAP_MS is taken at once */
const TIMING_SLEW_MS_PER_S = 5;
const TIMING_SNAP_MS = 40;
/** A mapping this far (ms) from the last is a clock step: the snapshots stamped on the old one are dropped */
const CLOCK_OFFSET_SNAP_MS = 250;
/** Arrival window (ms) within which consecutive increasing lower-timeline packets confirm a sender clock restart */
const CLOCK_RESTART_WINDOW_MS = 1000;
/** Minimum arrival spacing (ms) between candidate packets so a stall burst arriving together cannot confirm a restart */
const CLOCK_RESTART_MIN_STEP_MS = 10;
/** Maximum outbound seq treated as a freshly restarted sequence (higher seqs on lower timestamps are stall/OOO packets) */
const CLOCK_RESTART_MAX_SEQ = 120;
/**
 * Remote players are drawn and collided where they are now: the newest packet carried forward by its age, with its
 * acceleration up to `PREDICT_ACCEL_MAX_S` and constant velocity up to `PREDICT_MAX_S` (s). Past it the packets are
 * stale and the car can't be touched.
 */
const PREDICT_MAX_S = 0.3;
const PREDICT_ACCEL_MAX_S = 0.12;
/** A stale car keeps its speed (gently damped) and turn rate this long (s from its newest packet), rather than stopping dead */
const STALE_COAST_S = 1;
const STALE_COAST_DECAY = 0.45;
/**
 * With no packet for this long (ms, by arrival), or none newer, the car is drawn see-through; with none arriving for
 * STALE_HIDE_MS it is not drawn
 */
const STALE_GHOST_MS = 500;
const STALE_HIDE_MS = 2000;
/**
 * A gap this long (ms) between this page's frames (`update()`) is a local stall: a long frame (a GC, a shader compile)
 * on a slow machine, a frozen or hidden tab. The others' packets meanwhile waited in this page's queue, not on the
 * network, so the stall is not their silence: it is left out of how long a car has not been heard from, its newest
 * packet's age counts again only once a fresh one has had STALE_GHOST_MS to come, and that one places the car outright
 * rather than as a jump (discussion #378). The drawn pose is carried forward at most this long between frames
 */
const LOCAL_STALL_MS = 250;
/** Per-peer adaptive jitter buffer bounds (ms) for interpolated remote playback */
const INTERP_DELAY_MIN_MS = 60;
const INTERP_DELAY_MAX_MS = 180;
/** Adaptive buffer rises quickly when jitter spikes and settles gently when the link clears */
const INTERP_DELAY_RISE_ALPHA = 0.25;
const INTERP_DELAY_FALL_ALPHA = 0.04;
/** A new packet's correction to the prediction blends out over this time constant (s) */
const PREDICT_SMOOTH_S = 0.1;
/**
 * Maximum correction glide speed (m/s) when smoothly pulling a lagging car back into place: keeps medium lag
 * recoveries (between PREDICT_SNAP_M and PREDICT_HARD_SNAP_M) smooth without multi-frame >1 m visual jumps.
 */
const PREDICT_MAX_CATCHUP_MS = 24;
/**
 * A correction past PREDICT_SNAP_M (m) holds contact off for PREDICT_GRACE_MS while smoothly gliding into place;
 * only a genuine track reset / teleport past PREDICT_HARD_SNAP_M (m) snaps instantaneously.
 */
const PREDICT_SNAP_M = 3;
const PREDICT_HARD_SNAP_M = 15;
const PREDICT_GRACE_MS = 400;
/**
 * A room's standing start: everyone is put on their grid slot and held there this long before the lights (ms), the
 * scheduled races' grid phase (issue #222)
 */
export const ROOM_GRID_MS = START_GRID_MS;
/**
 * A room's rolling start keeps a short countdown (ms): its cars are placed rolling behind the line at the formation
 * pace and frozen there until the lights, and the formation run to the green flag is its own lead-in
 */
export const ROOM_ROLLING_COUNTDOWN_MS = 6000;
/** The countdown a room's race starts with: the grid phase, or a rolling start's short one */
export const roomStartCountdownMs = (startType: MpStartType | undefined): number =>
  startType === 'rolling' ? ROOM_ROLLING_COUNTDOWN_MS : ROOM_GRID_MS;
/** The acceleration the prediction carries forward is clamped to this (m/s²) */
const PREDICT_MAX_ACCEL_MS2 = 60;
const AXIS_Y = new THREE.Vector3(0, 1, 0);

export class MultiplayerSyncManager {
  /** This client's id in rooms and races; a guest keeps its tab's across reloads (`keepGuestPeerId`) */
  private peerIdValue: string;
  public get localPeerId(): string {
    return this.peerIdValue;
  }
  private channel: BroadcastChannel | null = null;
  private ws: WebSocket | null = null;
  private signalingWs: WebSocket | null = null;
  private brokerHeartbeat: ReturnType<typeof setInterval> | null = null;
  private brokerRetry: ReturnType<typeof setTimeout> | null = null;
  private joinTimer: ReturnType<typeof setTimeout> | null = null;
  /** The socket to a scheduled race's server, which stands in for a host and passes every car's state on */
  private raceWs: WebSocket | null = null;
  /** The entered race's number (to get back into it after a lost socket) and this page's secret for it */
  private raceIndex: number | null = null;
  private raceToken = '';
  /** Per-instance secret sent when joining a room as a guest so reconnecting replaces our own stale socket */
  private guestToken = '';
  /** The room password's key (room-key.ts) for the room hosted or joined; null: none */
  private roomKey: string | null = null;
  private raceRetry: ReturnType<typeof setTimeout> | null = null;
  /** The wait for an opened race socket's welcome (`RACE_WELCOME_TIMEOUT_MS`) */
  private raceWelcomeTimer: ReturnType<typeof setTimeout> | null = null;
  /** Edge auto-response "ping" timer for the scheduled-race WebSocket (keeps liveness without waking RaceServer) */
  private raceKeepaliveTimer: ReturnType<typeof setInterval> | null = null;
  /** Timestamp when the local car became continuously stationary on a server relay (null while moving/inputs active) */
  private stationarySinceMs: number | null = null;
  /** How long an opened race socket waits for its welcome (ms); a test shortens it */
  public raceWelcomeTimeoutMs = RACE_WELCOME_TIMEOUT_MS;
  /**
   * Car state from a server (the race server, or a big room's) waiting for the next frame, newest per car. Its socket
   * delivers in order, so after a network stall a second of packets lands at once: ingesting them all would read the
   * first as a clock jump and throw the car's history away. Only the newest matters to a car drawn where it is now.
   * `merged`: the car's older packets it replaced, received all the same, so that its packet loss is the network's
   * only: a slow frame or a stall here merges many, and counted lost they made a healthy car `desync` (discussion #378)
   */
  private serverInbox = new Map<string, { pkt: NetworkVehiclePacket; atMs: number; merged: number }>();
  /**
   * How this room's cars reach each other, as its room server says: 'direct' (each guest to the host over WebRTC, the
   * host passing them on) or 'server' (a room past 8 cars: everyone to the room server at RACE_SERVER_STATE_SEND_HZ,
   * which sends each one bundle a tick, as the race server does)
   */
  public roomRelay: 'direct' | 'server' = 'direct';
  /** Host: the cars' states of this tick, sent to each guest over WebRTC in one bundle (state-relay.ts) */
  private p2pRelay = new StateRelay<RelaySource>();
  /** Host: when the next bundles are due (ms, the clock `update` is given) */
  private nextRelayDueMs = -Infinity;
  /** Host: the frame its AI cars were last published (publishBots sends the frame's bundles then) */
  private lastBotPublishMs = -Infinity;
  public raceStatus: ScheduledRaceStatus = { state: 'idle', startsMs: null, text: '' };
  /** The scheduled race entered: its circuit, car, laps and week as its server said them in the welcome; null otherwise */
  public scheduledRace: ScheduledRaceInfo | null = null;
  /** The race server's welcome named the race's circuit and car (before its lobby comes) */
  public onScheduledRace?: (race: ScheduledRaceInfo) => void;
  public onRaceStatusChange?: (status: ScheduledRaceStatus) => void;
  /** Who introduces this room's players: this site's room server, or the public PeerJS broker */
  private signalVia: 'server' | 'broker' = 'broker';
  /** Counts every closed signalling socket: a room opened after an await checks it is still the one wanted */
  private signalGen = 0;
  /** Connection servers the room server sent for this room (relays for networks that block a direct link) */
  private roomIce: RTCIceServer[] = [];
  private rtcPeers = new Map<string, WebRtcPeerEntry>();
  private manualPendingPc: RTCPeerConnection | null = null;

  private peers = new Map<string, PeerSnapshotBuffer>();
  /** When the next state packet is due (ms, the clock `update` is given) */
  private nextSendDueMs = -Infinity;
  /** State packets per second over WebRTC P2P (STATE_SEND_HZ; the netcode bench tries others) */
  public stateSendHz = STATE_SEND_HZ;
  /** State packets per second over TCP WebSocket to the scheduled-race server (20 Hz cuts DO message volume 3x) */
  public raceServerStateSendHz = RACE_SERVER_STATE_SEND_HZ;
  private readonly interpolationDelayMs = 65; // Baseline jitter buffer (ms); adapted per peer between 60 and 180 ms

  public status: P2PConnectionStatus = {
    mode: 'local',
    roomCode: '',
    state: 'idle',
    connectedWebRtcPeers: 0,
    get statusText() {
      return tx('game.connection.idle');
    },
  };
  public onStatusChange?: (status: P2PConnectionStatus) => void;

  /** This client runs the lobby and times the races (room host, manual-offer host, or a local-tab host) */
  public isHost = false;
  /** The host's peer id, once known */
  public hostId: string | null = null;
  public lobby: LobbyState | null = null;
  public onLobbyChange?: (lobby: LobbyState | null) => void;
  /** Fired when the room server, race server or host reports a car-class/spec restriction (for immediate auto-switch) */
  public onRoomCarRule?: (rule: VehicleRule, roomTrackId?: string) => void;
  /** Host: the session's weather, sent with every lobby update so the guests drive in the same conditions */
  public weatherProvider?: () => WeatherSyncState | null;
  public onRaceStart?: (start: RaceStartInfo) => void;
  public onRaceAbort?: (id: string) => void;
  /** Private room qualifying started (or updated on this client) */
  public onQualifyingStart?: (session: RoomSessionInfo) => void;
  /** Private room qualifying ended or was aborted */
  public onQualifyingEnd?: (id: string) => void;
  /** A room's host: a car's finish report (official-result.ts keeps them) */
  public onRaceFinish?: (peerId: string, finish: FinishMessage) => void;
  /** The official result, from the race server or the room's host */
  public onRaceResult?: (result: ResultMessage) => void;
  /** This guest was taken out of a private room by its host */
  public onKicked?: () => void;
  /** This player is out of a room or a race, with the reason (`status.left` carries it too) */
  public onLeft?: (left: LeftNotice) => void;
  private leftSeq = 0;
  /** A race control call (src/lib/net/steward), from the race server or the room's host */
  public onSteward?: (msg: Extract<ControlMessage, { type: 'steward' }>) => void;
  /** A room's host: a car's contact report, for its race control */
  public onContactReport?: (peerId: string, msg: Extract<ControlMessage, { type: 'contact' }>) => void;
  /** A room's host: a race director among its members calls a car (the host makes the call) */
  public onDirectorCall?: (peerId: string, msg: Extract<ControlMessage, { type: 'director' }>) => void;
  /** A room's host: a race director among its members asks for a flag (the host shows it) */
  public onFlagRequest?: (peerId: string, msg: Extract<ControlMessage, { type: 'race_flag' }>) => void;
  /** A room's host: a car's own judging found a penalty under the race director's flag (the host makes the call) */
  public onFlagPenalty?: (peerId: string, msg: Extract<ControlMessage, { type: 'flag_penalty' }>) => void;
  /** A room's host: a member took the race up after its start (a reload), and wants its car back or the calls so far */
  public onRejoin?: (peerId: string, msg: Extract<ControlMessage, { type: 'rejoin' }>) => void;
  /** Guest: the host's record of this car, back in the race after a reload (none: it can't come back) */
  public onRaceResume?: (msg: Extract<ControlMessage, { type: 'resume' }>) => void;
  /** Every other player's state as it arrives, on the host's clock (a room's host feeds its race control with it) */
  public onPeerState?: (pkt: NetworkVehiclePacket, hostMs: number) => void;
  /**
   * Host: the most AI drivers this device runs (MAX_ROOM_AI; the game lowers it to ROOM_AI_PHONE_CAP on a phone-class
   * device, `roomAiCapFor`). The lobby's setting is held to it, and so is a race's field
   */
  public roomAiCap = MAX_ROOM_AI;
  /** Host: the livery the host's car wears, kept off the AI cars */
  public roomAiHostLivery: (() => string | null) | null = null;
  /** Host: the AI drivers of the race in progress (its grid's), as they started it; null between races */
  private raceAi: RoomAiDriver[] | null = null;
  /**
   * Host: the most AI drivers each member's game races, from its hello (`helloRoomAiLimit`: 0 for a build from before
   * them, LEGACY_ROOM_AI for one from before #328)
   */
  private aiLimits = new Map<string, number>();
  /** Host: members whose game knows timed races (their hello said so): a timed race takes no other */
  private timedAware = new Set<string>();
  /** Host: each AI car's state stream (its own packet counter and slow-field schedule) */
  private botSends = new Map<string, { seq: number; infoJson: string; infoMs: number; repeats: number }>();
  /** Host: when the AI cars' next state packets are due (ms, the clock `publishBots` is given) */
  private nextBotSendDueMs = -Infinity;
  private identity: DriverIdentity = { name: 'Driver', code: 'DRV', color: '#E10600' };
  private localVehicle: VehicleModelId | undefined;
  private localTrackId: string | undefined;
  private localReady = false;
  /** Host-side lobby members (not including the host) */
  private members = new Map<string, LobbyPlayer>();
  /** Guest: joins (or is in the room) to watch, not to drive */
  private localWatch = false;
  /** Host: runs its room's races from outside them, not driving (a spectator on its own grid) */
  private hostWatching = false;
  /** Host: the flag its race director showed over the race in progress (race-flags.ts); null: green */
  private raceFlag: RaceFlagState | null = null;
  /** Host: what each late spectator is still to get, in the order it was sent (`atMs`: this clock) */
  private watchQueues = new Map<WebRtcPeerEntry, { atMs: number; ctl?: string; dc?: ArrayBuffer }[]>();
  /** Host: when each member was last heard from (any message or state packet; performance.now ms) */
  private memberSeenMs = new Map<string, number>();
  /** Host: members dropped for silence, kept so their next packet puts them back (a guest only says hello once) */
  private lapsedMembers = new Map<string, LobbyPlayer>();
  /** Host: its private room's entry list (entry-list.ts), read when first needed */
  private entryListStore: EntryList | null = null;
  /**
   * Host: how long the lobby says "Race starting" before `startSession` launches (ms; LAUNCH_COUNTDOWN_MS). 0: at once
   */
  public launchCountdownMs = LAUNCH_COUNTDOWN_MS;
  /** Host: Start was pressed and the countdown runs: when it ends (this clock, ms) and its timer */
  private pendingLaunch: { atMs: number; timer: ReturnType<typeof setTimeout> } | null = null;
  private lobbySettings: LobbySettings = withLobbyDefaults({ trackId: DEFAULT_TRACK_ID, laps: 5, collisions: 'ghost_lap1', carClass: 'any' });
  /** Host: the start was picked by hand in this room, so picking a class no longer sets it (`setLobbySettings`) */
  private startTypePicked = false;
  private activeRace: RaceStartInfo | null = null;
  /** Active private-room qualifying session (on host and guests) */
  public activeQualifying: RoomSessionInfo | null = null;
  /** Host: best valid qualifying lap (ms) per peer during `activeQualifying` */
  private qualifyingLaps = new Map<string, number>();
  /** Last qualifying best lap reported by this client (to avoid redundant messages) */
  private lastSentQualiLap: { id: string; ms: number } | null = null;
  /**
   * Guest: the race this client is done with (left with leaveRace, or ended by the host); neither a repeated start
   * nor a lobby still showing it puts this player back in it
   */
  private doneRaceId: string | null = null;
  /** Guest: back in race `id` after a reload, waiting for the host's record of its car (asked again until it comes) */
  private pendingRejoin: { id: string; askedMs: number } | null = null;
  /** Host: when each guest's `rejoin` was last answered */
  private rejoinAnsweredMs = new Map<string, number>();
  /** hostClock − localClock (ms); 0 on the host */
  private clockOffsetMs = 0;
  private bestClockRttMs = Infinity;
  private rtts = new Map<string, number>();
  /** Each peer's round trips (ms) and when they were measured: the fastest of the last minute times its packets */
  private rttSamples = new Map<string, { atMs: number; rttMs: number }[]>();
  private seq = 0;
  /** The slow fields (name, car, race progress) last sent, when, and how many packets more carry them anyway */
  private sentInfoJson = '';
  private sentInfoMs = -Infinity;
  private infoRepeats = 0;
  /** The slow fields last heard from each car: binary packets carry them only every so often */
  private stateInfo = new StateInfoMemory();
  private lastPingMs = 0;
  private lastLobbyMs = 0;
  /** Guest: when the host's last lobby arrived (performance.now ms) */
  private lastHostLobbyMs = 0;
  /** The last frame's time (the clock `update()` is given), to tell a local stall (`LOCAL_STALL_MS`) */
  private lastFrameMs = -Infinity;
  /** The last local stall: the frame before it and the frame it ended on (the clock `update()` is given) */
  private stallFromMs = -Infinity;
  private stallToMs = -Infinity;

  // Reusable math temporaries
  private tempQuat0 = new THREE.Quaternion();
  private tempQuat1 = new THREE.Quaternion();
  private tempQuat2 = new THREE.Quaternion();
  private tempVec0 = new THREE.Vector3();
  private tempVec1 = new THREE.Vector3();
  /**
   * Human peers drawn where they are now (`predictPeer`) rather than interpolated 65 ms + latency in the past: at
   * racing speed that is 5 m or more, so cars touched where the other car no longer was and missed where it was.
   */
  public predictRemotePlayers = true;
  /**
   * The netcode bench's ablation only (scripts/online/bench-netcode.ts): maps a sender's stamp to the time on this client's
   * clock it was sent at, exactly, in place of the estimators. Unset in the game.
   */
  public timingOracle?: (peerId: string, senderStampMs: number) => number;
  private tempUp = new THREE.Vector3(0, 1, 0);
  private tempRight = new THREE.Vector3();
  private tempForward = new THREE.Vector3();
  private tempMatrix = new THREE.Matrix4();

  /**
   * The clock `update()` is given (requestAnimationFrame's timestamps are `performance.now()`): arrivals, pings and
   * time-outs are read on it. The netcode bench (scripts/online/bench-netcode.ts) gives each client a simulated one.
   */
  private readonly clock: () => number;

  constructor(options: { clock?: () => number } = {}) {
    this.clock = options.clock ?? (typeof performance !== 'undefined' ? () => performance.now() : () => Date.now());
    this.peerIdValue = `peer_${Math.random().toString(36).slice(2, 9)}`;
    this.initTransports();
  }

  /** WebRTC peers whose state channel is open */
  private openPeerCount(): number {
    let openCount = 0;
    for (const entry of this.rtcPeers.values()) {
      if (entry.dc && entry.dc.readyState === 'open') {
        openCount++;
      }
    }
    return openCount;
  }

  private emitStatus(patch: Partial<P2PConnectionStatus>): void {
    this.status = {
      ...this.status,
      ...patch,
      connectedWebRtcPeers: this.openPeerCount(),
    };
    this.onStatusChange?.({ ...this.status });
  }

  /**
   * Notes why this player is out (`status.left`). A reason already showing is not replaced by the same one said again
   * (a kick comes from the host and from the room server), nor by the link closing after it: a kicked or refused
   * guest's connection goes next, which is no news
   */
  private noteLeft(reason: LeftReason): void {
    const showing = this.status.left;
    if (showing && (showing.why === reason.why || reason.why === 'lost_host')) return;
    const left: LeftNotice = { ...reason, id: ++this.leftSeq };
    this.emitStatus({ left });
    this.onLeft?.(left);
  }

  /** The game says why this player is out when only it knows (the graphics context lost, drive-session.ts) */
  public reportLeft(reason: LeftReason): void {
    this.noteLeft(reason);
  }

  /** The player has read why they are out */
  public dismissLeft(): void {
    if (this.status.left) this.emitStatus({ left: undefined });
  }

  /** Race control took this player's car out of the race (a call that is news, not one sent again for the log) */
  private noteStewardCall(msg: Extract<ControlMessage, { type: 'steward' }>): void {
    if (msg.replay || msg.call.kind !== 'removed' || msg.call.peer !== this.localPeerId) return;
    const reason = msg.call.reason;
    this.noteLeft({ why: 'race_control', rule: reason === 'wrong_way' || reason === 'blocking' ? reason : 'other' });
  }

  private initTransports(): void {
    if (typeof window === 'undefined') return;

    if ('BroadcastChannel' in window) {
      try {
        this.channel = new BroadcastChannel('kigali_f1_sim_net_v1');
        this.channel.onmessage = (ev: MessageEvent<NetworkVehiclePacket | ControlEnvelope>) => {
          const data = ev.data as Partial<ControlEnvelope> & Partial<NetworkVehiclePacket>;
          // In a scheduled race only its server counts: another tab's lobby or cars would read as a second host
          if (!data || typeof data !== 'object' || this.inScheduledRace) return;
          if (data.ctl) {
            this.handleEnvelope(data as ControlEnvelope, null);
          } else {
            const pkt = sanitizePacket(data);
            if (pkt && pkt.peerId !== this.localPeerId && this.acceptsRoomAiPacket(pkt) && this.acceptsPeerPacketVehicle(pkt)) {
              this.ingestPacket(pkt, false);
            }
          }
        };
      } catch {
        // BroadcastChannel unavailable in restricted context
      }
    }

    const wsUrl = process.env.NEXT_PUBLIC_SIM_WS_URL;
    if (wsUrl) {
      try {
        this.ws = new WebSocket(wsUrl);
        this.ws.onmessage = (ev) => {
          try {
            if (typeof ev.data !== 'string' || ev.data.length > 16384) return;
            const pkt = sanitizePacket(JSON.parse(ev.data));
            if (pkt && pkt.peerId !== this.localPeerId && this.acceptsRoomAiPacket(pkt)) {
              this.ingestPacket(pkt, false);
            }
          } catch {
            // Ignore malformed WS message
          }
        };
      } catch {
        // Ignore WS connection error
      }
    }
  }

  /**
   * Generates a random 6-character alphanumeric room code.
   */
  public static generateRoomCode(): string {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += chars[Math.floor(Math.random() * chars.length)];
    }
    return code;
  }

  /**
   * Hosts a serverless WebRTC P2P Room using the public PeerJS Cloud Broker (`0.peerjs.com`)
   * and Google Public STUN (`stun:stun.l.google.com:19302`).
   */
  public hostRoom(customCode?: string, password = ''): string {
    if (typeof window === 'undefined' || typeof RTCPeerConnection === 'undefined') {
      return '';
    }
    this.closeSignaling();
    this.setRoomRelay('direct');
    this.becomeHost();
    const picked = customCode ? normalizeRoomCode(customCode) : '';
    const roomCode = CUSTOM_ROOM_CODE_RE.test(picked) ? picked : MultiplayerSyncManager.generateRoomCode();

    this.emitStatus({
      mode: 'room_host',
      roomCode,
      state: 'signaling',
      statusText: tx('game.connection.openingRoom', { code: roomCode }),
      left: undefined,
      passwordRefused: undefined,
      passwordRoom: undefined,
    });
    this.withRoomKey(roomCode, password, (server) => (server ? this.connectHostServer(roomCode, 0) : this.connectHostBroker(roomCode, 0)));
    return roomCode;
  }

  /**
   * Hashes the room's password (room-key.ts), then opens the room with `open` as viaRoomServer does. A password this
   * browser can't hash, or one on a room the public broker pairs (no room server to check it), is an error, not a room
   * open to anyone
   */
  private withRoomKey(roomCode: string, password: string, open: (server: boolean) => void): void {
    this.roomKey = null;
    if (!password) {
      this.viaRoomServer(open);
      return;
    }
    const gen = this.signalGen;
    void roomKeyFor(roomCode, password).then((key) => {
      if (gen !== this.signalGen) return;
      if (!key) {
        this.emitStatus({ state: 'error', roomCode: '', statusText: tx('game.connection.passwordUnsupported') });
        return;
      }
      this.roomKey = key;
      this.viaRoomServer((server) => {
        if (!server) {
          this.emitStatus({ state: 'error', roomCode: '', statusText: tx('game.connection.passwordNeedsServer') });
          return;
        }
        open(server);
      });
    });
  }

  /** `&key=…` for a room socket's address when the room has a password */
  private roomKeyParam(): string {
    return this.roomKey ? `&key=${this.roomKey}` : '';
  }

  /**
   * Runs `open` with whether this site's room server pairs room codes (asked at run time; without an online side it
   * is the public broker, at once). Dropped when another room was opened or this one left meanwhile.
   */
  private viaRoomServer(open: (server: boolean) => void): void {
    this.roomIce = [];
    if (!onlineApiBase) {
      this.signalVia = 'broker';
      open(false);
      return;
    }
    const gen = this.signalGen;
    // Asked again now when the last read got no answer: a room opened later in the session still finds the server
    void getOnlineConfig({ fresh: true }).then((config) => {
      if (gen !== this.signalGen) return;
      this.signalVia = config.rooms ? 'server' : 'broker';
      open(config.rooms);
    });
  }

  /** Host: after losing the room's signalling socket, opens it again after a pause (longer each time) */
  private putRoomBack(ws: WebSocket, roomCode: string, attempt: number, connect: (roomCode: string, attempt: number) => void): void {
    if (this.signalingWs !== ws) return;
    this.closeSignaling();
    this.brokerRetry = setTimeout(() => {
      this.brokerRetry = null;
      connect(roomCode, attempt + 1);
    }, BROKER_RETRY_MS[Math.min(attempt, BROKER_RETRY_MS.length - 1)]);
    if (this.openPeerCount() === 0) {
      this.emitStatus({ state: 'signaling', statusText: tx('game.connection.reconnectingRoom', { code: roomCode }) });
    }
  }

  /** This browser's secret for the rooms it hosts: the room server lets the same host take its room back */
  private hostToken(): string {
    try {
      const saved = sessionStorage.getItem(HOST_TOKEN_KEY);
      if (saved && /^[A-Za-z0-9_-]{8,64}$/.test(saved)) return saved;
    } catch {
      // Storage blocked: a token for this page only
    }
    const bytes = new Uint8Array(18);
    crypto.getRandomValues(bytes);
    const token = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    try {
      sessionStorage.setItem(HOST_TOKEN_KEY, token);
    } catch {
      // Storage blocked
    }
    return token;
  }

  /** Opens a socket on this site's room server, pinging it so it stays open */
  private openRoomServer(path: string): WebSocket {
    this.closeSignaling();
    const url = onlineSocketUrl(path);
    if (!url) throw new Error('No room server');
    const ws = new WebSocket(url);
    // A big room's cars come through it, in binary
    ws.binaryType = 'arraybuffer';
    this.signalingWs = ws;
    this.brokerHeartbeat = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) ws.send('ping');
    }, ROOM_SERVER_PING_MS);
    return ws;
  }

  /**
   * Host: opens the room on this site's room server, and opens it again whenever the socket is lost (a phone's
   * network change, the page in the background), so guests can still find it. `attempt` > 0 is such a reconnect.
   */
  private connectHostServer(roomCode: string, attempt: number): void {
    let ws: WebSocket;
    try {
      ws = this.openRoomServer(`/rooms/${encodeURIComponent(roomCode)}?role=host&token=${this.hostToken()}&v=${PROTOCOL_VERSION}${this.roomKeyParam()}`);
    } catch {
      this.emitStatus({ state: 'error', roomCode: '', statusText: BROKER_UNREACHABLE() });
      return;
    }
    let opened = false;
    let joinRetried = false;
    const reconnect = (code: string, next: number) => this.connectHostServer(code, next);

    ws.onmessage = async (ev) => {
      if (this.signalingWs !== ws) return;
      if (ev.data instanceof ArrayBuffer) {
        this.takeServerStates(ev.data);
        return;
      }
      if (typeof ev.data !== 'string' || ev.data === 'pong') return;
      try {
        const msg = JSON.parse(ev.data);
        if (this.takeRoomServerRelay(msg)) return;
        if (msg.t === 'welcome') {
          // A room server from before room passwords ignores the key and would let anyone in: no room at all instead
          if (this.roomKey && msg.locked !== true) {
            this.closeSignaling();
            this.emitStatus({ state: 'error', roomCode: '', statusText: tx('game.connection.passwordNeedsServer') });
            return;
          }
          opened = true;
          attempt = 0;
          joinRetried = false;
          this.roomIce = sanitizeIceServers(msg.iceServers);
          // Bind our game peerId and current lobby settings on the room server
          this.sendRoomServer({ t: 'join', peerId: this.localPeerId, ...(this.localVehicle ? { vehicle: this.localVehicle } : {}) });
          this.sendRoomServer({ t: 'settings', settings: this.lobbySettings });
          if (this.openPeerCount() === 0) {
            this.emitStatus({ state: 'signaling', statusText: tx('game.connection.roomOpen', { code: roomCode }) });
          }
        } else if (msg.t === 'error' && msg.code === 'car_class_mismatch') {
          const s = sanitizeLobbySettings({ carClass: msg.carClass, vehicle: msg.vehicle });
          this.onRoomCarRule?.({ carClass: s.carClass, vehicle: s.vehicle }, this.lobby?.settings.trackId);
        } else if (msg.t === 'error' && msg.code === 'peer_id_taken') {
          if (!joinRetried) {
            // A replaced host socket can briefly remain listed while closing; retry join once
            joinRetried = true;
            setTimeout(() => {
              if (this.signalingWs === ws && ws.readyState === WebSocket.OPEN) {
                this.sendRoomServer({ t: 'join', peerId: this.localPeerId, ...(this.localVehicle ? { vehicle: this.localVehicle } : {}) });
              }
            }, 50);
          } else {
            this.closeSignaling();
            this.emitStatus({
              state: 'error',
              roomCode: '',
              statusText: tx('game.connection.sessionActive'),
            });
          }
        } else if (msg.t === 'taken') {
          this.closeSignaling();
          this.emitStatus({
            state: 'error',
            roomCode: '',
            statusText: tx('game.connection.roomOpenElsewhere', { code: roomCode }),
          });
        } else if (msg.t === 'signal' && typeof msg.from === 'string' && /^[a-f0-9]{12}$/.test(msg.from)) {
          const remoteId = `${ROOM_GUEST_PREFIX}${msg.from}`;
          if (msg.data?.sdp) {
            const answer = await this.answerOffer(remoteId, msg.data.sdp, remoteId);
            if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'signal', to: msg.from, data: { sdp: answer } }));
          } else if (msg.data?.candidate) {
            const entry = this.rtcPeers.get(remoteId);
            if (entry) await entry.pc.addIceCandidate(new RTCIceCandidate(msg.data.candidate));
          }
        } else if (msg.t === 'qualifying_update' && this.activeQualifying && msg.sessionId === this.activeQualifying.id && Array.isArray(msg.times)) {
          this.mergeQualifyingTimes(msg.times as QualifyingTime[]);
          this.refreshQualifyingTimes();
          this.broadcastLobby();
        } else if (msg.t === 'phase' && msg.phase === 'racing' && this.activeQualifying) {
          // Room server timer expired (DO alarm): merge any valid server times and build the grid from the host's
          // live lobby roster so P2P guests whose signaling WS closed are never dropped and both timers agree
          if (Array.isArray(msg.qualifying)) this.mergeQualifyingTimes(msg.qualifying as QualifyingTime[]);
          this.launchRaceInternal(undefined, undefined, undefined, false);
        }
      } catch {
        // Ignore a malformed message
      }
    };

    ws.onclose = () => {
      if (this.signalingWs !== ws) return; // Closed on purpose: another room, left, or the code was taken
      if (!opened && attempt === 0) {
        this.signalingWs = null;
        this.clearBrokerTimers();
        this.emitStatus({ state: 'error', roomCode: '', statusText: BROKER_UNREACHABLE() });
        return;
      }
      this.putRoomBack(ws, roomCode, attempt, reconnect);
    };
  }

  /**
   * Host: puts the room on the broker, and puts it back whenever the broker drops it (a phone's network change, the
   * page in the background), so guests can still find it. `attempt` > 0 is such a reconnect.
   */
  private connectHostBroker(roomCode: string, attempt: number): void {
    let ws: WebSocket;
    try {
      ws = this.openBroker(`rwanda2026_room_${roomCode}_host`);
    } catch {
      this.emitStatus({ state: 'error', roomCode: '', statusText: BROKER_UNREACHABLE() });
      return;
    }
    let opened = false;
    /**
     * The broker dropped or refused the room after it had been up (or on a reconnect): put it back after a pause. The
     * socket is closed here, not left to the broker: a refused socket it keeps open would be held up by the heartbeat
     * and never retried. The players already in race on peer to peer meanwhile, and keep their status.
     */
    const putBack = () => this.putRoomBack(ws, roomCode, attempt, (code, next) => this.connectHostBroker(code, next));

    ws.onmessage = async (ev) => {
      if (this.signalingWs !== ws) return;
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'OPEN') {
          opened = true;
          attempt = 0;
          if (this.openPeerCount() === 0) {
            this.emitStatus({ state: 'signaling', statusText: tx('game.connection.roomOpen', { code: roomCode }) });
          }
        } else if (msg.type === 'ID-TAKEN') {
          // On a reconnect it is this room's own old socket, which the broker hasn't cleared yet: try again shortly
          if (attempt > 0) {
            putBack();
            return;
          }
          this.closeSignaling();
          this.emitStatus({
            state: 'error',
            roomCode: '',
            statusText: tx('game.connection.roomOpenElsewhere', { code: roomCode }),
          });
        } else if (msg.type === 'ERROR' || msg.type === 'INVALID-KEY') {
          // Refused before the room ever opened: say so. Refused once it had been up: put it back, as after a drop
          if (opened || attempt > 0) {
            putBack();
            return;
          }
          this.closeSignaling();
          this.emitStatus({ state: 'error', roomCode: '', statusText: BROKER_UNREACHABLE() });
        } else if (msg.type === 'OFFER' && msg.src && msg.payload?.sdp) {
          await this.handleBrokerOffer(msg.src, msg.payload.sdp, msg.payload.connectionId);
        } else if (msg.type === 'CANDIDATE' && msg.src && msg.payload?.candidate) {
          const entry = this.rtcPeers.get(msg.src);
          if (entry) {
            await entry.pc.addIceCandidate(new RTCIceCandidate(msg.payload.candidate));
          }
        }
      } catch {
        // Ignore malformed broker message
      }
    };

    ws.onclose = () => {
      if (this.signalingWs !== ws) return; // Closed on purpose: another room, left, or the code was taken
      if (!opened && attempt === 0) {
        this.signalingWs = null;
        this.clearBrokerTimers();
        this.emitStatus({ state: 'error', roomCode: '', statusText: BROKER_UNREACHABLE() });
        return;
      }
      putBack();
    };
  }

  /**
   * Joins an existing 6-character WebRTC P2P Room via the public PeerJS Cloud Broker.
   */
  public joinRoom(rawCode: string, password = ''): void {
    if (typeof window === 'undefined' || typeof RTCPeerConnection === 'undefined') {
      return;
    }
    // A bare code or the invite's LC- form: the same code, and the same password key, as the host's
    const roomCode = normalizeRoomCode(rawCode);
    if (!roomCode) return;

    this.closeSignaling();
    this.becomeGuest();
    this.keepGuestPeerId();
    this.emitStatus({
      mode: 'room_guest',
      roomCode,
      state: 'signaling',
      statusText: tx('game.connection.joiningRoom', { code: roomCode }),
      left: undefined,
      passwordRefused: undefined,
      passwordRoom: undefined,
    });
    this.withRoomKey(roomCode, password, (server) => (server ? this.joinRoomServer(roomCode) : this.joinRoomBroker(roomCode)));
  }

  /**
   * Guest, with no connection open (after becomeGuest): this tab's peer id from the rooms it joined before, or this
   * one kept for next time. A reload is then the same driver to the host, which keeps its car in a race under way for
   * it (`requestRejoin`), as the room server keeps its seat by the guest token
   */
  private keepGuestPeerId(): void {
    try {
      const kept = sessionStorage.getItem(GUEST_PEER_KEY);
      if (kept && KEPT_PEER_RE.test(kept)) this.peerIdValue = kept;
      else sessionStorage.setItem(GUEST_PEER_KEY, this.peerIdValue);
    } catch {
      // No session storage: this page's own id
    }
  }

  /** Guest: makes the connection to the host with both channels and returns the offer to send it */
  private async offerToHost(hostRemoteId: string, connId: string): Promise<RTCSessionDescription | null> {
    const pc = this.createPeerConnection(hostRemoteId, connId);
    const dc = pc.createDataChannel(STATE_CHANNEL, {
      ordered: false,
      maxRetransmits: 0,
    });
    const ctl = pc.createDataChannel(CONTROL_CHANNEL, { ordered: true });
    const entry: WebRtcPeerEntry = { remoteId: hostRemoteId, pc, dc, ctl };
    this.rtcPeers.set(hostRemoteId, entry);
    this.bindDataChannel(hostRemoteId, dc);
    this.bindControlChannel(entry, ctl);

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    return pc.localDescription;
  }

  /**
   * Guest: joins a room through this site's room server, which says at once when nobody hosts the code. The socket
   * stays open once the host answered (a big room's cars go through it): lost, it is opened again (`attempt` > 0),
   * and the connection to the host carries on meanwhile
   */
  private joinRoomServer(roomCode: string, attempt = 0): void {
    if (!this.guestToken) {
      // Kept for this tab (a reload is still the same guest, so a kick holds), not across tabs: two tabs are two guests
      try {
        this.guestToken = sessionStorage.getItem(GUEST_TOKEN_KEY) ?? '';
      } catch {
        // No session storage: a token for this page only
      }
      if (!/^[0-9a-f]{36}$/.test(this.guestToken)) {
        const bytes = new Uint8Array(18);
        crypto.getRandomValues(bytes);
        this.guestToken = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
        try {
          sessionStorage.setItem(GUEST_TOKEN_KEY, this.guestToken);
        } catch {
          // As above
        }
      }
    }
    let ws: WebSocket;
    try {
      ws = this.openRoomServer(`/rooms/${encodeURIComponent(roomCode)}?role=guest&token=${this.guestToken}&v=${PROTOCOL_VERSION}${this.roomKeyParam()}${this.localWatch ? '&watch=1' : ''}`);
    } catch {
      this.emitStatus({ state: 'error', roomCode: '', statusText: BROKER_UNREACHABLE() });
      return;
    }
    /** The host answered: from here the connection is peer to peer, and losing the room server is only a pause */
    let answered = false;
    /** This guest is linked to the host already (a socket opened again): no new offer */
    const linked = () => this.rtcPeers.get(ROOM_HOST_ID)?.dc?.readyState === 'open';
    /** Opened again while linked: a refusal now (the host's own socket being reopened) is retried, not the end */
    const retryLater = () => {
      if (this.signalingWs !== ws) return;
      this.closeSignaling();
      this.brokerRetry = setTimeout(() => {
        this.brokerRetry = null;
        if (linked()) this.joinRoomServer(roomCode, attempt + 1);
      }, BROKER_RETRY_MS[Math.min(attempt, BROKER_RETRY_MS.length - 1)]);
    };
    let joinRetried = false;
    const fail = (statusText: string) => {
      this.closeSignaling();
      this.dropUnansweredPeer(ROOM_HOST_ID);
      this.emitStatus({ state: 'error', roomCode: '', statusText });
    };
    const notFound = () => fail(tx('game.connection.roomNotFound', { code: roomCode }));

    ws.onmessage = async (ev) => {
      if (this.signalingWs !== ws) return;
      if (ev.data instanceof ArrayBuffer) {
        this.takeServerStates(ev.data);
        return;
      }
      if (typeof ev.data !== 'string' || ev.data === 'pong') return;
      try {
        const msg = JSON.parse(ev.data);
        if (this.takeRoomServerRelay(msg)) return;
        if (msg.t === 'welcome') {
          joinRetried = false;
          this.roomIce = sanitizeIceServers(msg.iceServers);
          if (msg.settings && typeof msg.settings === 'object') {
            const s = sanitizeLobbySettings(msg.settings);
            if (isVehicleRestricted(s)) this.onRoomCarRule?.({ carClass: s.carClass, vehicle: s.vehicle }, s.trackId);
          }
          this.sendRoomServer({ t: 'join', peerId: this.localPeerId, ...(this.localVehicle ? { vehicle: this.localVehicle } : {}) });
          if (linked()) {
            // Back on the room server, still linked to the host: nothing to offer
            answered = true;
            attempt = 0;
            return;
          }
          const sdp = await this.offerToHost(ROOM_HOST_ID, ROOM_HOST_ID);
          if (this.signalingWs !== ws) return;
          ws.send(JSON.stringify({ t: 'signal', data: { sdp } }));
          this.joinTimer = setTimeout(() => {
            this.joinTimer = null;
            if (!answered) notFound();
          }, JOIN_TIMEOUT_MS);
        } else if (msg.t === 'error' && msg.code === 'car_class_mismatch') {
          const s = sanitizeLobbySettings({ carClass: msg.carClass, vehicle: msg.vehicle });
          this.onRoomCarRule?.({ carClass: s.carClass, vehicle: s.vehicle }, this.lobby?.settings.trackId);
        } else if (msg.t === 'error' && msg.code === 'peer_id_taken') {
          if (!joinRetried) {
            // Room server relays signal by socket id regardless of join, so only the peerId binding needs retrying
            joinRetried = true;
            setTimeout(() => {
              if (this.signalingWs === ws && ws.readyState === WebSocket.OPEN) {
                this.sendRoomServer({ t: 'join', peerId: this.localPeerId, ...(this.localVehicle ? { vehicle: this.localVehicle } : {}) });
              }
            }, 50);
          } else {
            fail(tx('game.connection.playerIdTaken'));
          }
        } else if (msg.t === 'kicked') {
          this.leaveForKick();
        } else if ((msg.t === 'nohost' || msg.t === 'full') && linked()) {
          retryLater();
        } else if (msg.t === 'nohost') {
          notFound();
        } else if (msg.t === 'full') {
          fail(tx('game.connection.roomFull', { code: roomCode }));
        } else if (msg.t === 'password') {
          const wrong = msg.wrong === true;
          this.closeSignaling();
          this.dropUnansweredPeer(ROOM_HOST_ID);
          this.emitStatus({
            state: 'error',
            roomCode: '',
            statusText: roomPasswordRefusalText(wrong, roomCode),
            passwordRefused: wrong ? 'wrong' : 'needed',
            passwordRoom: roomCode,
          });
        } else if (msg.t === 'signal' && msg.data?.sdp) {
          const entry = this.rtcPeers.get(ROOM_HOST_ID);
          if (entry) {
            answered = true;
            if (this.joinTimer !== null) clearTimeout(this.joinTimer);
            this.joinTimer = null;
            await entry.pc.setRemoteDescription(new RTCSessionDescription(msg.data.sdp));
          }
        } else if (msg.t === 'signal' && msg.data?.candidate) {
          const entry = this.rtcPeers.get(ROOM_HOST_ID);
          if (entry) await entry.pc.addIceCandidate(new RTCIceCandidate(msg.data.candidate));
        }
      } catch {
        // Ignore a malformed message
      }
    };

    ws.onclose = () => {
      if (this.signalingWs !== ws) return; // Closed on purpose
      if (answered && linked()) {
        retryLater();
        return;
      }
      this.signalingWs = null;
      this.clearBrokerTimers();
      if (!answered) fail(BROKER_UNREACHABLE());
    };
  }

  /** Guest: joins a room through the public PeerJS broker */
  private joinRoomBroker(roomCode: string): void {
    const guestBrokerId = `rwanda2026_room_${roomCode}_guest_${Math.random().toString(36).slice(2, 7)}`;
    const hostBrokerId = `rwanda2026_room_${roomCode}_host`;
    const connId = `dc_${Math.random().toString(36).slice(2, 9)}`;

    let ws: WebSocket;
    try {
      ws = this.openBroker(guestBrokerId);
    } catch {
      this.emitStatus({ state: 'error', roomCode: '', statusText: BROKER_UNREACHABLE() });
      return;
    }
    /** The host answered: from here the connection is peer to peer, and losing the broker no longer matters */
    let answered = false;
    const fail = (statusText: string) => {
      this.closeSignaling();
      this.dropUnansweredPeer(hostBrokerId);
      this.emitStatus({ state: 'error', roomCode: '', statusText });
    };
    const notFound = () =>
      fail(tx('game.connection.roomNotFound', { code: roomCode }));

    ws.onmessage = async (ev) => {
      if (this.signalingWs !== ws) return;
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'OPEN') {
          const sdp = await this.offerToHost(hostBrokerId, connId);
          if (this.signalingWs !== ws) return;

          ws.send(
            JSON.stringify({
              type: 'OFFER',
              dst: hostBrokerId,
              payload: {
                sdp,
                type: 'data',
                connectionId: connId,
                // The broker now drops an offer without the PeerJS client's `label` and `serialization`, and hangs up
                // on the sender (seen 2026-11-08): with them it is passed on. The host ignores them.
                label: connId,
                reliable: false,
                serialization: 'binary',
              },
            })
          );
          this.joinTimer = setTimeout(() => {
            this.joinTimer = null;
            if (!answered) notFound();
          }, JOIN_TIMEOUT_MS);
        } else if (msg.type === 'EXPIRE' && msg.src === hostBrokerId) {
          // The broker couldn't deliver the offer: no host with this code
          if (!answered) notFound();
        } else if (msg.type === 'ID-TAKEN' || msg.type === 'ERROR' || msg.type === 'INVALID-KEY') {
          // Once the host has answered the broker no longer matters: a late error must not close the working link
          if (!answered) fail(BROKER_UNREACHABLE());
        } else if (msg.type === 'ANSWER' && msg.src && msg.payload?.sdp) {
          const entry = this.rtcPeers.get(msg.src);
          if (entry) {
            answered = true;
            if (this.joinTimer !== null) clearTimeout(this.joinTimer);
            this.joinTimer = null;
            await entry.pc.setRemoteDescription(
              new RTCSessionDescription(msg.payload.sdp)
            );
          }
        } else if (msg.type === 'CANDIDATE' && msg.src && msg.payload?.candidate) {
          const entry = this.rtcPeers.get(msg.src);
          if (entry) {
            await entry.pc.addIceCandidate(
              new RTCIceCandidate(msg.payload.candidate)
            );
          }
        }
      } catch {
        // Ignore signaling parse error
      }
    };

    ws.onclose = () => {
      if (this.signalingWs !== ws) return; // Closed on purpose
      this.signalingWs = null;
      this.clearBrokerTimers();
      if (!answered) fail(BROKER_UNREACHABLE());
    };
  }

  /** Opens this client's socket on the public broker as `brokerId`, pinging it so the broker keeps it */
  private openBroker(brokerId: string): WebSocket {
    this.closeSignaling();
    const token = Math.random().toString(36).slice(2, 10);
    const ws = new WebSocket(`${BROKER_URL}&id=${encodeURIComponent(brokerId)}&token=${encodeURIComponent(token)}`);
    this.signalingWs = ws;
    this.brokerHeartbeat = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) ws.send(BROKER_HEARTBEAT);
    }, BROKER_HEARTBEAT_MS);
    return ws;
  }

  private clearBrokerTimers(): void {
    if (this.brokerHeartbeat !== null) clearInterval(this.brokerHeartbeat);
    if (this.brokerRetry !== null) clearTimeout(this.brokerRetry);
    if (this.joinTimer !== null) clearTimeout(this.joinTimer);
    this.brokerHeartbeat = null;
    this.brokerRetry = null;
    this.joinTimer = null;
  }

  /** Guest: closes the connection it offered to a host that never answered */
  private dropUnansweredPeer(remoteId: string): void {
    const entry = this.rtcPeers.get(remoteId);
    if (!entry) return;
    this.rtcPeers.delete(remoteId);
    entry.pc.onconnectionstatechange = null;
    if (entry.dc) entry.dc.onclose = null;
    if (entry.ctl) entry.ctl.onclose = null;
    try {
      entry.dc?.close();
      entry.ctl?.close();
      entry.pc.close();
    } catch {
      // Ignore close error
    }
  }

  /** Host: takes a guest's offer and returns the answer to send back */
  private async answerOffer(
    remoteId: string,
    sdp: RTCSessionDescriptionInit,
    connectionId: string
  ): Promise<RTCSessionDescription | null> {
    const pc = this.createPeerConnection(remoteId, connectionId);
    const entry: WebRtcPeerEntry = { remoteId, pc, dc: null };
    this.rtcPeers.set(remoteId, entry);
    pc.ondatachannel = (ev) => this.acceptChannel(entry, ev.channel);

    await pc.setRemoteDescription(new RTCSessionDescription(sdp));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    return pc.localDescription;
  }

  private async handleBrokerOffer(
    remoteId: string,
    sdp: RTCSessionDescriptionInit,
    connectionId: string
  ): Promise<void> {
    const localDescription = await this.answerOffer(remoteId, sdp, connectionId);

    if (this.signalingWs && this.signalingWs.readyState === WebSocket.OPEN) {
      this.signalingWs.send(
        JSON.stringify({
          type: 'ANSWER',
          dst: remoteId,
          payload: {
            sdp: localDescription,
            type: 'data',
            connectionId,
          },
        })
      );
    }
  }

  private createPeerConnection(
    remoteId: string,
    connectionId: string
  ): RTCPeerConnection {
    const pc = new RTCPeerConnection({ iceServers: iceServers(this.roomIce) });

    pc.onicecandidate = (ev) => {
      const ws = this.signalingWs;
      if (!ev.candidate || !ws || ws.readyState !== WebSocket.OPEN) return;
      if (this.signalVia === 'server') {
        // The host names the guest; a guest's only peer is the host
        const guest = remoteId.startsWith(ROOM_GUEST_PREFIX) ? remoteId.slice(ROOM_GUEST_PREFIX.length) : undefined;
        const data = { candidate: ev.candidate };
        ws.send(JSON.stringify(guest ? { t: 'signal', to: guest, data } : { t: 'signal', data }));
        return;
      }
      ws.send(
        JSON.stringify({
          type: 'CANDIDATE',
          dst: remoteId,
          payload: {
            candidate: ev.candidate,
            type: 'data',
            connectionId,
          },
        })
      );
    };

    // `disconnected` is often a short ICE blip that recovers by itself (same pc, same channels): give it a grace
    // period before giving up on the peer, rather than dropping it on the first wobble
    let graceTimer: ReturnType<typeof setTimeout> | null = null;
    const clearGrace = () => {
      if (graceTimer !== null) clearTimeout(graceTimer);
      graceTimer = null;
    };
    const lose = () => {
      clearGrace();
      const entry = this.rtcPeers.get(remoteId);
      if (!entry || entry.pc !== pc) return;
      const neverOpened = !entry.dc || entry.dc.readyState !== 'open';
      this.losePeer(entry, pc.connectionState === 'failed' && neverOpened);
    };
    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      if (state === 'connected') {
        clearGrace();
        const entry = this.rtcPeers.get(remoteId);
        if (entry && entry.pc === pc) void this.probeTurnRelay(entry);
      } else if (state === 'failed' || state === 'closed') lose();
      else if (state === 'disconnected' && graceTimer === null) {
        graceTimer = setTimeout(() => {
          graceTimer = null;
          if (pc.connectionState === 'disconnected') lose();
        }, DISCONNECT_GRACE_MS);
      }
    };

    return pc;
  }

  /** Detects whether a connected WebRTC peer uses a TURN relay candidate pair so state traffic throttles from 60 Hz to 20 Hz */
  private async probeTurnRelay(entry: WebRtcPeerEntry): Promise<void> {
    if (typeof entry.pc.getStats !== 'function') return;
    try {
      const stats = await entry.pc.getStats();
      if (this.rtcPeers.get(entry.remoteId) !== entry) return;
      const candidates = new Map<string, string>();
      let selected: { localId?: string; remoteId?: string } | null = null;
      stats.forEach((report: Record<string, unknown>) => {
        if (report.type === 'local-candidate' || report.type === 'remote-candidate') {
          if (typeof report.id === 'string' && typeof report.candidateType === 'string') {
            candidates.set(report.id, report.candidateType);
          }
        } else if (report.type === 'candidate-pair' && (report.nominated === true || report.selected === true || report.state === 'succeeded')) {
          if (!selected || report.nominated === true || report.selected === true) {
            selected = {
              localId: typeof report.localCandidateId === 'string' ? report.localCandidateId : undefined,
              remoteId: typeof report.remoteCandidateId === 'string' ? report.remoteCandidateId : undefined,
            };
          }
        }
      });
      if (!selected) return;
      const pair = selected as { localId?: string; remoteId?: string };
      const localType = pair.localId ? candidates.get(pair.localId) : undefined;
      const remoteType = pair.remoteId ? candidates.get(pair.remoteId) : undefined;
      entry.viaTurn = localType === 'relay' || remoteType === 'relay';
    } catch {
      // Ignore stats failure on restricted browsers
    }
  }

  /**
   * The one way a WebRTC peer goes, whichever noticed first: its state channel closing, or the connection failing or
   * staying disconnected past the grace period (they come in either order). Forgets it, closes the whole connection,
   * drops its lobby member, then says what that leaves. `strictNat`: it failed without ever opening.
   */
  private losePeer(entry: WebRtcPeerEntry, strictNat = false): void {
    if (this.rtcPeers.get(entry.remoteId) !== entry) return;
    this.rtcPeers.delete(entry.remoteId);
    if (this.manualPendingPc === entry.pc) this.manualPendingPc = null;
    // Silenced first: the closes below must not report the loss a second time
    entry.pc.onconnectionstatechange = null;
    if (entry.dc) entry.dc.onclose = null;
    if (entry.ctl) entry.ctl.onclose = null;
    try {
      entry.dc?.close();
      entry.ctl?.close();
      entry.pc.close();
    } catch {
      // Ignore close error
    }
    // Remembered (a kick has dropped it already): the same driver back, from a reloaded page too, is a race director
    // and ready again, and finds its car in a race under way
    if (entry.gamePeerId) this.lapseMember(entry.gamePeerId);
    this.emitPeersStatus(strictNat);
  }

  /** The connection status once a peer has gone, from what is still open */
  private emitPeersStatus(strictNat: boolean): void {
    const open = this.openPeerCount();
    if (open > 0) {
      this.emitStatus({ state: 'connected', statusText: tx('game.connection.connectedPlayers', { count: open }) });
    } else if (strictNat) {
      this.emitStatus({
        state: 'error',
        statusText: hasRelay(iceServers(this.roomIce))
          ? tx('game.connection.peerFailed')
          : tx('game.connection.peerBlocked'),
      });
    } else if (!this.isHost) {
      // A guest's one connection is to its host, and nothing dials it again: say so rather than wait forever
      this.emitStatus({ state: 'error', statusText: tx('game.connection.lostHost') });
      this.noteLeft({ why: 'lost_host' });
    } else if (this.status.mode === 'room_host') {
      const code = this.status.roomCode;
      const up = this.signalingWs !== null && this.signalingWs.readyState === WebSocket.OPEN;
      this.emitStatus({ state: 'signaling', statusText: up ? tx('game.connection.roomOpen', { code }) : tx('game.connection.reconnectingRoom', { code }) });
    } else if (this.status.mode === 'local') {
      this.emitStatus({ state: 'connected', statusText: tx('game.connection.hostingTabs') });
    } else {
      this.emitStatus({ state: 'signaling', statusText: tx('game.connection.playerLeft') });
    }
  }

  /** Host side: a guest opened a channel (state or control, by label) */
  private acceptChannel(entry: WebRtcPeerEntry, channel: RTCDataChannel): void {
    if (channel.label === CONTROL_CHANNEL) {
      entry.ctl = channel;
      this.bindControlChannel(entry, channel);
    } else {
      entry.dc = channel;
      this.bindDataChannel(entry.remoteId, channel);
    }
  }

  private bindControlChannel(entry: WebRtcPeerEntry, ctl: RTCDataChannel): void {
    ctl.onopen = () => {
      // Introduce ourselves; the host answers with the lobby, a guest starts pinging
      this.sendControl(this.helloMessage());
      if (this.isHost) this.broadcastLobby();
    };
    ctl.onmessage = (ev) => {
      if (typeof ev.data !== 'string' || ev.data.length > 65536) return;
      try {
        const env = JSON.parse(ev.data) as ControlEnvelope;
        if (!env || typeof env.from !== 'string') return;
        // The host holds each guest to the id it first spoke with, so no guest can speak as another (or as the host)
        if (this.isHost && (entry.refused || !this.bindGuest(entry, env.from) || !this.withinRate(entry, 'control'))) return;
        this.handleEnvelope(env, entry);
      } catch {
        // Ignore malformed control message
      }
    };
  }

  /**
   * Host: ties a guest connection to the game peer id it claims. The first claim binds it, unless the id is the host's
   * own or another connection's; later messages must repeat it. False: drop the message.
   */
  private bindGuest(entry: WebRtcPeerEntry, claimedId: string): boolean {
    if (entry.gamePeerId !== undefined) return entry.gamePeerId === claimedId;
    // An AI driver's reserved id is the host's alone: no guest speaks or sends a car under it
    if (!PEER_ID_RE.test(claimedId) || claimedId === this.localPeerId || isRoomAiId(claimedId)) return false;
    for (const other of this.rtcPeers.values()) {
      if (other !== entry && other.gamePeerId === claimedId) return false;
    }
    entry.gamePeerId = claimedId;
    return true;
  }

  /** Host: counts a guest's message against its per-second budget; false once the guest is flooding */
  private withinRate(entry: WebRtcPeerEntry, kind: 'state' | 'control'): boolean {
    const now = this.clock();
    const r = (entry.rate ??= { windowStartMs: now, state: 0, control: 0 });
    if (now - r.windowStartMs >= 1000) {
      r.windowStartMs = now;
      r.state = 0;
      r.control = 0;
    }
    r[kind]++;
    return r[kind] <= (kind === 'state' ? MAX_STATE_PACKETS_PER_S : MAX_CONTROL_MESSAGES_PER_S);
  }

  private bindDataChannel(remoteId: string, dc: RTCDataChannel): void {
    dc.binaryType = 'arraybuffer';
    dc.onopen = () => {
      this.emitStatus({
        state: 'connected',
        statusText: tx('game.connection.connected'),
      });
    };
    dc.onclose = () => {
      const entry = this.rtcPeers.get(remoteId);
      if (entry && entry.dc === dc) this.losePeer(entry);
    };
    dc.onmessage = (ev) => {
      // Binary only: text is an older version's state, and its sender was refused at its hello
      if (!(ev.data instanceof ArrayBuffer) || ev.data.byteLength > MAX_BUNDLE_BYTES) return;
      // A guest sends its own car, one packet at a time: a bundle is a relay's, which a guest never is
      if (this.isHost && isBundle(ev.data)) return;
      for (const bytes of statePacketsOf(ev.data)) this.takePeerState(remoteId, bytes);
    };
  }

  /** A car state that came over WebRTC: the host's relay to a guest (in a bundle), or a guest's own to the host */
  private takePeerState(remoteId: string, bytes: Uint8Array): void {
    const decoded = decodeState(bytes, this.stateInfo);
    if (!decoded.ok) return;
    const pkt = sanitizePacket(decoded.packet);
    if (!pkt || pkt.peerId === this.localPeerId || !this.acceptsRoomAiPacket(pkt)) return;
    let from: WebRtcPeerEntry | undefined;
    if (this.isHost) {
      // A guest may only send its own car, and not too often
      from = this.rtcPeers.get(remoteId);
      if (!from || from.refused || !this.bindGuest(from, pkt.peerId) || !this.withinRate(from, 'state')) return;
    }
    // Enforce the lobby/race car-class or spec-vehicle lock on incoming state packets (and never relay mismatched cars)
    if (!this.acceptsPeerPacketVehicle(pkt)) {
      this.peers.delete(pkt.peerId);
      return;
    }
    // Only now that the sender is known to speak for this car are its name and colour taken
    if (decoded.info) this.stateInfo.set(pkt.peerId, decoded.info);
    this.ingestPacket(pkt, false);
    // The host passes every guest's state on to the other guests (star topology: guests only connect to it), in the
    // tick's bundles. The cleaned packet goes on, never the raw bytes, with its slow fields when it carried them
    if (from) {
      from.p2pStateMs = this.clock();
      this.p2pRelay.put(from, pkt, decoded.info !== undefined);
    }
  }

  /**
   * Car states a server passed on (the race server, or a big room's server): a bundle, each car checked as from a
   * peer, then held for the next frame (`serverInbox`). A big room's host also hands them to guests whose socket is down
   */
  private takeServerStates(data: ArrayBuffer): void {
    if (data.byteLength > MAX_BUNDLE_BYTES) return;
    const passOn = this.isHost && this.p2pFallbackGuests();
    for (const bytes of statePacketsOf(data)) {
      const decoded = decodeState(bytes, this.stateInfo);
      if (!decoded.ok) continue;
      const pkt = sanitizePacket(decoded.packet);
      if (!pkt || pkt.peerId === this.localPeerId || !this.acceptsRoomAiPacket(pkt)) continue;
      if (!this.acceptsPeerPacketVehicle(pkt)) {
        this.peers.delete(pkt.peerId);
        continue;
      }
      if (decoded.info) this.stateInfo.set(pkt.peerId, decoded.info);
      const waiting = this.serverInbox.get(pkt.peerId);
      if (!waiting) this.serverInbox.set(pkt.peerId, { pkt, atMs: this.clock(), merged: 0 });
      else if (pkt.timestampMs >= waiting.pkt.timestampMs) {
        // The one it replaces was received: one the car's buffer would have taken counts as such
        const taken = this.peers.get(pkt.peerId)?.lastSenderTimestampMs ?? -Infinity;
        const merged = pkt.timestampMs > waiting.pkt.timestampMs && waiting.pkt.timestampMs > taken ? 1 : 0;
        this.serverInbox.set(pkt.peerId, { pkt, atMs: this.clock(), merged: waiting.merged + merged });
      } else if (
        waiting.pkt.timestampMs - pkt.timestampMs > CLOCK_OFFSET_SNAP_MS &&
        typeof pkt.seq === 'number' &&
        Number.isFinite(pkt.seq) &&
        pkt.seq <= CLOCK_RESTART_MAX_SEQ &&
        pkt.seq < (waiting.pkt.seq ?? 0)
      ) {
        // Single-frame reload overlap: a reloaded guest's clock and seq restarted near 0 under the same peerId
        this.serverInbox.set(pkt.peerId, { pkt, atMs: this.clock(), merged: 0 });
      }
      if (passOn) this.p2pRelay.put('server', pkt, decoded.info !== undefined);
    }
  }

  /**
   * A message of the room server's about how the cars go (true: it was one): the room went past 8 cars or back
   * (`{ t: "relay", mode }`, also in its welcome), or a ping or pong it passed on in a server-relayed room
   */
  private takeRoomServerRelay(msg: Record<string, unknown> | null): boolean {
    if (!msg || typeof msg !== 'object') return false;
    if (msg.t === 'relay' || msg.t === 'welcome') {
      if (msg.relay === 'server' || msg.relay === 'direct') this.setRoomRelay(msg.relay);
      else if (msg.mode === 'server' || msg.mode === 'direct') this.setRoomRelay(msg.mode);
      return msg.t === 'relay';
    }
    if (msg.ctl !== undefined && typeof msg.from === 'string') {
      // Only the clock's pings and pongs come this way: the lobby, the start and race control stay on the host's link
      const type = (msg.ctl as { type?: unknown } | null)?.type;
      if (type === 'ping' || type === 'pong') this.handleEnvelope(msg as unknown as ControlEnvelope, null);
      return true;
    }
    return false;
  }

  /** The room's state path changed: the send rate follows at once, and the delays are measured afresh on the new path */
  private setRoomRelay(mode: 'direct' | 'server'): void {
    if (mode === this.roomRelay) return;
    this.roomRelay = mode;
    this.rttSamples.clear();
    this.nextSendDueMs = -Infinity;
    this.nextBotSendDueMs = -Infinity;
    this.nextRelayDueMs = -Infinity;
  }

  /** True while this player's car goes through a big room's server (its socket open), not over WebRTC */
  private stateViaServer(): boolean {
    return (
      this.roomRelay === 'server' &&
      this.signalVia === 'server' &&
      !this.inScheduledRace &&
      (this.status.mode === 'room_host' || this.status.mode === 'room_guest') &&
      this.signalingWs?.readyState === WebSocket.OPEN
    );
  }

  /** Host: a guest whose state came over WebRTC lately, in a server-relayed room (its socket is down for now) */
  private isP2pFallback(entry: WebRtcPeerEntry, nowMs: number): boolean {
    if (this.roomRelay !== 'server') return false;
    // A spectator: the room server never sends it the cars (it costs nothing there), the host does
    if (entry.gamePeerId && this.members.get(entry.gamePeerId)?.spectator) return true;
    return entry.p2pStateMs !== undefined && nowMs - entry.p2pStateMs < P2P_FALLBACK_MS;
  }

  /** Host: how late a guest sees the room (ms): a spectator who is not a race director, when the room has a delay */
  private watchDelayOf(entry: WebRtcPeerEntry): number {
    const delayS = this.lobbySettings.watchDelayS ?? 0;
    if (delayS <= 0 || this.inScheduledRace || !entry.gamePeerId) return 0;
    const m = this.members.get(entry.gamePeerId);
    return m?.spectator && !m.director ? delayS * 1000 : 0;
  }

  private queueWatch(entry: WebRtcPeerEntry, item: { atMs: number; ctl?: string; dc?: ArrayBuffer }): void {
    let q = this.watchQueues.get(entry);
    if (!q) {
      q = [];
      this.watchQueues.set(entry, q);
    }
    q.push(item);
    if (q.length > WATCH_QUEUE_MAX) q.splice(0, q.length - WATCH_QUEUE_MAX);
  }

  /**
   * Host: sends each late spectator what is now its delay old, in order. The delay is the room's now, so a shorter
   * one catches up at once, and a spectator made race director (or the delay turned off) gets the rest straight away
   */
  private flushWatchQueues(now: number): void {
    for (const [entry, q] of this.watchQueues) {
      if (this.rtcPeers.get(entry.remoteId) !== entry || entry.refused) {
        this.watchQueues.delete(entry);
        continue;
      }
      const delayMs = this.watchDelayOf(entry);
      let n = 0;
      while (n < q.length && now - q[n].atMs >= delayMs) {
        const item = q[n++];
        try {
          if (item.ctl !== undefined && entry.ctl?.readyState === 'open') entry.ctl.send(item.ctl);
          else if (item.dc !== undefined && entry.dc?.readyState === 'open') entry.dc.send(item.dc);
        } catch {
          // Ignore send failure
        }
      }
      if (n > 0) q.splice(0, n);
      if (q.length === 0) this.watchQueues.delete(entry);
    }
  }

  /** Host: any guest on the WebRTC fallback just now */
  private p2pFallbackGuests(): boolean {
    if (this.roomRelay !== 'server') return false;
    const now = this.clock();
    for (const entry of this.rtcPeers.values()) if (!entry.refused && this.isP2pFallback(entry, now)) return true;
    return false;
  }

  /**
   * Host: the tick's bundles, one to each guest over WebRTC: every other car (its own and its AI cars, the guests').
   * In a room relayed by its server only a guest on the fallback gets them all; the others get just the cars that
   * came over WebRTC (the server has the rest)
   */
  private flushP2pRelay(): void {
    const now = this.clock();
    const server = this.roomRelay === 'server';
    const turnIntervalMs = 1000 / Math.max(1, Math.min(this.stateSendHz, this.raceServerStateSendHz));
    const receivers = [...this.rtcPeers.values()].filter((e) => {
      if (e.refused || e.dc?.readyState !== 'open') return false;
      if (e.viaTurn === true && now - (e.lastTurnSendMs ?? -Infinity) < turnIntervalMs - 4) return false;
      return true;
    });
    const sentTurn = new Set<WebRtcPeerEntry>();
    this.p2pRelay.flush<WebRtcPeerEntry>(
      receivers,
      (to, bundle) => {
        if (to.viaTurn === true) sentTurn.add(to);
        if (this.watchDelayOf(to) > 0) {
          this.queueWatch(to, { atMs: now, dc: bundle });
          return;
        }
        try {
          to.dc?.send(bundle);
        } catch {
          // Ignore DataChannel send failure
        }
      },
      (to, from) => to !== from && (!server || this.isP2pFallback(to, now) || typeof from !== 'string'),
    );
    for (const peer of sentTurn) peer.lastTurnSendMs = now;
  }

  /** Host: forwards a guest's control message to every other guest (only to `toPeerId` when it is addressed) */
  private relay(serialized: string, fromRemoteId: string, toPeerId?: string): void {
    for (const entry of this.rtcPeers.values()) {
      if (entry.remoteId === fromRemoteId || entry.refused) continue;
      if (toPeerId !== undefined && entry.gamePeerId !== toPeerId) continue;
      if (entry.ctl && entry.ctl.readyState === 'open') {
        try {
          entry.ctl.send(serialized);
        } catch {
          // Ignore relay send failure
        }
      }
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Lobby, race start and clock sync (control channel + BroadcastChannel for same-browser tabs)
  // ---------------------------------------------------------------------------------------------

  /** This game's physics revision: players on another one can't race together */
  private simVersion(): number {
    return carPhysicsVersion('lc26');
  }

  private helloMessage(): ControlMessage {
    return {
      type: 'hello',
      ...this.identity,
      vehicle: this.localVehicle,
      trackId: this.localTrackId,
      proto: PROTOCOL_VERSION,
      sim: this.simVersion(),
      ai: true,
      aiMax: MAX_ROOM_AI,
      timed: true,
      ...(this.localWatch ? { watch: true as const } : {}),
    };
  }

  /** Host: a guest on another version of the game is told so on its own channel, then let go */
  private refuseVersion(from: string, via: WebRtcPeerEntry | null): void {
    this.dropMember(from);
    if (via && !via.refused) {
      // Told on its own channel; then nothing more goes to it, and the connection is closed once that is out
      via.refused = true;
      try {
        via.ctl?.send(JSON.stringify({ ctl: { type: 'refuse', reason: 'version' }, from: this.localPeerId, to: from }));
      } catch {
        // Closed meanwhile
      }
      const refused = via;
      setTimeout(() => this.losePeer(refused), REFUSED_CLOSE_MS);
    }
  }

  /** Host: the AI drivers this room runs now (its setting, held to this device's cap; none in an open race) */
  private roomAiCount(): number {
    if (this.inScheduledRace) return 0;
    // The players take the grid's places first: AI cars only fill what is left
    const free = maxCarsOn(this.lobbySettings.trackId) - 1 - this.members.size;
    return Math.max(0, Math.min(this.lobbySettings.aiDrivers ?? 0, this.roomAiCap, MAX_ROOM_AI, free));
  }

  /** Host: the AI drivers the room runs: the setting's, or the race's in progress when that has more */
  private aiInRoom(): number {
    return Math.max(this.roomAiCount(), this.activeRace && this.raceAi ? this.raceAi.length : 0);
  }

  /**
   * Host: the AI drivers the lobby lists: the race's while one runs (as it started), else the setting's, named against
   * the players in the lobby now
   */
  private lobbyAi(): RoomAiDriver[] {
    if (this.activeRace && this.raceAi) return this.raceAi;
    if (this.inScheduledRace) return [];
    return roomAiRoster(this.roomAiCount(), this.lobbyPlayers(), this.lobbySettings.vehicle ?? this.localVehicle, {
      cap: this.roomAiCap,
      hostLiveryId: this.roomAiHostLivery?.() ?? null,
    });
  }

  /** Host: an AI car of the race in progress is out (wrecked): the lobby says so, so guests show it retired */
  public setRoomAiOut(id: string): void {
    const car = this.raceAi?.find((a) => a.id === id);
    if (!this.isHost || !car || car.out) return;
    car.out = true;
    this.broadcastLobby();
  }

  /**
   * Host: the AI drivers' qualifying laps for the session in progress (ms; made from a reference lap, room-ai.ts).
   * The room server's merge never touches them: it takes members' laps only
   */
  public setRoomAiQualifying(sessionId: string, times: ReadonlyMap<string, number>): void {
    if (!this.isHost || this.activeQualifying?.id !== sessionId) return;
    const ids = this.roomAiIds();
    let changed = false;
    for (const [id, ms] of times) {
      if (!ids.has(id) || !Number.isFinite(ms) || ms < MIN_QUALIFYING_LAP_MS || ms > 1e7) continue;
      this.qualifyingLaps.set(id, Math.round(ms));
      changed = true;
    }
    if (!changed) return;
    this.refreshQualifyingTimes();
    this.broadcastLobby();
  }

  /** Guest: the host took this player out of the room: out, and told why */
  private leaveForKick(): void {
    this.closeSignaling();
    this.becomeGuest();
    this.emitStatus({ state: 'error', roomCode: '', statusText: tx('game.connection.kickedByHost') });
    this.noteLeft({ why: 'kicked' });
    this.onKicked?.();
  }

  /**
   * A private room's host: takes a guest out of the room at once. It is told so on its own channel, the link is
   * closed once that is out, and the room server keeps it from coming back while the room lasts
   */
  public kickPeer(peerId: string): boolean {
    if (!this.isHost || peerId === this.localPeerId || !this.members.has(peerId)) return false;
    for (const entry of this.rtcPeers.values()) {
      if (entry.gamePeerId !== peerId || entry.refused) continue;
      entry.refused = true;
      try {
        entry.ctl?.send(JSON.stringify({ ctl: { type: 'refuse', reason: 'kicked' }, from: this.localPeerId, to: peerId }));
      } catch {
        // Closed meanwhile
      }
      setTimeout(() => this.losePeer(entry), REFUSED_CLOSE_MS);
    }
    this.peers.delete(peerId);
    // Off everyone's road at once: its state not yet passed on goes no further
    this.p2pRelay.drop(peerId);
    this.dropMember(peerId);
    this.sendRoomServer({ t: 'kick', peerId });
    return true;
  }

  /** Guest: the host runs another version of the game: out of the room, and told why */
  private leaveForVersion(): void {
    this.closeSignaling();
    this.becomeGuest();
    this.emitStatus({ state: 'error', roomCode: '', statusText: VERSION_MISMATCH() });
    this.noteLeft({ why: 'version' });
  }

  /** Active vehicle/class restriction for the current room or race, or null when unrestricted / offline */
  private activeVehicleRule(): VehicleRule | null {
    const src = this.isHost ? (this.activeRace ?? this.lobbySettings) : (this.activeRace ?? this.lobby?.settings ?? null);
    if (!src || !isVehicleRestricted(src)) return null;
    return { carClass: src.carClass, vehicle: src.vehicle };
  }

  /**
   * A car under an AI driver's reserved id is taken only on a guest, and only one its host's lobby lists (the host's
   * own are local: one from the network is a guest's forgery). Every other car passes
   */
  private acceptsRoomAiPacket(pkt: NetworkVehiclePacket): boolean {
    if (!isRoomAiId(pkt.peerId)) return true;
    // Only in the race this guest follows: never in the room's practice or qualifying, whatever arrives
    return !this.isHost && this.activeRace !== null && this.roomAiIds().has(pkt.peerId);
  }

  /** The AI drivers' ids in this room: the host's own roster, or the host's lobby's list on a guest */
  public roomAiIds(): Set<string> {
    return new Set((this.isHost ? this.lobbyAi() : (this.lobby?.ai ?? [])).map((a) => a.id));
  }

  /** True when a remote state packet's car matches the active class/spec rule (mismatched cars cannot broadcast in) */
  private acceptsPeerPacketVehicle(pkt: NetworkVehiclePacket): boolean {
    const rule = this.activeVehicleRule();
    if (!rule) return true;
    const knownVehicle =
      pkt.vehicle ??
      this.members.get(pkt.peerId)?.vehicle ??
      this.lobby?.players.find((p) => p.peerId === pkt.peerId)?.vehicle ??
      this.lobby?.ai?.find((a) => a.id === pkt.peerId)?.vehicle;
    if (knownVehicle === undefined) {
      // Spec race/room (single fixed vehicle): coerce omitted legacy vehicle field to the spec car rather than AMR/F1
      if (rule.vehicle !== undefined) {
        pkt.vehicle = rule.vehicle;
        return true;
      }
      return false;
    }
    return isVehicleAllowed(knownVehicle, rule, { allowUnspecified: false });
  }

  /** True when a peer's registered car satisfies the host's active class/spec rule */
  private isPeerVehicleAllowed(peerId: string): boolean {
    const rule = this.lobbySettings;
    if (!isVehicleRestricted(rule)) return true;
    const vehicle = peerId === this.localPeerId ? this.localVehicle : this.members.get(peerId)?.vehicle;
    return isVehicleAllowed(vehicle, rule, { allowUnspecified: true });
  }

  /** Name, code and colour shown to other players; car and circuit for the lobby */
  public setIdentity(identity: DriverIdentity, vehicle?: VehicleModelId, trackId?: string): void {
    const normalized: DriverIdentity = {
      ...identity,
      code: normalizeDriverCode(identity.code, identity.name, this.localPeerId),
    };
    const vehicleChanged = vehicle !== this.localVehicle;
    const changed =
      normalized.name !== this.identity.name ||
      normalized.code !== this.identity.code ||
      normalized.color !== this.identity.color ||
      vehicleChanged ||
      trackId !== this.localTrackId;
    this.identity = normalized;
    this.localVehicle = vehicle;
    this.localTrackId = trackId;
    if (!changed) return;
    if (vehicleChanged && vehicle) {
      this.sendRoomServer({ t: 'vehicle', vehicle });
    }
    if (this.isHost) {
      if (trackId) {
        if (this.activeQualifying && trackId !== this.lobbySettings.trackId) this.abortQualifying();
        this.lobbySettings = { ...this.lobbySettings, trackId, trackMod: roomModRefOf(trackId) };
      }
      this.broadcastLobby();
    } else if (this.hostId) {
      this.sendControl(this.helloMessage());
    }
  }

  private becomeHost(): void {
    // A guest turning host drops the race it followed: that race ran on the old host's clock and is not its to run
    // (or to advertise and abort). A host hosting again (another manual offer) keeps its race
    const dropped = this.isHost ? null : this.activeRace;
    const droppedQuali = this.isHost ? null : this.activeQualifying;
    if (!this.isHost) {
      this.activeRace = null;
      this.activeQualifying = null;
      this.qualifyingLaps.clear();
      this.lastSentQualiLap = null;
      this.doneRaceId = null;
      // A new room: its start follows the class picked until the host picks a start themselves
      this.startTypePicked = false;
      this.raceAi = null;
      this.restoreRoomConfig();
    }
    // Another room, or this one opened again: a start still counted down was the last one's
    if (this.pendingLaunch) clearTimeout(this.pendingLaunch.timer);
    this.pendingLaunch = null;
    this.isHost = true;
    this.hostId = this.localPeerId;
    this.clockOffsetMs = 0;
    this.bestClockRttMs = 0;
    if (this.localTrackId) this.lobbySettings = { ...this.lobbySettings, trackId: this.localTrackId, trackMod: roomModRefOf(this.localTrackId) };
    this.broadcastLobby();
    if (droppedQuali) this.onQualifyingEnd?.(droppedQuali.id);
    if (dropped) this.onRaceAbort?.(dropped.id);
  }

  /**
   * Host, opening a new room: the settings of the last room this player hosted (room-config.ts) are its defaults. The
   * class rule is kept only while the host's own car is in it (never locked out of their own room), and the AI
   * drivers are held to what this device runs
   */
  private restoreRoomConfig(): void {
    const saved = loadRoomConfig();
    if (!saved) return;
    const next = sanitizeLobbySettings({ ...this.lobbySettings, ...saved.settings, raceMinutes: saved.settings.raceMinutes }, 'private');
    if (!isVehicleAllowed(this.localVehicle, next, { allowUnspecified: true })) next.carClass = 'any';
    if ((next.aiDrivers ?? 0) > this.roomAiCap) next.aiDrivers = this.roomAiCap;
    this.lobbySettings = withLobbyDefaults(next);
    this.startTypePicked = saved.startPicked;
  }

  private becomeGuest(): void {
    // A guest has one connection, to its host: close any left from hosting or from an earlier room
    this.closePeers();
    this.setRoomRelay('direct');
    // Whatever race ran here (our own as host, or an old host's) is not the new host's
    const dropped = this.activeRace;
    const droppedQuali = this.activeQualifying;
    this.activeRace = null;
    this.activeQualifying = null;
    this.qualifyingLaps.clear();
    this.lastSentQualiLap = null;
    this.doneRaceId = null;
    this.isHost = false;
    this.hostId = null;
    this.lastHostLobbyMs = 0;
    this.members.clear();
    this.memberSeenMs.clear();
    this.lapsedMembers.clear();
    this.rejoinAnsweredMs.clear();
    this.pendingRejoin = null;
    if (this.pendingLaunch) clearTimeout(this.pendingLaunch.timer);
    this.pendingLaunch = null;
    this.raceAi = null;
    this.aiLimits.clear();
    this.timedAware.clear();
    this.botSends.clear();
    this.clockOffsetMs = 0;
    this.bestClockRttMs = Infinity;
    this.setLobby(null);
    if (droppedQuali) this.onQualifyingEnd?.(droppedQuali.id);
    if (dropped) this.onRaceAbort?.(dropped.id);
  }

  /** Sends a JSON message to this site's room server when connected through it */
  private sendRoomServer(msg: unknown): void {
    if (this.signalVia !== 'server' || this.signalingWs?.readyState !== WebSocket.OPEN) return;
    try {
      this.signalingWs.send(JSON.stringify(msg));
    } catch {
      // Socket closed meanwhile
    }
  }

  /** Hosts a race for the other tabs of this browser (no network needed) */
  public hostLocal(): void {
    // A room left on the broker would keep retrying and write its own status over this one
    this.closeSignaling();
    this.emitStatus({ mode: 'local', state: 'connected', statusText: tx('game.connection.hostingTabs'), left: undefined });
    this.becomeHost();
  }

  /**
   * Host: change the race settings. Picking a car class also sets the start its class has (`startTypeForClass`:
   * rolling for the GT3s and the prototypes, standing for the rest), until the host picks the start themselves; from
   * then on their pick stays. "Any car" leaves the start as it is, and nothing but a class pick changes it
   */
  public setLobbySettings(patch: Partial<LobbySettings>): void {
    if (!this.isHost) return;
    if (this.activeQualifying && patch.trackId && patch.trackId !== this.lobbySettings.trackId) {
      this.abortQualifying();
    }
    const kind: RoomKind = this.inScheduledRace ? 'public' : 'private';
    // A new circuit names its mod package (or none), so guests can tell whether they have it
    const mod = patch.trackId !== undefined ? { trackMod: roomModRefOf(patch.trackId) } : {};
    const classBefore = this.lobbySettings.carClass;
    this.lobbySettings = sanitizeLobbySettings({ ...this.lobbySettings, ...patch, ...mod }, kind);
    if (patch.startType !== undefined) {
      this.startTypePicked = true;
    } else if (!this.startTypePicked && this.lobbySettings.carClass !== classBefore && this.lobbySettings.carClass !== 'any') {
      // The launch setting is kept: a rolling start ignores it (`startRace`), and it is back if the start stands again
      this.lobbySettings = { ...this.lobbySettings, startType: startTypeForClass(this.lobbySettings.carClass) };
    }
    // AI drivers: never more than this device runs
    if ((this.lobbySettings.aiDrivers ?? 0) > this.roomAiCap) this.lobbySettings.aiDrivers = this.roomAiCap;
    // A guest whose build doesn't know AI drivers, or knows fewer than the room now runs (a build from before #328
    // takes two), can't race them: told to update, as for another version. So is one whose build doesn't know
    // timed races, once the room runs one
    const ai = this.aiInRoom();
    const timed = this.lobbySettings.raceMinutes !== undefined;
    if (ai > 0 || timed) {
      for (const peerId of [...this.members.keys()]) {
        if ((this.aiLimits.get(peerId) ?? 0) >= ai && (!timed || this.timedAware.has(peerId))) continue;
        let via: WebRtcPeerEntry | null = null;
        for (const e of this.rtcPeers.values()) if (e.gamePeerId === peerId) via = e;
        this.refuseVersion(peerId, via);
      }
    }
    // Unready and stop showing any guest whose current car violates the new carClass/vehicle rule
    if (isVehicleRestricted(this.lobbySettings)) {
      for (const [peerId, member] of this.members) {
        if (!isVehicleAllowed(member.vehicle, this.lobbySettings, { allowUnspecified: true })) {
          member.ready = false;
          this.peers.delete(peerId);
          this.sendControl(
            { type: 'refuse', reason: 'car_class', carClass: this.lobbySettings.carClass, vehicle: this.lobbySettings.vehicle },
            peerId,
          );
        }
      }
    }
    this.sendRoomServer({ t: 'settings', settings: this.lobbySettings });
    // Kept for the next room this player hosts (room-config.ts); a scheduled race has no host
    if (!this.inScheduledRace) saveRoomConfig(this.lobbySettings, this.startTypePicked);
    this.broadcastLobby();
  }

  /** True when a peer is confirmed on the active qualifying session's circuit (rejects cross-track laps) */
  private isOnQualifyingTrack(peerId: string): boolean {
    const expected = this.lobbySettings.trackId;
    if (peerId === this.localPeerId) return !this.localTrackId || this.localTrackId === expected;
    const member = this.members.get(peerId);
    if (!member) return false;
    return member.trackId === expected;
  }

  /** Host: records a qualifying lap if it passes the shared 10 s floor, is on the qualifying circuit, and uses an allowed car */
  private recordHostQualifyingLap(peerId: string, rawMs: number): boolean {
    if (!this.isHost || !this.activeQualifying) return false;
    if (!Number.isFinite(rawMs) || rawMs < MIN_QUALIFYING_LAP_MS || rawMs > 1e7) return false;
    if (!this.isOnQualifyingTrack(peerId)) return false;
    if (!this.isPeerVehicleAllowed(peerId)) return false;
    const rounded = Math.round(rawMs);
    const prev = this.qualifyingLaps.get(peerId);
    if (prev !== undefined && rounded >= prev) return false;
    this.qualifyingLaps.set(peerId, rounded);
    return true;
  }

  /** Host: merges valid qualifying times reported by the RoomServer DO for peers on the qualifying circuit */
  private mergeQualifyingTimes(rows: readonly QualifyingTime[]): void {
    for (const row of rows) {
      if (typeof row?.peer === 'string' && typeof row.ms === 'number') {
        this.recordHostQualifyingLap(row.peer, row.ms);
      }
    }
  }

  public setReady(ready: boolean): void {
    this.localReady = ready;
    if (this.isHost) this.broadcastLobby();
    else this.sendControl({ type: 'ready', ready });
  }

  /** Host: refreshes sorted qualifying standings for the current lobby players */
  private refreshQualifyingTimes(): void {
    if (!this.activeQualifying) return;
    const ids = [...this.lobbyPlayers().map((p) => p.peerId), ...this.lobbyAi().map((a) => a.id)];
    this.activeQualifying = {
      ...this.activeQualifying,
      times: sortQualifyingTimes(ids, this.qualifyingLaps),
    };
  }

  /**
   * Host: starts the session configured in the lobby — qualifying first in a private room when
   * `qualifyingMinutes > 0`, otherwise straight to the race.
   */
  public startSession(countdownMs?: number): RaceStartInfo | RoomSessionInfo | null {
    if (!this.isHost) return null;
    // Already counting down to it (Start pressed again)
    if (this.pendingLaunch) return null;
    // Guests in the lobby are told first, for LAUNCH_COUNTDOWN_MS, and the host can cancel (`abortRace`). A host alone
    // has nobody to warn, and a start given its own lights delay is launched as asked
    if (countdownMs === undefined && !this.inScheduledRace && this.launchCountdownMs > 0 && this.members.size > 0) {
      const ms = Math.min(MAX_START_COUNTDOWN_MS, this.launchCountdownMs);
      const timer = setTimeout(() => {
        if (this.pendingLaunch?.timer !== timer) return;
        this.pendingLaunch = null;
        if (this.isHost) this.launchSession(undefined);
      }, ms);
      this.pendingLaunch = { atMs: this.clock() + ms, timer };
      this.broadcastLobby();
      return null;
    }
    return this.launchSession(countdownMs);
  }

  /** Host: the countdown to the session's start is on (the lobby says so, `startingInMs`) */
  public get startPending(): boolean {
    return this.pendingLaunch !== null;
  }

  /** Host: calls the start off while it is still counted down; false when none was */
  public cancelStart(): boolean {
    if (!this.pendingLaunch) return false;
    clearTimeout(this.pendingLaunch.timer);
    this.pendingLaunch = null;
    if (this.isHost) this.broadcastLobby();
    return true;
  }

  private launchSession(countdownMs: number | undefined): RaceStartInfo | RoomSessionInfo | null {
    if (!this.inScheduledRace && !this.activeQualifying && (this.lobbySettings.qualifyingMinutes ?? 0) > 0) {
      return this.startQualifying();
    }
    return this.startRace(countdownMs);
  }

  /** Host: eligible player ids for qualifying/racing (excludes peers whose car violates the room's class/spec lock) */
  private eligibleLobbyPeerIds(): string[] {
    return this.lobbyPlayers()
      .filter((p) => !p.spectator && isVehicleAllowed(p.vehicle, this.lobbySettings, { allowUnspecified: true }))
      .map((p) => p.peerId);
  }

  /** Host: starts private-room qualifying for `lobbySettings.qualifyingMinutes` minutes */
  public startQualifying(): RoomSessionInfo | null {
    if (!this.isHost || this.inScheduledRace) return null;
    const minutes = this.lobbySettings.qualifyingMinutes ?? 0;
    if (minutes <= 0) return null;
    const id = Math.random().toString(36).slice(2, 10);
    const players = this.eligibleLobbyPeerIds();
    this.activeRace = null;
    this.qualifyingLaps.clear();
    this.lastSentQualiLap = null;
    const session: RoomSessionInfo = {
      phase: 'qualifying',
      id,
      minutes,
      endsAtHostMs: this.hostNowMs() + minutes * 60_000,
      times: sortQualifyingTimes([...players, ...this.lobbyAi().map((a) => a.id)], this.qualifyingLaps),
    };
    this.activeQualifying = session;
    this.sendRoomServer({ t: 'start_session', sessionId: id, peers: players });
    this.broadcastLobby();
    this.onQualifyingStart?.(session);
    return session;
  }

  /** Host: aborts an active qualifying session back to the lobby */
  public abortQualifying(): void {
    if (!this.isHost || !this.activeQualifying) return;
    const id = this.activeQualifying.id;
    this.activeQualifying = null;
    this.qualifyingLaps.clear();
    this.lastSentQualiLap = null;
    this.sendRoomServer({ t: 'abort' });
    this.broadcastLobby();
    this.onQualifyingEnd?.(id);
  }

  /** Reports this player's fastest valid lap during an active private-room qualifying session */
  public reportQualifyingLap(bestLapMs: number | null): void {
    const q = this.activeQualifying;
    if (!q || bestLapMs === null || !Number.isFinite(bestLapMs) || bestLapMs < MIN_QUALIFYING_LAP_MS || bestLapMs > 1e7) return;
    const expectedTrack = this.isHost ? this.lobbySettings.trackId : this.lobby?.settings.trackId;
    if (expectedTrack && this.localTrackId && this.localTrackId !== expectedTrack) return;
    const rounded = Math.round(bestLapMs);
    if (this.lastSentQualiLap && this.lastSentQualiLap.id === q.id && rounded >= this.lastSentQualiLap.ms) return;
    this.lastSentQualiLap = { id: q.id, ms: rounded };
    // Notify RoomServer DO (if connected through it) using PeerRaceProgress shape
    this.sendRoomServer({ t: 'progress', race: { id: q.id, dist: 0, fin: null, best: rounded } });
    if (this.isHost) {
      if (this.recordHostQualifyingLap(this.localPeerId, rounded)) {
        this.refreshQualifyingTimes();
        this.broadcastLobby();
      }
    } else if (this.hostId) {
      this.sendControl({ type: 'quali_lap', id: q.id, bestLapMs: rounded }, this.hostId);
    }
  }

  /**
   * Host: lines everyone up and starts the lights `countdownMs` from now: by default the grid phase for a standing
   * start, a short countdown for a rolling one (`roomStartCountdownMs`). Returns the start, or null when not hosting
   */
  public startRace(countdownMs?: number): RaceStartInfo | null {
    return this.launchRaceInternal(countdownMs, undefined, undefined, true);
  }

  private launchRaceInternal(
    countdownMs: number | undefined,
    forcedGrid?: string[],
    forcedQualifying?: QualifyingTime[],
    notifyServer = true,
  ): RaceStartInfo | null {
    if (!this.isHost) return null;
    // Started another way meanwhile (qualifying ran out, the room server's restore): the countdown is over
    if (this.pendingLaunch) clearTimeout(this.pendingLaunch.timer);
    this.pendingLaunch = null;
    const players = this.eligibleLobbyPeerIds();
    // The AI drivers line up after the players (at the back unless qualifying or the grid order puts them elsewhere)
    this.raceAi = null;
    const ai = this.lobbyAi();
    const field = [...players, ...ai.map((a) => a.id)];
    const endedQuali = this.activeQualifying;
    const fromQualifying = endedQuali !== null;
    const qualifying = fromQualifying
      ? (forcedQualifying ?? sortQualifyingTimes(field, this.qualifyingLaps))
      : undefined;
    // Never more cars than the circuit's grid seats (the room server lets in no more players than that; a circuit
    // picked since may seat fewer): the AI cars go first, then the back of the grid
    const seats = maxCarsOn(this.lobbySettings.trackId);
    const ordered =
      forcedGrid ??
      buildRaceGrid(field, {
        gridOrder: this.lobbySettings.gridOrder ?? 'qualifying',
        qualifyingTimes: qualifying,
        fromQualifying,
      });
    const aiOver = Math.max(0, ordered.length - seats);
    const droppedAi = new Set(ai.slice(ai.length - Math.min(aiOver, ai.length)).map((a) => a.id));
    const grid = ordered.filter((id) => !droppedAi.has(id)).slice(0, seats);
    this.activeQualifying = null;
    this.qualifyingLaps.clear();
    this.lastSentQualiLap = null;
    if (notifyServer) {
      this.sendRoomServer({ t: 'start_race', peers: players });
    }
    const rolling = this.lobbySettings.startType === 'rolling';
    const raceMinutes = this.inScheduledRace ? undefined : this.lobbySettings.raceMinutes;
    const start: RaceStartInfo = {
      id: Math.random().toString(36).slice(2, 10),
      lightsStartHostMs: this.hostNowMs() + (countdownMs ?? roomStartCountdownMs(this.lobbySettings.startType)),
      holdMs: rolling ? 0 : 200 + Math.random() * 2800,
      // A timed race: its time, and an estimate of its laps (race-length.ts; the room's AI cars work their own out)
      ...(raceMinutes !== undefined
        ? { laps: timedRaceLapEstimate(raceMinutes, ROOM_TIMED_LAP_GUESS_S), raceMinutes }
        : { laps: this.lobbySettings.laps }),
      collisions: this.lobbySettings.collisions,
      carClass: this.lobbySettings.carClass,
      trackId: this.lobbySettings.trackId,
      grid,
      vehicle: this.lobbySettings.vehicle,
      weather: this.lobbySettings.weather,
      timeOfDay: this.lobbySettings.timeOfDay,
      timeScale: this.lobbySettings.timeScale,
      startType: this.lobbySettings.startType,
      manualStart: rolling ? false : this.lobbySettings.manualStart,
      gridOrder: this.lobbySettings.gridOrder,
      rules: this.lobbySettings.rules,
      qualifying,
    };
    this.activeRace = start;
    this.raceFlag = null;
    const racingAi = ai.filter((a) => grid.includes(a.id));
    this.raceAi = racingAi.length > 0 ? racingAi.map((a) => ({ ...a })) : null;
    this.sendControl({ type: 'start', start });
    this.broadcastLobby();
    if (endedQuali) this.onQualifyingEnd?.(endedQuali.id);
    this.onRaceStart?.(start);
    return start;
  }

  /** Host: ends the race (or qualifying) for everyone (back to the lobby) */
  public abortRace(): void {
    if (!this.isHost) return;
    // Still counting down to the start: that is called off, and nothing under way is ended
    if (this.cancelStart()) return;
    if (this.activeQualifying) {
      this.abortQualifying();
      return;
    }
    if (!this.activeRace) return;
    const id = this.activeRace.id;
    this.activeRace = null;
    this.raceAi = null;
    this.sendRoomServer({ t: 'abort' });
    this.sendControl({ type: 'abort', id });
    this.broadcastLobby();
    this.onRaceAbort?.(id);
  }

  /** The player took the flag: the finish goes to the race server or the host (a room's host files its own) */
  public sendRaceFinish(finish: FinishMessage): void {
    if (this.isHost) this.onRaceFinish?.(this.localPeerId, finish);
    else this.sendControl(finish, this.inScheduledRace ? undefined : (this.hostId ?? undefined));
  }

  /** A room's host: the official result, to everyone */
  public sendRaceResult(result: ResultMessage): void {
    if (this.isHost) this.sendControl(result);
  }

  /** A contact this car had, to the race server or the room's host (a host takes its own) */
  public sendContact(msg: Extract<ControlMessage, { type: 'contact' }>): void {
    if (this.isHost) this.onContactReport?.(this.localPeerId, msg);
    else this.sendControl(msg, this.inScheduledRace ? undefined : (this.hostId ?? undefined));
  }

  /** A room's host: a race control call, to everyone (or, sent again to a player who came in late, to `to`) */
  public sendSteward(msg: Extract<ControlMessage, { type: 'steward' }>, to?: string): void {
    if (!this.isHost) return;
    // The host's own car is judged by its own race control: a call about it never comes back over the wire
    if (to === undefined) this.noteStewardCall(msg);
    this.sendControl(msg, to);
  }

  /**
   * Guest: took up race `id` after its start. `car`: with a car on its grid (the page was reloaded), asked again until
   * the host's record of it comes (`onRaceResume`); without, once, for race control's calls so far
   */
  public requestRejoin(id: string, car: boolean): void {
    if (this.isHost || this.inScheduledRace || !this.hostId || this.activeRace?.id !== id) return;
    this.pendingRejoin = car ? { id, askedMs: this.clock() } : null;
    this.sendControl({ type: 'rejoin', id }, this.hostId);
  }

  /** Host: a member's car back in race `id`, or none when it can't come back */
  public sendResume(to: string, id: string, car: RejoinRecord | null): void {
    if (this.isHost) this.sendControl(car ? { type: 'resume', id, car } : { type: 'resume', id }, to);
  }

  /**
   * Watch, don't drive: a guest joins (or stays) as a spectator; a host runs its room's races from outside them. Off
   * the grid from the next race on
   */
  public setWatching(on: boolean): void {
    if (this.isHost) {
      if (this.hostWatching === on) return;
      this.hostWatching = on;
      this.broadcastLobby();
      return;
    }
    if (this.localWatch === on) return;
    this.localWatch = on;
    if (on) this.localReady = false;
    if (this.hostId) this.sendControl(this.helloMessage());
  }

  /** This client watches its room's races rather than drives them */
  public get watching(): boolean {
    return this.isHost ? this.hostWatching : this.localWatch;
  }

  /** Host: makes a member a race director (its calls and flags go through the host), or no longer one */
  public setDirector(peerId: string, on: boolean): boolean {
    if (!this.isHost) return false;
    const m = this.members.get(peerId);
    if (!m || (m.director === true) === on) return false;
    if (on) m.director = true;
    else delete m.director;
    this.broadcastLobby();
    return true;
  }

  private get entryList(): EntryList {
    return (this.entryListStore ??= new EntryList());
  }

  /** Host: a driver's car number and team from its entry list (none in a scheduled race) */
  private entryOf(name: string): Entry {
    return this.inScheduledRace ? {} : this.entryList.get(name);
  }

  /**
   * Host of a private room: a driver's car number and team (entry-list.ts), kept for their name for the next race
   * night too; nothing in it clears them. `taken`: another driver in the room has that number
   */
  public setEntry(peerId: string, entry: Entry): 'ok' | 'taken' | 'none' {
    if (!this.isHost || this.inScheduledRace) return 'none';
    const players = this.lobbyPlayers();
    const p = players.find((x) => x.peerId === peerId);
    if (!p) return 'none';
    const fields = entryFields(entry);
    if (fields.number && numberHolder(players, peerId, fields.number)) return 'taken';
    this.entryList.set(p.name, fields);
    this.broadcastLobby();
    return 'ok';
  }

  /** This client is a race director of its room: its host, or a member the host made one */
  public get isDirector(): boolean {
    if (this.isHost) return !this.inScheduledRace;
    return this.lobby?.players.some((p) => p.peerId === this.localPeerId && p.director === true) ?? false;
  }

  /** A race director who is not the host: a call for a car in the race in progress, to the host */
  public sendDirectorCall(peer: string, action: DirectorAction): boolean {
    const race = this.activeRace;
    if (this.isHost || !race || !this.hostId || !this.isDirector) return false;
    this.sendControl({ type: 'director', id: race.id, peer, action }, this.hostId);
    return true;
  }

  /** A guest's car: its own penalty under the race director's flag, to the host (which makes the call) */
  public sendFlagPenalty(n: number, why: FlagPenaltyWhy): boolean {
    const race = this.activeRace;
    if (this.isHost || !race || !this.hostId) return false;
    this.sendControl({ type: 'flag_penalty', id: race.id, n, why }, this.hostId);
    return true;
  }

  /** A race director who is not the host: a flag over the race in progress, asked of the host */
  public sendFlagRequest(flag: RaceFlagRequest): boolean {
    const race = this.activeRace;
    if (this.isHost || !race || !this.hostId || !this.isDirector) return false;
    this.sendControl({ type: 'race_flag', id: race.id, flag }, this.hostId);
    return true;
  }

  /** Host: the flag over the race in progress, to everyone with the lobby */
  public setRaceFlag(flag: RaceFlagState | null): void {
    if (!this.isHost) return;
    this.raceFlag = flag;
    this.broadcastLobby();
  }

  /**
   * Host: the race in progress stopped and started again: from `grid` (the order at a red flag), or as the lobby lines
   * it up when absent. Null when no race runs
   */
  public restartRace(grid?: string[]): RaceStartInfo | null {
    if (!this.isHost || !this.activeRace || this.inScheduledRace) return null;
    const present = new Set([...this.eligibleLobbyPeerIds(), ...this.lobbyAi().map((a) => a.id)]);
    const forced = grid ? grid.filter((id) => present.has(id)) : undefined;
    // Anyone who joined since goes on at the back
    if (forced) for (const id of present) if (!forced.includes(id)) forced.push(id);
    this.abortRace();
    return this.launchRaceInternal(undefined, forced, undefined, true);
  }

  /**
   * Leaves the race in progress. The host ends it for everyone (abortRace). A guest drops out alone: the race is
   * forgotten here, and neither the host repeating its start nor its lobby puts this player back in it.
   */
  public leaveRace(): void {
    // A scheduled race is left for good: there is no lobby to go back to, the next race is another entry
    if (this.inScheduledRace) {
      this.leaveScheduledRace();
      return;
    }
    if (this.isHost) {
      this.abortRace();
      return;
    }
    // Only the race actually followed: leaveRace also runs from onRaceAbort, after the race was already dropped here
    // (and the lobby may by then show the host's next race, which this player has not left)
    if (this.activeRace) this.doneRaceId = this.activeRace.id;
    this.activeRace = null;
    this.pendingRejoin = null;
  }

  /** The host's clock now (ms): the race timeline every client shares */
  public hostNowMs(localNowMs: number = this.clock()): number {
    return localNowMs + this.clockOffsetMs;
  }

  /**
   * A spectator who sees the room late (LobbySettings.watchDelayS, not a race director): the host sends it the cars and
   * the race's messages this late (ms), so its race runs this far behind the host's clock. 0 for everyone else
   */
  public get viewDelayMs(): number {
    if (this.isHost || !this.localWatch || this.inScheduledRace || !this.lobby) return 0;
    const me = this.lobby.players.find((p) => p.peerId === this.localPeerId);
    if (!me?.spectator || me.director) return 0;
    return (this.lobby.settings.watchDelayS ?? 0) * 1000;
  }

  /** The host's clock as this client's race runs on it: a late spectator's is behind by its delay */
  public raceNowMs(localNowMs: number = this.clock()): number {
    return this.hostNowMs(localNowMs) - this.viewDelayMs;
  }

  /** True once this guest has measured the host's clock (the host always has) */
  public get clockSynced(): boolean {
    return this.isHost || Number.isFinite(this.bestClockRttMs);
  }

  /** Connection quality of every remote human player */
  public getPeerStats(): PeerNetStats[] {
    const direct = new Set<string>();
    for (const e of this.rtcPeers.values()) if (e.gamePeerId) direct.add(e.gamePeerId);
    const out: PeerNetStats[] = [];
    for (const buf of this.peers.values()) {
      if (buf.isAiPeer || buf.renderedState.bot) continue;
      out.push({
        peerId: buf.peerId,
        name: buf.renderedState.name ?? buf.driverCode,
        code: buf.driverCode,
        rttMs:
          this.rtts.get(buf.peerId) ??
          ((this.inScheduledRace || (this.stateViaServer() && !this.isHost)) && this.hostId
            ? (this.rtts.get(this.hostId) ?? null)
            : null),
        lossPct: buf.lossPct,
        jitterMs: buf.jitterMs,
        relayed: this.rtcPeers.size > 0 && !direct.has(buf.peerId) && !this.isHost,
      });
    }
    return out;
  }

  private lobbyPlayers(): LobbyPlayer[] {
    const me: LobbyPlayer = {
      peerId: this.localPeerId,
      ...this.identity,
      code: normalizeDriverCode(this.identity.code, this.identity.name, this.localPeerId),
      vehicle: this.localVehicle,
      trackId: this.localTrackId,
      ready: true,
      isHost: true,
      ...(this.hostWatching ? { spectator: true as const } : {}),
      director: true,
    };
    const raw = [me, ...this.members.values()];
    const codes = dedupeDriverCodes(raw.map((p) => ({ id: p.peerId, code: p.code, name: p.name })));
    // Numbers and teams as the entry list has them now (a guest's own hello never carries one)
    return raw.map(({ number: _n, team: _t, ...p }) => ({ ...p, code: codes.get(p.peerId) ?? p.code, ...this.entryOf(p.name) }));
  }

  private broadcastLobby(): void {
    if (!this.isHost) return;
    this.lastLobbyMs = this.clock();
    const lobby: LobbyState = {
      hostId: this.localPeerId,
      settings: { ...this.lobbySettings },
      players: this.lobbyPlayers(),
      race: this.activeRace,
      weather: this.weatherProvider?.() ?? undefined,
      proto: PROTOCOL_VERSION,
      sim: this.simVersion(),
      roomKind: this.inScheduledRace ? 'public' : 'private',
      session: this.activeQualifying ? { ...this.activeQualifying } : undefined,
    };
    if (this.raceFlag && this.activeRace && this.raceFlag.id === this.activeRace.id) lobby.raceFlag = { ...this.raceFlag };
    if (this.pendingLaunch) lobby.startingInMs = Math.max(0, Math.round(this.pendingLaunch.atMs - this.clock()));
    const ai = this.lobbyAi();
    if (ai.length > 0) lobby.ai = ai.map((a) => ({ ...a }));
    this.setLobby(lobby);
    this.sendControl({ type: 'lobby', lobby });
  }

  private setLobby(lobby: LobbyState | null): void {
    this.lobby = lobby;
    this.onLobbyChange?.(lobby);
  }

  private dropMember(peerId: string): void {
    this.lapsedMembers.delete(peerId);
    this.memberSeenMs.delete(peerId);
    if (this.members.delete(peerId)) this.broadcastLobby();
  }

  /** Host: a member silent too long leaves the lobby, remembered so that its next message or packet brings it back */
  private lapseMember(peerId: string): void {
    const member = this.members.get(peerId);
    this.dropMember(peerId);
    if (member) this.lapsedMembers.set(peerId, member);
  }

  /** Host: a guest was heard from (any control message or state packet): it stays in the lobby, or is back in it */
  private memberHeard(peerId: string, nowMs: number): void {
    if (!this.isHost) return;
    if (this.members.has(peerId)) {
      this.memberSeenMs.set(peerId, nowMs);
      return;
    }
    const lapsed = this.lapsedMembers.get(peerId);
    if (!lapsed) return;
    this.lapsedMembers.delete(peerId);
    this.members.set(peerId, lapsed);
    this.memberSeenMs.set(peerId, nowMs);
    this.broadcastLobby();
  }

  /** Sends a control message over every transport (reliable channels + same-browser BroadcastChannel) */
  private sendControl(msg: ControlMessage, to?: string): void {
    const env: ControlEnvelope = to ? { ctl: msg, from: this.localPeerId, to } : { ctl: msg, from: this.localPeerId };
    if (this.inScheduledRace) {
      // A scheduled race: everything goes through its server, and nothing to the other tabs
      if (this.raceWs?.readyState === WebSocket.OPEN) {
        try {
          this.raceWs.send(JSON.stringify(env));
        } catch {
          // Ignore send failure
        }
      }
      return;
    }
    const serialized = JSON.stringify(env);
    // A room relayed by its server: the clock's pings and pongs take the cars' path, so the delays they measure are
    // the cars'. Over WebRTC they go only to guests on the fallback (their socket down)
    const viaServer = (msg.type === 'ping' || msg.type === 'pong') && this.stateViaServer();
    if (viaServer) {
      try {
        this.signalingWs?.send(serialized);
      } catch {
        // Ignore send failure
      }
    } else if (this.channel) {
      try {
        this.channel.postMessage(env);
      } catch {
        // Ignore postMessage failure
      }
    }
    const now = this.clock();
    const late = this.isHost && DELAYED_CONTROL.has(msg.type);
    for (const entry of this.rtcPeers.values()) {
      // A refused guest hears nothing more (it was told why on its own channel)
      if (entry.refused) continue;
      if (viaServer && !(this.isHost && this.isP2pFallback(entry, now))) continue;
      if (late && this.watchDelayOf(entry) > 0) {
        this.queueWatch(entry, { atMs: now, ctl: serialized });
        continue;
      }
      if (entry.ctl && entry.ctl.readyState === 'open') {
        try {
          entry.ctl.send(serialized);
        } catch {
          // Ignore send failure
        }
      }
    }
  }

  private handleEnvelope(env: ControlEnvelope, via: WebRtcPeerEntry | null): void {
    // Nobody speaks as an AI driver: its host files its finishes and contacts itself
    if (typeof env.from !== 'string' || env.from === this.localPeerId || isRoomAiId(env.from)) return;
    const from = env.from.slice(0, 64);
    const msg = sanitizeControl(env.ctl);
    if (!msg) return;
    const to = typeof env.to === 'string' ? env.to.slice(0, 64) : undefined;
    // The host passes guests' messages on to the other guests: never one only a host may send
    if (this.isHost && via && RELAYED_CONTROL.has(msg.type)) {
      this.relay(JSON.stringify(to ? { ctl: msg, from, to } : { ctl: msg, from }), via.remoteId, to);
    }
    // Any message is a sign of life, also one passed on to another guest (a hello is taken in below)
    if (msg.type !== 'hello') this.memberHeard(from, this.clock());
    if (to && to !== this.localPeerId) return;

    switch (msg.type) {
      case 'hello':
        if (this.isHost) {
          // Another version of the game (an older one says none): told so, and nothing more taken from it. So is a
          // build from before a room's AI drivers while this room runs them (it would race them as players gone), and one
          // that takes fewer than the room runs (a build from before #328 drops all but two of them from its grid)
          if (msg.proto !== PROTOCOL_VERSION || msg.sim !== this.simVersion()) {
            this.refuseVersion(from, via);
            break;
          }
          const aiLimit = helloRoomAiLimit(msg);
          this.aiLimits.set(from, aiLimit);
          if (this.aiInRoom() > aiLimit) {
            this.refuseVersion(from, via);
            break;
          }
          // (and a build from before timed races while this room runs one: it would race to the estimate's laps)
          if (msg.timed) this.timedAware.add(from);
          else this.timedAware.delete(from);
          if (!msg.timed && this.lobbySettings.raceMinutes !== undefined) {
            this.refuseVersion(from, via);
            break;
          }
          // A spectator's car is none of the room's business: it never races it
          const vehicleOk = msg.watch === true || isVehicleAllowed(msg.vehicle, this.lobbySettings, { allowUnspecified: true });
          const was = this.members.get(from) ?? this.lapsedMembers.get(from);
          this.lapsedMembers.delete(from);
          this.members.set(from, {
            peerId: from,
            name: msg.name,
            code: msg.code,
            color: msg.color,
            vehicle: msg.vehicle,
            trackId: msg.trackId,
            ready: vehicleOk && !msg.watch ? (was?.ready ?? false) : false,
            isHost: false,
            ...(msg.watch ? { spectator: true as const } : {}),
            ...(was?.director ? { director: true as const } : {}),
          });
          this.memberSeenMs.set(from, this.clock());
          if (!vehicleOk) {
            // Keep the link open so the guest receives the lobby and auto-switches, while removing any disallowed car
            // state and explicitly signaling the class restriction.
            this.peers.delete(from);
            this.sendControl(
              { type: 'refuse', reason: 'car_class', carClass: this.lobbySettings.carClass, vehicle: this.lobbySettings.vehicle },
              from,
            );
          }
          this.broadcastLobby();
        }
        break;
      case 'ready':
        if (this.isHost) {
          const m = this.members.get(from);
          if (m) {
            if (m.spectator) {
              // A spectator doesn't race: never ready
              m.ready = false;
            } else if (msg.ready && !isVehicleAllowed(m.vehicle, this.lobbySettings, { allowUnspecified: true })) {
              m.ready = false;
              this.sendControl(
                { type: 'refuse', reason: 'car_class', carClass: this.lobbySettings.carClass, vehicle: this.lobbySettings.vehicle },
                from,
              );
            } else {
              m.ready = msg.ready;
            }
            this.broadcastLobby();
          }
        }
        break;
      case 'ping':
        this.sendControl({ type: 'pong', t0: msg.t0, now: this.clock() + this.clockOffsetMs }, from);
        break;
      case 'pong': {
        const t1 = this.clock();
        const rtt = Math.max(0, t1 - msg.t0);
        const prev = this.rtts.get(from);
        this.rtts.set(from, prev === undefined ? rtt : prev + (rtt - prev) * 0.25);
        this.addRttSample(from, rtt, t1);
        // Clock sync against the host (NTP-style, keeping the lowest-latency measurement; slowly forgets it)
        if (!this.isHost && from === this.hostId) {
          // Slowly forget the best sample, so a route that got slower is eventually re-measured
          this.bestClockRttMs = this.bestClockRttMs * 1.02 + 0.5;
          if (rtt <= this.bestClockRttMs) {
            this.bestClockRttMs = rtt;
            this.clockOffsetMs = msg.now + rtt / 2 - t1;
          }
          // The host's clock is known now: a race waiting for it in the lobby can start
          this.reconcileRace(false);
        }
        break;
      }
      case 'refuse':
        // From the host this guest dialled (a guest's refusal is never relayed: it is not a guest's to send)
        if (!this.isHost) {
          if (msg.reason === 'version' && via) {
            this.leaveForVersion();
          } else if (msg.reason === 'kicked' && (via || from === this.hostId)) {
            this.leaveForKick();
          } else if (msg.reason === 'car_class' && (via || from === this.hostId)) {
            this.onRoomCarRule?.(
              {
                carClass: msg.carClass ?? this.lobby?.settings.carClass ?? 'any',
                vehicle: msg.vehicle ?? this.lobby?.settings.vehicle,
              },
              this.lobby?.settings.trackId,
            );
          }
        }
        break;
      case 'lobby': {
        if (this.isHost) break;
        // Only a host sends the lobby, under its own id. Connected to a host over WebRTC, a guest takes the lobby from
        // that connection alone (the host never relays one), not from another tab; and it sticks with its host while
        // that host keeps sending
        if (from !== msg.lobby.hostId) break;
        if (!via && this.rtcPeers.size > 0) break;
        const nowMs = this.clock();
        if (this.hostId !== null && from !== this.hostId && nowMs - this.lastHostLobbyMs < HOST_SILENT_MS) break;
        // A host on another version of the game (an older one says none; the race server says no physics revision)
        if (msg.lobby.proto !== PROTOCOL_VERSION || (msg.lobby.sim !== undefined && msg.lobby.sim !== this.simVersion())) {
          if (this.inScheduledRace) {
            this.failRace(tx(RACE_REFUSALS.update));
            this.noteLeft({ why: 'version' });
          } else this.leaveForVersion();
          break;
        }
        // Heard from the host again: a connection said to be lost is back
        if (this.status.left?.why === 'lost_host') this.dismissLeft();
        this.lastHostLobbyMs = nowMs;
        if (via) via.gamePeerId = from;
        let dropped: RaceStartInfo | null = null;
        if (this.hostId !== msg.lobby.hostId) {
          this.hostId = msg.lobby.hostId;
          // A new host keeps its own clock: measure it afresh (the old offset means nothing against it), and a race
          // timed on the old host's clock is over here
          this.clockOffsetMs = 0;
          this.bestClockRttMs = Infinity;
          dropped = this.activeRace;
          this.activeRace = null;
          this.doneRaceId = null;
          this.sendControl(this.helloMessage());
          if (this.localReady) this.sendControl({ type: 'ready', ready: true });
          // The race server credits a result to a name only when this browser's driver key owns it, and a finish
          // under a free name claims it for the key: a browser without one yet makes it now, as a first upload would
          if (this.inScheduledRace) this.sendControl({ type: 'identify', driverKey: getOrCreateDriverKey() });
        }
        this.setLobby(msg.lobby);
        // The host moved to a mod circuit this copy hasn't got (or has in another version): not ready for that one
        if (this.localReady && roomTrackStatus(msg.lobby.settings.trackId, msg.lobby.settings.trackMod) !== 'ok') this.setReady(false);
        if (dropped) this.onRaceAbort?.(dropped.id);
        this.reconcileRace(true);
        break;
      }
      case 'start':
        if (this.isHost || from !== this.hostId) break;
        // As the lobby: connected over WebRTC, the start and the abort count from that connection alone, so they stay
        // in order with the lobby (another tab's copy can overtake it)
        if (!via && this.rtcPeers.size > 0) break;
        if (this.activeRace?.id === msg.start.id || this.doneRaceId === msg.start.id) break;
        const endedQuali = this.activeQualifying;
        if (endedQuali) {
          this.activeQualifying = null;
          this.lastSentQualiLap = null;
          this.onQualifyingEnd?.(endedQuali.id);
        }
        this.activeRace = msg.start;
        this.onRaceStart?.(msg.start);
        break;
      case 'abort':
        if (from !== this.hostId) break;
        if (!via && this.rtcPeers.size > 0) break;
        this.doneRaceId = msg.id;
        if (this.activeRace?.id !== msg.id) break;
        this.activeRace = null;
        this.onRaceAbort?.(msg.id);
        break;
      case 'finish':
        if (this.isHost) this.onRaceFinish?.(from, msg);
        break;
      case 'result':
        // As the start: only from the host (or the race server), over the connection to it
        if (this.isHost || from !== this.hostId || (!via && this.rtcPeers.size > 0)) break;
        this.onRaceResult?.(msg);
        break;
      case 'steward':
        // As the result: race control is the host's (or the race server's) alone
        if (this.isHost || from !== this.hostId || (!via && this.rtcPeers.size > 0)) break;
        this.noteStewardCall(msg);
        this.onSteward?.(msg);
        break;
      case 'contact':
        if (this.isHost) this.onContactReport?.(from, msg);
        break;
      case 'director':
        // Only from a member the host made race director, for the race in progress
        if (this.isHost && this.members.get(from)?.director && this.activeRace?.id === msg.id) this.onDirectorCall?.(from, msg);
        break;
      case 'race_flag':
        if (this.isHost && this.members.get(from)?.director && this.activeRace?.id === msg.id) this.onFlagRequest?.(from, msg);
        break;
      case 'flag_penalty':
        // A car's report of its own penalty: only about itself (the sender), for the race in progress
        if (this.isHost && this.members.has(from) && this.activeRace?.id === msg.id) this.onFlagPenalty?.(from, msg);
        break;
      case 'rejoin':
        if (this.isHost && this.members.has(from) && this.activeRace?.id === msg.id && !this.inScheduledRace) {
          const now = this.clock();
          if (now - (this.rejoinAnsweredMs.get(from) ?? -Infinity) < REJOIN_ANSWER_MS) break;
          this.rejoinAnsweredMs.set(from, now);
          this.onRejoin?.(from, msg);
        }
        break;
      case 'resume':
        // As the start: from the host, over the connection to it
        if (this.isHost || from !== this.hostId || (!via && this.rtcPeers.size > 0)) break;
        if (this.pendingRejoin?.id !== msg.id || this.activeRace?.id !== msg.id) break;
        this.pendingRejoin = null;
        this.onRaceResume?.(msg);
        break;
      case 'quali_lap':
        if (this.isHost && this.activeQualifying && msg.id === this.activeQualifying.id) {
          if (this.recordHostQualifyingLap(from, msg.bestLapMs)) {
            this.refreshQualifyingTimes();
            this.broadcastLobby();
          }
        }
        break;
    }
  }

  /**
   * Guest: follows the host's race from its lobby as well as from the one-off start and abort messages, which a guest
   * that connected after the start, or missed a message, never got. Only a lobby that just arrived ends a race (it
   * comes on the same ordered channel as the start, so it always shows a race started before it); a race this client
   * is done with stays done; and a race starts only on the host's measured clock (on a guessed one its lights would
   * run at the wrong time).
   */
  private reconcileRace(lobbyArrived: boolean): void {
    if (this.isHost) return;
    // Follow private-room qualifying session state from the host's lobby
    const session = this.lobby?.session;
    const quali = session?.phase === 'qualifying' ? session : null;
    if (quali) {
      const isNew = this.activeQualifying?.id !== quali.id;
      this.activeQualifying = quali;
      if (isNew) {
        this.lastSentQualiLap = null;
        this.onQualifyingStart?.(quali);
      }
    } else if (this.activeQualifying && lobbyArrived) {
      const endedId = this.activeQualifying.id;
      this.activeQualifying = null;
      this.lastSentQualiLap = null;
      this.onQualifyingEnd?.(endedId);
    }

    const race = this.lobby?.race ?? null;
    const active = this.activeRace;
    if (active) {
      if (!lobbyArrived || race?.id === active.id) return;
      this.activeRace = null;
      this.doneRaceId = active.id;
      this.onRaceAbort?.(active.id);
    }
    if (race && race.id !== this.doneRaceId && this.clockSynced) {
      // Set before the call: the lobby repeats, and the handler may switch circuits before it is back
      this.activeRace = race;
      this.onRaceStart?.(race);
    }
  }

  /** Pings, lobby heartbeats and member time-outs; called from update() */
  private tickControl(nowMs: number): void {
    // Scheduled races and server-relayed big rooms use a star topology through a Cloudflare Durable Object:
    // ping only the server/host (never broadcast to N-1 peers, avoiding O(N^2) pong storms) and slow lobby clock
    // pings once synced so the RaceServer DO can hibernate while waiting for lights.
    const serverStar = this.inScheduledRace || this.stateViaServer();
    const pingIntervalMs = !this.clockSynced
      ? 400
      : this.inScheduledRace
        ? this.activeRace
          ? 5000
          : 30_000
        : this.stateViaServer()
          ? 5000
          : 2000;
    if (nowMs - this.lastPingMs > pingIntervalMs) {
      this.lastPingMs = nowMs;
      // Stamped at send time on the same clock as the pong's arrival (nowMs is the frame's start, earlier than this)
      if (this.inScheduledRace && this.hostId) {
        this.sendControl({ type: 'ping', t0: this.clock() }, this.hostId);
      } else if (serverStar && !this.isHost && this.hostId) {
        this.sendControl({ type: 'ping', t0: this.clock() }, this.hostId);
      } else if (this.hostId || this.peers.size > 0) {
        this.sendControl({ type: 'ping', t0: this.clock() });
      }
    }
    // Back in a race after a reload: asked again until the host's record of the car comes (a hello lost on the way)
    const rejoin = this.pendingRejoin;
    if (rejoin && nowMs - rejoin.askedMs > REJOIN_RETRY_MS) {
      if (this.activeRace?.id !== rejoin.id || this.isHost || !this.hostId) this.pendingRejoin = null;
      else this.requestRejoin(rejoin.id, true);
    }
    if (this.isHost) {
      // memberSeenMs is kept current by every message and packet (memberHeard), so it alone says who is still here
      for (const [id, seen] of this.memberSeenMs) {
        if (nowMs - seen > 8000) this.lapseMember(id);
      }
      // Private-room qualifying timer expiration: transition automatically to the sorted race grid
      if (
        this.activeQualifying?.endsAtHostMs !== undefined &&
        this.hostNowMs(nowMs) >= this.activeQualifying.endsAtHostMs
      ) {
        this.startRace();
      }
      if (nowMs - this.lastLobbyMs > 3000) this.broadcastLobby();
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Scheduled races: the race server stands in for a host (cloudflare/api/race.ts)
  // ---------------------------------------------------------------------------------------------

  /** True while entered in a scheduled race (its lobby, or the race itself), also while its socket is being reopened */
  public get inScheduledRace(): boolean {
    return this.raceStatus.state === 'joining' || this.raceStatus.state === 'joined';
  }

  private emitRaceStatus(patch: Partial<ScheduledRaceStatus>): void {
    this.raceStatus = { ...this.raceStatus, ...patch };
    this.onRaceStatusChange?.({ ...this.raceStatus });
  }

  /**
   * Enters the next scheduled race: leaves any room, and follows the race server as a guest follows a host. Its lobby
   * names the circuit and car, its start comes shortly before the lights, and the cars' state goes through it.
   */
  public joinScheduledRace(): void {
    if (typeof window === 'undefined' || typeof WebSocket === 'undefined') return;
    this.closeSignaling();
    this.becomeGuest();
    const bytes = new Uint8Array(18);
    crypto.getRandomValues(bytes);
    this.raceToken = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    this.raceIndex = null;
    this.emitStatus({ mode: 'race_server', roomCode: '', state: 'signaling', statusText: tx('game.connection.joiningRace'), left: undefined });
    this.emitRaceStatus({ state: 'joining', startsMs: null, text: '' });
    this.openRaceServer('next', 0);
  }

  /** Leaves the scheduled race (or its lobby); a race under way ends here */
  public leaveScheduledRace(): void {
    if (!this.raceWs && this.raceStatus.state === 'idle') return;
    this.closeRaceServer();
    this.becomeGuest();
    this.emitStatus({ mode: 'local', state: 'idle', statusText: tx('game.connection.idle') });
  }

  /** Closes the race server's socket without telling the game anything (the caller says what happens next) */
  private closeRaceServer(): void {
    if (this.raceRetry !== null) clearTimeout(this.raceRetry);
    this.raceRetry = null;
    if (this.raceKeepaliveTimer !== null) clearInterval(this.raceKeepaliveTimer);
    this.raceKeepaliveTimer = null;
    this.stationarySinceMs = null;
    this.clearRaceWelcomeTimer();
    this.serverInbox.clear();
    const ws = this.raceWs;
    this.raceWs = null;
    this.raceIndex = null;
    this.scheduledRace = null;
    if (ws) {
      ws.onmessage = null;
      ws.onclose = null;
      try {
        ws.close();
      } catch {
        // Ignore close error
      }
    }
    if (this.raceStatus.state !== 'idle') this.emitRaceStatus({ state: 'idle', startsMs: null, text: '' });
  }

  /** The entry failed or was lost: back to no race, with the reason */
  private failRace(text: string): void {
    this.closeRaceServer();
    this.becomeGuest();
    this.emitStatus({ mode: 'local', state: 'idle', statusText: text });
    this.emitRaceStatus({ state: 'error', startsMs: null, text });
  }

  private clearRaceWelcomeTimer(): void {
    if (this.raceWelcomeTimer !== null) clearTimeout(this.raceWelcomeTimer);
    this.raceWelcomeTimer = null;
  }

  /**
   * Opens the socket to a race ("next", or the number of the one to get back into). `welcomeRetries`: sockets already
   * opened again for this entry after one got no welcome
   */
  private openRaceServer(which: 'next' | number, attempt: number, welcomeRetries = 0): void {
    // The entry this is for: one joined again meanwhile has a secret of its own, and its own read
    const token = this.raceToken;
    /** Still waiting on this entry: not left, failed, or replaced by another race or room meanwhile */
    const current = () => this.raceToken === token && this.raceStatus.state !== 'idle' && this.raceStatus.state !== 'error';
    // Asked again now when the last read got no answer, which is said as such, not as races being off
    void readOnlineConfig({ fresh: true }).then(({ config, reach }) => {
      // Left, or another race or room chosen, while the config was read
      if (!current() || this.raceWs) return;
      if (reach === 'unreachable' && !config.races) {
        this.failRace(tx('game.connection.raceServerUnreachable'));
        return;
      }
      const url = config.races
        ? // (`timed=1`, `pits=1`: this build runs timed races, with its pit crew, so the hourly long race takes it)
          onlineSocketUrl(`/races/${which}?peer=${encodeURIComponent(this.localPeerId)}&token=${token}&v=${PROTOCOL_VERSION}&sched=${RACE_SCHEDULE_VERSION}&timed=1&pits=1`)
        : null;
      if (!url) {
        this.failRace(tx('game.connection.racesOff'));
        return;
      }
      let ws: WebSocket;
      try {
        ws = new WebSocket(url);
      } catch {
        this.failRace(tx('game.connection.raceServerUnreachable'));
        return;
      }
      this.raceWs = ws;
      ws.binaryType = 'arraybuffer';
      if (this.raceKeepaliveTimer !== null) clearInterval(this.raceKeepaliveTimer);
      this.raceKeepaliveTimer = setInterval(() => {
        if (this.raceWs === ws && ws.readyState === WebSocket.OPEN) {
          try {
            ws.send('ping');
          } catch {
            // Close handler retries
          }
        }
      }, RACE_SERVER_KEEPALIVE_MS);
      let welcomed = false;
      // No welcome in time: this socket is given up, and one more is tried before the entry fails
      this.clearRaceWelcomeTimer();
      this.raceWelcomeTimer = setTimeout(() => {
        this.raceWelcomeTimer = null;
        if (this.raceWs !== ws || welcomed) return;
        this.raceWs = null;
        ws.onmessage = null;
        ws.onclose = null;
        try {
          ws.close();
        } catch {
          // Ignore close error
        }
        if (welcomeRetries < RACE_WELCOME_RETRIES) this.openRaceServer(which, attempt, welcomeRetries + 1);
        else this.failRace(tx('game.connection.raceServerUnreachable'));
      }, this.raceWelcomeTimeoutMs);

      ws.onmessage = (ev) => {
        if (this.raceWs !== ws) return;
        if (ev.data instanceof ArrayBuffer) {
          // The other cars' states, as the server cleaned and passed them on (a bundle a tick)
          this.takeServerStates(ev.data);
          return;
        }
        if (typeof ev.data !== 'string' || ev.data === 'pong' || ev.data.length > 65536) return;
        let data: Record<string, unknown>;
        try {
          data = JSON.parse(ev.data);
        } catch {
          return;
        }
        if (!data || typeof data !== 'object') return;
        if (typeof data.t === 'string') {
          if (data.t === 'welcome' && typeof data.startsMs === 'number' && typeof data.now === 'number' && typeof data.index === 'number') {
            welcomed = true;
            this.clearRaceWelcomeTimer();
            attempt = 0;
            this.raceIndex = data.index;
            // The race's pair is the server's word (race-rotation.ts), on its start as the welcome says it
            const race = parseScheduledRace({ ...(data.race as object), startsMs: data.startsMs, index: data.index }, Date.now() - data.now);
            if (race) {
              this.scheduledRace = race;
              this.onScheduledRace?.(race);
            }
            // The server's start time on this device's clock (off by the trip here, which a countdown doesn't show)
            this.emitRaceStatus({ state: 'joined', startsMs: data.startsMs - data.now + Date.now(), text: '' });
            this.emitStatus({ mode: 'race_server', state: 'connected', statusText: tx('game.connection.inNextRace') });
            // A socket opened again (the last one was lost): the server keeps a car's name with its socket and makes
            // its grid from the cars that have one, and the lobby's host is the same, so nothing else says hello again
            if (this.hostId !== null) {
              this.sendControl(this.helloMessage());
              this.sendControl({ type: 'identify', driverKey: getOrCreateDriverKey() });
            }
          } else if (data.t === 'error' && data.code === 'car_class_mismatch') {
            const s = sanitizeLobbySettings({ carClass: data.requiredClass, vehicle: data.requiredVehicle });
            this.onRoomCarRule?.({ carClass: s.carClass, vehicle: s.vehicle }, this.lobby?.settings.trackId);
          } else if (data.t !== 'welcome') {
            this.failRace(raceRefusal(String(data.t)));
            // Turned away for its version: said with what to do about it
            if (data.t === 'update') this.noteLeft({ why: 'version' });
          }
          return;
        }
        // Text is control only: car states come in binary
        if (data.ctl !== undefined) this.handleEnvelope(data as unknown as ControlEnvelope, null);
      };

      ws.onclose = () => {
        if (this.raceWs !== ws) return; // Closed on purpose
        this.raceWs = null;
        this.clearRaceWelcomeTimer();
        // Lost during the race (or its lobby): get back in, a few times. Never got in at all: say so
        const index = this.raceIndex;
        if (welcomed && index !== null && attempt < RACE_RECONNECT_MS.length) {
          this.raceRetry = setTimeout(() => {
            this.raceRetry = null;
            this.openRaceServer(index, attempt + 1);
          }, RACE_RECONNECT_MS[attempt]);
          return;
        }
        this.failRace(welcomed ? tx('game.connection.raceLost') : tx('game.connection.raceServerUnreachable'));
        // Out of a race it was in (never for one it didn't get into: the Races card says that)
        if (welcomed) this.noteLeft({ why: 'lost_host' });
      };
    }).catch((err: unknown) => {
      // The read or the socket's setup threw: said as the server out of reach, never left on "joining"
      console.error('Race server entry failed', err);
      if (current()) this.failRace(tx('game.connection.raceServerUnreachable'));
    });
  }

  /**
   * 100% Brokerless Manual SDP Offer Generator (works forever with zero servers).
   */
  public async createManualOffer(): Promise<string> {
    if (typeof window === 'undefined' || typeof RTCPeerConnection === 'undefined') {
      return '';
    }
    const remoteId = `manual_${Math.random().toString(36).slice(2, 7)}`;
    // A room left on the broker would keep retrying and write its own status over this mode's
    this.closeSignaling();
    this.becomeHost();
    // A new offer replaces one still waiting for its answer: close that one rather than leave it in rtcPeers forever
    if (this.manualPendingPc) this.closeManualPeer(this.manualPendingPc);
    // The same failure and grace handling as a room's connections (there is no broker here to send candidates to)
    const pc = this.createPeerConnection(remoteId, remoteId);
    this.manualPendingPc = pc;

    const dc = pc.createDataChannel(STATE_CHANNEL, {
      ordered: false,
      maxRetransmits: 0,
    });
    const ctl = pc.createDataChannel(CONTROL_CHANNEL, { ordered: true });
    const entry: WebRtcPeerEntry = { remoteId, pc, dc, ctl };
    this.rtcPeers.set(remoteId, entry);
    this.bindDataChannel(remoteId, dc);
    this.bindControlChannel(entry, ctl);

    this.emitStatus({
      mode: 'manual_sdp',
      state: 'signaling',
      statusText: tx('game.connection.makingOffer'),
    });

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await this.waitForIceGathering(pc, 1800);

    const token = btoa(JSON.stringify(pc.localDescription));
    this.emitStatus({
      mode: 'manual_sdp',
      state: 'signaling',
      statusText: tx('game.connection.offerReady'),
    });
    return token;
  }

  /**
   * Accepts a base64 Manual SDP Offer and returns a base64 SDP Answer token.
   */
  public async acceptManualOfferAndCreateAnswer(offerToken: string): Promise<string> {
    if (typeof window === 'undefined' || typeof RTCPeerConnection === 'undefined') {
      return '';
    }
    const remoteId = `manual_host_${Math.random().toString(36).slice(2, 7)}`;
    // Parsed before anything is set up: a mangled token throws here without leaving a half-built peer behind
    const offerDesc = JSON.parse(atob(offerToken.trim()));
    this.closeSignaling();
    this.becomeGuest();
    const pc = this.createPeerConnection(remoteId, remoteId);
    const entry: WebRtcPeerEntry = { remoteId, pc, dc: null };
    this.rtcPeers.set(remoteId, entry);
    pc.ondatachannel = (ev) => this.acceptChannel(entry, ev.channel);

    try {
      await pc.setRemoteDescription(new RTCSessionDescription(offerDesc));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await this.waitForIceGathering(pc, 1800);
    } catch (err) {
      // A dead entry would keep rtcPeers non-empty, which makes this tab ignore same-browser lobbies
      this.closeManualPeer(pc);
      throw err;
    }

    const answerToken = btoa(JSON.stringify(pc.localDescription));
    this.emitStatus({
      mode: 'manual_sdp',
      state: 'signaling',
      statusText: tx('game.connection.answerReady'),
    });
    return answerToken;
  }

  /**
   * Completes the manual WebRTC P2P handshake on the host using the guest's Answer token.
   */
  public async acceptManualAnswer(answerToken: string): Promise<void> {
    const pc = this.manualPendingPc;
    if (!pc) return;
    const answerDesc = JSON.parse(atob(answerToken.trim()));
    await pc.setRemoteDescription(new RTCSessionDescription(answerDesc));
    // Answered: no longer the offer waiting, so the next offer (for another player) leaves this connection alone
    if (this.manualPendingPc === pc) this.manualPendingPc = null;
    // Connected only once its channel opens (bindDataChannel); until then it is still being set up
    if (this.openPeerCount() === 0) {
      this.emitStatus({ mode: 'manual_sdp', state: 'signaling', statusText: tx('game.connection.answerAccepted') });
    }
  }

  private waitForIceGathering(
    pc: RTCPeerConnection,
    timeoutMs: number
  ): Promise<void> {
    if (pc.iceGatheringState === 'complete') {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pc.removeEventListener('icegatheringstatechange', checkState);
        resolve();
      }, timeoutMs);
      const checkState = () => {
        if (pc.iceGatheringState === 'complete') {
          clearTimeout(timer);
          pc.removeEventListener('icegatheringstatechange', checkState);
          resolve();
        }
      };
      pc.addEventListener('icegatheringstatechange', checkState);
    });
  }

  private closeSignaling(): void {
    this.signalGen++;
    this.closeRaceServer();
    this.clearBrokerTimers();
    const ws = this.signalingWs;
    this.signalingWs = null;
    if (ws) {
      // Silenced first: closing on purpose is not the broker dropping us
      ws.onmessage = null;
      ws.onclose = null;
      try {
        ws.close();
      } catch {
        // Ignore close error
      }
    }
  }

  /**
   * Maps a peer's stamps to this clock: the fastest gap between a packet leaving (its stamp, plus how late in its
   * frame it went out) and arriving here over GAP_WINDOW_S is the fastest trip plus the clocks' offset, and half the
   * fastest round trip of the last minute is the fastest trip. Minimums, as a late packet or a stall only ever adds
   * delay: an average follows it. The mapping slides slowly, and takes a big change (the first round trip, a clock
   * step) at once.
   */
  private updateTiming(buf: PeerSnapshotBuffer, pkt: NetworkVehiclePacket, now: number): void {
    const gap = now - (pkt.timestampMs + (pkt.sendDelayMs ?? 0));
    const sec = Math.floor(now / 1000);
    const mins = buf.gapMins;
    const last = mins[mins.length - 1];
    if (last && last.sec === sec) last.gapMs = Math.min(last.gapMs, gap);
    else mins.push({ sec, gapMs: gap });
    while (mins.length > 0 && mins[0].sec <= sec - GAP_WINDOW_S) mins.shift();
    let minGap = gap;
    for (const m of mins) minGap = Math.min(minGap, m.gapMs);
    const rtt = this.fastestRttMs(buf.peerId, now);
    const target = minGap - (rtt ?? 0) / 2;
    const prev = buf.mapMs;
    if (prev === null || Math.abs(target - prev) > TIMING_SNAP_MS || (rtt !== null && !buf.mapHadRtt)) {
      // A clock step: the snapshots stamped on the old mapping mean nothing on this one
      if (prev !== null && Math.abs(target - prev) > CLOCK_OFFSET_SNAP_MS) buf.snapshots.length = 0;
      buf.mapMs = target;
    } else {
      const step = (TIMING_SLEW_MS_PER_S * Math.max(0, now - buf.mapAtMs)) / 1000;
      buf.mapMs = prev + Math.max(-step, Math.min(step, target - prev));
    }
    buf.mapAtMs = now;
    buf.mapHadRtt = rtt !== null;
  }

  /** The fastest round trip to a peer in the last minute (ms), or null before the first */
  private fastestRttMs(peerId: string, now: number): number | null {
    // An AI driver's packets come straight from the host, which nobody pings under the AI's id: the host's round trip
    // times them. Likewise, in star-relayed server modes we ping only the server/host (not O(N^2) peer pings).
    if (isRoomAiId(peerId) && !this.isHost && this.hostId) peerId = this.hostId;
    let samples = this.rttSamples.get(peerId);
    if (!samples && (this.inScheduledRace || (this.stateViaServer() && !this.isHost)) && this.hostId) {
      samples = this.rttSamples.get(this.hostId);
    }
    if (!samples) return null;
    let best: number | null = null;
    for (const s of samples) if (s.atMs > now - RTT_WINDOW_MS && (best === null || s.rttMs < best)) best = s.rttMs;
    return best;
  }

  private addRttSample(peerId: string, rttMs: number, atMs: number): void {
    let samples = this.rttSamples.get(peerId);
    if (!samples) {
      if (this.rttSamples.size >= 64) this.rttSamples.clear();
      samples = [];
      this.rttSamples.set(peerId, samples);
    }
    samples.push({ atMs, rttMs });
    while (samples.length > 0 && samples[0].atMs <= atMs - RTT_WINDOW_MS) samples.shift();
    if (samples.length > 300) samples.shift();
  }

  /**
   * Takes a car state packet into the peer's buffer, its stamp mapped to this clock (updateTiming). `receiveClockMs` is
   * the arrival time on the clock `update()` is given (default `this.clock`, performance.now(), the clock of
   * requestAnimationFrame's timestamp); pass it when driving `update()` from another clock. `pkt` must come from
   * sanitizePacket (or be built by trusted code, like the AI field's): it is not re-checked. `merged`: older packets
   * of the car received with it but not taken in (`serverInbox`), which its packet loss counts as received
   */
  public ingestPacket(pkt: NetworkVehiclePacket, isAiPeer = false, receiveClockMs?: number, merged = 0): void {
    const now = receiveClockMs !== undefined && Number.isFinite(receiveClockMs) ? receiveClockMs : this.clock();
    if (!isAiPeer) {
      this.memberHeard(pkt.peerId, now);
      this.onPeerState?.(pkt, this.hostNowMs(now));
      if (
        this.isHost &&
        this.activeQualifying &&
        pkt.race?.id === this.activeQualifying.id &&
        typeof pkt.race.best === 'number' &&
        this.recordHostQualifyingLap(pkt.peerId, pkt.race.best)
      ) {
        this.refreshQualifyingTimes();
        this.broadcastLobby();
      }
    }
    let buffer = this.peers.get(pkt.peerId);
    if (!buffer) {
      buffer = {
        peerId: pkt.peerId,
        driverCode: pkt.driverCode,
        teamColorHex: pkt.teamColorHex,
        isAiPeer,
        lastSeq: -1,
        seqWindow: { received: 0, expected: 0, startMs: now },
        lossPct: 0,
        lastArrivalMs: now,
        hasArrivalSample: false,
        jitterMs: 0,
        adaptiveDelayMs: Math.max(INTERP_DELAY_MIN_MS, Math.min(INTERP_DELAY_MAX_MS, this.interpolationDelayMs)),
        snapshots: [],
        lastReceivedMs: now,
        mapMs: null,
        mapAtMs: now,
        mapHadRtt: false,
        gapMins: [],
        lastSenderTimestampMs: -Infinity,
        clockRestart: null,
        renderedState: {
          peerId: pkt.peerId,
          driverCode: pkt.driverCode,
          teamColorHex: pkt.teamColorHex,
          position: new THREE.Vector3(...pkt.pos),
          quaternion: new THREE.Quaternion(...pkt.quat),
          linearVelocity: new THREE.Vector3(...pkt.linVel),
          steerAngle: pkt.steerAngle,
          wheelRPMs: [...pkt.wheelRPMs],
          throttle: pkt.throttle,
          brake: pkt.brake,
          trackS: pkt.trackS,
          speedKmh: pkt.speedKmh,
          isAiPeer,
          // Only ever taken from the host, listed in its lobby (acceptsRoomAiPacket)
          ...(isRoomAiId(pkt.peerId) ? { bot: true } : {}),
        },
        predict: {
          corrPos: new THREE.Vector3(),
          corrQuat: new THREE.Quaternion(),
          newestTs: -Infinity,
          lastMs: 0,
          graceUntilMs: 0,
          primed: false,
          hidden: false,
          overStall: false,
        },
      };
      this.peers.set(pkt.peerId, buffer);
    }

    let prevSenderTs = buffer.lastSenderTimestampMs;
    let syncedTimestampMs = now;
    if (Number.isFinite(pkt.timestampMs)) {
      // Drop out-of-order packets: judged on the sender's own clock, which the mapping cannot reorder. However, a
      // reloaded guest keeps its peerId in sessionStorage while performance.now() and seq restart near 0; confirm a
      // restart after consecutive strictly increasing packets on the new timeline within CLOCK_RESTART_WINDOW_MS.
      if (pkt.timestampMs <= buffer.lastSenderTimestampMs) {
        const hasSeq = typeof pkt.seq === 'number' && Number.isFinite(pkt.seq);
        const seqReset =
          hasSeq && buffer.lastSeq >= 0 && pkt.seq! < buffer.lastSeq && pkt.seq! <= CLOCK_RESTART_MAX_SEQ;
        const backJump = buffer.lastSenderTimestampMs - pkt.timestampMs > CLOCK_OFFSET_SNAP_MS;
        // A restart always steps the sender's clock back past the snap threshold: anything nearer is a reordered packet
        // on the unordered, unretransmitted state channel (a session shorter than that catches up on its own). With
        // seq on both old and new packets, a real reload also resets seq near 0: a high seq on a lower timestamp is an
        // out-of-order / stall packet, never a clock restart.
        const eligible = backJump && (seqReset || !hasSeq || buffer.lastSeq < 0);
        if (!eligible) {
          buffer.clockRestart = null;
          return;
        }
        let cand = buffer.clockRestart;
        if (cand && now - cand.firstArrivalMs <= CLOCK_RESTART_WINDOW_MS) {
          if (pkt.timestampMs > cand.lastTs && (!hasSeq || pkt.seq! > cand.lastSeq)) {
            if (now - cand.lastArrivalMs >= CLOCK_RESTART_MIN_STEP_MS) {
              cand.lastTs = pkt.timestampMs;
              cand.lastSeq = hasSeq ? pkt.seq! : -1;
              cand.lastArrivalMs = now;
              cand.count += 1;
            }
          } else {
            cand = {
              lastTs: pkt.timestampMs,
              lastSeq: hasSeq ? pkt.seq! : -1,
              count: 1,
              firstArrivalMs: now,
              lastArrivalMs: now,
            };
            buffer.clockRestart = cand;
          }
        } else {
          cand = {
            lastTs: pkt.timestampMs,
            lastSeq: hasSeq ? pkt.seq! : -1,
            count: 1,
            firstArrivalMs: now,
            lastArrivalMs: now,
          };
          buffer.clockRestart = cand;
        }
        const requiredCount = seqReset ? 2 : 3;
        if (cand.count < requiredCount) return;
        this.resetPeerBufferForClockRestart(buffer, now);
        prevSenderTs = -Infinity;
      } else {
        buffer.clockRestart = null;
      }
      buffer.lastSenderTimestampMs = pkt.timestampMs;
      if (this.timingOracle) buffer.mapMs = this.timingOracle(pkt.peerId, pkt.timestampMs) - pkt.timestampMs;
      else this.updateTiming(buffer, pkt, now);
      syncedTimestampMs = pkt.timestampMs + (buffer.mapMs ?? 0);
      // Keep the local stamps strictly increasing while the offset slews
      const lastSnap = buffer.snapshots[buffer.snapshots.length - 1];
      if (lastSnap && syncedTimestampMs <= lastSnap.timestampMs) syncedTimestampMs = lastSnap.timestampMs + 1;
    }
    // Loss from gaps in the sender's counter (5 s windows), jitter from RFC 3550 inter-arrival transit spread
    // (send-rate agnostic, so 20 Hz RaceServer and 30 fps senders never register false jitter)
    if (typeof pkt.seq === 'number' && Number.isFinite(pkt.seq)) {
      const w = buffer.seqWindow;
      const expected = buffer.lastSeq >= 0 && pkt.seq > buffer.lastSeq ? Math.min(100, pkt.seq - buffer.lastSeq) : 1;
      w.received += Math.min(expected, 1 + Math.max(0, Math.floor(merged)));
      w.expected += expected;
      buffer.lastSeq = pkt.seq;
      if (now - w.startMs > 5000) {
        buffer.lossPct = w.expected > 0 ? Math.max(0, Math.round((1 - w.received / w.expected) * 1000) / 10) : 0;
        w.received = 0;
        w.expected = 0;
        w.startMs = now;
      }
    }
    // A gap between arrivals that spans a local stall (no frame for a while: the packets wait in this page's queue, or
    // the stall just ended) is this page's, not the network's: it is no jitter sample
    const acrossStall =
      (this.lastFrameMs > -Infinity && now - this.lastFrameMs > LOCAL_STALL_MS) || buffer.lastArrivalMs < this.stallToMs;
    if (buffer.hasArrivalSample && !acrossStall) {
      const arrivalDelta = now - buffer.lastArrivalMs;
      const sampleJitter =
        prevSenderTs > -Infinity && Number.isFinite(pkt.timestampMs)
          ? Math.abs(arrivalDelta - (pkt.timestampMs - prevSenderTs))
          : Math.abs(arrivalDelta - 1000 / this.activeStateSendHz());
      buffer.jitterMs += (Math.min(500, sampleJitter) - buffer.jitterMs) * 0.1;
      const targetDelayMs = Math.max(
        INTERP_DELAY_MIN_MS,
        Math.min(INTERP_DELAY_MAX_MS, Math.max(INTERP_DELAY_MIN_MS, this.interpolationDelayMs) + buffer.jitterMs * 2.5),
      );
      const alpha = targetDelayMs > buffer.adaptiveDelayMs ? INTERP_DELAY_RISE_ALPHA : INTERP_DELAY_FALL_ALPHA;
      buffer.adaptiveDelayMs += (targetDelayMs - buffer.adaptiveDelayMs) * alpha;
    }
    buffer.hasArrivalSample = true;
    buffer.lastArrivalMs = now;
    buffer.lastReceivedMs = now;
    // Every caller passes a packet sanitizePacket already cleaned, so its fields are used as they are (checking them
    // again here was a second copy of the rules that could drift from the first)
    // Identity can change mid-session (profile edit)
    buffer.driverCode = pkt.driverCode;
    buffer.teamColorHex = pkt.teamColorHex;
    buffer.renderedState.driverCode = buffer.driverCode;
    buffer.renderedState.teamColorHex = buffer.teamColorHex;
    buffer.renderedState.liveryId = pkt.liveryId;
    buffer.renderedState.customLivery = pkt.customLivery;
    buffer.renderedState.name = pkt.name;
    buffer.renderedState.race = pkt.race;
    buffer.renderedState.hazard = pkt.hz === true;
    buffer.renderedState.inPit = pkt.pit === true;
    buffer.renderedState.offTrack = pkt.off === true;
    buffer.renderedState.flash = pkt.fl === true;
    // The sender may switch car or circuit mid-session
    buffer.renderedState.vehicle = pkt.vehicle;
    buffer.renderedState.trackId = pkt.trackId;

    const localPacket: NetworkVehiclePacket = {
      ...pkt,
      timestampMs: syncedTimestampMs,
    };
    buffer.snapshots.push(localPacket);
    if (buffer.snapshots.length > 12) {
      buffer.snapshots.shift();
    }
  }

  /**
   * Re-anchors a peer's snapshot buffer after a confirmed sender clock restart (e.g. a guest reloading its tab while
   * keeping its peerId in sessionStorage). Clears stale timing, sequence, and prediction state so the car reappears
   * immediately with clean contact grace instead of waiting for the 5 s silence eviction timer.
   */
  private resetPeerBufferForClockRestart(buffer: PeerSnapshotBuffer, now: number): void {
    buffer.snapshots.length = 0;
    buffer.mapMs = null;
    buffer.mapAtMs = now;
    buffer.mapHadRtt = false;
    buffer.gapMins.length = 0;
    buffer.lastSenderTimestampMs = -Infinity;
    buffer.lastSeq = -1;
    buffer.seqWindow = { received: 0, expected: 0, startMs: now };
    buffer.lossPct = 0;
    buffer.hasArrivalSample = false;
    buffer.jitterMs = 0;
    buffer.clockRestart = null;
    buffer.predict.primed = false;
    buffer.predict.hidden = false;
    buffer.predict.overStall = false;
    buffer.predict.newestTs = -Infinity;
    buffer.predict.corrPos.set(0, 0, 0);
    buffer.predict.corrQuat.identity();
  }

  /**
   * Effective outbound car-state send rate (Hz): 20 Hz over a server's WebSocket (scheduled races, rooms past 8 cars),
   * throttled to 2 Hz when solo on the grid, finished, or parked/waiting on the grid for >2 s to cut Cloudflare DO
   * message volume; 60 Hz over direct WebRTC P2P.
   */
  private activeStateSendHz(localPacket?: Omit<NetworkVehiclePacket, 'peerId' | 'timestampMs'> | null, nowMs?: number): number {
    const onServer = this.inScheduledRace || this.stateViaServer();
    if (!onServer) {
      // Guest connected to host via TURN relay: throttle outbound state from 60 Hz to 20 Hz (3x less TURN bandwidth)
      if (!this.isHost && this.rtcPeers.size > 0) {
        let anyOpen = false;
        let allTurn = true;
        for (const e of this.rtcPeers.values()) {
          if (e.refused || e.dc?.readyState !== 'open') continue;
          anyOpen = true;
          if (e.viaTurn !== true) {
            allTurn = false;
            break;
          }
        }
        if (anyOpen && allTurn) return Math.min(this.stateSendHz, this.raceServerStateSendHz);
      }
      return this.stateSendHz;
    }
    const base = Math.min(this.stateSendHz, this.raceServerStateSendHz);
    if (!localPacket) return base;
    if (this.inScheduledRace && this.activeRace && this.activeRace.grid.length <= 1) return Math.min(base, SERVER_IDLE_STATE_SEND_HZ);
    const finished = localPacket.race?.fin != null;
    if (finished) return Math.min(base, SERVER_IDLE_STATE_SEND_HZ);
    const stationary =
      localPacket.speedKmh < 0.5 &&
      localPacket.throttle < 0.05 &&
      localPacket.brake < 0.05 &&
      Math.abs(localPacket.steerAngle) < 0.02;
    if (
      stationary &&
      nowMs !== undefined &&
      this.stationarySinceMs !== null &&
      nowMs - this.stationarySinceMs >= SERVER_STATIONARY_IDLE_MS
    ) {
      return Math.min(base, SERVER_IDLE_STATE_SEND_HZ);
    }
    return base;
  }

  /**
   * Publishes the local car's state (60 Hz over WebRTC P2P, 20 Hz over scheduled-race WebSocket) across
   * BroadcastChannel, WebRTC data channels and the race server, and returns the remote cars as drawn now. With no car
   * to send (`null`: the game lost its picture and waits) the room still runs, but nothing goes out: the others see
   * the car fade and go, as when a player leaves, rather than a car parked where it stopped.
   */
  public update(
    nowMs: number,
    localPacket: Omit<NetworkVehiclePacket, 'peerId' | 'timestampMs'> | null
  ): InterpolatedPeerState[] {
    // A local stall ends with this frame: every car drawn before it waits for a fresh packet to be placed again
    if (this.lastFrameMs > -Infinity && nowMs - this.lastFrameMs > LOCAL_STALL_MS) {
      this.stallFromMs = this.lastFrameMs;
      this.stallToMs = nowMs;
      for (const buf of this.peers.values()) if (buf.predict.primed) buf.predict.overStall = true;
    }
    this.lastFrameMs = nowMs;
    // A fixed schedule: the next packet is due one interval after the last was due, not after it went out, so the rate
    // holds at any frame rate. A frame up to a quarter interval early counts (display frames jitter); a frame more
    // than an interval late (a hitch, a tab in the background) starts the schedule again rather than sending a burst
    if (localPacket) {
      const stationary =
        localPacket.speedKmh < 0.5 &&
        localPacket.throttle < 0.05 &&
        localPacket.brake < 0.05 &&
        Math.abs(localPacket.steerAngle) < 0.02;
      if (stationary) {
        if (this.stationarySinceMs === null) this.stationarySinceMs = nowMs;
      } else {
        this.stationarySinceMs = null;
      }
    } else {
      this.stationarySinceMs = null;
    }
    const intervalMs = 1000 / this.activeStateSendHz(localPacket, nowMs);
    const activeRule = this.activeVehicleRule();
    const localVehicleBlocked =
      localPacket !== null &&
      activeRule !== null &&
      !isVehicleAllowed(localPacket.vehicle ?? this.localVehicle, activeRule, { allowUnspecified: false });
    const canSendState = !this.inScheduledRace || (this.activeRace !== null && this.raceWs?.readyState === WebSocket.OPEN);
    if (localPacket && canSendState && !localVehicleBlocked && nowMs >= this.nextSendDueMs - intervalMs / 4) {
      this.nextSendDueMs = nowMs - this.nextSendDueMs >= intervalMs ? nowMs + intervalMs : this.nextSendDueMs + intervalMs;
      // Stamped with the frame's time, the moment its pose is from; how much later it leaves goes with it, so a
      // receiver's timing counts from the send (a clock other than the frame's reads as on time)
      const lateMs = this.clock() - nowMs;
      const fullPacket: NetworkVehiclePacket = {
        ...localPacket,
        peerId: this.localPeerId,
        timestampMs: nowMs,
        sendDelayMs: lateMs > 0 && lateMs < 1000 ? lateMs : 0,
        seq: this.seq++,
      };
      // Binary: the name, car and race progress go along when they change, and every STATE_INFO_EVERY_MS anyway (a
      // receiver keeps the last it had). A change goes in the next three packets, in case one is lost
      const infoJson = stateInfoJson(fullPacket);
      if (infoJson !== this.sentInfoJson) {
        this.sentInfoJson = infoJson;
        this.infoRepeats = 3;
      }
      const withInfo = this.infoRepeats > 0 || nowMs - this.sentInfoMs >= STATE_INFO_EVERY_MS;
      if (withInfo) {
        this.infoRepeats = Math.max(0, this.infoRepeats - 1);
        this.sentInfoMs = nowMs;
      }
      const binary = encodeState(fullPacket, withInfo ? infoJson : undefined);
      const viaServer = this.stateViaServer();

      if (this.inScheduledRace) {
        // The race server passes cars on only once the race is made, so nothing is sent while waiting in its lobby
        if (this.activeRace && this.raceWs?.readyState === WebSocket.OPEN) {
          try {
            this.raceWs.send(binary);
          } catch {
            // Ignore send failure
          }
        }
      } else if (this.channel) {
        try {
          this.channel.postMessage(fullPacket);
        } catch {
          // Ignore postMessage failure
        }
      }
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        try {
          this.ws.send(JSON.stringify(fullPacket));
        } catch {
          // Ignore send failure
        }
      }
      if (viaServer) {
        // A big room: to its server, which passes it on to everyone
        try {
          this.signalingWs?.send(binary);
        } catch {
          // Ignore send failure
        }
      }
      if (this.isHost) {
        // To every guest in the tick's bundle (in a server-relayed room only guests on the fallback take it)
        if (!viaServer || this.p2pFallbackGuests()) this.p2pRelay.put('host', fullPacket, withInfo);
      } else if (!viaServer) {
        for (const entry of this.rtcPeers.values()) {
          if (entry.dc && entry.dc.readyState === 'open' && !entry.refused) {
            try {
              entry.dc.send(binary);
            } catch {
              // Ignore DataChannel send failure
            }
          }
        }
      }
    }

    // Host: the tick's bundles to the guests, on the same schedule as its own state (whether or not it has a car). While
    // its AI cars run they go out after them (publishBots comes later in the frame), so they ride in the same bundle
    if (nowMs - this.lastBotPublishMs > 100) this.relayTick(nowMs, intervalMs);
    if (this.watchQueues.size > 0) this.flushWatchQueues(this.clock());

    // A server's cars: the newest packet of each since the last frame, at the time it arrived
    if (this.serverInbox.size > 0) {
      for (const { pkt, atMs, merged } of this.serverInbox.values()) this.ingestPacket(pkt, false, atMs, merged);
      this.serverInbox.clear();
    }

    this.tickControl(nowMs);

    const activeStates: InterpolatedPeerState[] = [];

    for (const [peerId, buf] of this.peers.entries()) {
      const silentMs = this.silentMs(buf, nowMs);
      if (!buf.isAiPeer && silentMs > 5000) {
        this.peers.delete(peerId);
        continue;
      }
      // A room's AI car is gone with the race this guest followed
      if (buf.renderedState.bot && this.activeRace === null) {
        this.peers.delete(peerId);
        continue;
      }
      if (this.predictRemotePlayers && !buf.isAiPeer) {
        // Silent for long: no longer drawn (kept a while, so the car reappears cleanly at its true pose if it returns)
        if (silentMs > STALE_HIDE_MS) {
          buf.predict.hidden = true;
          continue;
        }
        this.predictPeer(buf, nowMs);
      } else {
        this.interpolatePeer(buf, nowMs - buf.adaptiveDelayMs);
      }
      activeStates.push(buf.renderedState);
    }

    return activeStates;
  }

  /**
   * How long nothing has been heard from a car (ms), the last local stall left out: its packets waited in this page's
   * queue meanwhile, and are taken in when the page runs again (`LOCAL_STALL_MS`)
   */
  private silentMs(buf: PeerSnapshotBuffer, nowMs: number): number {
    const silent = nowMs - buf.lastReceivedMs;
    const stalled = this.stallToMs - Math.max(this.stallFromMs, buf.lastReceivedMs);
    return stalled > 0 ? silent - stalled : silent;
  }

  /**
   * Host: sends the room's AI cars (room-ai.ts) as cars like its own, on every transport its own car goes on, on the
   * same fixed schedule: each with a packet counter and slow fields of its own. Only ids its lobby lists go out
   */
  public publishBots(nowMs: number, packets: readonly Omit<NetworkVehiclePacket, 'timestampMs' | 'seq' | 'sendDelayMs'>[]): void {
    if (!this.isHost || this.inScheduledRace || packets.length === 0) return;
    const intervalMs = 1000 / this.activeStateSendHz();
    this.lastBotPublishMs = nowMs;
    if (nowMs < this.nextBotSendDueMs - intervalMs / 4) {
      this.relayTick(nowMs, intervalMs);
      return;
    }
    this.nextBotSendDueMs = nowMs - this.nextBotSendDueMs >= intervalMs ? nowMs + intervalMs : this.nextBotSendDueMs + intervalMs;
    const lateMs = this.clock() - nowMs;
    const listed = this.roomAiIds();
    const viaServer = this.stateViaServer();
    const fallback = viaServer && this.p2pFallbackGuests();
    for (const pkt of packets) {
      if (!listed.has(pkt.peerId)) continue;
      let sent = this.botSends.get(pkt.peerId);
      if (!sent) {
        sent = { seq: 0, infoJson: '', infoMs: -Infinity, repeats: 0 };
        this.botSends.set(pkt.peerId, sent);
      }
      const full: NetworkVehiclePacket = {
        ...pkt,
        timestampMs: nowMs,
        sendDelayMs: lateMs > 0 && lateMs < 1000 ? lateMs : 0,
        seq: sent.seq++,
      };
      const infoJson = stateInfoJson(full);
      if (infoJson !== sent.infoJson) {
        sent.infoJson = infoJson;
        sent.repeats = 3;
      }
      const withInfo = sent.repeats > 0 || nowMs - sent.infoMs >= STATE_INFO_EVERY_MS;
      if (withInfo) {
        sent.repeats = Math.max(0, sent.repeats - 1);
        sent.infoMs = nowMs;
      }
      if (this.channel) {
        try {
          this.channel.postMessage(full);
        } catch {
          // Ignore postMessage failure
        }
      }
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        try {
          this.ws.send(JSON.stringify(full));
        } catch {
          // Ignore send failure
        }
      }
      // As the host's own car: to a big room's server, and in the guests' bundles (the next tick's)
      if (viaServer) {
        try {
          this.signalingWs?.send(encodeState(full, withInfo ? infoJson : undefined));
        } catch {
          // Ignore send failure
        }
      }
      if (!viaServer || fallback) this.p2pRelay.put('host', full, withInfo);
    }
    this.relayTick(nowMs, intervalMs);
  }

  /** Host: sends the tick's bundles when they are due (on the schedule of its own state) */
  private relayTick(nowMs: number, intervalMs: number): void {
    if (!this.isHost || this.p2pRelay.size === 0 || nowMs < this.nextRelayDueMs - intervalMs / 4) return;
    this.nextRelayDueMs = nowMs - this.nextRelayDueMs >= intervalMs ? nowMs + intervalMs : this.nextRelayDueMs + intervalMs;
    this.flushP2pRelay();
  }

  /**
   * The fastest round trip to a peer (ms), for transports that don't ping (and tests): it stands until the pings
   * measure a faster one
   */
  public setPeerRttMs(peerId: string, rttMs: number): void {
    if (!Number.isFinite(rttMs) || rttMs < 0) return;
    this.rtts.set(peerId, rttMs);
    this.rttSamples.set(peerId, [{ atMs: Infinity, rttMs }]);
  }

  /**
   * A human peer where it is now: the newest snapshot carried forward by its age (its stamp mapped to this clock, the
   * trip included: updateTiming), at the acceleration between the last two snapshots, the heading turned at the yaw rate.
   * What you see is then what you can touch. The jump a new packet makes in the prediction blends out over
   * PREDICT_SMOOTH_S; a big one (a reset) snaps and holds contact off for a moment.
   */
  private predictPeer(buf: PeerSnapshotBuffer, nowMs: number): void {
    const snaps = buf.snapshots;
    const out = buf.renderedState;
    const p = buf.predict;
    if (snaps.length === 0) {
      out.contactReady = false;
      return;
    }
    const s1 = snaps[snaps.length - 1];
    const s0 = snaps.length > 1 ? snaps[snaps.length - 2] : null;
    // The snapshot's stamp is mapped to this clock, the trip included (updateTiming)
    const ageS = (nowMs - s1.timestampMs) / 1000;
    // With its acceleration up to PREDICT_ACCEL_MAX_S, then constant velocity up to PREDICT_MAX_S, then gently damped
    // coast when stale: avoids quadratic overshoot under packet jitter while keeping fast cars smooth through stalls
    const h = Math.min(PREDICT_MAX_S, Math.max(0, ageS));
    const ha = Math.min(PREDICT_ACCEL_MAX_S, h);
    const hv = h - ha;
    const coastS = Math.max(0, Math.min(STALE_COAST_S, ageS) - h);
    let ax = 0;
    let ay = 0;
    let az = 0;
    if (s0) {
      const d = (s1.timestampMs - s0.timestampMs) / 1000;
      if (d >= 0.012 && d < 0.25) {
        ax = (s1.linVel[0] - s0.linVel[0]) / d;
        ay = (s1.linVel[1] - s0.linVel[1]) / d;
        az = (s1.linVel[2] - s0.linVel[2]) / d;
        const a = Math.hypot(ax, ay, az);
        if (a > PREDICT_MAX_ACCEL_MS2) {
          const k = PREDICT_MAX_ACCEL_MS2 / a;
          ax *= k;
          ay *= k;
          az *= k;
        }
      }
    }
    const yawRate = Number.isFinite(s1.angVel?.[1]) ? s1.angVel[1] : 0;
    let vx = s1.linVel[0] + ax * ha;
    const vy = s1.linVel[1] + ay * ha;
    let vz = s1.linVel[2] + az * ha;
    // Raw prediction (a yaw rate + is turning right: clockwise about +Y)
    const rawPos = this.tempVec0.set(
      s1.pos[0] + s1.linVel[0] * ha + 0.5 * ax * ha * ha + vx * hv,
      s1.pos[1] + s1.linVel[1] * ha + 0.5 * ay * ha * ha + vy * hv,
      s1.pos[2] + s1.linVel[2] * ha + 0.5 * az * ha * ha + vz * hv
    );
    let effTurn = yawRate * h;
    if (coastS > 0) {
      // Gently damp speed and yaw rate during a stall so a lagging car does not rocket straight into barriers
      const damp = Math.exp(-coastS * STALE_COAST_DECAY);
      const effCoast = STALE_COAST_DECAY > 0 ? (1 - damp) / STALE_COAST_DECAY : coastS;
      const w = yawRate * Math.exp(-coastS * 1.2);
      const turn = w * effCoast;
      effTurn += turn;
      const sinT = Math.abs(w) > 1e-6 ? Math.sin(turn) / w : effCoast;
      const cosT = Math.abs(w) > 1e-6 ? (Math.cos(turn) - 1) / w : 0;
      rawPos.x += vx * sinT + vz * cosT;
      rawPos.y += vy * effCoast;
      rawPos.z += -vx * cosT + vz * sinT;
      const c = Math.cos(turn);
      const sn = Math.sin(turn);
      const nx = (vx * c - vz * sn) * damp;
      vz = (vx * sn + vz * c) * damp;
      vx = nx;
    }
    const rawQuat = this.tempQuat0.setFromAxisAngle(AXIS_Y, -effTurn).multiply(this.tempQuat1.set(...s1.quat));

    const frameS = p.lastMs > 0 ? Math.min(LOCAL_STALL_MS / 1000, Math.max(0, (nowMs - p.lastMs) / 1000)) : 0;
    // Past a local stall, the others' packets get STALE_GHOST_MS to come in fresh before their age counts again
    if (p.overStall && nowMs - this.stallToMs > STALE_GHOST_MS) p.overStall = false;
    if (!p.primed || p.hidden) {
      p.corrPos.set(0, 0, 0);
      p.corrQuat.identity();
      p.graceUntilMs = nowMs + PREDICT_GRACE_MS;
      p.primed = true;
      p.hidden = false;
      p.overStall = false;
    } else if (p.overStall) {
      // Drawn last before a local stall: the first fresh packet places the car where it is, and it is touched at once.
      // It never jumped: this page stood still. Until then its pose is a guess, which an old packet's age keeps untouched
      if (s1.timestampMs !== p.newestTs && ageS <= PREDICT_MAX_S) {
        p.corrPos.set(0, 0, 0);
        p.corrQuat.identity();
        p.overStall = false;
      }
    } else if (s1.timestampMs !== p.newestTs) {
      // A new packet: carry on from where the car was shown, moved on over this frame
      const shown = this.tempVec1.copy(out.position).addScaledVector(out.linearVelocity, frameS);
      p.corrPos.copy(shown).sub(rawPos);
      const corrLen = p.corrPos.length();
      if (corrLen > PREDICT_HARD_SNAP_M) {
        p.corrPos.set(0, 0, 0);
        p.corrQuat.identity();
        p.graceUntilMs = nowMs + PREDICT_GRACE_MS;
      } else {
        if (corrLen > PREDICT_SNAP_M) p.graceUntilMs = nowMs + PREDICT_GRACE_MS;
        const shownQuat = this.tempQuat1.setFromAxisAngle(AXIS_Y, -(out.yawRateRadS ?? 0) * frameS).multiply(out.quaternion);
        p.corrQuat.copy(shownQuat).multiply(this.tempQuat2.copy(rawQuat).invert());
      }
    }
    // The correction blends out on every frame, also one with a new packet: with a packet every frame it would
    // otherwise never shrink, and the car would run on its own dead reckoning. High-jitter peers widen the blend time
    // constant smoothly, and large lag corrections (> PREDICT_SNAP_M) glide at bounded speed instead of teleporting.
    const smoothS = PREDICT_SMOOTH_S + Math.min(0.08, Math.max(0, buf.jitterMs - 20) * 0.002);
    const keep = Math.exp(-frameS / smoothS);
    const corrLenNow = p.corrPos.length();
    if (corrLenNow > PREDICT_SNAP_M) {
      const desiredStep = corrLenNow * (1 - keep);
      const maxStep = Math.max(0.05, PREDICT_MAX_CATCHUP_MS * frameS);
      const actualStep = Math.min(desiredStep, maxStep);
      p.corrPos.multiplyScalar(Math.max(0, (corrLenNow - actualStep) / corrLenNow));
    } else {
      p.corrPos.multiplyScalar(keep);
    }
    p.corrQuat.slerp(this.tempQuat1.identity(), 1 - keep);
    p.newestTs = s1.timestampMs;
    p.lastMs = nowMs;

    out.position.copy(rawPos).add(p.corrPos);
    out.quaternion.copy(p.corrQuat).multiply(rawQuat);
    out.linearVelocity.set(vx, vy, vz);
    out.yawRateRadS = yawRate;
    out.steerAngle = s1.steerAngle;
    out.wheelRPMs = [...s1.wheelRPMs];
    out.throttle = s1.throttle;
    out.brake = s1.brake;
    out.trackS = s1.trackS;
    out.speedKmh = s1.speedKmh;
    // No news by arrival time, only old news (held up by a stall), or heavy packet loss / jitter: ghost until stable. A
    // local stall is neither: its time is not silence, and old news just after it is what waited in this page's queue
    out.stale = this.silentMs(buf, nowMs) > STALE_GHOST_MS || (ageS * 1000 > STALE_GHOST_MS && !p.overStall);
    out.desync = buf.lossPct >= MP_HEAVY_LOSS_PCT || buf.jitterMs >= MP_HEAVY_JITTER_MS;
    out.contactReady = s0 !== null && ageS <= PREDICT_MAX_S && !out.stale && !out.desync && nowMs >= p.graceUntilMs;
  }

  /**
   * Cubic Hermite position/velocity spline interpolation + Quaternion slerp
   * or dead-reckoning extrapolation when renderTimeMs > latest snapshot.
   */
  private interpolatePeer(buf: PeerSnapshotBuffer, renderTimeMs: number): void {
    const snaps = buf.snapshots;
    const out = buf.renderedState;
    if (snaps.length === 0) return;

    if (snaps.length === 1) {
      const s = snaps[0];
      out.position.set(...s.pos);
      out.quaternion.set(...s.quat);
      out.linearVelocity.set(...s.linVel);
      out.steerAngle = s.steerAngle;
      out.wheelRPMs = [...s.wheelRPMs];
      out.throttle = s.throttle;
      out.brake = s.brake;
      out.trackS = s.trackS;
      out.speedKmh = s.speedKmh;
      return;
    }

    let idx0 = snaps.length - 2;
    for (let i = 0; i < snaps.length - 1; i++) {
      if (renderTimeMs >= snaps[i].timestampMs && renderTimeMs <= snaps[i + 1].timestampMs) {
        idx0 = i;
        break;
      }
    }

    const s0 = snaps[idx0];
    const s1 = snaps[idx0 + 1];
    const dtMs = Math.max(1, s1.timestampMs - s0.timestampMs);
    const dtSec = dtMs * 0.001;
    const rawT = (renderTimeMs - s0.timestampMs) / dtMs;

    if (rawT <= 1.0) {
      const t = Math.max(0, rawT);
      const t2 = t * t;
      const t3 = t2 * t;

      // Cubic Hermite basis functions
      const h00 = 2 * t3 - 3 * t2 + 1;
      const h10 = (t3 - 2 * t2 + t) * dtSec;
      const h01 = -2 * t3 + 3 * t2;
      const h11 = (t3 - t2) * dtSec;

      out.position.set(
        h00 * s0.pos[0] + h10 * s0.linVel[0] + h01 * s1.pos[0] + h11 * s1.linVel[0],
        h00 * s0.pos[1] + h10 * s0.linVel[1] + h01 * s1.pos[1] + h11 * s1.linVel[1],
        h00 * s0.pos[2] + h10 * s0.linVel[2] + h01 * s1.pos[2] + h11 * s1.linVel[2]
      );

      this.tempQuat0.set(...s0.quat);
      this.tempQuat1.set(...s1.quat);
      out.quaternion.copy(this.tempQuat0).slerp(this.tempQuat1, t);

      out.linearVelocity.set(
        s0.linVel[0] + (s1.linVel[0] - s0.linVel[0]) * t,
        s0.linVel[1] + (s1.linVel[1] - s0.linVel[1]) * t,
        s0.linVel[2] + (s1.linVel[2] - s0.linVel[2]) * t
      );
      out.steerAngle = s0.steerAngle + (s1.steerAngle - s0.steerAngle) * t;
      out.throttle = s0.throttle + (s1.throttle - s0.throttle) * t;
      out.brake = s0.brake + (s1.brake - s0.brake) * t;
      out.trackS = s1.trackS;
      out.speedKmh = Math.round(s0.speedKmh + (s1.speedKmh - s0.speedKmh) * t);
      out.wheelRPMs = [
        s0.wheelRPMs[0] + (s1.wheelRPMs[0] - s0.wheelRPMs[0]) * t,
        s0.wheelRPMs[1] + (s1.wheelRPMs[1] - s0.wheelRPMs[1]) * t,
        s0.wheelRPMs[2] + (s1.wheelRPMs[2] - s0.wheelRPMs[2]) * t,
        s0.wheelRPMs[3] + (s1.wheelRPMs[3] - s0.wheelRPMs[3]) * t,
      ];
    } else {
      const extrapSec = Math.min(0.12, (renderTimeMs - s1.timestampMs) * 0.001);
      out.position.set(
        s1.pos[0] + s1.linVel[0] * extrapSec,
        s1.pos[1] + s1.linVel[1] * extrapSec,
        s1.pos[2] + s1.linVel[2] * extrapSec
      );
      out.quaternion.set(...s1.quat);
      out.linearVelocity.set(...s1.linVel);
      out.steerAngle = s1.steerAngle;
      out.wheelRPMs = [...s1.wheelRPMs];
      out.throttle = s1.throttle;
      out.brake = s1.brake;
      out.trackS = s1.trackS;
      out.speedKmh = s1.speedKmh;
    }
  }

  /** Closes one manual-SDP connection and forgets its entry */
  private closeManualPeer(pc: RTCPeerConnection): void {
    // Silenced first: closing on purpose is not a lost player
    pc.onconnectionstatechange = null;
    for (const [id, entry] of this.rtcPeers) {
      if (entry.pc !== pc) continue;
      this.rtcPeers.delete(id);
      if (entry.dc) entry.dc.onclose = null;
      if (entry.ctl) entry.ctl.onclose = null;
      entry.dc?.close();
      entry.ctl?.close();
    }
    if (this.manualPendingPc === pc) this.manualPendingPc = null;
    try {
      pc.close();
    } catch {
      // Ignore close error
    }
  }

  private closePeers(): void {
    const entries = [...this.rtcPeers.values()];
    this.rtcPeers.clear();
    for (const entry of entries) {
      // Silenced first: a late close event must not report the new connection's status as lost
      entry.pc.onconnectionstatechange = null;
      if (entry.dc) entry.dc.onclose = null;
      if (entry.ctl) entry.ctl.onclose = null;
      try {
        entry.dc?.close();
        entry.ctl?.close();
        entry.pc.close();
      } catch {
        // Ignore close error
      }
    }
    this.manualPendingPc = null;
  }

  public dispose(): void {
    this.closeSignaling();
    this.closePeers();
    if (this.channel) {
      this.channel.close();
      this.channel = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}

let sharedManager: MultiplayerSyncManager | null = null;

/**
 * The page's one multiplayer connection. It outlives the simulator component, so a guest who switches to the
 * host's circuit (which remounts the simulator) stays in the room.
 */
export function getMultiplayerManager(): MultiplayerSyncManager {
  sharedManager ??= new MultiplayerSyncManager();
  return sharedManager;
}
