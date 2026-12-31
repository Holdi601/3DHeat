/**
 * The figure overlay: several matches or rounds played over each other, each
 * from its own start, on one timeline - how a team opens a site round after
 * round, how a squadron flies its first minutes match after match.
 *
 * Built as a dataset of its own from the loaded one: each picked group
 * (a session - a CS2 round, a War Thunder match, a Tacview recording - or a
 * value of the match column) has its rows moved in time so it starts at zero
 * (CS2: when the freeze time ends, where the table says), and each person in
 * each group becomes a thing of its own ("Name · round 7"), so the same
 * player in two rounds is two figures at once. Coloured by team, or by group.
 */

import { EVERY_COLUMN, DatasetBuilder, type BlockAttr, type SourceBlock } from '../data/builder';
import { say } from '../data/msg';
import type { Dataset } from '../state/types';
import { sessionsAreLives } from '../data/sessions';
import { matchColumn } from './matches';
import { deriveFrom } from '../state/lineage';
import { constantColumn, keptColumn, rowReader } from '../data/packed';
import { CANON } from '../data/canonical';

export type OverlayColour = 'team' | 'group';

export interface OverlayGroup {
  index: number;
  id: string;
  /** Where its time 0 is, in the dataset's seconds. */
  start: number;
  rows: number;
}

export interface OverlayGroups {
  /** Sessions, or the values of a match column. */
  via: 'session' | 'column';
  column?: string;
  groups: OverlayGroup[];
}

const groupCache = new WeakMap<Dataset, OverlayGroups | null>();

/** Rows before play starts (CS2's freeze time, a warm-up), when the table has a phase column. */
const NOT_STARTED = /^(freeze|freezetime|freeze_time|warmup|warm_up|pregame|pre_game|prematch|countdown)$/i;

/**
 * Rows a step of the overlay's passes takes before it yields (`Steps`): the page's build gives the
 * page back between steps (`buildOverlayAsync`), the one-go build runs them all.
 */
export const OVERLAY_STEP_ROWS = 1 << 16;

/** A pass over the rows that yields the rows done after each step and returns its answer. */
export type Steps<T> = Generator<number, T, void>;

