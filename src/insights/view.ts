/**
 * The loaded data as the findings need it: what a session is, and what a side
 * is. A load maps the columns for drawing, where a session is whatever keeps
 * one track one track - a life number, in some games - and the team is the
 * colour. Counted over "sessions" that are lives, a place that matters in
 * every match looks like it holds in none; with the teams' names as sides, no
 * two matches share a side.
 *
 * - sessions: the rounds of each match where the rows count rounds, else the
 *   matches;
 * - sides: the column that says attacking or defending, where the teams are
 *   names (`sidesView`); and the other way round for one match's story, the
 *   teams' names where the colour is only the side of the round (`teamsView`).
 *
 * Both are shallow copies: the columns are the dataset's own.
 */

import { SOURCE_COLUMN } from '../data/builder';
import { matchesSteps } from '../match/matches';
import type { AttributeColumn, Dataset } from '../state/types';
import { cell, rowReader } from '../data/packed';

/** More teams than this are names that change from match to match, not sides. */
const MAX_SIDES = 4;
const SIDE_NAME = /^(t|ct|terrorists?|counter.?terrorists?|attack\w*|defen\w*)$/i;
export const SIDE_COLUMN = /^side$/i;
export const TEAM_COLUMN = /^(team|team.?name|clan)$/i;
export const ROUND_COLUMN = /^round(.?(number|no|index))?$/i;
/** A column that names the sides the data numbers. */
export const SIDE_NAMES = /^(team|side|faction).?name$/i;
export const MAP_COLUMN = /^map(.?name)?$/i;
export const ROUND_TIME = /^round.?time$/i;
const FILE_NAME = /^([^_/\\]+)_[^_]+_[^_]+_[^_]+/;
const STEP = 1 << 18;

export interface InsightView {
  ds: Dataset;
  /** What a session of it is. */
  unit: 'match' | 'round';
  /** The column the sides were read from, where they are not the teams. */
  sideColumn: string | null;
  /** Several maps on one ground: a place of one is no place of another. */
  manyMaps: boolean;
}

const named = (labels: readonly string[]) => labels.filter((l) => l.trim());
export const areSides = (labels: readonly string[]): boolean => named(labels).length > 0 && named(labels).every((l) => SIDE_NAME.test(l.trim()));

/** The dataset with a category column in the team's place. */
function* withTeams(ds: Dataset, col: AttributeColumn): Generator<void, Dataset, void> {
  const src = rowReader(col);
  const teamId = new Uint16Array(ds.count);
  const personTeam = ds.personTeam ? new Uint16Array(ds.personTeam.length) : null;
  const seen = personTeam ? new Uint8Array(personTeam.length) : null;
  const names = Uint8Array.from(col.categories!, (l) => (l.trim() ? 1 : 0));
  for (let lo = 0; lo < ds.count; lo += STEP) {
    if (lo) yield;
    const hi = Math.min(ds.count, lo + STEP);
    for (let r = lo; r < hi; r++) {
      teamId[r] = src(r);
      if (!personTeam || !names[src(r)]) continue;
      const p = ds.personId![r];
      if (!seen![p]) [seen![p], personTeam[p]] = [1, src(r)];
    }
  }
  return { ...ds, teamId, teamLabels: col.categories!.slice(), personTeam, teamSizes: null, personSlot: null };
}

/**
 * What a reader calls the sides the data only numbers, by the column that names them on the same rows: Ready or
 * Not's 2 is its `team_name`'s TT_SUSPECT, "Suspect". Two names under one number are said by what they share.
 * Empty where the teams have names already, or one number is another team in every match.
 */
export function* sideNames(ds: Dataset): Generator<void, Map<string, string>, void> {
  const out = new Map<string, string>();
  if (!ds.teamId || !named(ds.teamLabels).length || !named(ds.teamLabels).every((l) => /^-?\d+$/.test(l.trim()))) return out;
  const col = ds.attrs.find((a) => a.categories && SIDE_NAMES.test(a.name.trim()) && named(a.categories).length >= 2);
  if (!col) return out;
  const read = rowReader(col);
  const seen = ds.teamLabels.map(() => new Set<string>());
  for (let r = 0; r < ds.count; r++) {
    if (r && r % STEP === 0) yield;
    const c = col.categories![read(r)]?.trim();
    if (c) seen[ds.teamId[r]]?.add(c);
  }
  // A mark every name starts with ("TT_") says nothing.
  const all = named(col.categories!).map((l) => l.trim());
  const shared = (l: string[]) => l.reduce((a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return a.slice(0, i); });
  const head = /^.*[_ ]/.exec(shared(all))?.[0] ?? '';
  seen.forEach((names, t) => {
    if (!names.size) return;
    const list = [...names];
    const raw = (list.length === 1 ? list[0] : (/^.*[_ ]/.exec(shared(list))?.[0] ?? '')).slice(head.length).replace(/[_\s]+/g, ' ').trim();
    // Four capitals are an abbreviation (SERT, SWAT).
    if (raw.length >= 3) out.set(ds.teamLabels[t], raw.length > 4 && raw === raw.toUpperCase() ? raw.charAt(0) + raw.slice(1).toLowerCase() : raw);
  });
  return new Set(out.values()).size === out.size ? out : new Map();
}

