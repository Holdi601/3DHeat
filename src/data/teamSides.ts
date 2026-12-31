/**
 * Team sides: which side of a map each match's teams start on, and the
 * correction that numbers them by it, so team 1 is the same side of a map in
 * every match (on unless the viewer turns it off).
 *
 * Many games number a match's teams without regard to the map: in War
 * Thunder team 1 starts on either side, match by match; a Counter-Strike
 * team (a clan) changes ends at half time; other games' teams are clans or
 * squads that differ from match to match. Laid over each other, such matches
 * mix both sides under one colour. The correction finds where each team's
 * units first appear in a match - or in each round, where the data has
 * rounds, since sides may change between them - (the median of their first
 * positions: their spawn) and, for each map, the line the spawns lie along
 * over all its matches (the main axis of the vectors from one team's spawn
 * to the other's). Along that line, held pointing north (the world's -z),
 * or east where it runs within 22.5 degrees of east and west, the team whose
 * spawn lies first - the south team, or the west team on a map whose spawns
 * lie east and west - is team `1`, the other team `2`. The team the data
 * gave each row stays in `teamRaw`.
 *
 * Converters write the same per row (`mapSide` 1 / 2, `mapSideFrom` spawn /
 * declared / unknown: tools/extractor-kit/mapside.py, docs/map-side.md), each
 * match on its own: where a table has them, a part's sides are taken from
 * them (`columnSides`), and only parts without them are worked out here. A
 * side a converter took from the team's own statement (`declared`: attack or
 * defence by round, a coalition) lines up teams that are only numbers too.
 *
 * Teams that already name their side (CT and T, attack and defence, the red
 * and blue coalitions) are left as they are: their names stand for the side.
 *
 * A map is what a session's name says before its date (`avg_map_AB_Dom_` of
 * `avg_map_AB_Dom_2026-11-20_..._server`), so a map's layouts (its game
 * modes) are lined up separately; without a date, all sessions are one map.
 * Only matches (or rounds) with exactly two teams (groups named 0, none or
 * unknown left aside) are lined up.
 *
 * Where the rows here are a share of the data, the sides are still those of
 * every row: the core keeps each person's first row in each match and round in
 * the page's thinned copy (`start_rows`, `native/crates/core/src/dataset.rs`).
 * Rows that may lack them (`Dataset.startsCut`: every k-th row loaded, a filter
 * within the matches) are lined up by the converter's columns alone; matches
 * without those keep the data's teams and are counted (`SideCheck.unknown`).
 */

import type { AttributeColumn, Dataset } from '../state/types';
import { rowReader, cell } from './packed';

/** The column the team the data gave is kept in. */
export const TEAM_RAW = 'teamRaw';

/** The two sides' labels: the west (or south) spawn's team, the other. */
export const SIDE_LABELS = ['1', '2'] as const;

const UNASSIGNED = new Set(['0', '', 'none', 'unknown', 'null', '-1']);
const DATE = /\d{4}[-_.]\d{2}[-_.]\d{2}/;
/** Team names that are a side already: a Counter-Strike side, attack or defence, a coalition, a team of Dota or Deadlock (each has its half of the map). */
const SIDE_NAME = /^(ct|t|counter[- _]?terrorists?|terrorists?|attack(ers?)?|defen[cs]e|defenders?|red|blue|radiant|dire|amber|sapphire)$/i;
/** A round number column (`breakdown/breakdownRun.ts` reads it so too). */
export const ROUND_COLUMN = /^(round|round.?num(ber)?|round.?index|round.?no)$/i;

/** The map a session's name stands for: what comes before its date; the whole name without one. */
export function mapKeyOf(session: string): string {
  const m = DATE.exec(session);
  return m ? session.slice(0, m.index) : '';
}

/** Whether a team label stands for no team (0, none, unknown...). */
export function isUnassignedTeam(label: unknown): boolean {
  return UNASSIGNED.has(String(label ?? '').trim().toLowerCase());
}

export interface SideCheck {
  /** Matches with two teams lined up, and of them those whose teams were swapped (in a round at least). */
  sessions: number;
  swapped: number;
  /** Matches left as they are: not two teams, no positions, or teams that name their side. */
  skipped: number;
  /** Rounds lined up one by one (0 where the data has no rounds). */
  rounds: number;
  /**
   * Matches with teams whose side cannot be told, in a round at least: the rows here may lack those people started from
   * (`Dataset.startsCut`), and the converter wrote no side. They keep the data's teams. Absent where there are none.
   */
  unknown?: number;
}

interface SegmentSpawns {
  map: string;
  /** The two teams, lower index first, and their spawns (x, z). */
  a: number;
  b: number;
  ca: [number, number];
  cb: [number, number];
}

