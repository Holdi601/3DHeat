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
import { ghostRowsSteps } from '../data/deaths';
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
  const set = matchesOf(ds);
  const at = new Map(matches.map((m, i) => [m.index, i]));
  let matchOf: (r: number) => number = () => (matches.length ? 0 : -1);
  if (set.via === 'column') {
    const col = ds.attrs.find((a) => a.name === set.column)!.data as Uint32Array;
    matchOf = (r) => at.get(col[r]) ?? -1;
  } else if (set.via === 'session' && ds.sessionId) {
    const s = ds.sessionId;
    matchOf = (r) => at.get(s[r]) ?? -1;
  }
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
  const step = Math.max(1, Math.floor(ds.count / 2_000_000));
  for (let r = 0; r < ds.count; r += step) {
    const v = cell(won, r);
    if (v !== 0 && v !== 1) continue;
    const m = rows.matchOf(r);
    if (m < 0) continue;
    const k = m * ds.teamLabels.length + ds.teamId[r];
    sum[k] += v;
    n[k]++;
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

function midCell(report: InsightReport, x: number, z: number): number {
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
  report: InsightReport;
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
function* countRows(ds: Dataset, rows: Rows, report: InsightReport, c: RowsClaim, startOf: (r: number) => number): Generator<void, number, void> {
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
