/**
 * A league's championship, worked out in the browser from its races' results files (`librecorsa-results/1`,
 * results-export.ts): points for each place, for pole and for the fastest lap, the worst rounds dropped, ties split on
 * count-back, and teams. The season is one file, `librecorsa-championship/1`: its settings, its entry list and every
 * round's results file, so anyone can open it and get the same standings. Nothing is uploaded. No DOM.
 */
import { RESULTS_FORMAT, type ResultsFile, type ResultsRow, type ResultsStatus } from '@/lib/net/results-export';
import { entryFields } from '@/lib/net/entry-list';

export const CHAMPIONSHIP_FORMAT = 'librecorsa-championship/1';

/** How a round's places score */
export interface PointsSystem {
  /** Points for each place, first place first; places past the list score nothing */
  places: number[];
  /** Points for pole position: the best grid place among the cars that score */
  pole: number;
  /** Points for the race's fastest lap */
  fastestLap: number;
  /** The fastest lap scores only when its car also scores for its place (otherwise nobody gets it) */
  fastestLapInPoints: boolean;
  /** A car that retired scores for its place too (classified as far as it got) */
  retiredScore: boolean;
}

export type PointsPresetId = 'f1' | 'f1_fastest_lap' | 'motogp' | 'indycar' | 'top10_linear' | 'top20_linear';

export const POINTS_PRESETS: Record<PointsPresetId, { label: string; points: PointsSystem }> = {
  f1: { label: 'F1: 25, 18, 15, 12, 10, 8, 6, 4, 2, 1', points: { places: [25, 18, 15, 12, 10, 8, 6, 4, 2, 1], pole: 0, fastestLap: 0, fastestLapInPoints: true, retiredScore: false } },
  f1_fastest_lap: {
    label: 'F1 2019–2024: and 1 for the fastest lap in the top 10',
    points: { places: [25, 18, 15, 12, 10, 8, 6, 4, 2, 1], pole: 0, fastestLap: 1, fastestLapInPoints: true, retiredScore: false },
  },
  motogp: { label: 'MotoGP: 25, 20, 16, 13, 11 … 1 to 15th', points: { places: [25, 20, 16, 13, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1], pole: 0, fastestLap: 0, fastestLapInPoints: false, retiredScore: false } },
  indycar: {
    label: 'IndyCar: 50, 40, 35, 32, 30 … and 1 for pole',
    points: { places: [50, 40, 35, 32, 30, 28, 26, 24, 22, 20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5], pole: 1, fastestLap: 0, fastestLapInPoints: false, retiredScore: true },
  },
  top10_linear: { label: 'Top 10: 10, 9, 8 … 1', points: { places: [10, 9, 8, 7, 6, 5, 4, 3, 2, 1], pole: 0, fastestLap: 0, fastestLapInPoints: false, retiredScore: false } },
  top20_linear: { label: 'Top 20: 20, 19, 18 … 1', points: { places: Array.from({ length: 20 }, (_, i) => 20 - i), pole: 0, fastestLap: 0, fastestLapInPoints: false, retiredScore: false } },
};

export interface ChampionshipSettings {
  points: PointsSystem;
  /** Each driver's worst rounds left out of their total (rounds they missed count as their worst) */
  dropWorst: number;
  /** A room's AI drivers score too. Off: they are left out, and the drivers keep their places among themselves */
  aiScore: boolean;
}

export const DEFAULT_SETTINGS: ChampionshipSettings = { points: POINTS_PRESETS.f1.points, dropWorst: 0, aiScore: false };

/** A driver on the entry list: their team, and the other names they raced under (the same driver) */
export interface ChampionshipEntry {
  name: string;
  team?: string;
  aliases?: string[];
}

export interface Championship {
  format: typeof CHAMPIONSHIP_FORMAT;
  name: string;
  settings: ChampionshipSettings;
  entries: ChampionshipEntry[];
  /** Each round's results file, in the season's order */
  rounds: ResultsFile[];
}

export const MAX_ROUNDS = 60;
const MAX_NAME = 60;
const MAX_ENTRIES = 200;