function median(v: number[]): number {
  const s = [...v].sort((x, y) => x - y);
  return s.length ? s[s.length >> 1] : NaN;
}

/**
 * The parts a match is lined up in: its rounds where the data has a round column and some match has more than one,
 * else the matches themselves. `seg` per row (null: the session is the part), `session` per part.
 */
interface Segments {
  seg: Int32Array | null;
  count: number;
  session: Int32Array;
  /** Each part's round as text (a number's rounded value, a category's label; '' for none), and the round column. */
  round?: string[];
  column?: { name: string; numeric: boolean };
  /** Each part's round key as the core reads it (`TeamMap`): the value rounded, plus one; 0 for none. */
  roundKey?: Int32Array;
}

/** Rows gone through between the pauses of `segmentsSteps` (a few milliseconds' worth). */
const SEGMENT_ROWS = 1 << 18;

/** The parts, with a pause every `SEGMENT_ROWS` rows: 17 battles' rows in one go held a frame for 23 ms. */
function* segmentsSteps(d: Dataset): Generator<void, Segments, void> {
  const sessions = Math.max(1, d.sessionLabels.length);
  const whole = { seg: null, count: sessions, session: Int32Array.from({ length: sessions }, (_, i) => i) };
  const col = d.attrs.find((a) => ROUND_COLUMN.test(a.name) && (a.kind === 'category' ? (a.categories?.length ?? 0) < 10_000 : a.max < 10_000));
  if (!col) return whole;
  const sid = d.sessionId;
  const seg = new Int32Array(d.count);
  const ids = new Map<number, number>();
  const sessionOf: number[] = [];
  const roundOf: string[] = [];
  const numeric = col.kind !== 'category';
  const cats = col.kind === 'category' ? col.categories : null;
  const roundKeyOf: number[] = [];
  let lastKey = NaN;
  let last = -1;
  const at = rowReader(col);
  for (let r = 0; r < d.count; r++) {
    if (r && r % SEGMENT_ROWS === 0) yield;
    const v = at(r);
    const round = Number.isFinite(v) ? Math.round(v) + 1 : 0;
    const s = sid ? sid[r] : 0;
    const key = s * 20_011 + round;
    if (key !== lastKey) {
      lastKey = key;
      let id = ids.get(key);
      if (id === undefined) {
        id = sessionOf.length;
        ids.set(key, id);
        sessionOf.push(s);
        roundOf.push(!Number.isFinite(v) ? '' : numeric ? String(Math.round(v)) : String(cats?.[v] ?? ''));
        roundKeyOf.push(round);
      }
      last = id;
    }
    seg[r] = last;
  }
  // No match with two rounds: the matches are the parts.
  if (sessionOf.length <= sessions) return whole;
  return { seg, count: sessionOf.length, session: Int32Array.from(sessionOf), round: roundOf, column: { name: col.name, numeric }, roundKey: Int32Array.from(roundKeyOf) };
}

/** The first row (by time) of each person in each part: where they spawned. */
function firstRowsOf(d: Dataset, parts: Int32Array | null, count: number): Int32Array {
  const pid = d.personId;
  if (!pid) return new Int32Array(0);
  const sid = parts ?? d.sessionId;
  const time = d.time;
  // In a flat array where the pairs are few enough, else a map.
  const persons = Math.max(1, d.personLabels.length);
  const flat = count * persons <= 1 << 24 ? new Int32Array(count * persons).fill(-1) : null;
  const map = flat ? null : new Map<number, number>();
  const later = time && !d.timeSorted ? time : null;
  // Rows in time order: each pair's first row is its first one met, and once every pair has one the rest change nothing
  // (a pass over ten million rows was 40 ms of the dataset's arrival).
  let left = flat && !later ? flat.length : -1;
  for (let r = 0; r < d.count; r++) {
    const key = (sid ? sid[r] : 0) * persons + pid[r];
    const was = flat ? flat[key] : (map!.get(key) ?? -1);
    if (was >= 0 && !(later && later[r] < later[was])) continue;
    if (flat) flat[key] = r;
    else map!.set(key, r);
    if (left > 0 && was < 0 && --left === 0) break;
  }
  const rows: number[] = [];
  if (flat) {
    for (let key = 0; key < flat.length; key++) if (flat[key] >= 0) rows.push(flat[key]);
  } else for (const r of map!.values()) rows.push(r); // not spread: a large overlay has more pairs than a call takes arguments
  return Int32Array.from(rows);
}

/** The rows the sides of `d` are told from: the first of each person in each match, and in each round where it has them. */
export function startRowsOf(d: Dataset): Int32Array {
  const parts = finish(segmentsSteps(d));
  return parts.seg ? firstRowsOf(d, parts.seg, parts.count) : personFirstRows(d);
}

