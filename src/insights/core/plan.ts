/**
 * What the app's core is told so that it picks and counts rows as the page would: which columns there are and what
 * their labels mean. The rules stay here; the core gets their answers, label by label (native/crates/search).
 */

import { CANON } from '../../data/canonical';
import { deathSigns, labelValue } from '../../data/deaths';
import { matchColumn, sessionsAreMatches } from '../../data/matchColumn';
import { positionRows } from '../../data/positionRows';
import { SOURCE_COLUMN } from '../../data/builder';
import { PERSON_FILTER_COLUMN } from '../../render/filterTables';
import type { TeamMapSpec } from '../../data/teamSides';
import { UNIT_KIND_COLUMN } from '../../data/unitTracks';
import { unitsPerMetreOf } from '../../data/worldUnits';
import { cell } from '../../data/packed';
import type { AttributeColumn, Dataset } from '../../state/types';
import { toldBySpeed } from '../../ui/replay/domain';
import type { CompareScope } from '../../volumes/compare';
import { ROUND, VEHICLE } from '../away/quick';
import { aheadColumns, PICK, SITE, USE, USED, type Duel } from '../conditions';
import type { CqbPrep } from '../cqb/run';
import { gatheredColumn } from '../matchFacts';
import type { InsightMeta } from '../pass';
import type { LensOptions } from '../lensMetrics';
import { MAP_COLUMN, ROUND_COLUMN, SIDE_COLUMN, SIDE_NAMES, TEAM_COLUMN } from '../view';
import type { MatchEntry } from '../../match/matches';

/** A category column and a number for each of its labels. */
interface Named {
  col: string;
  map: number[];
}

/** The column that says which match a row is of (`match/matches.ts` `matchesSteps`); null for one match. */
export const matchKey = (ds: Dataset): string | null => {
  if (ds.series) return null;
  return matchColumn(ds) ?? (ds.sessionId && (ds.sessionLabels.length > 1 || sessionsAreMatches(ds)) ? '@session' : null);
};

const eventColumn = (ds: Dataset) => ds.attrs.find((a) => a.name === CANON.event && a.categories) ?? null;

/** Whether the few rows and the counts can be made for this data: it says what happened, to whom and when, in order. */
export const countable = (ds: Dataset): boolean => !!ds.time && ds.timeSorted && !!ds.personId && !!eventColumn(ds)?.categories!.includes('position');

const bits = (v: ArrayLike<boolean | number>) => Array.from(v, (x) => (x ? 1 : 0));

/** Which rows to keep (`keep.rs`). */
export function keepPlan(ds: Dataset) {
  const { alive, health, round, ev, death, revive } = deathSigns(ds);
  const own = positionRows(ds).own;
  const said = (a: AttributeColumn, of: (label: string, i: number) => number) => ({ col: a.name, map: a.categories ? Array.from(a.categories, of) : null });
  const all = (res: RegExp[], more: string[]) => ds.attrs.filter((a) => more.includes(a.name) || res.some((re) => re.test(a.name.trim()))).map((a) => a.name);
  const raw = ds.attrs.find((a) => /^event$/i.test(a.name.trim()) && a.categories) ?? eventColumn(ds)!;
  const uses = raw.categories!.some((c) => USE.test(c.trim()));
  // Deaths are taken apart by match, else by the sessions - which are the rounds where the view makes them so (`view.ts`).
  const column = matchColumn(ds);
  const columnLabels = column ? ds.attrs.find((a) => a.name === column)!.categories!.length : 0;
  const sessions = ds.sessionId && ds.sessionLabels.length > 1 ? '@session' : null;
  const rounds = ds.attrs.find((a) => !a.categories && ROUND_COLUMN.test(a.name.trim()));
  const byRound = !matchKey(ds) && rounds ? rounds.name : null;
  const apart = column ? (columnLabels > 1 ? column : null) : (byRound ?? sessions);
  return {
    of: matchKey(ds),
    apart,
    also: !column && sessions && apart !== sessions ? sessions : null,
    team: !!ds.teamId,
    session: !!ds.sessionId,
    life: !!ds.lifetime,
    event: CANON.event,
    walk: eventColumn(ds)!.categories!.indexOf('position'),
    raw: ev ? { col: ev.name, death: bits(death!), revive: bits(revive!), own: bits(own ?? []) } : null,
    alive: alive ? said(alive, labelValue) : null,
    health: health?.name ?? null,
    round: round ? said(round, (l, i) => (l.trim() ? i : NaN)) : null,
    parts: all([ROUND, ROUND_COLUMN, /^round_?id$/i, VEHICLE, SIDE_COLUMN, TEAM_COLUMN, SIDE_NAMES, MAP_COLUMN, SITE, PICK, /^won$/i], [UNIT_KIND_COLUMN, SOURCE_COLUMN]),
    gathered: gatheredColumn(ds)?.name ?? null,
    filled: uses ? ds.attrs.filter((a) => a.categories && a !== raw && USED.some((re) => re.test(a.name.trim()))).map((a): Named => ({ col: a.name, map: bits(a.categories!.map((c) => !!c.trim())) })) : [],
    persons: ds.personLabels.length,
    speeds: toldBySpeed(ds) && ds.attrs.some((a) => a.categories && VEHICLE.test(a.name.trim())) ? unitsPerMetreOf(ds) : null,
  };
}
export type KeepPlan = ReturnType<typeof keepPlan>;

