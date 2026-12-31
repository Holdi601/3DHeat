/**
 * Many recordings searched as one load without loading them ("Find what stands out" over the Library's matches): the
 * one shared list of people, teams, matches and labels, and what the app's core is told of each recording to lay it
 * behind the others (native/crates/core/src/shelf.rs). The page holds no recording: it keeps where everybody started,
 * for the sides of the map (`data/teamSides.ts`), and the lists.
 */

import { SOURCE_COLUMN } from '../../data/builder';
import { matchColumn } from '../../data/matchColumn';
import { absentValue, rowReader } from '../../data/packed';
import { finish, MAP_SIDE, MAP_SIDE_FROM, ROUND_COLUMN, startRowsOf, TEAM_RAW } from '../../data/teamSides';
import type { AttributeColumn, Bounds, Dataset } from '../../state/types';
import { countable } from '../core/plan';

/** A column of a recording put aside (`ColumnPlan` in shelf.rs). */
export interface ShelfColumn {
  name: string;
  id: boolean;
  /** The recording's own column; none: every row is `value`. */
  from?: string;
  /** Null: no number. */
  value?: number | null;
  /** Per id of the recording, the one in the shared list; none: as they are. */
  map?: number[];
  /** What recordings before this one read, which had no such column. */
  absent?: number | null;
}

/** Why a recording is left out. */
export type LeftOut = 'same' | 'bare';

/** Labels in the order they were first met. */
class Labels {
  readonly list: string[] = [];
  private readonly at = new Map<string, number>();

  of(label: string): number {
    let i = this.at.get(label);
    if (i === undefined) this.at.set(label, (i = this.list.push(label) - 1));
    return i;
  }
  has(label: string): boolean {
    return this.at.has(label);
  }
}

interface Known {
  /** A category's shared labels; null for numbers. */
  labels: Labels | null;
  min: number;
  max: number;
}

/** Values of the rows kept, recording behind recording. */
class Grown<T extends Float32Array | Uint32Array> {
  private parts: { from: number; data: T }[] = [];
  constructor(private readonly make: (n: number) => T) {}
  add(from: number, data: T): void {
    this.parts.push({ from, data });
  }
  /** `n` rows, `rest` where a recording had none. */
  whole(n: number, rest = 0): T {
    const out = this.make(n);
    if (rest !== 0) out.fill(rest);
    for (const p of this.parts) out.set(p.data, p.from);
    return out;
  }
}
const floats = () => new Grown<Float32Array>((n) => new Float32Array(n));
const ids = () => new Grown<Uint32Array>((n) => new Uint32Array(n));

/** One recording is another's match again where they share this much of the smaller one's people. */
const SAME_PEOPLE = 0.5;
const NONE = new Uint8Array(0);
const least = (v: number) => (v === v ? v : null);

export class ManyRecordings {
  private readonly people = new Labels();
  private readonly teams = new Labels();
  private readonly sessions = new Labels();
  private readonly files = new Labels();
  private readonly known = new Map<string, Known>();
  private readonly roles = { px: floats(), py: floats(), pz: floats(), time: floats(), person: ids(), team: ids(), session: ids(), row: ids() };
  private readonly starts = new Map<string, Grown<Float32Array> | Grown<Uint32Array>>();
  /** Who was in each match, to know it again. */
  private readonly who = new Map<string, Uint32Array>();
  /** The recording each match, session and file is of. */
  private readonly of = new Map<string, number>();
  private readonly shared = new Set<number>();
  private readonly span: [number, number][] = [];
  private first: Dataset | null = null;
  private bounds: Bounds | null = null;
  private range: [number, number] = [Infinity, -Infinity];
  private gap = 0;
  private startsCut = false;
  private had = { team: false, session: false, yaw: false };
  /** Rows in all, and those kept here. */
  rows = 0;
  private kept = 0;
  /** People, each counted once a recording: what the core's tables grow with. */
  units = 0;
  recordings = 0;

  /** The columns to lay `ds` behind the others by, or why it is left out. `name`: its file. */
  add(ds: Dataset, name: string): ShelfColumn[] | LeftOut {
    return finish(this.adding(ds, name));
  }