const firstRowsCache = new WeakMap<object, { px: Float32Array; count: number; rows: Int32Array }>();

/**
 * The first row (by time) of each person in each session: where they first spawned. The same array for every
 * dataset that shares the loaded one's persons (a lined-up one too).
 */
export function personFirstRows(d: Dataset): Int32Array {
  const pid = d.personId;
  if (!pid) return new Int32Array(0);
  const known = firstRowsCache.get(pid);
  if (known && known.px === d.px && known.count === d.count) return known.rows;
  const rows = firstRowsOf(d, null, Math.max(1, d.sessionLabels.length));
  firstRowsCache.set(pid, { px: d.px, count: d.count, rows });
  return rows;
}

/** Where each part's two teams first appear (null for a part without exactly two, or with teams that name their side). */
function spawns(d: Dataset, team: Uint16Array, labels: readonly string[], parts: Segments): (SegmentSpawns | null)[] {
  const xs: Map<number, number[]>[] = Array.from({ length: parts.count }, () => new Map());
  const zs: Map<number, number[]>[] = Array.from({ length: parts.count }, () => new Map());
  const rows = parts.seg ? firstRowsOf(d, parts.seg, parts.count) : personFirstRows(d);
  const sid = d.sessionId;
  for (const r of rows) {
    const s = parts.seg ? parts.seg[r] : sid ? sid[r] : 0;
    const t = team[r];
    if (isUnassignedTeam(labels[t])) continue;
    if (!Number.isFinite(d.px[r]) || !Number.isFinite(d.pz[r])) continue;
    if (!xs[s].has(t)) {
      xs[s].set(t, []);
      zs[s].set(t, []);
    }
    xs[s].get(t)!.push(d.px[r]);
    zs[s].get(t)!.push(d.pz[r]);
  }
  return xs.map((m, s) => {
    if (m.size !== 2) return null;
    const [a, b] = [...m.keys()].sort((x, y) => x - y);
    if (SIDE_NAME.test(String(labels[a]).trim()) && SIDE_NAME.test(String(labels[b]).trim())) return null;
    return {
      map: mapKeyOf(d.sessionLabels[parts.session[s]] ?? ''),
      a,
      b,
      ca: [median(m.get(a)!), median(zs[s].get(a)!)],
      cb: [median(m.get(b)!), median(zs[s].get(b)!)],
    };
  });
}

/** A spawn line within this angle of east and west is held pointing east, any other north (the converters' `EAST_WEST_DEG`). */
const FLAT = Math.tan((22.5 * Math.PI) / 180);

/**
 * The line a map's spawns lie along: the main axis of the vectors between them, held pointing north (-z), or east
 * where it runs within 22.5 degrees of east and west.
 */
export function axisOf(list: readonly { ca: readonly [number, number]; cb: readonly [number, number] }[]): [number, number] {
  let xx = 0, xz = 0, zz = 0;
  for (const s of list) {
    const dx = s.cb[0] - s.ca[0];
    const dz = s.cb[1] - s.ca[1];
    xx += dx * dx;
    xz += dx * dz;
    zz += dz * dz;
  }
  // The larger eigenvector of [[xx, xz], [xz, zz]].
  const angle = 0.5 * Math.atan2(2 * xz, xx - zz);
  let ax = Math.cos(angle);
  let az = Math.sin(angle);
  const eastWest = Math.abs(az) <= FLAT * Math.abs(ax);
  if (eastWest ? ax < 0 : az > 0) {
    ax = -ax;
    az = -az;
  }
  return [ax, az];
}

/** The columns a converter writes each row's map side in (docs/map-side.md). */
export const MAP_SIDE = 'mapSide';
export const MAP_SIDE_FROM = 'mapSideFrom';

/**
 * The columns besides the roles a line-up reads, for a load made only to line sides up (the heat tiles' sample,
 * `heatTiles/tileHeat.ts`): the round column, and a converter's map side columns. Each with whether it is numeric:
 * `mapSideFrom` is always read as a category (`columnSides`), the others as the load's mapping says.
 */
export function lineUpColumns(columns: readonly string[], numeric: Readonly<Record<string, boolean>> = {}): { extra: string[]; extraNumeric: Record<string, boolean> } {
  const round = columns.find((c) => ROUND_COLUMN.test(c));
  const extra = [...(round ? [round] : []), ...columns.filter((c) => c === MAP_SIDE || c === MAP_SIDE_FROM)];
  return { extra, extraNumeric: Object.fromEntries(extra.map((c) => [c, c === MAP_SIDE_FROM ? false : c === round ? true : (numeric[c] ?? true)])) };
}