/** The matches' own teams, where the team column is the side of the round (Counter-Strike's T and CT change over at half time). */
export function* teamsView(ds: Dataset): Generator<void, Dataset, void> {
  if (!ds.teamId || !areSides(ds.teamLabels)) return ds;
  const col = ds.attrs.find((a) => a.categories && TEAM_COLUMN.test(a.name.trim()) && named(a.categories).length >= 2);
  return col ? yield* withTeams(ds, col) : ds;
}

/** The match column's label of a row's map, where the rows name it, is another on many rows. */
function* severalMaps(ds: Dataset): Generator<void, boolean, void> {
  const map = ds.attrs.find((c) => c.categories && c.categories.length > 1 && MAP_COLUMN.test(c.name.trim()));
  // Else by the files' names, where they are the program's own (MAP_MODE_TYPE_MatchId).
  const file = map ? undefined : ds.attrs.find((c) => c.name === SOURCE_COLUMN && c.categories && c.categories.every((l) => !l.trim() || FILE_NAME.test(l)));
  const a = map ?? file;
  if (!a) return false;
  const maps = [...new Set(a.categories!.map((l) => (file ? (FILE_NAME.exec(l)?.[1] ?? '') : l.trim())))];
  const mapOf = a.categories!.map((l) => maps.indexOf(file ? (FILE_NAME.exec(l)?.[1] ?? '') : l.trim()));
  const n = new Float64Array(maps.length);
  const step = ds.whole ? 1 : Math.max(1, Math.floor(ds.count / 200_000));
  for (let r = 0; r < ds.count; r += step) n[mapOf[cell(a, r)]] += ds.whole ? ds.whole.weight[r] : 1;
  yield;
  const all = n.reduce((x, y, i) => x + (maps[i] ? y : 0), 0);
  return all > 0 && Math.max(...n.map((v, i) => (maps[i] ? v : 0))) < 0.9 * all;
}

/** `free`: no match is picked and no team hidden, so both may be read anew. */
export function* insightView(from: Dataset, free: boolean): Generator<void, InsightView, void> {
  let ds = from;
  let unit: InsightView['unit'] = /round/i.test(ds.roleColumns?.session ?? '') ? 'round' : 'match';
  let sideColumn: string | null = null;
  const manyMaps = yield* severalMaps(ds);
  if (!free) return { ds, unit, sideColumn, manyMaps };
  const set = yield* matchesSteps(ds);
  if (unit === 'match' && set.via !== 'session') {
    const ids = set.via === 'column' ? (ds.attrs.find((a) => a.name === set.column)!.data as Uint32Array) : null;
    const round = ds.attrs.find((a) => !a.categories && ROUND_COLUMN.test(a.name.trim()));
    // Nothing to tell the rows apart by: the load's own sessions stay.
    if (ids || round) {
      const of = new Map<string, number>();
      const labels: string[] = [];
      const name = new Map(set.entries.map((e) => [e.index, e.id]));
      const sessionId = new Uint32Array(ds.count);
      // Neighbouring rows are nearly always of one round: only a change asks the map.
      let lastM = -1;
      let lastR = NaN;
      let last = 0;
      for (let r = 0; r < ds.count; r++) {
        if (r && r % STEP === 0) yield;
        const m = ids ? ids[r] : 0;
        const q = round ? cell(round, r) : 0;
        if (m !== lastM || !(q === lastR)) {
          const n = q === q ? q : -1;
          const key = `${m}|${n}`;
          let s = of.get(key);
          if (s === undefined) {
            of.set(key, (s = labels.length));
            labels.push(round ? `${name.get(m) ?? ''} #${n}` : (name.get(m) ?? ''));
          }
          [lastM, lastR, last] = [m, q, s];
        }
        sessionId[r] = last;
      }
      // One match named by its column is one session too, whatever the load cut its tracks by (a hero's lives).
      if (labels.length > 1 || ids) {
        if (round && labels.length > 1) unit = 'round';
        ds = { ...ds, sessionId, sessionLabels: labels, sessionRows: null, sessionStart: null, sessionEnd: null, personSession: null, personManySessions: null };
      }
    }
  }
  // Names of many teams are no sides, and nor are bare numbers that change over at half time.
  if (ds.teamId && (named(ds.teamLabels).length > MAX_SIDES || named(ds.teamLabels).every((l) => /^-?\d+$/.test(l.trim())))) {
    const col = ds.attrs.find((a) => a.categories && SIDE_COLUMN.test(a.name.trim()) && named(a.categories).length === 2);
    if (col) {
      ds = yield* withTeams(ds, col);
      sideColumn = col.name;
    }
  }
  return { ds, unit, sideColumn, manyMaps };
}