/** One driver's result in one round */
export interface RoundResult {
  /** Place among the cars that score (1 for the winner) */
  place: number;
  status: ResultsStatus;
  points: number;
  pole: boolean;
  fastestLap: boolean;
  /** Left out of the driver's total (one of their worst rounds) */
  dropped: boolean;
}

export interface DriverStanding {
  /** Who the driver is across rounds: their name, folded (results-file peer ids change every race) */
  key: string;
  name: string;
  code: string;
  /** The car number they raced under last (a room's entry list) */
  number?: string;
  /** Their team: the championship's entry list's, or else the one they raced for last */
  team?: string;
  position: number;
  /** Points counted (dropped rounds left out) */
  points: number;
  /** Points scored in every round, dropped ones too */
  gross: number;
  /** One per round, null where they didn't race */
  results: (RoundResult | null)[];
  wins: number;
  /** True when they share their place with another driver, equal on points and count-back */
  tied: boolean;
}

export interface TeamStanding {
  team: string;
  position: number;
  points: number;
  drivers: string[];
}

export interface RoundSummary {
  raceId: string;
  track: string;
  date: string;
  laps: number | null;
  minutes: number | null;
  cars: number;
  winner: string | null;
  /** Not the host's classification, or not final: worth a look */
  warnings: ('unofficial' | 'provisional')[];
}

export interface Standings {
  rounds: RoundSummary[];
  drivers: DriverStanding[];
  teams: TeamStanding[];
}

/** A name folded so the same driver is found whatever the case, spacing or accents of a race's spelling */
export const driverKey = (name: string): string =>
  name
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();

const cleanText = (v: unknown, max: number): string =>
  typeof v === 'string'
    ? Array.from(v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim())
        .slice(0, max)
        .join('')
    : '';

const finiteOr = (v: unknown, fallback: number | null): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

const STATUSES: readonly ResultsStatus[] = ['finished', 'dnf', 'dq', 'running'];

/** A results file as read from disk or a championship file: its race and classification, or why it isn't one */
export function readResultsFile(raw: unknown): { file: ResultsFile } | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Not a results file' };
  const f = raw as Record<string, unknown>;
  if (f.format !== RESULTS_FORMAT) return { error: typeof f.format === 'string' ? `Not a results file this page reads (${cleanText(f.format, 40)})` : 'Not a results file' };
  const s = f.session as Record<string, unknown> | undefined;
  if (!s || typeof s !== 'object' || !Array.isArray(f.classification)) return { error: 'A results file without its race' };
  const track = (s.track ?? {}) as Record<string, unknown>;
  const rows: ResultsRow[] = [];
  for (const r of f.classification.slice(0, 64) as Record<string, unknown>[]) {
    if (!r || typeof r !== 'object') continue;
    const d = (r.driver ?? {}) as Record<string, unknown>;
    const name = cleanText(d.name, MAX_NAME) || cleanText(d.code, 8);
    if (!name) continue;
    rows.push({
      position: Math.max(1, Math.round(finiteOr(r.position, rows.length + 1) as number)),
      driver: { code: cleanText(d.code, 8) || name.slice(0, 3).toUpperCase(), name, ...(d.ai === true ? { ai: true as const } : {}), ...entryFields({ number: d.number as string, team: d.team as string }) },
      ...(typeof r.car === 'string' ? { car: cleanText(r.car, 60) } : {}),
      grid: finiteOr(r.grid, null),
      status: STATUSES.includes(r.status as ResultsStatus) ? (r.status as ResultsStatus) : 'finished',
      ...(typeof r.reason === 'string' ? { reason: cleanText(r.reason, 40) } : {}),
      laps: Math.max(0, Math.round(finiteOr(r.laps, 0) as number)),
      timeS: finiteOr(r.timeS, null),
      gapS: finiteOr(r.gapS, null),
      lapsDown: Math.max(0, Math.round(finiteOr(r.lapsDown, 0) as number)),
      penaltyS: Math.max(0, finiteOr(r.penaltyS, 0) as number),
      bestLapMs: finiteOr(r.bestLapMs, null),
      lapTimesMs: Array.isArray(r.lapTimesMs) ? (r.lapTimesMs.slice(0, 500) as unknown[]).map((v) => finiteOr(v, null)) : [],
    });
  }
  if (rows.length === 0) return { error: 'A results file with nobody classified' };
  rows.sort((a, b) => a.position - b.position);
  const file: ResultsFile = {
    format: RESULTS_FORMAT,
    generatedAt: typeof f.generatedAt === 'string' && !Number.isNaN(Date.parse(f.generatedAt)) ? new Date(f.generatedAt).toISOString() : new Date(0).toISOString(),
    game: { physics: finiteOr((f.game as Record<string, unknown> | undefined)?.physics, 0) as number },
    session: {
      type: 'race',
      kind: s.kind === 'open' ? 'open' : 'room',
      raceId: cleanText(s.raceId, 40) || 'race',
      track: { id: cleanText(track.id, 60) || 'track', name: cleanText(track.name, 60) || cleanText(track.id, 60) || 'Circuit', lengthM: finiteOr(track.lengthM, 0) as number },
      laps: finiteOr(s.laps, null),
      minutes: finiteOr(s.minutes, null),
      startType: s.startType === 'rolling' ? 'rolling' : 'standing',
      carClass: cleanText(s.carClass, 30) || 'any',
      ...(typeof s.car === 'string' ? { car: cleanText(s.car, 60) } : {}),
      collisions: cleanText(s.collisions, 30),
      official: s.official === true,
      final: s.final === true,
    },
    classification: rows,
    // A championship needs the classification; race control's log stays in the race's own file
    calls: [],
    incidents: [],
  };
  return { file };
}