/** A number column's value or a category's label as a number. */
function valueAt(a: AttributeColumn, r: number): number {
  const v = cell(a, r);
  return a.kind === 'category' ? Number(a.categories?.[v] ?? NaN) : v;
}

/**
 * Each part's two teams by the converter's `mapSide` (rows whose `mapSideFrom` is `spawn` or `declared`): side 1's
 * team (the most rows of side 1 in the part) and side 2's. Null for the whole data where it has no such columns;
 * per part null where it has no side rows, both sides are one team, or both teams name their side (left alone).
 */
export function columnSides(d: Dataset, team: Uint16Array, labels: readonly string[], parts: Segments): (PartSides | null)[] | null {
  const side = d.attrs.find((a) => a.name === MAP_SIDE);
  const from = d.attrs.find((a) => a.name === MAP_SIDE_FROM && a.kind === 'category');
  if (!side || !from) return null;
  const ok = new Uint8Array(from.categories?.length ?? 0);
  from.categories?.forEach((c, i) => (ok[i] = c === 'spawn' || c === 'declared' ? 1 : 0));
  const teams = labels.length;
  // votes[part * 2 * teams + (side - 1) * teams + team]
  const votes = new Uint32Array(parts.count * 2 * teams);
  const sid = d.sessionId;
  const fromData = rowReader(from);
  let any = false;
  for (let r = 0; r < d.count; r++) {
    if (!ok[fromData(r)]) continue;
    const s = valueAt(side, r);
    if (s !== 1 && s !== 2) continue;
    const p = parts.seg ? parts.seg[r] : sid ? sid[r] : 0;
    votes[p * 2 * teams + (s - 1) * teams + team[r]]++;
    any = true;
  }
  if (!any) return null;
  const best = (base: number) => {
    let at = -1;
    for (let t = 0; t < teams; t++) if (votes[base + t] && (at < 0 || votes[base + t] > votes[base + at])) at = t;
    return at;
  };
  return Array.from({ length: parts.count }, (_, p): PartSides | null => {
    const a = best(p * 2 * teams);
    const b = best(p * 2 * teams + teams);
    if (a < 0 || b < 0 || a === b) return null;
    if (SIDE_NAME.test(String(labels[a]).trim()) && SIDE_NAME.test(String(labels[b]).trim())) return null;
    return { a, b, swap: a > b };
  });
}

/** Side A's and side B's team in one part (raw team indices). */
export interface PartSides {
  a: number;
  b: number;
  /** Side A is the higher of the two team indices. */
  swap: boolean;
}

/**
 * For each part of `d` (each round where the data has rounds, else each session), its two teams by side: side A the
 * west or south spawn of its map; null for a part not lined up. `team` and `labels` as the data gave them.
 */
export function sideSwaps(
  d: Dataset,
  team: Uint16Array,
  labels: readonly string[] = d.teamLabels,
): { swaps: (PartSides | null)[]; parts: Segments; check: SideCheck } {
  return finish(sideSwapsSteps(d, team, labels));
}

