/**
 * The built-in influence adapter: `event = "influence"` rows as converters write them (docs/influences.md), read a
 * slice a frame once their columns have arrived. Registered as `rows`.
 */

import type { AttributeColumn, Dataset } from '../state/types';
import { columnsPending, columnsRead } from '../data/columnWant';
import { rowReader } from '../data/packed';
import { sliceBudget, sliced, WAIT, type SliceJob } from '../data/slices';
import { matchColumn } from '../data/matchColumn';
import { registerInfluenceSource, type InfluenceEffect, type InfluenceSpan } from './types';

export const INFLUENCE_EVENT = 'influence';

/** The columns an influence row is read from: a load may leave them in the files until asked for (`columnWant.ts`). */
export const INFLUENCE_COLUMNS: readonly string[] = [
  'inflId', 'inflName', 'inflKind', 'inflEffect', 'inflWhat', 'inflFactor', 'inflAdd', 'inflUnit', 'inflFrom', 'inflTo',
  'inflLevel', 'inflColumn', 'inflBy', 'inflBySlot', 'inflOn', 'inflSource', 'inflSizeSource', 'inflSeconds', 'inflSecondsSource',
];

/** Whether a label is the influence event (any case). */
export const isInfluenceLabel = (label: string): boolean => label.trim().toLowerCase() === INFLUENCE_EVENT;

function find(d: Dataset, name: string): AttributeColumn | null {
  const lower = name.toLowerCase();
  return d.attrs.find((c) => c.name.toLowerCase() === lower) ?? null;
}

/** Whether the dataset holds influence rows, asked without reading them. */
export function hasInfluenceRows(d: Dataset | null): boolean {
  return !!d && !!find(d, 'event')?.categories?.some(isInfluenceLabel);
}

function text(d: Dataset, name: string): (r: number) => string {
  const a = find(d, name);
  if (!a) return () => '';
  const at = rowReader(a);
  if (a.kind === 'category' && a.categories) {
    const cats = a.categories;
    return (r) => cats[at(r)] ?? '';
  }
  return (r) => (Number.isFinite(at(r)) ? String(at(r)) : '');
}

function num(d: Dataset, name: string): (r: number) => number {
  const a = find(d, name);
  if (!a || a.kind === 'category') return () => NaN;
  return rowReader(a);
}

const fin = (v: number): number | null => (Number.isFinite(v) ? v : null);
/** A size read back from 32-bit storage: the game's numbers have at most four decimals. */
const size = (v: number): number | null => (Number.isFinite(v) ? Math.round(v * 1e4) / 1e4 : null);
const STEP = 4096;

/** The text columns of an influence row. */
export const INFLUENCE_TEXT = ['inflId', 'inflName', 'inflKind', 'inflWhat', 'inflUnit', 'inflColumn', 'inflBy', 'inflBySlot', 'inflOn', 'inflSource', 'inflSizeSource', 'inflSecondsSource'] as const;
/** The number columns of an influence row. */
export const INFLUENCE_NUMBERS = ['inflEffect', 'inflFactor', 'inflAdd', 'inflFrom', 'inflTo', 'inflLevel', 'inflSeconds'] as const;

/** One influence row, read from the table or from the side file. */
export interface InfluenceRow {
  /** Its row in the dataset, or -1 for a side file's (not a dataset row). */
  row: number;
  session: number;
  person: number;
  unit: string;
  /** The row's own time on the dataset's clock: the span's start when `inflFrom` is empty. */
  time: number;
  text: (name: (typeof INFLUENCE_TEXT)[number]) => string;
  num: (name: (typeof INFLUENCE_NUMBERS)[number]) => number;
}

/** What `inflFrom` / `inflTo` (the file's clock) are less on the dataset's clock (`Dataset.time`). */
export function clockOrigin(d: Pick<Dataset, 'epochMs' | 'timeOrigin'>): number {
  return typeof d.epochMs === 'number' ? d.epochMs / 1000 : (d.timeOrigin ?? 0);
}

/**
 * Joins influence rows into spans: rows of one span (same session, unit, id, from, to and side) are one span with a
 * change per row. A span whose rows help one thing and hinder another is both (effect 0, the diamond).
 */
export class SpanJoiner {
  readonly out: InfluenceSpan[] = [];
  private joined = new Map<string, InfluenceSpan>();
  constructor(private origin: number) {}