/** The fights whose two sides, and who was near them, are asked for (`duels.rs`). */
export function duelPlan(ds: Dataset, duels: readonly Duel[], matches: readonly MatchEntry[]) {
  return {
    of: matchKey(ds),
    event: CANON.event,
    walk: eventColumn(ds)!.categories!.indexOf('position'),
    ahead: aheadColumns(ds).map((a) => a.name),
    upm: unitsPerMetreOf(ds),
    team: !!ds.teamId,
    duels: duels.map((d) => [d.killer, d.victim, d.t, matches[d.match].index]),
  };
}
export type DuelPlan = ReturnType<typeof duelPlan>;

export interface CountInput {
  /** The few rows as loaded, and as the analysis sees them (`view.ts`). */
  from: Dataset;
  ds: Dataset;
  sideColumn: string | null;
  meta: InsightMeta;
  scope: CompareScope;
  lens: LensOptions;
  shooter: string | null;
  bcols: { round: AttributeColumn | null; equip: AttributeColumn | null; clock: AttributeColumn | null } | null;
  cqb: CqbPrep | null;
}

/** What every count needs to know (`work.rs`); null where a filter asks for something that is no column. */
export function countPlan(inp: CountInput) {
  const { from, ds, meta, scope, lens, cqb } = inp;
  // The people picked are the person's column; anything else the page works out itself is not the core's.
  const columnOf = (name: string) => (name === PERSON_FILTER_COLUMN ? '@person' : name);
  if (scope.filters.some((f) => f.column !== PERSON_FILTER_COLUMN && !ds.attrs.some((a) => a.name === f.column))) return null;
  const named = (col: string, map: ArrayLike<number> | null): Named | null => (map ? { col, map: Array.from(map) } : null);
  const of = (a: AttributeColumn | null, map: ArrayLike<number> | null) => (a ? named(a.name, map) : null);
  const { grid, persons, teams, sessions, sessionStart, t0, dwellCap, personShared, eventKinds, vehicleClasses, actors, kill, death, position, spawn, contact } = meta;
  const list = <T extends ArrayLike<number>>(v: T | null) => (v ? Array.from(v) : null);
  return {
    meta: {
      grid, persons, teams, sessions, sessionStart: list(sessionStart), t0, dwellCap: Math.min(dwellCap, Number.MAX_VALUE), personShared: list(personShared),
      eventKinds, vehicleClasses, actors, kill, death, position, spawn, contact,
    },
    columns: {
      time: meta.hasTime,
      life: meta.hasLife,
      person: !!ds.personId,
      team: !ds.teamId ? null : ds.teamId === from.teamId ? '@team' : inp.sideColumn,
      sides: null as null | { round: string | null; parts: [number, number, number[]][]; fallback: number[] },
      session: !ds.sessionId ? null : ds.sessionId === from.sessionId ? { col: '@session' } : sessionTable(ds),
      event: named(CANON.event, meta.eventMap),
      actor: named(CANON.actor, meta.actorMap),
      class: named(CANON.vehicleClass, meta.classMap),
      target: named(CANON.targetClass, meta.targetMap),
      shooter: inp.shooter && lens.shooterMap ? named(inp.shooter, lens.shooterMap) : null,
      values: meta.values ?? [],
      round: inp.bcols?.round?.name ?? null,
      equip: inp.bcols?.equip?.name ?? null,
      clock: inp.bcols?.clock?.name ?? null,
      scope: {
        session: scope.session,
        groupShown: list(scope.groupShown),
        filters: scope.filters.map((f) => (f.kind === 'range' ? { column: columnOf(f.column), min: f.min, max: f.max } : { column: columnOf(f.column), mask: list(f.mask) ?? [] })),
      },
      cqb: cqb && {
        upm: cqb.meta.upm,
        event: named(CANON.event, cqb.meta.kindOf)!,
        yaw: !!cqb.yaw,
        raw: of(cqb.cols.raw, cqb.meta.rawOf),
        other: of(cqb.cols.other, cqb.meta.otherOf),
        place: cqb.cols.place?.name ?? null,
        weapon: cqb.cols.weapon?.name ?? null,
        won: cqb.cols.won?.name ?? null,
        flashed: cqb.cols.flashed?.name ?? null,
        buy: of(cqb.cols.buy, cqb.meta.buyOf),
      },
    },
    events: lens.events ?? null,
    upm: lens.upm,
  };
}
export type CountPlan = NonNullable<ReturnType<typeof countPlan>>;

/** The teams lined up by their side of the map, as the core reads them. */
export const sidesOf = (m: TeamMapSpec) => ({ round: m.roundColumn, parts: m.parts.map((p): [number, number, number[]] => [p.session, p.round, p.teams]), fallback: m.fallback });

/** The sessions the view made of the rounds of each match: which is which. */
function sessionTable(ds: Dataset) {
  const key = matchKey({ ...ds, sessionId: null });
  const a = key ? ds.attrs.find((x) => x.name === key)! : null;
  const round = ds.attrs.find((x) => !x.categories && ROUND_COLUMN.test(x.name.trim())) ?? null;
  const table: [number, number, number][] = [];
  const seen = new Uint8Array(ds.sessionLabels.length);
  for (let r = 0; r < ds.count; r++) {
    const s = ds.sessionId![r];
    if (seen[s]) continue;
    seen[s] = 1;
    const q = round ? cell(round, r) : 0;
    table.push([a ? cell(a, r) : 0, q === q ? q : -1, s]);
  }
  return { of: key, round: round?.name ?? null, table };
}