/** A championship file, or why it isn't one */
export function readChampionship(raw: unknown): { championship: Championship; skipped: number } | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Not a championship file' };
  const c = raw as Record<string, unknown>;
  if (c.format !== CHAMPIONSHIP_FORMAT) return { error: 'Not a championship file' };
  const rounds: ResultsFile[] = [];
  let skipped = 0;
  for (const r of Array.isArray(c.rounds) ? c.rounds.slice(0, MAX_ROUNDS) : []) {
    const read = readResultsFile(r);
    if ('file' in read) rounds.push(read.file);
    else skipped++;
  }
  return {
    championship: {
      format: CHAMPIONSHIP_FORMAT,
      name: cleanText(c.name, 80),
      settings: readSettings(c.settings),
      entries: readEntries(c.entries),
      rounds,
    },
    skipped,
  };
}

function readSettings(raw: unknown): ChampionshipSettings {
  const s = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const p = (s.points && typeof s.points === 'object' ? s.points : {}) as Record<string, unknown>;
  const places = Array.isArray(p.places) ? (p.places.slice(0, 100) as unknown[]).map((v) => clampPoints(v)) : DEFAULT_SETTINGS.points.places;
  return {
    points: {
      places,
      pole: clampPoints(p.pole),
      fastestLap: clampPoints(p.fastestLap),
      fastestLapInPoints: p.fastestLapInPoints !== false,
      retiredScore: p.retiredScore === true,
    },
    dropWorst: Math.max(0, Math.min(MAX_ROUNDS, Math.round(finiteOr(s.dropWorst, 0) as number))),
    aiScore: s.aiScore === true,
  };
}

/** Points are whole or half points, 0 to 1000 */
export const clampPoints = (v: unknown): number => {
  const n = finiteOr(typeof v === 'string' ? Number(v) : v, 0) as number;
  return Math.max(0, Math.min(1000, Math.round(n * 2) / 2));
};

function readEntries(raw: unknown): ChampionshipEntry[] {
  const out: ChampionshipEntry[] = [];
  for (const e of Array.isArray(raw) ? raw.slice(0, MAX_ENTRIES) : []) {
    if (!e || typeof e !== 'object') continue;
    const r = e as Record<string, unknown>;
    const name = cleanText(r.name, MAX_NAME);
    if (!name) continue;
    const team = cleanText(r.team, MAX_NAME);
    const aliases = Array.isArray(r.aliases) ? (r.aliases.slice(0, 10) as unknown[]).map((a) => cleanText(a, MAX_NAME)).filter(Boolean) : [];
    out.push({ name, ...(team ? { team } : {}), ...(aliases.length ? { aliases } : {}) });
  }
  return out;
}

