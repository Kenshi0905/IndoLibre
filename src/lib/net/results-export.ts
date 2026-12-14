/**
 * A multiplayer race's results as a file a league can keep: `librecorsa-results/1` JSON, a CSV of the classification,
 * and a Markdown table to paste into Discord. Made in the player's own browser from what the game already has, so
 * nothing is stored anywhere else. The format is documented on the docs site (docs-site/…/results-format.md); a
 * change that breaks a reader gets a new version number.
 */
import type { RaceResultEntry } from '@/types/f1';
import type { MpRaceRules, RaceStartInfo, StewardCall, StewardCallKind, StewardReason } from '@/lib/net/wire';
import type { LoggedLap } from '@/lib/net/lap-log';
import { entryFields } from '@/lib/net/entry-list';

export const RESULTS_FORMAT = 'librecorsa-results/1';

export type ResultsStatus = 'finished' | 'dnf' | 'dq' | 'running';

export interface ResultsDriver {
  code: string;
  name: string;
  /** A room's AI driver */
  ai?: true;
  /** The car's number and the driver's team, from a private room's entry list (entry-list.ts) */
  number?: string;
  team?: string;
}

export interface ResultsRow {
  position: number;
  driver: ResultsDriver;
  /** The car's model id, when known */
  car?: string;
  /** Place on the grid (1 = pole); null when not known */
  grid: number | null;
  status: ResultsStatus;
  /** Why a car is out (DnfReason in types/f1.ts) */
  reason?: string;
  laps: number;
  /** Race time at the flag, penalties included (s) */
  timeS: number | null;
  /** Behind the winner (s): finishers on the lead lap only */
  gapS: number | null;
  lapsDown: number;
  penaltyS: number;
  bestLapMs: number | null;
  /** Each lap's time (ms), lap 1 first; null where the lap's time never arrived */
  lapTimesMs: (number | null)[];
  /** Which laps counted for the lap boards, when known (the exporting player's own) */
  lapValid?: boolean[];
}

export interface ResultsCall {
  /** The call's number in the race, from 1 */
  n: number;
  atS: number;
  kind: StewardCallKind;
  reason: StewardReason;
  driver: string;
  other?: string;
  seconds?: number;
  /** A drive-through or stop-go: laps it had to be served in */
  withinLaps?: number;
  /** `served` or `cleared`: the call it settles (none on a `cleared`: all of the driver's penalties) */
  clears?: number;
  /** `message`: the race director's words, and `all` when it went to every driver */
  text?: string;
  all?: true;
}

export interface ResultsIncident {
  n: number;
  atS: number;
  kind: string;
  /** Codes of the cars in it; for a contact, the car further back first */
  cars: string[];
  /** Incident points given, by code */
  points: Record<string, number>;
  /** What race control called (applied) or would have called */
  calls: { driver: string; kind: StewardCallKind; reason: StewardReason; seconds?: number }[];
  applied: boolean;
}

export interface ResultsFile {
  format: typeof RESULTS_FORMAT;
  /** When the file was made (ISO 8601, UTC) */
  generatedAt: string;
  game: { build?: string; physics: number };
  session: {
    type: 'race';
    /** A private room's race, or an open race run by the race server */
    kind: 'room' | 'open';
    raceId: string;
    track: { id: string; name: string; lengthM: number };
    /** Race length: laps, or minutes for a timed race (then `laps` is the laps the leader ran, when known) */
    laps: number | null;
    minutes: number | null;
    startType: 'standing' | 'rolling';
    gridOrder?: string;
    carClass: string;
    car?: string;
    weather?: string;
    timeOfDay?: string;
    collisions: string;
    rules?: MpRaceRules;
    /** The classification is the room host's or race server's, not this game's own timing */
    official: boolean;
    /** No more changes: every car is in, or the classification closed */
    final: boolean;
  };
  classification: ResultsRow[];
  calls: ResultsCall[];
  /** Everything race control looked at (only in the file of the room's host, which runs it) */
  incidents: ResultsIncident[];
}

