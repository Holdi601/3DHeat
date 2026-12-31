/**
 * Every number a finding states, counted again from the raw rows before the
 * finding is shown - by code of its own, not the code that found it - and the
 * finding dropped when a number does not hold. "Died 10 times in 82 s" for a
 * player who died once is the error this stops: the wreck's rows counted as
 * more deaths.
 *
 * What is counted:
 * - deaths: death rows (`death`, `dead`...) left after `ghostRows` (one a
 *   destruction), by track, side, match, time and place;
 * - kills: kill rows, by the same; a claim holds when it lies between the
 *   distinct moments (one shot that kills two parts of one vehicle is one)
 *   and the rows;
 * - the matches a side won, from the `won` column;
 * - the grid detectors' counts (hot zones, power positions) in their cells,
 *   and a player's kills and deaths.
 */

import { CANON } from '../data/canonical';
import { deadAt, deathsSteps, ghostRowsSteps } from '../data/deaths';
import { matchOfRow } from '../data/matchRows';
import { unitsPerMetreOf } from '../data/worldUnits';
import { matchesOf, matchesSteps, type MatchEntry } from '../match/matches';
import type { Dataset } from '../state/types';
import { MID } from './pass';
import { ROUND_TIME } from './view';
import type { Insight, InsightClaim, InsightReport } from './types';
import { cell } from '../data/packed';

/** Why a finding is left out whose numbers there is no way to count again. */
export const UNCHECKED = 'its numbers cannot be counted again from the rows';

/** Kill rows of one killer this close in time are one shot. */
const SAME_SHOT = 0.25;
/** A kill's victim dies within this many seconds of it. */
const VICTIM_WINDOW = 1.5;
/** A death on the edge of a circle may sit this far (share of the radius) either side of it. */
const EDGE = 0.03;

/** Rows gone through between yields. */
const STEP_ROWS = 1 << 15;

interface Rows {
  kills: Int32Array;
  deaths: Int32Array;
  /** Rows of any event kind (the taxonomy's name). */
  byKind: (kind: string) => Int32Array;
  /** Per row, its match's index among `matches` (-1 none). */
  matchOf: (r: number) => number;
}

/** Per row, its match's index among `matches`; -1 none. */
export function rowMatch(ds: Dataset, matches: MatchEntry[]): (r: number) => number {
  const set = matchesOf(ds);
  // By number, not a map: it is asked for every row, several times over.
  const at = new Int32Array(Math.max(0, ...set.entries.map((e) => e.index), ...matches.map((m) => m.index)) + 1).fill(-1);
  matches.forEach((m, i) => (at[m.index] = i));
  if (set.via === 'column') {
    const col = ds.attrs.find((a) => a.name === set.column)!.data as Uint32Array;
    return (r) => at[col[r]] ?? -1;
  }
  if (set.via === 'session' && ds.sessionId) {
    const s = ds.sessionId;
    return (r) => at[s[r]] ?? -1;
  }
  return () => (matches.length ? 0 : -1);
}

function* eventRows(ds: Dataset, matches: MatchEntry[], shown: Uint8Array | null): Generator<void, Rows | null, void> {
  const ev = ds.attrs.find((a) => a.name === CANON.event && a.categories);
  if (!ev) return null;
  const labels = ev.categories!;
  const data = ev.data as Uint32Array;
  const ghost = yield* ghostRowsSteps(ds);
  const byKind = new Map<string, number[]>();
  for (let r = 0; r < ds.count; r++) {
    if (r && r % STEP_ROWS === 0) yield;
    const l = labels[data[r]];
    if (l === 'position' || l === undefined) continue;
    if (ghost && ghost[r]) continue;
    if (shown && !shown[r]) continue;
    let list = byKind.get(l);
    if (!list) byKind.set(l, (list = []));
    list.push(r);
  }
  const matchOf = rowMatch(ds, matches);
  const made = new Map<string, Int32Array>();
  const of = (k: string) => made.get(k) ?? made.set(k, Int32Array.from(byKind.get(k) ?? [])).get(k)!;
  return { kills: of('kill'), deaths: of('death'), byKind: (k: string) => of(k), matchOf };
}

type Claim = Extract<InsightClaim, { what: 'kills' | 'deaths' }>;

/** More matches than a load has: a track and its match as one number. */
const SPAN = 1 << 20;