/** Points places from text such as "25, 18, 15": whatever isn't a number is skipped */
export function parsePlaces(text: string): number[] {
  return text
    .split(/[^0-9.]+/)
    .filter((t) => t !== '' && t !== '.')
    .slice(0, 100)
    .map((t) => clampPoints(Number(t)));
}

/**
 * The rounds in season order with repeats folded: the same race exported twice is one round, the newer file kept (a
 * final one before one that wasn't)
 */
export function addRounds(rounds: readonly ResultsFile[], added: readonly ResultsFile[]): ResultsFile[] {
  const out = [...rounds];
  for (const f of added) {
    const at = out.findIndex((r) => r.session.raceId === f.session.raceId && r.session.track.id === f.session.track.id);
    if (at < 0) {
      out.push(f);
      continue;
    }
    const old = out[at];
    const better = (f.session.final && !old.session.final) || (f.session.official && !old.session.official) || (f.session.final === old.session.final && f.session.official === old.session.official && f.generatedAt > old.generatedAt);
    if (better) out[at] = f;
  }
  return out.slice(0, MAX_ROUNDS);
}

/** The rounds by race date (the file's), oldest first */
export const byDate = (rounds: readonly ResultsFile[]): ResultsFile[] => [...rounds].sort((a, b) => a.generatedAt.localeCompare(b.generatedAt));

/** Who each name is: an entry's own name for its aliases, the name itself for anyone else */
function nameResolver(entries: readonly ChampionshipEntry[]): (name: string) => { key: string; entry: ChampionshipEntry | null } {
  const byKey = new Map<string, ChampionshipEntry>();
  for (const e of entries) {
    byKey.set(driverKey(e.name), e);
    for (const a of e.aliases ?? []) if (!byKey.has(driverKey(a))) byKey.set(driverKey(a), e);
  }
  return (name) => {
    const e = byKey.get(driverKey(name)) ?? null;
    return { key: driverKey(e ? e.name : name), entry: e };
  };
}

/** One round scored: each driver's result by key */
/** A driver's round: their result, and who they were in it (as raced, with the room's entry list) */
interface ScoredRound {
  result: RoundResult;
  name: string;
  code: string;
  number?: string;
  team?: string;
}

function scoreRound(file: ResultsFile, settings: ChampionshipSettings, resolve: ReturnType<typeof nameResolver>): Map<string, ScoredRound> {
  const pts = settings.points;
  const out = new Map<string, ScoredRound>();
  const rows = file.classification.filter((r) => settings.aiScore || !r.driver.ai).sort((a, b) => a.position - b.position);
  // Pole: the best grid place among the cars that score
  let poleKey: string | null = null;
  let bestGrid = Infinity;
  // Fastest lap: the quickest best lap of a car not disqualified
  let flKey: string | null = null;
  let bestLap = Infinity;
  rows.forEach((r, i) => {
    const { key } = resolve(r.driver.name);
    if (out.has(key)) return; // the same driver twice in one race (two names merged): the better place stands
    const scores = r.status === 'finished' || r.status === 'running' || (r.status === 'dnf' && pts.retiredScore);
    const placePoints = scores ? (pts.places[i] ?? 0) : 0;
    out.set(key, {
      result: { place: i + 1, status: r.status, points: placePoints, pole: false, fastestLap: false, dropped: false },
      name: r.driver.name,
      code: r.driver.code,
      ...entryFields(r.driver),
    });
    if (r.grid !== null && r.grid < bestGrid) {
      bestGrid = r.grid;
      poleKey = key;
    }
    if (r.status !== 'dq' && r.bestLapMs !== null && r.bestLapMs > 0 && r.bestLapMs < bestLap) {
      bestLap = r.bestLapMs;
      flKey = key;
    }
  });
  if (poleKey !== null) {
    const p = out.get(poleKey)!.result;
    p.pole = true;
    p.points += pts.pole;
  }
  if (flKey !== null) {
    const f = out.get(flKey)!.result;
    f.fastestLap = true;
    if (pts.fastestLap > 0 && (!pts.fastestLapInPoints || f.points > 0)) f.points += pts.fastestLap;
  }
  return out;
}