/** A steward incident as the room's host keeps it (race-steward.ts `StewardIncident`, without its samples) */
export interface IncidentRecord {
  n: number;
  atS: number;
  kind: string;
  a: string;
  b?: string;
  points: Record<string, number>;
  calls: { peer: string; kind: StewardCallKind; reason: StewardReason; seconds?: number }[];
  applied: boolean;
}

export interface ResultsInput {
  generatedAt: Date;
  build?: string;
  physics: number;
  kind: 'room' | 'open';
  start: RaceStartInfo;
  track: { id: string; name: string; lengthM: number };
  /** The race's laps as the game shows them (a timed race: its lap count once the time is up) */
  totalLaps: number | null;
  official: boolean;
  final: boolean;
  results: readonly RaceResultEntry[];
  /** Everyone on the grid, by peer id: code, name, car, AI, and their entry (number, team) */
  drivers: ReadonlyMap<string, { code: string; name: string; car?: string; ai?: boolean; number?: string; team?: string }>;
  laps: ReadonlyMap<string, readonly LoggedLap[]>;
  calls: readonly StewardCall[];
  incidents: readonly IncidentRecord[];
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

function statusOf(r: RaceResultEntry, final: boolean): ResultsStatus {
  if (r.dq) return 'dq';
  if (r.dnf) return 'dnf';
  if (r.finishTimeS === null) return final ? 'dnf' : 'running';
  return 'finished';
}

export function buildResultsFile(input: ResultsInput): ResultsFile {
  const { start, drivers } = input;
  const codeOf = (peer: string) => drivers.get(peer)?.code ?? peer.slice(0, 3).toUpperCase();
  const classification = input.results.map((r): ResultsRow => {
    const known = r.id !== undefined ? drivers.get(r.id) : undefined;
    const laps = r.id !== undefined ? (input.laps.get(r.id) ?? []) : [];
    const lapTimesMs: (number | null)[] = [];
    const lapValid: boolean[] = [];
    let anyValidity = false;
    for (const lap of laps) {
      if (lap.lap < 1 || lap.lap > r.lapsCompleted) continue;
      lapTimesMs[lap.lap - 1] = lap.ms;
      if (lap.valid !== undefined) {
        lapValid[lap.lap - 1] = lap.valid;
        anyValidity = true;
      }
    }
    for (let i = 0; i < r.lapsCompleted; i++) if (lapTimesMs[i] === undefined) lapTimesMs[i] = null;
    const status = statusOf(r, input.final);
    return {
      position: r.position,
      driver: { code: r.driverCode, name: r.name, ...(r.ai || known?.ai ? { ai: true as const } : {}), ...entryFields(known) },
      ...(known?.car ? { car: known.car } : {}),
      grid: r.gridPosition ?? null,
      status,
      ...(r.dnfReason && (status === 'dnf' || status === 'dq') ? { reason: r.dnfReason } : {}),
      laps: r.lapsCompleted,
      timeS: r.finishTimeS === null ? null : round3(r.finishTimeS),
      gapS: r.gapS === null ? null : round3(r.gapS),
      lapsDown: r.lapsDown,
      penaltyS: r.penaltyS ?? 0,
      bestLapMs: r.bestLapMs,
      lapTimesMs,
      ...(anyValidity ? { lapValid: Array.from({ length: r.lapsCompleted }, (_, i) => lapValid[i] ?? true) } : {}),
    };
  });
  const calls = [...input.calls]
    .sort((a, b) => a.n - b.n)
    .map((c): ResultsCall => ({
      n: c.n,
      atS: round3(c.atS),
      kind: c.kind,
      reason: c.reason,
      driver: codeOf(c.peer),
      ...(c.other ? { other: codeOf(c.other) } : {}),
      ...(c.seconds !== undefined ? { seconds: c.seconds } : {}),
      ...(c.withinLaps !== undefined ? { withinLaps: c.withinLaps } : {}),
      ...(c.kind === 'served' || c.kind === 'cleared' ? (c.clears !== undefined ? { clears: c.clears } : {}) : {}),
      ...(c.kind === 'message' && c.text ? { text: c.text, ...(c.all ? { all: true as const } : {}) } : {}),
    }));
  const incidents = input.incidents.map(
    (i): ResultsIncident => ({
      n: i.n,
      atS: round3(i.atS),
      kind: i.kind,
      cars: [i.a, ...(i.b ? [i.b] : [])].map(codeOf),
      points: Object.fromEntries(Object.entries(i.points).map(([peer, p]) => [codeOf(peer), p])),
      calls: i.calls.map((c) => ({ driver: codeOf(c.peer), kind: c.kind, reason: c.reason, ...(c.seconds !== undefined ? { seconds: c.seconds } : {}) })),
      applied: i.applied,
    })
  );
  return {
    format: RESULTS_FORMAT,
    generatedAt: input.generatedAt.toISOString(),
    game: { ...(input.build ? { build: input.build } : {}), physics: input.physics },
    session: {
      type: 'race',
      kind: input.kind,
      raceId: start.id,
      track: { id: input.track.id, name: input.track.name, lengthM: Math.round(input.track.lengthM) },
      laps: start.raceMinutes ? input.totalLaps : (input.totalLaps ?? start.laps),
      minutes: start.raceMinutes ?? null,
      startType: start.startType ?? 'standing',
      ...(start.gridOrder ? { gridOrder: start.gridOrder } : {}),
      carClass: start.carClass,
      ...(start.vehicle ? { car: start.vehicle } : {}),
      ...(start.weather ? { weather: start.weather } : {}),
      ...(start.timeOfDay ? { timeOfDay: start.timeOfDay } : {}),
      collisions: start.collisions,
      ...(start.rules ? { rules: start.rules } : {}),
      official: input.official,
      final: input.final,
    },
    classification,
    calls,
    incidents,
  };
}

/** Race time as on the results screen: m:ss.mmm, or h:mm:ss.mmm past an hour */
export function formatResultTime(s: number): string {
  const ms = Math.round(s * 1000);
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const sec = Math.floor((ms % 60_000) / 1000);
  const milli = ms % 1000;
  const tail = `${String(sec).padStart(2, '0')}.${String(milli).padStart(3, '0')}`;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${tail}` : `${m}:${tail}`;
}

const lapTime = (ms: number | null) => (ms === null ? '' : formatResultTime(ms / 1000));

/** A CSV field: quoted when it holds a comma, quote or line break; a leading = + - @ is escaped against spreadsheet formulas */
function csvField(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return '';
  let s = String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** The classification as CSV: one row a car, its lap times at the end */
export function resultsCsv(file: ResultsFile): string {
  const maxLaps = file.classification.reduce((n, r) => Math.max(n, r.lapTimesMs.length), 0);
  const head = ['Position', 'Number', 'Code', 'Driver', 'Team', 'AI', 'Car', 'Grid', 'Status', 'Reason', 'Laps', 'Time', 'Time (s)', 'Gap (s)', 'Laps down', 'Penalty (s)', 'Best lap', 'Best lap (ms)'];
  for (let i = 1; i <= maxLaps; i++) head.push(`Lap ${i}`);
  const rows = file.classification.map((r) => {
    const cells: (string | number | null)[] = [
      r.position,
      r.driver.number ?? '',
      r.driver.code,
      r.driver.name,
      r.driver.team ?? '',
      r.driver.ai ? 'yes' : '',
      r.car ?? '',
      r.grid,
      r.status,
      r.reason ?? '',
      r.laps,
      r.timeS === null ? '' : formatResultTime(r.timeS),
      r.timeS,
      r.gapS,
      r.lapsDown,
      r.penaltyS,
      lapTime(r.bestLapMs),
      r.bestLapMs,
    ];
    for (let i = 0; i < maxLaps; i++) cells.push(lapTime(r.lapTimesMs[i] ?? null));
    return cells.map(csvField).join(',');
  });
  return [head.map(csvField).join(','), ...rows].join('\r\n') + '\r\n';
}

/** Words for the Discord post, in the player's language */
export interface DiscordLabels {
  title: string;
  provisional: string;
  dnf: string;
  dsq: string;
  running: string;
  laps: (count: number) => string;
  minutes: (count: number) => string;
  lapsDown: (count: number) => string;
  penalty: (seconds: number) => string;
  fastestLap: string;
}

export const ENGLISH_DISCORD_LABELS: DiscordLabels = {
  title: 'Race results',
  provisional: 'Provisional',
  dnf: 'DNF',
  dsq: 'DSQ',
  running: 'Running',
  laps: (n) => (n === 1 ? '1 lap' : `${n} laps`),
  minutes: (n) => `${n} min`,
  lapsDown: (n) => (n === 1 ? '+1 lap' : `+${n} laps`),
  penalty: (s) => `+${s}s pen.`,
  fastestLap: 'Fastest lap',
};

/** Discord's message limit (characters) */
export const DISCORD_MAX_CHARS = 2000;

/** Names are cut to this many characters in the Discord table, so a full grid fits one message */
const DISCORD_NAME_CHARS = 18;

/** A Markdown post for Discord: a heading, then the classification in a code block so the columns line up */
export function resultsDiscord(file: ResultsFile, labels: DiscordLabels = ENGLISH_DISCORD_LABELS): string {
  const s = file.session;
  const length = s.minutes ? labels.minutes(s.minutes) : s.laps ? labels.laps(s.laps) : '';
  const head = `**${labels.title}: ${s.track.name}**${length ? ` · ${length}` : ''}${s.final ? '' : ` · ${labels.provisional}`}`;
  const cut = (name: string) => {
    const chars = Array.from(name.replace(/`/g, "'"));
    return chars.length > DISCORD_NAME_CHARS ? `${chars.slice(0, DISCORD_NAME_CHARS - 1).join('')}…` : chars.join('');
  };
  const timeCol = (r: ResultsRow): string => {
    if (r.status === 'dq') return labels.dsq;
    if (r.status === 'dnf') return labels.dnf;
    if (r.status === 'running') return labels.running;
    if (r.position === 1 && r.timeS !== null) return formatResultTime(r.timeS);
    if (r.lapsDown > 0) return labels.lapsDown(r.lapsDown);
    if (r.gapS !== null) return `+${r.gapS.toFixed(3)}`;
    return r.timeS === null ? '' : formatResultTime(r.timeS);
  };
  const rows = file.classification.map((r) => ({
    pos: `P${r.position}`,
    code: r.driver.code,
    name: cut(r.driver.name),
    time: timeCol(r),
    pen: r.penaltyS > 0 ? labels.penalty(r.penaltyS) : '',
  }));
  const w = (k: 'pos' | 'code' | 'name' | 'time') => rows.reduce((n, r) => Math.max(n, Array.from(r[k]).length), 0);
  const pad = (v: string, n: number) => v + ' '.repeat(Math.max(0, n - Array.from(v).length));
  const [wp, wc, wn, wt] = [w('pos'), w('code'), w('name'), w('time')];
  const lines = rows.map((r) => `${pad(r.pos, wp)}  ${pad(r.code, wc)}  ${pad(r.name, wn)}  ${pad(r.time, wt)}${r.pen ? `  ${r.pen}` : ''}`.trimEnd());
  const fastest = file.classification
    .filter((r) => r.bestLapMs !== null)
    .reduce<ResultsRow | null>((best, r) => (best === null || (r.bestLapMs as number) < (best.bestLapMs as number) ? r : best), null);
  const tail = fastest ? `\n${labels.fastestLap}: ${fastest.driver.code} ${formatResultTime((fastest.bestLapMs as number) / 1000)}` : '';
  let body = lines.join('\n');
  // One message: rows from the back go first if a huge field would run over
  while (`${head}\n\`\`\`\n${body}\n\`\`\`${tail}`.length > DISCORD_MAX_CHARS && body.includes('\n')) {
    body = body.slice(0, body.lastIndexOf('\n'));
  }
  return `${head}\n\`\`\`\n${body}\n\`\`\`${tail}`;
}

/** A file name for the results: track, date and race id, safe on every system */
export function resultsFileName(file: ResultsFile, ext: 'json' | 'csv'): string {
  const date = file.generatedAt.slice(0, 10);
  const safe = (v: string) => v.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'race';
  return `librecorsa-${safe(file.session.track.id)}-${date}-${safe(file.session.raceId)}.${ext}`;
}