  /** The same with a pause after each list of labels: a recording has tens of thousands of them. */
  *adding(ds: Dataset, name: string): Generator<void, ShelfColumn[] | LeftOut, void> {
    if (!ds.native || !countable(ds)) return 'bare';
    const matches = this.matchLabels(ds);
    const people = ds.personLabels.map((l) => this.people.of(l));
    yield;
    if (matches.length > 0 && matches.every((l) => this.again(l, people))) return 'same';
    const file = this.fresh(this.files, name);
    // A name two matches have (the map's, say) stands for each of them only with its file.
    const own = (l: string, taken: { has(l: string): boolean }) => (l.trim() && taken.has(l) ? `${l} (${file})` : l);
    const column = matchColumn(ds);
    const matchNames = new Set(matches.map((l) => own(l, this.who)));
    const sessions = ds.sessionId ? ds.sessionLabels.map((l) => own(l, this.sessions)) : [file];
    const out: ShelfColumn[] = [
      ...['@px', '@py', '@pz', '@time'].map((c) => ({ name: c, id: false, from: c })),
      { name: '@person', id: true, from: '@person', map: this.same(people) },
    ];
    const life = !!ds.lifetime;
    out.push(life ? { name: '@lifetime', id: false, from: '@lifetime', absent: null } : { name: '@lifetime', id: false, value: null });
    if (ds.yaw) out.push({ name: '@yaw', id: false, from: '@yaw', absent: null });
    this.had.yaw ||= !!ds.yaw;
    const teamMap = (ds.teamId ? ds.teamLabels : ['']).map((l) => this.teams.of(l));
    out.push(ds.teamId ? { name: '@team', id: true, from: '@team', map: this.same(teamMap) } : { name: '@team', id: true, value: teamMap[0] });
    this.had.team ||= !!ds.teamId;
    const sessionMap = sessions.map((l) => this.sessions.of(l));
    out.push(ds.sessionId ? { name: '@session', id: true, from: '@session', map: this.same(sessionMap) } : { name: '@session', id: true, value: sessionMap[0] });
    this.had.session ||= !!ds.sessionId;

    const left = new Set(this.known.keys());
    const attrs = ds.attrs.filter((a) => a.name !== TEAM_RAW && !(this.known.has(a.name) && !this.known.get(a.name)!.labels !== !a.categories));
    const maps = new Map<string, number[]>();
    for (const a of attrs) {
      left.delete(a.name);
      const k = this.know(a);
      if (!k.labels) {
        out.push({ name: a.name, id: false, from: a.name, absent: least(absentValue(a.name)) });
        continue;
      }
      // What recordings without the column say: the empty label.
      const absent = this.recordings && !k.labels.list.length ? k.labels.of('') : 0;
      const map = a.categories!.map((l) => k.labels!.of(column === a.name && column !== SOURCE_COLUMN ? own(l, this.who) : l));
      maps.set(a.name, map);
      out.push({ name: a.name, id: true, from: a.name, map: this.same(map), absent });
      yield;
    }
    if (!attrs.some((a) => a.name === SOURCE_COLUMN)) {
      const k = this.know({ name: SOURCE_COLUMN, kind: 'category', min: 0, max: 0, categories: [], data: NONE });
      left.delete(SOURCE_COLUMN);
      out.push({ name: SOURCE_COLUMN, id: true, value: k.labels!.of(file) });
    }
    for (const n of left) {
      const k = this.known.get(n)!;
      out.push(k.labels ? { name: n, id: true, value: k.labels.of('') } : { name: n, id: false, value: least(absentValue(n)) });
    }

    this.keepStarts(ds, people, teamMap, sessionMap, maps);
    for (const l of [file, ...matchNames, ...sessions]) if (!this.of.has(l)) this.of.set(l, this.recordings);
    this.sum(ds, people, matchNames, sessionMap);
    return out;
  }

  /** Which of the recordings added a match is of, by the name findings give it. */
  recordingOf(match: string): number | undefined {
    return this.of.get(match);
  }

  /** What tells a recording's matches apart by name: its match column's labels, else its sessions'. */
  private matchLabels(ds: Dataset): string[] {
    const c = matchColumn(ds);
    const list = c && c !== SOURCE_COLUMN ? ds.attrs.find((a) => a.name === c)!.categories! : ds.sessionId ? ds.sessionLabels : [];
    return list.filter((l) => l.trim());
  }

  private again(match: string, people: number[]): boolean {
    const was = this.who.get(match);
    if (!was) return false;
    const there = new Set(was);
    return people.filter((p) => there.has(p)).length >= SAME_PEOPLE * Math.min(was.length, people.length);
  }

  private fresh(of: Labels, name: string): string {
    let n = name;
    for (let k = 2; of.has(n); k++) n = `${name} (${k})`;
    of.of(n);
    return n;
  }

  private same(map: number[]): number[] | undefined {
    return map.every((v, i) => v === i) ? undefined : map;
  }

  private know(a: AttributeColumn): Known {
    let k = this.known.get(a.name);
    if (!k) this.known.set(a.name, (k = { labels: a.categories ? new Labels() : null, min: Infinity, max: -Infinity }));
    if (!a.categories) {
      k.min = Math.min(k.min, a.min);
      k.max = Math.max(k.max, a.max);
    }
    return k;
  }