/** The championship standings from its rounds, in the order given */
export function standings(rounds: readonly ResultsFile[], settings: ChampionshipSettings, entries: readonly ChampionshipEntry[] = []): Standings {
  const resolve = nameResolver(entries);
  const drivers = new Map<string, DriverStanding>();
  const summaries: RoundSummary[] = [];
  rounds.forEach((file, ri) => {
    const scored = scoreRound(file, settings, resolve);
    const winner = [...scored.values()].find((s) => s.result.place === 1);
    summaries.push({
      raceId: file.session.raceId,
      track: file.session.track.name,
      date: file.generatedAt.slice(0, 10),
      laps: file.session.laps,
      minutes: file.session.minutes,
      cars: file.classification.length,
      winner: winner ? (resolve(winner.name).entry?.name ?? winner.name) : null,
      warnings: [...(file.session.official ? [] : (['unofficial'] as const)), ...(file.session.final ? [] : (['provisional'] as const))],
    });
    for (const [key, s] of scored) {
      let d = drivers.get(key);
      if (!d) {
        const entry = resolve(s.name).entry;
        d = { key, name: entry?.name ?? s.name, code: s.code, ...(entry?.team ? { team: entry.team } : {}), position: 0, points: 0, gross: 0, results: rounds.map(() => null), wins: 0, tied: false };
        drivers.set(key, d);
      }
      d.results[ri] = s.result;
      // The latest round's number and team (a room's entry list), unless the championship's entry list names the team
      if (s.number) d.number = s.number;
      if (s.team && !resolve(s.name).entry?.team) d.team = s.team;
    }
  });
  for (const d of drivers.values()) {
    // Missed rounds go first, then the lowest scores; the latest of equal ones (a driver keeps an early result)
    const scores = d.results.map((r, i) => ({ i, pts: r ? r.points : 0, missed: r === null }));
    scores.sort((a, b) => a.pts - b.pts || Number(b.missed) - Number(a.missed) || b.i - a.i);
    const drop = new Set(scores.slice(0, Math.min(settings.dropWorst, Math.max(0, scores.length - 1))).map((s) => s.i));
    d.gross = 0;
    d.points = 0;
    d.results.forEach((r, i) => {
      if (!r) return;
      d.gross += r.points;
      r.dropped = drop.has(i);
      if (!r.dropped) d.points += r.points;
      if (r.place === 1 && r.status !== 'dq' && (r.status !== 'dnf' || settings.points.retiredScore)) d.wins++;
    });
  }
  const ordered = [...drivers.values()].sort((a, b) => b.points - a.points || countBack(a, b) || a.name.localeCompare(b.name));
  ordered.forEach((d, i) => {
    const prev = ordered[i - 1];
    const tied = prev !== undefined && prev.points === d.points && countBack(prev, d) === 0;
    d.position = tied ? prev.position : i + 1;
    if (tied) d.tied = prev.tied = true;
  });
  // Teams: every point their drivers scored, dropped rounds too (a team's season has no drops)
  const teams = new Map<string, TeamStanding>();
  for (const d of ordered) {
    if (!d.team) continue;
    const t = teams.get(driverKey(d.team)) ?? { team: d.team, position: 0, points: 0, drivers: [] };
    t.points += d.gross;
    t.drivers.push(d.name);
    teams.set(driverKey(d.team), t);
  }
  const teamOrder = [...teams.values()].sort((a, b) => b.points - a.points || a.team.localeCompare(b.team));
  teamOrder.forEach((t, i) => {
    const prev = teamOrder[i - 1];
    t.position = prev && prev.points === t.points ? prev.position : i + 1;
  });
  return { rounds: summaries, drivers: ordered, teams: teamOrder };
}