  add(r: InfluenceRow): void {
    const id = r.text('inflId');
    const f = fin(r.num('inflFrom'));
    const to0 = fin(r.num('inflTo'));
    const from = f !== null ? f - this.origin : r.time;
    const to = to0 !== null ? to0 - this.origin : null;
    const on = r.text('inflOn') === 'incoming' ? 'incoming' : 'own';
    const key = `${r.session}|${r.person}|${r.unit}|${id}|${from}|${to}|${on}`;
    const what = r.text('inflWhat');
    const factor = size(r.num('inflFactor'));
    const add = size(r.num('inflAdd'));
    const unit = r.text('inflUnit');
    const change = { what, ...(factor !== null ? { factor } : {}), ...(add !== null ? { add } : {}), ...(unit ? { unit } : {}) };
    const has = what || factor !== null || add !== null;
    const e = r.num('inflEffect');
    const effect = (e > 0 ? 1 : e < 0 ? -1 : 0) as InfluenceEffect;
    const had = this.joined.get(key);
    if (had) {
      // The same match recorded twice (merged recordings): a change once.
      if (has && !had.changes.some((c) => c.what === change.what && c.factor === change.factor && c.add === change.add && c.unit === change.unit)) had.changes.push(change);
      if (had.effect !== effect) {
        if ((had.effect !== 0 && effect !== 0) || had.mixed) had.mixed = true;
        had.effect = 0;
      }
      return;
    }
    const sizeSource = r.text('inflSizeSource');
    const span: InfluenceSpan = {
      row: r.row,
      session: r.session,
      unit: r.unit,
      person: r.person,
      id,
      name: r.text('inflName') || id,
      kind: r.text('inflKind'),
      effect,
      from,
      to,
      by: r.text('inflBy'),
      bySlot: r.text('inflBySlot'),
      on,
      source: r.text('inflSource') === 'worked' ? 'worked' : 'recorded',
      sizeSource: sizeSource === 'recorded' || sizeSource === 'game-files' || sizeSource === 'developer' ? sizeSource : '',
      level: fin(r.num('inflLevel')),
      levelUnit: unit,
      levelColumn: r.text('inflColumn'),
      changes: has ? [change] : [],
      seconds: fin(r.num('inflSeconds')),
      secondsSource: r.text('inflSecondsSource') === 'simulated' ? 'simulated' : '',
    };
    this.joined.set(key, span);
    this.out.push(span);
  }

  /** The spans; an open one (to the end) of a round also holds in the later rounds of its match (`roundsAfter`). */
  finish(roundsAfter?: (session: number) => readonly number[] | null): InfluenceSpan[] {
    if (roundsAfter) for (const s of this.out) if (s.to === null) {
      const later = roundsAfter(s.session);
      if (later?.length) s.sessions = later;
    }
    return this.out;
  }
}

/**
 * Where the sessions are the rounds of matches (a match column beside the session column, CS2): each session's later
 * sessions of the same match. Null where sessions are not rounds.
 */
function* roundsSteps(d: Dataset): Generator<void, ((session: number) => readonly number[] | null) | null, void> {
  const column = matchColumn(d);
  if (!column || !d.sessionId || d.sessionLabels.length < 2) return null;
  const a = find(d, column);
  if (!a) return null;
  const at = rowReader(a);
  const matchOf = new Int32Array(d.sessionLabels.length).fill(-1);
  for (let r0 = 0; r0 < d.count; r0 += STEP * 16) {
    const end = Math.min(d.count, r0 + STEP * 16);
    for (let r = r0; r < end; r++) if (matchOf[d.sessionId[r]] < 0) matchOf[d.sessionId[r]] = at(r);
    yield;
  }
  const start = d.sessionStart;
  const later = (s: number) => {
    const m = matchOf[s];
    if (m < 0) return null;
    const t = start ? start[s] : s;
    const out: number[] = [];
    for (let o = 0; o < matchOf.length; o++) if (o !== s && matchOf[o] === m && (start ? start[o] : o) > t) out.push(o);
    return out;
  };
  return later;
}

function* readSteps(d: Dataset): SliceJob<InfluenceSpan[]> {
  if (sliceBudget.ms !== Infinity) while (columnsPending(INFLUENCE_COLUMNS)) yield WAIT;
  yield;
  const ev = find(d, 'event');
  if (!ev?.categories) return [];
  const want = new Uint8Array(ev.categories.length);
  ev.categories.forEach((c, i) => {
    if (isInfluenceLabel(c)) want[i] = 1;
  });
  const ids = rowReader(ev);
  const s = Object.fromEntries(INFLUENCE_TEXT.map((n) => [n, text(d, n)])) as Record<(typeof INFLUENCE_TEXT)[number], (r: number) => string>;
  const n = Object.fromEntries(INFLUENCE_NUMBERS.map((k) => [k, num(d, k)])) as Record<(typeof INFLUENCE_NUMBERS)[number], (r: number) => number>;
  const joiner = new SpanJoiner(clockOrigin(d));
  let r = 0;
  const row: InfluenceRow = {
    row: 0, session: 0, person: -1, unit: '', time: 0,
    text: (name) => s[name](r),
    num: (name) => n[name](r),
  };
  for (let r0 = 0; r0 < d.count; r0 += STEP) {
    const end = Math.min(d.count, r0 + STEP);
    for (r = r0; r < end; r++) {
      if (!want[ids(r)]) continue;
      const person = d.personId ? d.personId[r] : -1;
      row.row = r;
      row.session = d.sessionId ? d.sessionId[r] : 0;
      row.person = person;
      row.unit = person >= 0 ? (d.personLabels[person] ?? '') : '';
      row.time = d.time ? d.time[r] : 0;
      joiner.add(row);
    }
    yield;
  }
  columnsRead(INFLUENCE_COLUMNS);
  return joiner.finish((yield* roundsSteps(d)) ?? undefined);
}

const cache = new WeakMap<Dataset, InfluenceSpan[]>();
const jobs = new WeakMap<Dataset, SliceJob<InfluenceSpan[]>>();

/** The dataset's influence rows as spans: undefined while being read, null when it has none. */
export function influenceRowSpans(d: Dataset): readonly InfluenceSpan[] | null | undefined {
  if (!hasInfluenceRows(d)) return null;
  return sliced(cache, jobs, d, () => readSteps(d));
}

registerInfluenceSource('rows', influenceRowSpans);