/** Runs a sliced job (`lineUpSidesSliced`) to its end at once. */
export function finish<T>(g: Generator<void, T, void>): T {
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

/** `sideSwaps` with a pause after each pass over the rows (`lineUpSidesSliced`). */
function* sideSwapsSteps(d: Dataset, team: Uint16Array, labels: readonly string[]): Generator<void, { swaps: (PartSides | null)[]; parts: Segments; check: SideCheck }, void> {
  const parts = yield* segmentsSteps(d);
  yield;
  const sp = d.personId ? spawns(d, team, labels, parts) : [];
  yield;
  const cut = !!d.startsCut;
  const byMap = new Map<string, SegmentSpawns[]>();
  for (const s of sp) {
    if (!s || !Number.isFinite(s.ca[0] + s.ca[1] + s.cb[0] + s.cb[1])) continue;
    if (!byMap.has(s.map)) byMap.set(s.map, []);
    byMap.get(s.map)!.push(s);
  }
  const axes = new Map([...byMap].map(([k, v]) => [k, axisOf(v)] as const));
  const written = columnSides(d, team, labels, parts);
  yield;
  const swaps = sp.map((s, i): PartSides | null => {
    // The converter's sides where it wrote them for this part.
    if (written?.[i]) return written[i];
    if (cut) return null;
    const axis = s ? axes.get(s.map) : undefined;
    if (!s || !axis) return null;
    const along = (c: [number, number]) => c[0] * axis[0] + c[1] * axis[1];
    const swap = along(s.ca) > along(s.cb);
    return swap ? { a: s.b, b: s.a, swap } : { a: s.a, b: s.b, swap };
  });
  // Counted by match.
  const sessions = Math.max(1, d.sessionLabels.length);
  const lined = new Uint8Array(sessions);
  const swapped = new Uint8Array(sessions);
  const unknown = new Uint8Array(sessions);
  swaps.forEach((s, i) => {
    if (!s && cut && sp[i]) unknown[parts.session[i]] = 1;
    if (!s) return;
    lined[parts.session[i]] = 1;
    if (s.swap) swapped[parts.session[i]] = 1;
  });
  const n = lined.reduce((a, v) => a + v, 0);
  const check: SideCheck = {
    sessions: n,
    swapped: swapped.reduce((a, v) => a + v, 0),
    skipped: sessions - n,
    rounds: parts.seg ? swaps.filter(Boolean).length : 0,
  };
  const left = unknown.reduce((a, v) => a + v, 0);
  if (left) check.unknown = left;
  return { swaps, parts, check };
}

/** The data's own teams: the `teamRaw` column and its labels where there is one, else the dataset's teams. */
function rawTeams(d: Dataset): { team: Uint16Array; labels: string[] } | null {
  const raw = d.attrs.find((a) => a.name === TEAM_RAW && a.kind === 'category');
  if (raw) return { team: Uint16Array.from(raw.data as Uint32Array), labels: (raw.categories ?? []).map(String) };
  return d.teamId ? { team: d.teamId, labels: d.teamLabels } : null;
}

/** Persons' teams, their place in them and the teams' sizes, as the load works them out (a person's first row). */
function roster(d: Dataset, team: Uint16Array, teams: number): Pick<Dataset, 'personTeam' | 'personSlot' | 'teamSizes'> {
  const n = d.personLabels.length;
  if (!d.personId || !n) return { personTeam: d.personTeam, personSlot: d.personSlot, teamSizes: d.teamSizes };
  const personTeam = new Uint16Array(n);
  const seen = new Uint8Array(n);
  for (let r = 0; r < d.count; r++) {
    const p = d.personId[r];
    if (!seen[p]) {
      seen[p] = 1;
      personTeam[p] = team[r];
    }
  }
  const teamSizes = new Uint32Array(Math.max(1, teams));
  const personSlot = new Uint16Array(n);
  for (let p = 0; p < n; p++) {
    personSlot[p] = Math.min(65535, teamSizes[personTeam[p]]);
    teamSizes[personTeam[p]]++;
  }
  return { personTeam, personSlot, teamSizes };
}

/** Per session, the data's team (raw index) -> the lined-up one, from its first lined-up part; null where none. */
const sessionMaps = new WeakMap<Dataset, (Int32Array | null)[]>();

/**
 * How a lined-up dataset's teams came from the data's, part by part, for a core that holds every row and packs
 * the chunks (`SetTeamMap`): the round column the parts are cut by (null: the sessions), each lined-up part's
 * session, round key and map (the data's team -> the shown one), and the map for any other part.
 */
export interface TeamMapSpec {
  roundColumn: string | null;
  parts: { session: number; round: number; teams: number[] }[];
  fallback: number[];
}

const teamMaps = new WeakMap<Dataset, TeamMapSpec>();

/** The team map of a dataset `withTeamSides` lined up; undefined for any other. */
export function teamMapOf(d: Dataset): TeamMapSpec | undefined {
  return teamMaps.get(d);
}

/**
 * `d` with each match's (or round's) teams numbered by their side of the map (see the top), the data's own team
 * kept in `teamRaw`: a new dataset (the arrays it changes are new), or null where it has no teams to line up. With
 * `on` false, the dataset with the data's own teams back (null where it has no `teamRaw`). Where no side could be told
 * from the rows here (`SideCheck.unknown`), `d` itself.
 */
export function withTeamSides(d: Dataset, on: boolean): { dataset: Dataset; check: SideCheck } | null {
  return finish(withTeamSidesSteps(d, on));
}

/** `withTeamSides` with a pause after each pass over the rows (`lineUpSidesSliced`). */
function* withTeamSidesSteps(d: Dataset, on: boolean): Generator<void, { dataset: Dataset; check: SideCheck } | null, void> {
  if (!d.teamId || !d.personId) return null;
  const raw = rawTeams(d);
  if (!raw) return null;
  const hasRaw = d.attrs.some((a) => a.name === TEAM_RAW);
  const none: SideCheck = { sessions: 0, swapped: 0, skipped: 0, rounds: 0 };
  if (!on) {
    if (!hasRaw) return null;
    const team = raw.team.slice();
    return {
      dataset: { ...d, teamId: team, teamLabels: raw.labels, ...roster(d, team, raw.labels.length), attrs: d.attrs.filter((a) => a.name !== TEAM_RAW) },
      check: none,
    };
  }
  const { swaps, parts, check } = yield* sideSwapsSteps(d, raw.team, raw.labels);
  // Nothing lined up: the dataset as it is, where there is that to say of it.
  if (!check.sessions) return check.unknown ? { dataset: d, check } : null;
  // The new teams: the two sides, then every team some row keeps (a part not lined up, a third team, nobody's).
  const labels: string[] = [...SIDE_LABELS];
  const kept = new Int32Array(raw.labels.length).fill(-1);
  const keep = (t: number) => {
    if (kept[t] < 0) {
      const l = raw.labels[t];
      const at = labels.indexOf(l);
      kept[t] = at >= 0 ? at : labels.push(l) - 1;
    }
    return kept[t];
  };
  const team = new Uint16Array(d.count);
  const sid = d.sessionId;
  const sessions = Math.max(1, d.sessionLabels.length);
  const maps: (Int32Array | null)[] = new Array(sessions).fill(null);
  for (let r = 0; r < d.count; r++) {
    const part = parts.seg ? parts.seg[r] : sid ? sid[r] : 0;
    const s = swaps[part];
    const t = raw.team[r];
    team[r] = s && t === s.a ? 0 : s && t === s.b ? 1 : keep(t);
  }
  yield;
  swaps.forEach((s, i) => {
    const session = parts.session[i];
    if (!s || maps[session]) return;
    const m = new Int32Array(raw.labels.length);
    for (let t = 0; t < m.length; t++) m[t] = t === s.a ? 0 : t === s.b ? 1 : kept[t];
    maps[session] = m;
  });
  const attrs = hasRaw ? d.attrs : [...d.attrs, rawColumn(raw.team, raw.labels)];
  const dataset: Dataset = { ...d, teamId: team, teamLabels: labels, ...roster(d, team, labels.length), attrs };
  sessionMaps.set(dataset, maps);
  // The same as a map a part, for the core's rows (some of which a thinned page copy never saw: a team it has
  // no row of keeps its label's place where it has one, else the first side).
  const fallback = Array.from({ length: raw.labels.length }, (_, t) => (kept[t] >= 0 ? kept[t] : Math.max(0, labels.indexOf(raw.labels[t]))));
  teamMaps.set(dataset, {
    roundColumn: parts.column?.name ?? null,
    fallback,
    parts: swaps.flatMap((s, i) => (s ? [{ session: parts.session[i], round: parts.roundKey ? parts.roundKey[i] : 0, teams: fallback.map((f, t) => (t === s.a ? 0 : t === s.b ? 1 : f)) }] : [])),
  });
  return { dataset, check };
}

/**
 * The line-up as a table the core can split a tile pyramid by (`HeatTileQuery.split_sides`): per lined-up match
 * (and round) and team of the data, its side (`SIDE_LABELS`). Labels as the data has them: the session's, the
 * round's (a number's rounded value, a category's label), the team's. Null where nothing is lined up.
 */
export interface SideTable {
  /** The round column the parts are rounds of ('' for whole matches), and whether it is numeric. */
  round: string;
  roundNumeric: boolean;
  sides: { session: string; round: string; team: string; side: string }[];
}

export function sideTableOf(d: Dataset): SideTable | null {
  return sideTableWithCheck(d).table;
}

/** `sideTableOf`, with the matches whose sides these rows cannot tell (`SideCheck.unknown`). */
export function sideTableWithCheck(d: Dataset): { table: SideTable | null; unknown: number } {
  const raw = d.teamId && d.personId ? rawTeams(d) : null;
  if (!raw) return { table: null, unknown: 0 };
  const { swaps, parts, check } = sideSwaps(d, raw.team, raw.labels);
  const unknown = check.unknown ?? 0;
  if (!check.sessions) return { table: null, unknown };
  const sides: SideTable['sides'] = [];
  swaps.forEach((s, i) => {
    if (!s) return;
    const session = d.sessionId ? (d.sessionLabels[parts.session[i]] ?? '') : '';
    const round = parts.round?.[i] ?? '';
    sides.push({ session, round, team: raw.labels[s.a], side: SIDE_LABELS[0] }, { session, round, team: raw.labels[s.b], side: SIDE_LABELS[1] });
  });
  return { table: { round: parts.column?.name ?? '', roundNumeric: parts.column?.numeric ?? true, sides }, unknown };
}

/**
 * `d`'s teams by a side table (in place): a row whose session, round and team the table names gets that side, any
 * other row its team's own label - as the core splits a pyramid by the table. The round from the attribute
 * `table.round` names. Team labels: the sides first, then every other team some row keeps.
 */
export function applySideTable(d: Dataset, table: SideTable): void {
  if (!d.teamId) return;
  const key = (s: string, r: string, t: string) => JSON.stringify([s, r, t]);
  const side = new Map(table.sides.map((e) => [key(e.session, e.round, e.team), e.side]));
  const col = table.round ? d.attrs.find((a) => a.name === table.round) : undefined;
  const cats = col?.kind === 'category' ? col.categories : null;
  const labels: string[] = [...SIDE_LABELS];
  const at = (l: string) => {
    const i = labels.indexOf(l);
    return i >= 0 ? i : labels.push(l) - 1;
  };
  const memo = new Map<string, number>();
  const team = d.teamId;
  const old = d.teamLabels;
  for (let r = 0; r < d.count; r++) {
    const s = d.sessionId ? (d.sessionLabels[d.sessionId[r]] ?? '') : '';
    const v = col ? cell(col, r) : NaN;
    const round = !col || !Number.isFinite(v) ? '' : cats ? String(cats[v] ?? '') : String(Math.round(v));
    const t = String(old[team[r]] ?? '');
    const k = key(s, round, t);
    let id = memo.get(k);
    if (id === undefined) {
      id = at(side.get(k) ?? t);
      memo.set(k, id);
    }
    team[r] = id;
  }
  d.teamLabels = labels;
}

/** The data's own team labels of `d` (before any line-up). */
export function rawTeamLabels(d: Dataset): string[] {
  const raw = d.attrs.find((a) => a.name === TEAM_RAW && a.kind === 'category');
  return raw ? (raw.categories ?? []).map(String) : d.teamLabels;
}

/**
 * The team (index into `teamLabels`) the rows the data gave team `raw` (an index into `rawTeamLabels`) have in
 * `session` of `d`: `raw` itself where nothing was lined up, -1 where that team is not one `d` knows.
 */
export function shownTeamIndex(d: Dataset, session: number, raw: number): number {
  const maps = sessionMaps.get(d);
  if (!maps) return raw;
  const m = maps[session];
  if (m) return raw >= 0 && raw < m.length ? m[raw] : -1;
  // A match not lined up keeps its teams under their own names.
  return d.teamLabels.indexOf(rawTeamLabels(d)[raw] ?? '\u0000');
}

/** What a grouping of the rows by team changes of a dataset. */
export interface Grouping {
  fields: Pick<Dataset, 'teamId' | 'teamLabels' | 'personTeam' | 'personSlot' | 'teamSizes'>;
  /** The column that keeps the data's own teams, where the grouping added one. */
  raw: AttributeColumn | null;
  spec?: TeamMapSpec;
  maps?: (Int32Array | null)[];
}

/** The two teams of a stretch of rows (`round`: the round column's value rounded, plus one; 0 for a whole session), as `d` numbers them. */
export interface GroupPart {
  session: number;
  round: number;
  first: number;
  second: number;
}

/** What the data itself calls the team shown as `shown` in that stretch; '' where no team of the data is shown so. */
export function dataTeamName(d: Dataset, part: Pick<GroupPart, 'session' | 'round'>, shown: number): string {
  const was = teamMaps.get(d);
  const labels = rawTeamLabels(d);
  if (!was) return labels[shown] ?? '';
  const map = was.parts.find((w) => w.session === part.session && (was.roundColumn === null || w.round === part.round))?.teams ?? was.fallback;
  return labels[map.indexOf(shown)] ?? '';
}

/** The grouping `d` has now. */
export function groupingOf(d: Dataset): Grouping {
  return {
    fields: { teamId: d.teamId, teamLabels: d.teamLabels, personTeam: d.personTeam, personSlot: d.personSlot, teamSizes: d.teamSizes },
    raw: d.attrs.find((a) => a.name === TEAM_RAW) ?? null,
    spec: teamMaps.get(d),
    maps: sessionMaps.get(d),
  };
}

/** `d` with its rows' teams as `g` has them: a new dataset that shares everything else. */
export function withGrouping(d: Dataset, g: Grouping): Dataset {
  const next: Dataset = { ...d, ...g.fields, attrs: [...d.attrs.filter((a) => a.name !== TEAM_RAW), ...(g.raw ? [g.raw] : [])] };
  if (g.spec) teamMaps.set(next, g.spec);
  if (g.maps) sessionMaps.set(next, g.maps);
  return next;
}

/**
 * Two of `d`'s teams put together anew, stretch by stretch: the first of each part becomes the team that stands at
 * the lower of `pair`'s places, the second the one at the higher, under `names`. Every other team keeps its place,
 * so the two colours stay the same two. A pause every `SEGMENT_ROWS` rows.
 */
export function* regroupSteps(d: Dataset, column: string | null, parts: readonly GroupPart[], pair: readonly [number, number], names: readonly [string, string]): Generator<void, Grouping | null, void> {
  const raw = rawTeams(d);
  if (!raw || !d.teamId) return null;
  const was = teamMaps.get(d);
  const base = raw.labels.map((_, t) => was?.fallback[t] ?? t);
  const lo = Math.min(...pair);
  const hi = Math.max(...pair);
  const labels = d.teamLabels.slice();
  labels[lo] = names[0];
  labels[hi] = names[1];
  const spec: TeamMapSpec = {
    roundColumn: column,
    fallback: base,
    parts: parts.map((p) => {
      const had = was?.parts.find((w) => w.session === p.session && (was.roundColumn === null || w.round === p.round))?.teams ?? base;
      return { session: p.session, round: p.round, teams: base.map((f, t) => (had[t] === p.first ? lo : had[t] === p.second ? hi : f)) };
    }),
  };
  const maps: (Int32Array | null)[] = new Array(Math.max(1, d.sessionLabels.length)).fill(null);
  const byKey = new Map<number, number[]>();
  for (const p of spec.parts) {
    byKey.set(p.session * 20_011 + p.round, p.teams);
    maps[p.session] ??= Int32Array.from(p.teams);
  }
  const col = column === null ? null : d.attrs.find((a) => a.name === column);
  const at = col && rowReader(col);
  const sid = d.sessionId;
  const team = new Uint16Array(d.count);
  let lastKey = NaN;
  let map = base;
  for (let r = 0; r < d.count; r++) {
    if (r && r % SEGMENT_ROWS === 0) yield;
    const v = at ? at(r) : NaN;
    const key = (sid ? sid[r] : 0) * 20_011 + (Number.isFinite(v) ? Math.round(v) + 1 : 0);
    if (key !== lastKey) {
      lastKey = key;
      map = byKey.get(key) ?? base;
    }
    team[r] = map[raw.team[r]];
  }
  yield;
  return {
    fields: { teamId: team, teamLabels: labels, ...roster(d, team, labels.length) },
    raw: d.attrs.find((a) => a.name === TEAM_RAW) ?? rawColumn(raw.team, raw.labels),
    spec,
    maps,
  };
}

const checks = new WeakMap<Dataset, SideCheck>();

/** What lining up the sides did to a dataset `withTeamSides` made (undefined for any other). */
export function sideCheckOf(d: Dataset | null): SideCheck | undefined {
  return d ? checks.get(d) : undefined;
}

/** Datasets `lineUpSidesSliced` lined up ahead of `lineUpSides`. */
const linedUp = new WeakMap<Dataset, Dataset>();

/** `withTeamSides` on, its check kept for `sideCheckOf`; the dataset unchanged where there is nothing to line up. */
export function lineUpSides(d: Dataset): Dataset {
  const ready = linedUp.get(d);
  if (ready) return ready;
  const r = withTeamSides(d, true);
  if (!r) return d;
  checks.set(r.dataset, r.check);
  return r.dataset;
}

/**
 * `lineUpSides` ahead of the store taking `d` (a load's last step, before `setDataset`): a pass over the
 * rows a task, so a big load's line-up (6.8M rows: 70-80 ms in one piece) is no long frame in the
 * one that shows it. `lineUpSides(d)` then finds it done.
 */
export async function lineUpSidesSliced(d: Dataset): Promise<void> {
  if (linedUp.has(d) || !teamSidesSaved()) return;
  const g = withTeamSidesSteps(d, true);
  for (;;) {
    const r = g.next();
    if (r.done) {
      if (r.value) checks.set(r.value.dataset, r.value.check);
      linedUp.set(d, r.value?.dataset ?? d);
      return;
    }
    await new Promise((done) => setTimeout(done, 0));
  }
}

/**
 * The per-browser choice. A new key since 2026-11-28, when the line-up became the default: a side of a map always
 * has one colour unless the viewer turns it off (the old key's "off" was the old default, not a choice).
 */
const KEY = 'heat3d.teamSides2';

/** Whether this viewer lines up the sides of every load: a per-browser choice (on unless turned off). */
export function teamSidesSaved(): boolean {
  try {
    return localStorage.getItem(KEY) !== '0';
  } catch {
    return true;
  }
}

export function saveTeamSides(on: boolean): void {
  try {
    localStorage.setItem(KEY, on ? '1' : '0');
  } catch {
    // Private windows and blocked storage: the choice lasts this session only.
  }
}

/** The data's own teams as a category column, for the filters and the inspector. */
function rawColumn(raw: Uint16Array, labels: readonly string[]): AttributeColumn {
  return { name: TEAM_RAW, kind: 'category', data: Uint32Array.from(raw), categories: labels.map(String), min: 0, max: Math.max(0, labels.length - 1) };
}