/** Runs `steps` to the end. */
export function runSteps<T>(steps: Steps<T>): T {
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/** The groups the data can be overlaid by, and where each starts; null when it has only one. */
export function overlayGroups(d: Dataset): OverlayGroups | null {
  if (groupCache.has(d)) return groupCache.get(d)!;
  return runSteps(overlayGroupSteps(d));
}

/** Whether `overlayGroups(d)` is known already (no pass over the rows). */
export function overlayGroupsKnown(d: Dataset): boolean {
  return groupCache.has(d);
}

/** `overlayGroups` as steps of `OVERLAY_STEP_ROWS` rows (yields the rows done); caches its answer. */
export function* overlayGroupSteps(d: Dataset): Steps<OverlayGroups | null> {
  if (groupCache.has(d)) return groupCache.get(d)!;
  let out: OverlayGroups | null = null;
  const bySession = d.sessionId && d.sessionLabels.length > 1 && !sessionsAreLives(d);
  const column = bySession ? null : matchColumn(d);
  const ids = bySession ? d.sessionId : column ? (d.attrs.find((a) => a.name === column)!.data as Uint32Array) : null;
  const labels = bySession ? d.sessionLabels : column ? d.attrs.find((a) => a.name === column)!.categories! : null;
  if (ids && labels && d.time) {
    const phase = d.attrs.find((a) => /^phase$/i.test(a.name) && a.kind === 'category');
    const phaseIds = phase ? (phase.data as Uint32Array) : null;
    const waiting = phase?.categories?.map((c) => NOT_STARTED.test(c.trim())) ?? null;
    const n = labels.length;
    const first = new Float64Array(n).fill(Infinity);
    const live = new Float64Array(n).fill(Infinity);
    const rows = new Uint32Array(n);
    const time = d.time;
    for (let from = 0; from < d.count; ) {
      const to = Math.min(d.count, from + OVERLAY_STEP_ROWS);
      for (let i = from; i < to; i++) {
        const g = ids[i];
        rows[g]++;
        const t = time[i];
        if (t < first[g]) first[g] = t;
        if (t < live[g] && !(waiting && waiting[phaseIds![i]])) live[g] = t;
      }
      from = to;
      yield to;
    }
    const groups = labels
      .map((id, index) => ({ index, id, start: Number.isFinite(live[index]) ? live[index] : first[index], rows: rows[index] }))
      .filter((g) => g.rows > 0 && g.id !== '');
    if (groups.length > 1) out = { via: column ? 'column' : 'session', column: column ?? undefined, groups };
  }
  groupCache.set(d, out);
  return out;
}

/**
 * What kind of record a loaded row is, as one number (`SourceBlock.from.kind`): the values of every text column mixed
 * into 31 bits, and in bit 0 whether it is a movement sample. Two rows of one number are taken as the same kind.
 */
function recordKinds(d: Dataset, except: string): { into: (rows: Uint32Array, out: Uint32Array, n: number) => void; moves: boolean } {
  const text = d.attrs.filter((a) => a.kind === 'category' && a.name !== except && !constantColumn(a)).map(rowReader);
  const ev = d.attrs.find((a) => a.name === CANON.event);
  const position = ev?.categories?.indexOf('position') ?? -1;
  const at = ev && position >= 0 ? rowReader(ev) : null;
  return {
    moves: !!at,
    into(rows, out, n) {
      out.fill(0x9e3779b9, 0, n);
      // A column at a time: its rows lie together.
      for (const read of text)
        for (let k = 0; k < n; k++) {
          const h = Math.imul(out[k] ^ read(rows[k]), 0x85ebca6b);
          out[k] = h ^ (h >>> 13);
        }
      for (let k = 0; k < n; k++) out[k] = (out[k] & ~1) | (at && at(rows[k]) === position ? 1 : 0);
    },
  };
}

/** A loaded column kept in fewer than 4 bytes a row (`data/native/build.ts`). */
type Narrow = Uint8Array | Uint16Array;

export interface OverlayOptions {
  /** Group indices to overlay; null for all. */
  groups: number[] | null;
  colour: OverlayColour;
  /** Only the groups one player takes part in: their tracks (person ids). */
  only: number[] | null;
  /**
   * Only the picked groups' rows `keep` says (the page's build where the core could not: its position rows
   * thinned, every event kept - `overlayBuild.ts`); `rows`: about how many that is. Every picked row where absent.
   */
  thin?: { keep: (row: number) => boolean; rows: number } | null;
}

/** The groups the persons `who` take part in. */
export function groupsWith(d: Dataset, g: OverlayGroups, who: number[]): Set<number> {
  return runSteps(groupsWithSteps(d, g, who));
}

/** `groupsWith` as steps of `OVERLAY_STEP_ROWS` rows (yields the rows done). */
export function* groupsWithSteps(d: Dataset, g: OverlayGroups, who: number[]): Steps<Set<number>> {
  const ids = g.via === 'session' ? d.sessionId! : (d.attrs.find((a) => a.name === g.column)!.data as Uint32Array);
  const persons = new Set(who);
  const out = new Set<number>();
  const person = d.personId;
  if (!person) return out;
  for (let from = 0; from < d.count; ) {
    const to = Math.min(d.count, from + OVERLAY_STEP_ROWS);
    for (let i = from; i < to; i++) if (persons.has(person[i])) out.add(ids[i]);
    from = to;
    yield to;
  }
  return out;
}

/**
 * Whether the overlay of `d` by `opts` has at least `limit` figures (a person in a group is a figure),
 * as steps of `OVERLAY_STEP_ROWS` rows: a pass that ends as soon as it has seen that many. `mine`: the
 * groups `opts.only` takes part in.
 */
export function* figuresAtLeastSteps(d: Dataset, opts: OverlayOptions, g: OverlayGroups, mine: Set<number> | null, limit: number): Steps<boolean> {
  let picked = new Set(opts.groups ?? g.groups.map((x) => x.index));
  if (mine) picked = new Set([...picked].filter((x) => mine.has(x)));
  const persons = d.personId ? Math.max(1, d.personLabels.length) : 1;
  // At most a figure per person per group: fewer than that can be told without a pass.
  if (persons * picked.size < limit) return false;
  const ids = g.via === 'session' ? d.sessionId! : (d.attrs.find((a) => a.name === g.column)!.data as Uint32Array);
  const span = Math.max(...g.groups.map((x) => x.index + 1), ...[...picked].map((x) => x + 1));
  const take = new Uint8Array(span);
  for (const x of picked) take[x] = 1;
  const seen = persons * span <= 1 << 28 ? new Uint8Array(persons * span) : null;
  const seenMap = seen ? null : new Set<number>();
  const person = d.personId;
  let n = 0;
  for (let from = 0; from < d.count; ) {
    const to = Math.min(d.count, from + OVERLAY_STEP_ROWS);
    for (let i = from; i < to; i++) {
      const grp = ids[i];
      if (grp >= span || !take[grp]) continue;
      const key = (person ? person[i] : 0) * span + grp;
      if (seen) {
        if (seen[key]) continue;
        seen[key] = 1;
      } else {
        if (seenMap!.has(key)) continue;
        seenMap!.add(key);
      }
      if (++n >= limit) return true;
    }
    from = to;
    yield to;
  }
  return false;
}

const overlays = new WeakSet<Dataset>();

/** Marks a dataset as an overlay already (one loaded straight into GPU tracks), so it is not overlaid again. */
export function markOverlay(d: Dataset): void {
  overlays.add(d);
}

/** Whether a dataset is a figure overlay built here. */
export function isOverlay(d: Dataset | null): boolean {
  return !!d && overlays.has(d);
}

/** Rows of the loaded data an overlay block takes at most: its scratch columns stay this size at any load. */
export const OVERLAY_SLICE_ROWS = 1 << 22;

/**
 * The overlay of `d` by `opts`; null when the data has nothing to overlay or nothing is picked.
 *
 * Built a slice of rows at a time, with typed arrays and lookup tables only: a load of hundreds of
 * millions of rows overlays as one of a thousand does (a list of every picked row overflowed the
 * page's array limit at 200 million rows, and the view went with it - capacity benchmark 2026-12-13).
 * All in one go: the page's view waits for it. `buildOverlayAsync` (overlayBuild.ts) gives the page
 * back between steps and sorts in a worker.
 */
export function buildOverlay(d: Dataset, opts: OverlayOptions, sliceRows = OVERLAY_SLICE_ROWS): Dataset | null {
  const g = overlayGroups(d);
  if (!g || !d.time) return null;
  const mine = opts.only ? groupsWith(d, g, opts.only) : null;
  let b: DatasetBuilder | null = null;
  const plan = runSteps(
    overlayRowSteps(d, opts, g, mine, sliceRows, (block, n) => {
      b ??= new DatasetBuilder(n);
      b.byHand = EVERY_COLUMN;
      b.append(block);
    }, true),
  );
  if (!plan || !b) return null;
  return finishOverlay((b as DatasetBuilder).finish(overlayName(d)), d);
}

/** The overlay's name: the loaded data's. */
export function overlayName(d: Dataset): string {
  return d.said ? say(d.said.name) : (d.name ?? '');
}

/** The finished overlay of `d`: its axes, sizes and place from the loaded data, marked as an overlay, made from `d`. */
export function finishOverlay(out: Dataset, d: Dataset): Dataset {
  const order = out.fromRow;
  delete out.fromRow;
  if (order) {
    // The loaded columns, read through each row's place in the load: a copy of all of them was as big as the load.
    const own = out.attrs;
    const names = new Set(own.map((a) => a.name));
    out.attrs = [
      ...d.attrs
        .filter((a) => !names.has(a.name))
        .map((a) => keptColumn({ name: a.name, kind: a.kind, min: a.min, max: a.max, ...(a.categories ? { categories: a.categories } : {}) }, out.count, { kind: 'gather', order, of: a })),
      ...own,
    ];
  }
  out.axes = d.axes;
  out.entitySize = d.entitySize;
  out.metresPerUnit = d.metresPerUnit;
  out.geo = d.geo;
  if (d.startsCut) out.startsCut = true;
  out.roleColumns = { ...d.roleColumns, session: undefined };
  overlays.add(out);
  // Made from the loaded data: switching to it keeps the camera (render/engine.ts).
  deriveFrom(out, d);
  return out;
}

/**
 * The overlay's rows of `d`, a block at a time into `sink` (with the overlay's row count), as steps
 * (yields the loaded rows done). A block takes up to `sliceRows` picked rows; its arrays are scratch
 * reused by the next block (the builder copies them; a sink that keeps them copies them). Answers the
 * row count, or null when nothing is picked. `mine`: the groups `opts.only` takes part in. `placesOnly`: the
 * blocks carry each row's place in the load (`SourceBlock.from`) instead of the loaded columns.
 */
export function* overlayRowSteps(
  d: Dataset,
  opts: OverlayOptions,
  g: OverlayGroups,
  mine: Set<number> | null,
  sliceRows: number,
  sink: (block: SourceBlock, rows: number) => void,
  placesOnly = false,
): Steps<{ rows: number } | null> {
  if (!d.time) return null;
  let picked = new Set(opts.groups ?? g.groups.map((x) => x.index));
  if (mine) picked = new Set([...picked].filter((x) => mine.has(x)));
  const attr = g.via === 'session' ? null : d.attrs.find((a) => a.name === g.column)!;
  const ids = g.via === 'session' ? d.sessionId! : (attr!.data as Uint32Array);
  const labelCount = g.via === 'session' ? d.sessionLabels.length : (attr!.categories?.length ?? 0);
  // Per group (by its id in the data): picked, its label, where its time 0 is. Only groups that have rows.
  const span = Math.max(labelCount, ...g.groups.map((x) => x.index + 1));
  const take = new Uint8Array(span);
  const startOf = new Float64Array(span);
  const labelOf: string[] = new Array<string>(span).fill('');
  // The overlay's rows: the picked groups' (counted with the groups, no pass over the rows).
  let n = 0;
  for (const x of g.groups) {
    if (!picked.has(x.index)) continue;
    take[x.index] = 1;
    startOf[x.index] = x.start;
    labelOf[x.index] = x.id;
    n += x.rows;
  }
  if (n === 0) return null;
  const thin = opts.thin ?? null;
  if (thin) n = Math.max(1, Math.min(n, thin.rows));
  const all = !thin && n === d.count;
  // A thing per person per group: a table where it fits, else a map.
  const persons = d.personId ? Math.max(1, d.personLabels.length) : 1;
  const pairTable = persons * span <= 1 << 25 ? new Int32Array(persons * span).fill(-1) : null;
  const pairMap = pairTable ? null : new Map<number, number>();
  const pairLabels: string[] = [];
  // The colour: by group, or by team (one table either way).
  const byGroup = opts.colour === 'group';
  const teamTable = new Int32Array(byGroup ? span : Math.max(1, d.teamLabels.length)).fill(-1);
  const teamLabels: string[] = [];
  const teamOf = new Map<string, number>();
  const teamIndex = (key: number, name: string): number => {
    let ti = teamTable[key];
    if (ti >= 0) return ti;
    ti = teamOf.get(name) ?? -1;
    if (ti < 0) {
      ti = teamLabels.length;
      teamOf.set(name, ti);
      teamLabels.push(name);
    }
    teamTable[key] = ti;
    return ti;
  };
  // The group each row came from, kept as a column: filterable, and what the colour by group reads.
  const groupName = g.via === 'session' ? 'session' : g.column!;
  const groupCats: string[] = [];
  const groupIndex = new Int32Array(span).fill(-1);
  const others = placesOnly ? [] : d.attrs.filter((a) => a.name !== groupName);
  const kinds = placesOnly ? recordKinds(d, groupName) : null;
  const slice = Math.max(1, Math.min(sliceRows, n));
  // Loaded rows a block looks through at most for its picked ones: a step stays short where few are picked.
  const scan = Math.max(slice, OVERLAY_STEP_ROWS) * 4;
  const rows = all ? null : new Uint32Array(slice);
  const time = new Float64Array(slice);
  const places = placesOnly ? new Uint32Array(slice) : null;
  const kindIds = placesOnly ? new Uint32Array(slice) : null;
  const pairIds = new Uint32Array(slice);
  const teamIds = new Uint32Array(slice);
  const groupIds = new Uint32Array(slice);
  let from = 0;
  let sent = 0;
  while (from < d.count) {
    // The next slice: up to `slice` picked rows from `from` on.
    let m = 0;
    let to = from;
    if (rows) {
      const end = Math.min(d.count, from + scan);
      for (; to < end && m < slice; to++) {
        const v = ids[to];
        if (v < span && take[v] && (!thin || thin.keep(to))) rows[m++] = to;
      }
    } else {
      to = Math.min(d.count, from + slice);
      m = to - from;
    }
    const rowAt = (k: number) => (rows ? rows[k] : from + k);
    for (let k = 0; k < m; k++) {
      const r = rowAt(k);
      const grp = ids[r];
      const p = d.personId ? d.personId[r] : 0;
      const key = p * span + grp;
      let id = pairTable ? pairTable[key] : (pairMap!.get(key) ?? -1);
      if (id < 0) {
        id = pairLabels.length;
        if (pairTable) pairTable[key] = id;
        else pairMap!.set(key, id);
        pairLabels.push(`${d.personLabels[p] ?? p} · ${labelOf[grp]}`);
      }
      pairIds[k] = id;
      if (byGroup) teamIds[k] = teamIndex(grp, labelOf[grp]);
      else if (d.teamId) teamIds[k] = teamIndex(d.teamId[r], d.teamLabels[d.teamId[r]] ?? '');
      else teamIds[k] = teamIndex(0, '');
      time[k] = d.time[r] - startOf[grp];
      let gi = groupIndex[grp];
      if (gi < 0) {
        gi = groupIndex[grp] = groupCats.length;
        groupCats.push(labelOf[grp]);
      }
      groupIds[k] = gi;
    }
    if (m > 0) {
      // Every row taken: the loaded columns' own rows (the builder copies them); else this slice's.
      // A core-built dataset keeps a column of few labels in 1 or 2 bytes a row (`data/native/build.ts`): the
      // block's columns are 4 bytes a row whatever they came as - passed on as they were, the core read past the
      // part at 43 War Thunder battles and the page built the overlay itself (2026-12-22).
      const f32 = (a: Float32Array) => {
        if (!rows) return a instanceof Float32Array ? a.subarray(from, to) : Float32Array.from((a as Narrow).subarray(from, to));
        const out = new Float32Array(m);
        for (let k = 0; k < m; k++) out[k] = a[rows[k]];
        return out;
      };
      const u32 = (a: Uint32Array) => {
        if (!rows) return a instanceof Uint32Array ? a.subarray(from, to) : Uint32Array.from((a as Narrow).subarray(from, to));
        const out = new Uint32Array(m);
        for (let k = 0; k < m; k++) out[k] = a[rows[k]];
        return out;
      };
      const attrs: BlockAttr[] = others.map((a) =>
        a.kind === 'number'
          ? { name: a.name, kind: 'number', data: f32(a.data as Float32Array) }
          : { name: a.name, kind: 'category', data: u32(a.data as Uint32Array), categories: a.categories ?? [] },
      );
      if (places) {
        for (let k = 0; k < m; k++) places[k] = rowAt(k);
        kinds!.into(places, kindIds!, m);
      }
      attrs.push({ name: groupName, kind: 'category', data: groupIds.subarray(0, m), categories: groupCats });
      sink(
        {
          rows: m,
          px: f32(d.px),
          py: f32(d.py),
          pz: f32(d.pz),
          time: time.subarray(0, m),
          timeIsAbsolute: false,
          yaw: d.yaw ? f32(d.yaw) : null,
          pitch: d.pitch ? f32(d.pitch) : null,
          personIds: pairIds.subarray(0, m),
          personLabels: pairLabels,
          teamIds: teamIds.subarray(0, m),
          teamLabels,
          sessionIds: null,
          sessionLabels: [],
          attrs,
          ...(places ? { from: { rows: places.subarray(0, m), kind: kindIds!.subarray(0, m), moves: kinds!.moves } } : {}),
          rejected: 0,
        },
        n,
      );
    }
    sent += m;
    from = to;
    yield to;
  }
  return { rows: thin ? sent : n };
}