/** Count-back: more wins first, then more second places, and so on (negative: `a` ahead) */
function countBack(a: DriverStanding, b: DriverStanding): number {
  const places = (d: DriverStanding) => {
    const n: number[] = [];
    for (const r of d.results) if (r && r.status !== 'dq' && (r.status !== 'dnf' || r.points > 0)) n[r.place] = (n[r.place] ?? 0) + 1;
    return n;
  };
  const pa = places(a);
  const pb = places(b);
  const top = Math.max(pa.length, pb.length);
  for (let p = 1; p < top; p++) {
    const diff = (pb[p] ?? 0) - (pa[p] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** Points as shown: whole, or with a half */
export const pointsText = (n: number): string => (Number.isInteger(n) ? String(n) : n.toFixed(1));

/** One round's cell: the place, or why there is none */
export function cellText(r: RoundResult | null): string {
  if (!r) return '';
  if (r.status === 'dq') return 'DSQ';
  if (r.status === 'dnf' && r.points === 0) return 'DNF';
  return String(r.place);
}

const csvField = (v: string | number | null): string => {
  if (v === null) return '';
  let s = String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** The standings as CSV: one row a driver, then each round's place and points */
export function standingsCsv(s: Standings): string {
  const head = ['Position', 'Number', 'Driver', 'Code', 'Team', 'Points', 'Wins'];
  s.rounds.forEach((r, i) => head.push(`R${i + 1} ${r.track}`, `R${i + 1} points`));
  const rows = s.drivers.map((d) => {
    const cells: (string | number | null)[] = [d.tied ? `${d.position}=` : d.position, d.number ?? '', d.name, d.code, d.team ?? '', d.points, d.wins];
    for (const r of d.results) cells.push(cellText(r) + (r?.dropped ? ' (dropped)' : ''), r ? r.points : null);
    return cells.map(csvField).join(',');
  });
  return [head.map(csvField).join(','), ...rows].join('\r\n') + '\r\n';
}

/** Discord's message limit (characters) */
const DISCORD_MAX_CHARS = 2000;

/** A Markdown post for Discord: the standings in a code block, the teams under them when there are any */
export function standingsDiscord(s: Standings, name: string): string {
  const title = `**${name.replace(/[*_`~|]/g, '') || 'Championship'} standings** · ${s.rounds.length === 1 ? 'after 1 round' : `after ${s.rounds.length} rounds`}`;
  const pad = (v: string, n: number) => v + ' '.repeat(Math.max(0, n - Array.from(v).length));
  const cut = (v: string, n: number) => {
    const c = Array.from(v.replace(/`/g, "'"));
    return c.length > n ? `${c.slice(0, n - 1).join('')}…` : c.join('');
  };
  const table = (rows: string[][]) => {
    const w = rows[0].map((_, i) => rows.reduce((n, r) => Math.max(n, Array.from(r[i]).length), 0));
    return rows.map((r) => r.map((c, i) => (i === r.length - 1 ? c : pad(c, w[i]))).join('  ').trimEnd());
  };
  const driverLines = table(s.drivers.map((d) => [`P${d.position}${d.tied ? '=' : ''}`, cut(d.name, 18), pointsText(d.points)]));
  const teamLines = s.teams.length > 0 ? table(s.teams.map((t) => [`P${t.position}`, cut(t.team, 22), pointsText(t.points)])) : [];
  const post = (drivers: string[]) => `${title}\n\`\`\`\n${drivers.join('\n')}\n\`\`\`${teamLines.length ? `\n**Teams**\n\`\`\`\n${teamLines.join('\n')}\n\`\`\`` : ''}`;
  const shown = [...driverLines];
  while (post(shown).length > DISCORD_MAX_CHARS && shown.length > 1) shown.pop();
  return post(shown);
}

/** The season as one file to keep and share */
export function championshipFile(name: string, settings: ChampionshipSettings, entries: readonly ChampionshipEntry[], rounds: readonly ResultsFile[]): Championship {
  return { format: CHAMPIONSHIP_FORMAT, name, settings, entries: [...entries], rounds: [...rounds] };
}

/** A file name for the season, safe on every system */
export function championshipFileName(name: string, ext: 'json' | 'csv'): string {
  const safe = name.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'championship';
  return `librecorsa-${safe}.${ext}`;
}

/** A race's length as the rounds list shows it */
export function roundLength(r: RoundSummary): string {
  if (r.minutes) return `${r.minutes} min`;
  if (r.laps) return r.laps === 1 ? '1 lap' : `${r.laps} laps`;
  return '';
}