function rowFits(ds: Dataset, rows: Rows, c: Claim, r: number, tracks: Set<number> | null, grow: number): boolean {
  if (tracks && !(ds.personId && tracks.has(c.inMatch ? ds.personId[r] * SPAN + rows.matchOf(r) : ds.personId[r]))) return false;
  if (c.team !== undefined && !(ds.teamId && ds.teamId[r] === c.team)) return false;
  if (c.match !== undefined && rows.matchOf(r) !== c.match) return false;
  const t = ds.time ? ds.time[r] : NaN;
  if (c.from !== undefined && !(t >= c.from - 1e-3)) return false;
  if (c.to !== undefined && !(t <= c.to + 1e-3)) return false;
  if (c.circle) {
    const [x, z, rad] = c.circle;
    if (Math.hypot(ds.px[r] - x, ds.pz[r] - z) > rad * (1 + grow) + (grow > 0 ? 2 : 0)) return false;
  }
  if (c.hull && !inOutline(c.hull, ds.px[r], ds.pz[r], grow)) return false;
  return true;
}

/** Whether (x, z) lies in an outline scaled by 1 + grow about its middle (a little more, or a little less, at the edge). */
function inOutline(h: [number, number][], x: number, z: number, grow: number): boolean {
  if (h.length < 3) return false;
  const mx = h.reduce((a, p) => a + p[0], 0) / h.length;
  const mz = h.reduce((a, p) => a + p[1], 0) / h.length;
  const k = 1 + grow;
  let inside = false;
  for (let i = 0, j = h.length - 1; i < h.length; j = i++) {
    const xi = mx + (h[i][0] - mx) * k;
    const zi = mz + (h[i][1] - mz) * k;
    const xj = mx + (h[j][0] - mx) * k;
    const zj = mz + (h[j][1] - mz) * k;
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/** Whether a death of another side than `team` (any other side when -1) lies within the victim window of time t in the row's match. */
function victimNear(ds: Dataset, rows: Rows, deathTimes: Float64Array, r: number): boolean {
  const t = ds.time![r];
  const m = rows.matchOf(r);
  const team = ds.teamId ? ds.teamId[r] : -1;
  let lo = 0;
  let hi = deathTimes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (deathTimes[mid] < t - VICTIM_WINDOW) lo = mid + 1;
    else hi = mid;
  }
  for (let j = lo; j < deathTimes.length && deathTimes[j] <= t + VICTIM_WINDOW; j++) {
    const d = rows.deaths[j];
    if (rows.matchOf(d) !== m) continue;
    if (ds.personId && ds.personId[d] === ds.personId[r]) continue;
    if (team < 0 || !ds.teamId || ds.teamId[d] !== team) return true;
  }
  return false;
}

/** The range a claim's count may take: [lo, hi]. */
export function countClaim(ds: Dataset, rows: Rows, c: Claim, deathTimes: Float64Array): [number, number] {
  const tracks = c.tracks ? new Set(c.inMatch ? c.tracks.map((t, i) => t * SPAN + c.inMatch![i]) : c.tracks) : null;
  if (c.what === 'deaths') {
    let lo = 0;
    let hi = 0;
    for (const r of rows.deaths) {
      if (rowFits(ds, rows, c, r, tracks, c.circle || c.hull ? -EDGE : 0)) lo++;
      if (rowFits(ds, rows, c, r, tracks, c.circle || c.hull ? EDGE : 0)) hi++;
    }
    return [lo, hi];
  }
  const fit: number[] = [];
  const loose: number[] = [];
  for (const r of rows.kills) {
    const inner = rowFits(ds, rows, c, r, tracks, c.circle || c.hull ? -EDGE : 0);
    const outer = inner || rowFits(ds, rows, c, r, tracks, c.circle || c.hull ? EDGE : 0);
    if (!outer) continue;
    if ((c.againstOther || c.victimNamed) && ds.time && !victimNear(ds, rows, deathTimes, r)) continue;
    loose.push(r);
    if (inner) fit.push(r);
  }
  // Distinct shots: one killer's rows within a shot's time are one.
  const time = ds.time;
  const pid = ds.personId;
  let shots = 0;
  const last = new Map<number, number>();
  for (const r of fit) {
    const p = pid ? pid[r] : 0;
    const t = time ? time[r] : r;
    const l = last.get(p);
    if (l === undefined || t - l > SAME_SHOT) shots++;
    last.set(p, t);
  }
  return [shots, loose.length];
}

function winsOf(ds: Dataset, rows: Rows, matches: number, team: number): number | null {
  const won = ds.attrs.find((a) => /^won$/i.test(a.name.trim()) && !a.categories);
  if (!won || !ds.teamId) return null;
  const sum = new Float64Array(matches * ds.teamLabels.length);
  const n = new Float64Array(matches * ds.teamLabels.length);
  // A sample of rows is enough: the column is the same on every row of a side in a match.
  const step = ds.whole ? 1 : Math.max(1, Math.floor(ds.count / 2_000_000));
  for (let r = 0; r < ds.count; r += step) {
    const v = cell(won, r);
    if (v !== 0 && v !== 1) continue;
    const m = rows.matchOf(r);
    if (m < 0) continue;
    const k = m * ds.teamLabels.length + ds.teamId[r];
    const weight = ds.whole ? ds.whole.weight[r] : 1;
    sum[k] += v * weight;
    n[k] += weight;
  }
  let wins = 0;
  for (let m = 0; m < matches; m++) {
    const k = m * ds.teamLabels.length + team;
    if (n[k] > 0 && sum[k] / n[k] > 0.5) wins++;
  }
  return wins;
}

/** Claims for the grid detectors' findings, from their evidence: what they say they counted. */
export function gridClaims(ins: Insight): { cells: number[]; kind: string; value: number }[] {
  if (!ins.cells?.length) return [];
  const e = ins.evidence;
  const out: { cells: number[]; kind: string; value: number }[] = [];
  // A hot or quiet zone: its count of its kind of event in its cells.
  if (ins.kind.startsWith('zones.') && ins.subject.eventKind && typeof e.count === 'number') out.push({ cells: ins.cells, kind: ins.subject.eventKind, value: e.count });
  // A power position, a choke: the kills and deaths in its cells (a class's or the AI's are counted by the class detector).
  if ((ins.kind.startsWith('power.') || ins.kind.startsWith('flow.choke')) && !ins.subject.vehicleClass && !ins.subject.actor) {
    if (typeof e.kills === 'number') out.push({ cells: ins.cells, kind: 'kill', value: e.kills });
    if (typeof e.deaths === 'number') out.push({ cells: ins.cells, kind: 'death', value: e.deaths });
  }
  return out;
}

/** Findings whose numbers are not counts of rows (the round outcome's win chances): checked where they are made. */
const EXEMPT = /^outcome\./;

function midCell(report: Pick<InsightReport, 'grid'>, x: number, z: number): number {
  const g = report.grid;
  let ix = Math.floor((x - g.x0) / g.fine);
  let iz = Math.floor((z - g.z0) / g.fine);
  ix = ix < 0 ? 0 : ix >= g.nx ? g.nx - 1 : ix;
  iz = iz < 0 ? 0 : iz >= g.nz ? g.nz - 1 : iz;
  const mx = Math.ceil(g.nx / MID);
  return Math.floor(iz / MID) * mx + Math.floor(ix / MID);
}

export interface ValidateInput {
  ds: Dataset;
  /** The report's grid, for what is counted by cell. */
  report: Pick<InsightReport, 'grid'>;
  /** The story's matches (`story.ts`), the claims' `match` indices. */
  matches: MatchEntry[];
  /** Rows the analysis covers (the filters, the match picked); null for all. */
  shown: Uint8Array | null;
}

/** The findings whose numbers hold; the rest in `rejected`, with what was off. */
export function validateInsights(inp: ValidateInput, insights: Insight[]): Validated {
  const g = validateSteps(inp, insights);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

export interface Validated {
  kept: Insight[];
  rejected: { id: string; kind: string; why: string }[];
}

type RowsClaim = Extract<InsightClaim, { what: 'rows' }>;

/** The rows a `rows` claim counts, one by one, from the columns themselves. */
function* countRows(ds: Dataset, rows: Rows, report: Pick<InsightReport, 'grid'>, c: RowsClaim, startOf: (r: number) => number): Generator<void, number, void> {
  const col = c.column !== undefined ? ds.attrs.find((a) => a.name === c.column && a.categories) : null;
  if (c.column !== undefined && !col) return -1;
  const cells = c.cells ? new Set(c.cells) : null;
  let n = 0;
  let seen = 0;
  for (const kind of c.event)
    for (const r of rows.byKind(kind)) {
      if (++seen % STEP_ROWS === 0) yield;
      if (c.team !== undefined && ds.teamId?.[r] !== c.team) continue;
      if (col && col.categories![cell(col, r)] !== c.label) continue;
      if (cells) {
        const x = ds.px[r], y = ds.py[r], z = ds.pz[r];
        if (!(x === x && z === z) || (x === 0 && y === 0 && z === 0) || !cells.has(midCell(report, x, z))) continue;
      }
      if (c.clock) {
        const s = Math.fround((ds.time ? ds.time[r] : NaN) - startOf(r));
        if (!(s >= c.clock[0] && s < c.clock[1])) continue;
      }
      n++;
    }
  return n;
}

/** Rows of each track asked for, in time order. */
function* rowsOfTracks(ds: Dataset, tracks: Set<number>): Generator<void, Map<number, number[]>, void> {
  const out = new Map<number, number[]>([...tracks].map((t) => [t, []]));
  for (let r = 0; r < ds.count; r++) {
    if (r && r % STEP_ROWS === 0) yield;
    out.get(ds.personId![r])?.push(r);
  }
  for (const l of out.values()) l.sort((a, b) => ds.time![a] - ds.time![b]);
  return out;
}

type Of<W extends InsightClaim['what']> = Extract<InsightClaim, { what: W }>;

/** Rows this old, seconds, still say where someone was. */
const FRESH = 6;

/** Fights in which one of the two alone had a teammate near: everybody's last place before each, and who of them stood within reach. */
function* recountMates(ds: Dataset, rows: Rows, c: Of<'duels'>, upm: number): Generator<void, string, void> {
  const kinds = ds.attrs.find((a) => a.name === CANON.event && a.categories);
  const walk = kinds?.categories!.indexOf('position') ?? -1;
  const dead = yield* deathsSteps(ds);
  // By match and second, the fights that begin within reach of a row of that second.
  const soon = new Map<string, number[]>();
  c.pairs.forEach(([, , t, m], i) => {
    for (let s = Math.floor(t - FRESH); s <= Math.floor(t); s++) (soon.get(`${m}/${s}`) ?? soon.set(`${m}/${s}`, []).get(`${m}/${s}`)!).push(i);
  });
  const last = c.pairs.map(() => new Map<number, number>());
  for (let r = 0; r < ds.count; r++) {
    if (r && r % STEP_ROWS === 0) yield;
    if (walk >= 0 && cell(kinds!, r) !== walk) continue;
    if (ds.px[r] !== ds.px[r] || (ds.px[r] === 0 && ds.py[r] === 0 && ds.pz[r] === 0)) continue;
    const t = ds.time![r];
    const list = soon.get(`${rows.matchOf(r)}/${Math.floor(t)}`);
    if (!list) continue;
    for (const i of list) {
      if (t > c.pairs[i][2] || t < c.pairs[i][2] - FRESH) continue;
      const had = last[i].get(ds.personId![r]);
      if (had === undefined || t >= ds.time![had]) last[i].set(ds.personId![r], r);
    }
  }
  let won = 0;
  let of = 0;
  c.pairs.forEach(([a, b, t], i) => {
    const near = (who: number) => {
      const at = last[i].get(who);
      if (at === undefined) return false;
      return [...last[i]].some(
        ([p, q]) => p !== a && p !== b && ds.teamId![q] === ds.teamId![at] && !(dead && deadAt(dead, p, t, matchOfRow(ds, q))) && Math.hypot(ds.px[q] - ds.px[at], ds.py[q] - ds.py[at], ds.pz[q] - ds.pz[at]) / upm <= c.near,
      );
    };
    const [x, y] = [near(a), near(b)];
    if (x === y) return;
    of++;
    if (x !== c.less) won++;
  });
  const slack = Math.ceil(c.of * 0.01);
  return Math.abs(won - c.value) <= slack && Math.abs(of - c.of) <= slack ? '' : `fights won with a teammate near: said ${c.value} of ${c.of}, rows say ${won} of ${of}`;
}

/** The fights of a `duels` claim, judged again from each track's own rows; why it does not hold, or ''. A row in a hundred may tie in time and read the other way. */
function* recountDuels(ds: Dataset, rows: Rows, c: Of<'duels'>, tracks: Map<number, number[]>, upm: number): Generator<void, string, void> {
  const col = c.column ? ds.attrs.find((a) => a.name === c.column && !a.categories) : null;
  if (c.edge === 'mates') return yield* recountMates(ds, rows, c, upm);
  const before = (track: number, match: number, t: number, ok: (r: number) => boolean) => {
    const l = tracks.get(track) ?? [];
    for (let i = l.length - 1; i >= 0; i--) if (ds.time![l[i]] <= t && rows.matchOf(l[i]) === match && ok(l[i])) return l[i];
    return -1;
  };
  const kinds = ds.attrs.find((a) => a.name === CANON.event && a.categories);
  const walk = kinds?.categories!.indexOf('position') ?? -1;
  const placed = (r: number) => (walk < 0 || cell(kinds!, r) === walk) && ds.px[r] === ds.px[r] && !(ds.px[r] === 0 && ds.py[r] === 0 && ds.pz[r] === 0);
  const valueOf = (track: number, match: number, t: number): number => {
    const r = before(track, match, t, c.edge === 'ahead' ? (q) => { const v = cell(col!, q); return v === v; } : placed);
    if (r < 0) return NaN;
    if (c.edge === 'height') return ds.py[r] / upm;
    if (c.edge === 'ahead') return cell(col!, r);
    const q = before(track, match, ds.time![r] - 0.95, placed);
    return q < 0 ? NaN : Math.hypot(ds.px[r] - ds.px[q], ds.py[r] - ds.py[q], ds.pz[r] - ds.pz[q]) / upm / (ds.time![r] - ds.time![q]);
  };
  if (c.edge === 'ahead' && !col) return 'its column is not there';
  let won = 0;
  let of = 0;
  for (const [i, [a, b, t, m]] of c.pairs.entries()) {
    if (i % 256 === 0) yield;
    const d = valueOf(a, m, t) - valueOf(b, m, t);
    if (!(Math.abs(d) >= c.least * (1 - 1e-6))) continue;
    of++;
    if (d > 0 !== c.less) won++;
  }
  const slack = Math.ceil(c.of * 0.01);
  return Math.abs(won - c.value) <= slack && Math.abs(of - c.of) <= slack ? '' : `fights won: said ${c.value} of ${c.of}, rows say ${won} of ${of}`;
}

function* recountShots(ds: Dataset, rows: Rows, c: Of<'shots'>): Generator<void, string, void> {
  const dist = ds.attrs.find((a) => a.name === c.distance)!;
  const col = c.column ? ds.attrs.find((a) => a.name === c.column && a.categories) : null;
  const got = { near: [0, 0], far: [0, 0] };
  for (const kind of ['hit', 'miss'])
    for (const r of rows.byKind(kind)) {
      const v = cell(dist, r);
      if (!(v > 0) || (col && col.categories![cell(col, r)]?.trim() !== c.label)) continue;
      const g = v <= c.cut ? got.near : got.far;
      g[1]++;
      if (kind === 'hit') g[0]++;
    }
  yield;
  const same = got.near[0] === c.near[0] && got.near[1] === c.near[1] && got.far[0] === c.far[0] && got.far[1] === c.far[1];
  return same ? '' : `shots: said ${c.near} and ${c.far}, rows say ${got.near} and ${got.far}`;
}

function* recountAimed(ds: Dataset, rows: Rows, c: Of<'aimed'>): Generator<void, string, void> {
  const col = ds.attrs.find((a) => a.name === c.column && a.categories);
  if (!col) return 'its column is not there';
  const of = { mine: [0, 0], others: [0, 0] };
  const label = (r: number) => col.categories![cell(col, r)]?.trim();
  const missed = new Set([...rows.byKind('miss')].map(label));
  for (const kind of ['hit', 'miss'])
    for (const r of rows.byKind(kind)) {
      const v = label(r);
      if (!v || !missed.has(v) || rows.matchOf(r) < 0) continue;
      const g = v === c.label ? of.mine : of.others;
      g[1]++;
      if (kind === 'hit') g[0]++;
    }
  yield;
  return of.mine[0] === c.value && of.mine[1] === c.of && of.others[0] === c.others[0] && of.others[1] === c.others[1] ? '' : `aimed: said ${c.value} of ${c.of} and ${c.others}, rows say ${of.mine} and ${of.others}`;
}

/** Rows of an event column's own names, in order. */
function* namedRows(ds: Dataset, column: string, names: string[], shown: Uint8Array | null): Generator<void, number[], void> {
  const a = ds.attrs.find((x) => x.name === column && x.categories);
  const out: number[] = [];
  if (!a) return out;
  const want = new Set(names);
  for (let r = 0; r < ds.count; r++) {
    if (r && r % STEP_ROWS === 0) yield;
    if ((!shown || shown[r]) && want.has(a.categories![cell(a, r)])) out.push(r);
  }
  return out;
}

function* recountUses(ds: Dataset, rows: Rows, c: Of<'uses'>, shown: Uint8Array | null): Generator<void, string, void> {
  const col = ds.attrs.find((a) => a.name === c.column && a.categories);
  if (!col) return 'its column is not there';
  let of = 0;
  let n = 0;
  for (const r of yield* namedRows(ds, c.eventColumn, c.events, shown)) {
    if (col.categories![cell(col, r)] !== c.label || rows.matchOf(r) < 0) continue;
    const t = ds.time![r];
    // Before a fight: a knock-out in the match, of anybody, soon after.
    if (!rows.deaths.some((k) => rows.matchOf(k) === rows.matchOf(r) && ds.time![k] >= t - 0.5 && ds.time![k] < t + c.near + 0.5)) continue;
    of++;
    if (rows.kills.some((k) => ds.personId![k] === ds.personId![r] && rows.matchOf(k) === rows.matchOf(r) && ds.time![k] >= t && ds.time![k] < t + c.secs)) n++;
  }
  // A team kill, or a kill nobody died of, is a row here and no fight there.
  return Math.abs(of - c.of) <= Math.ceil(0.03 * c.of) && n >= c.value - Math.ceil(0.01 * c.of) && n <= c.value + Math.ceil(0.05 * c.of) ? '' : `uses: said ${c.value} of ${c.of}, rows say ${n} of ${of}`;
}

function* recountObjectives(ds: Dataset, rows: Rows, c: Of<'objectives'>, shown: Uint8Array | null): Generator<void, string, void> {
  const named = c.events.length ? yield* namedRows(ds, c.eventColumn, c.events, shown) : [];
  const all = [...new Set([...named, ...rows.byKind('capture')])].filter((r) => ds.teamId && ds.teamLabels[ds.teamId[r]]?.trim() && rows.matchOf(r) >= 0);
  let n = 0;
  for (const r of all) {
    const t = ds.time![r];
    const near = (k: number) => rows.matchOf(k) === rows.matchOf(r) && ds.time![k] >= t - c.secs && ds.time![k] < t;
    const made = [...rows.kills].filter((k) => near(k) && ds.teamId![k] === ds.teamId![r]).length;
    const lost = [...rows.deaths].filter((k) => near(k) && ds.teamId![k] === ds.teamId![r]).length;
    if (made > lost) n++;
  }
  const slack = Math.max(1, Math.ceil(0.05 * c.of));
  return all.length === c.of && Math.abs(n - c.value) <= slack ? '' : `objectives: said ${c.value} of ${c.of}, rows say ${n} of ${all.length}`;
}

/** Everybody of a side, who of them died, and who was arrested and did not. */
function* recountAlive(ds: Dataset, rows: Rows, c: Of<'alive'>): Generator<void, string, void> {
  const mine = (r: number) => ds.teamId![r] === c.team && rows.matchOf(r) >= 0;
  const everybody = new Set<number>();
  for (let r = 0; r < ds.count; r++) {
    if (r && r % STEP_ROWS === 0) yield;
    if (mine(r)) everybody.add(ds.personId![r]);
  }
  const dead = new Set(rows.deaths.filter(mine).map((r) => ds.personId![r]));
  const held = new Set((yield* namedRows(ds, c.eventColumn, c.events, null)).filter(mine).map((r) => ds.personId![r]));
  const alive = [...held].filter((p) => !dead.has(p)).length;
  return alive === c.value && dead.size === c.dead && everybody.size === c.of ? '' : `alive: said ${c.value} of ${c.of}, ${c.dead} dead; rows say ${alive} of ${everybody.size}, ${dead.size} dead`;
}

/** A side's players' last value in a column, added up. */
function* recountGathered(ds: Dataset, rows: Rows, c: Of<'gathered'>): Generator<void, string, void> {
  const col = ds.attrs.find((a) => a.name === c.column && !a.categories);
  if (!col) return 'its column is not there';
  const last = new Map<string, number>();
  for (let r = 0; r < ds.count; r++) {
    if (r && r % STEP_ROWS === 0) yield;
    if (ds.teamId![r] !== c.team || rows.matchOf(r) < 0) continue;
    const v = cell(col, r);
    if (!(v === v)) continue;
    const who = ds.personLabels[ds.personId![r]] ?? String(ds.personId![r]);
    const had = last.get(who);
    if (had === undefined || ds.time![r] >= ds.time![had]) last.set(who, r);
  }
  let sum = 0;
  for (const r of last.values()) sum += cell(col, r);
  return Math.abs(sum - c.value) <= Math.max(1, 0.002 * c.value) ? '' : `${c.column}: said ${c.value}, rows say ${Math.round(sum)}`;
}

/** Rounds counted over: per match and round, who won, what the column says of it (or of each person in it). */
function* recountRounds(ds: Dataset, rows: Rows, c: Of<'rounds'>): Generator<void, string, void> {
  const col = ds.attrs.find((a) => a.name === c.column && a.categories);
  const won = ds.attrs.find((a) => /^won$/i.test(a.name.trim()) && !a.categories);
  const round = ds.attrs.find((a) => /^round(.?(number|no|index))?$/i.test(a.name.trim()));
  if (!col || !won) return 'its column is not there';
  const at = col.categories!.indexOf(c.label);
  // side's won rows less its lost ones, a round and side
  const score = new Map<string, Map<number, number>>();
  const names = new Map<string, Map<number, number>>();
  const picks = new Map<string, Map<number, [number, number]>>();
  for (let r = 0; r < ds.count; r++) {
    if (r && r % STEP_ROWS === 0) yield;
    const m = rows.matchOf(r);
    const w = cell(won, r);
    if (m < 0 || (w !== 0 && w !== 1)) continue;
    const key = `${m}/${round ? cell(round, r) : 0}`;
    const s = score.get(key) ?? score.set(key, new Map()).get(key)!;
    const weight = ds.whole ? ds.whole.weight[r] : 1;
    s.set(ds.teamId![r], (s.get(ds.teamId![r]) ?? 0) + (w ? weight : -weight));
    const v = cell(col, r);
    if (!col.categories![v]?.trim()) continue;
    const n = names.get(key) ?? names.set(key, new Map()).get(key)!;
    n.set(v, (n.get(v) ?? 0) + weight);
    const p = picks.get(key) ?? picks.set(key, new Map()).get(key)!;
    if (!p.has(ds.personId![r])) p.set(ds.personId![r], [ds.teamId![r], v]);
  }
  let k = 0;
  let of = 0;
  for (const [key, s] of score) {
    const up = [...s].filter(([, v]) => v > 0);
    if (up.length !== 1 || s.size < 2) continue;
    if (c.team === undefined) {
      for (const [t, v] of picks.get(key)?.values() ?? []) if (v === at) {
        of++;
        if (t === up[0][0]) k++;
      }
      continue;
    }
    const n = names.get(key);
    const here = n?.get(at) ?? 0;
    const others = n ? Math.max(0, ...[...n].filter(([v]) => v !== at).map(([, x]) => x)) : 0;
    if (!here || others >= 0.1 * here) continue;
    of++;
    if (up[0][0] === c.team) k++;
  }
  return k === c.value && of === c.of ? '' : `rounds won: said ${c.value} of ${c.of}, rows say ${k} of ${of}`;
}

/** The seconds each row's match started at, over every match of the data. */
function* startsOf(ds: Dataset): Generator<void, (r: number) => number, void> {
  const round = ds.attrs.find((a) => !a.categories && ROUND_TIME.test(a.name.trim()));
  if (round && ds.time) return (r) => ds.time![r] - cell(round, r);
  const set = yield* matchesSteps(ds);
  const ids = set.via === 'column' ? (ds.attrs.find((a) => a.name === set.column)!.data as Uint32Array) : set.via === 'session' ? ds.sessionId : null;
  if (!ids) return () => set.entries[0]?.start ?? NaN;
  const start = new Map(set.entries.map((e) => [e.index, e.start]));
  return (r) => start.get(ids[r]) ?? NaN;
}

/** `validateInsights` in steps, for work spread over the frames. */
export function* validateSteps(inp: ValidateInput, insights: Insight[]): Generator<void, Validated, void> {
  const { ds, report, matches } = inp;
  const rows = yield* eventRows(ds, matches, inp.shown);
  const rejected: { id: string; kind: string; why: string }[] = [];
  if (!rows) return { kept: insights, rejected };
  // Story claims count over the whole of each match, as the story does; the grid's over the analysis's rows.
  const all = inp.shown ? (yield* eventRows(ds, matches, null))! : rows;
  const deathTimes = (r: Rows) => Float64Array.from(r.deaths, (d) => (ds.time ? ds.time[d] : 0));
  const dtAll = deathTimes(all);
  const startOf = yield* startsOf(ds);
  const kept: Insight[] = [];
  let tracks: Map<number, number[]> | null = null;
  let cellMap: Map<number, number> | null = null;
  const cellsOfRows = (): Map<number, number> => {
    if (!cellMap) {
      cellMap = new Map();
    }
    return cellMap;
  };
  for (const ins of insights) {
    let why = '';
    yield;
    for (const c of ins.claims ?? []) {
      if (c.what === 'rows') {
        const n = yield* countRows(ds, rows, report, c, startOf);
        if (n !== c.value) why = `${c.event.join('+')} rows: said ${c.value}, rows say ${n}`;
      } else if (c.what === 'duels') {
        tracks ??= yield* rowsOfTracks(ds, new Set(insights.flatMap((i) => (i.claims ?? []).flatMap((x) => (x.what === 'duels' ? x.pairs.flatMap((p) => [p[0], p[1]]) : [])))));
        why = yield* recountDuels(ds, all, c, tracks, unitsPerMetreOf(ds));
      } else if (c.what === 'shots') why = yield* recountShots(ds, rows, c);
      else if (c.what === 'uses') why = yield* recountUses(ds, all, c, inp.shown);
      else if (c.what === 'objectives') why = yield* recountObjectives(ds, all, c, inp.shown);
      else if (c.what === 'rounds') why = yield* recountRounds(ds, all, c);
      else if (c.what === 'aimed') why = yield* recountAimed(ds, rows, c);
      else if (c.what === 'alive') why = yield* recountAlive(ds, all, c);
      else if (c.what === 'gathered') why = yield* recountGathered(ds, all, c);
      else if (c.what === 'taken') {
        const n = (yield* namedRows(ds, c.eventColumn, c.events, null)).filter((r) => ds.teamId![r] === c.team && all.matchOf(r) >= 0).length;
        if (n !== c.value) why = `taken: said ${c.value}, rows say ${n}`;
      } else if (c.what === 'wins') {
        const w = winsOf(ds, all, matches.length, c.team);
        if (w !== null && w !== c.value) why = `wins: said ${c.value}, rows say ${w}`;
      } else {
        const [lo, hi] = countClaim(ds, all, c, dtAll);
        if (c.value < lo || c.value > hi) why = `${c.what}: said ${c.value}, rows say ${lo === hi ? lo : `${lo}-${hi}`}`;
      }
      if (why) break;
    }
    if (!why && ins.kind.startsWith('players.') && ins.subject.personIndex !== undefined) {
      const tracks = [ins.subject.personIndex];
      for (const what of ['kills', 'deaths'] as const) {
        const v = ins.evidence[what];
        if (typeof v !== 'number') continue;
        const [lo, hi] = countClaim(ds, rows, { what, value: v, tracks }, deathTimes(rows));
        if (v < lo || v > hi) {
          why = `${what}: said ${v}, rows say ${lo === hi ? lo : `${lo}-${hi}`}`;
          break;
        }
      }
    }
    if (!why) {
      for (const g of gridClaims(ins)) {
        const at = cellsOfRows();
        const cells = new Set(g.cells);
        const list = g.kind === 'kill' ? rows.kills : g.kind === 'death' ? rows.deaths : rows.byKind(g.kind);
        let n = 0;
        for (const r of list) {
          const x = ds.px[r], y = ds.py[r], z = ds.pz[r];
          if (!(x === x && y === y && z === z) || (x === 0 && y === 0 && z === 0)) continue;
          let c = at.get(r);
          if (c === undefined) at.set(r, (c = midCell(report, x, z)));
          if (cells.has(c)) n++;
        }
        if (n !== g.value) {
          why = `${g.kind}s in its place: said ${g.value}, rows say ${n}`;
          break;
        }
      }
    }
    const checked = !!ins.claims?.length || (ins.kind.startsWith('players.') && ins.subject.personIndex !== undefined) || gridClaims(ins).length > 0;
    if (!why && !checked && !EXEMPT.test(ins.kind)) why = UNCHECKED;
    if (why) rejected.push({ id: ins.id, kind: ins.kind, why });
    else kept.push(ins);
  }
  return { kept, rejected };
}