  /** The rows people started from, with what the converter says of the sides there, out of the page's copy of the recording. */
  private keepStarts(ds: Dataset, people: number[], teams: number[], sessions: number[], maps: Map<string, number[]>): void {
    this.startsCut ||= !!ds.startsCut;
    const list = Uint32Array.from(startRowsOf(ds)).sort();
    const { coreRow, pageStep } = ds.native!;
    const at = this.kept;
    const { px, py, pz, time, person, team, session, row } = this.roles;
    const pick = (a: ArrayLike<number>) => Float32Array.from(list, (r) => a[r]);
    px.add(at, pick(ds.px));
    py.add(at, pick(ds.py));
    pz.add(at, pick(ds.pz));
    time.add(at, pick(ds.time!));
    person.add(at, Uint32Array.from(list, (r) => people[ds.personId![r]]));
    team.add(at, Uint32Array.from(list, (r) => teams[ds.teamId ? ds.teamId[r] : 0]));
    session.add(at, Uint32Array.from(list, (r) => sessions[ds.sessionId ? ds.sessionId[r] : 0]));
    row.add(at, Uint32Array.from(list, (r) => this.rows + (coreRow ? coreRow[r] : r * pageStep)));
    for (const a of ds.attrs) {
      if (a.name !== MAP_SIDE && a.name !== MAP_SIDE_FROM && !ROUND_COLUMN.test(a.name)) continue;
      const read = rowReader(a);
      const map = maps.get(a.name);
      if (!map && this.known.get(a.name)?.labels) continue;
      let g = this.starts.get(a.name);
      if (!g) this.starts.set(a.name, (g = map ? ids() : floats()));
      if (map) (g as Grown<Uint32Array>).add(at, Uint32Array.from(list, (r) => map[read(r)]));
      else (g as Grown<Float32Array>).add(at, Float32Array.from(list, read));
    }
    this.kept += list.length;
  }

  private sum(ds: Dataset, people: number[], matches: Set<string>, sessions: number[]): void {
    const all = Uint32Array.from(people);
    for (const m of matches) this.who.set(m, all);
    ds.personShared?.forEach((v, p) => v && this.shared.add(people[p]));
    sessions.forEach((s, i) => {
      const [from, to] = this.span[s] ?? [Infinity, -Infinity];
      this.span[s] = [Math.min(from, ds.sessionStart?.[i] ?? ds.timeRange[0]), Math.max(to, ds.sessionEnd?.[i] ?? ds.timeRange[1])];
    });
    const [a, b] = [this.bounds, ds.bounds];
    this.bounds = a
      ? { minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), minZ: Math.min(a.minZ, b.minZ), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY), maxZ: Math.max(a.maxZ, b.maxZ) }
      : { ...b };
    this.range = [Math.min(this.range[0], ds.timeRange[0]), Math.max(this.range[1], ds.timeRange[1])];
    this.gap = Math.max(this.gap, ds.maxLifetimeGap);
    // Its columns are let go with it.
    this.first ??= { ...ds, attrs: [], native: undefined, px: new Float32Array(0), py: new Float32Array(0), pz: new Float32Array(0), time: null, lifetime: null, yaw: null, pitch: null, personId: null, teamId: null, sessionId: null };
    this.rows += ds.native!.rows;
    this.units += ds.personLabels.length;
    this.recordings++;
  }

  /** All of them as the search takes a load the core holds: `handle` is the core's shelf, the rows here the ones kept. */
  dataset(handle: number, name: string): Dataset {
    const n = this.kept;
    const { px, py, pz, time, person, team, session, row } = this.roles;
    const sessions = this.sessions.list.length;
    const attrs = [...this.known].map(([name, k]): AttributeColumn => {
      const kept = this.starts.get(name);
      const data = kept ? (k.labels ? kept.whole(n, k.labels.list.indexOf('')) : kept.whole(n, absentValue(name))) : NONE;
      return k.labels ? { name, kind: 'category', min: 0, max: Math.max(0, k.labels.list.length - 1), categories: k.labels.list, data } : { name, kind: 'number', min: Math.min(k.min, k.max), max: Math.max(k.min, k.max), data };
    });
    const { startsCut: _, series: __, recordingsAligned: ___, geo: ____, ...first } = this.first!;
    return {
      ...first,
      id: `many-${handle}`,
      name,
      count: n,
      px: px.whole(n),
      py: py.whole(n),
      pz: pz.whole(n),
      time: time.whole(n),
      epochMs: null,
      timeOrigin: 0,
      // The picks of rows bring their own; that there are such columns is said by these.
      lifetime: new Float32Array(n),
      yaw: this.had.yaw ? new Float32Array(n) : null,
      maxLifetimeGap: this.gap,
      personId: person.whole(n),
      personLabels: this.people.list,
      personShared: Uint8Array.from(this.people.list, (_, p) => (this.shared.has(p) ? 1 : 0)),
      personSession: null,
      personManySessions: null,
      teamId: this.had.team ? Uint16Array.from(team.whole(n)) : null,
      teamLabels: this.had.team ? this.teams.list : [],
      sessionId: this.had.session ? session.whole(n) : null,
      sessionLabels: this.had.session ? this.sessions.list : [],
      sessionRows: null,
      sessionStart: Float32Array.from({ length: sessions }, (_, s) => this.span[s][0]),
      sessionEnd: Float32Array.from({ length: sessions }, (_, s) => this.span[s][1]),
      personTeam: null,
      personSlot: null,
      teamSizes: null,
      attrs,
      warnings: [],
      bounds: this.bounds!,
      timeRange: this.range,
      timeSorted: true,
      ...(this.startsCut ? { startsCut: true } : {}),
      native: { handle, rows: this.rows, pageStep: Number.MAX_SAFE_INTEGER, coreRow: row.whole(n), chunks: [], shared: false, onDemand: [], endToEnd: true },
    };
  }
}
