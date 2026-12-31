/**
 * The built-in influence adapter: `event = "influence"` rows as converters write them (docs/influences.md), read a
 * slice a frame once their columns have arrived. Registered as `rows`.
 */

import type { AttributeColumn, Dataset } from '../state/types';
import { columnsPending, columnsRead } from '../data/columnWant';
import { rowReader } from '../data/packed';
import { sliceBudget, sliced, WAIT, type SliceJob } from '../data/slices';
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

/** Rows of one span (same unit, id, from and to) are joined: one span, a change per row. */
function* readSteps(d: Dataset): SliceJob<InfluenceSpan[]> {
  if (sliceBudget.ms !== Infinity) while (columnsPending(INFLUENCE_COLUMNS)) yield WAIT;
  yield;
  const ev = find(d, 'event');
  const out: InfluenceSpan[] = [];
  if (!ev?.categories) return out;
  const want = new Uint8Array(ev.categories.length);
  ev.categories.forEach((c, i) => {
    if (isInfluenceLabel(c)) want[i] = 1;
  });
  const ids = rowReader(ev);
  const s = Object.fromEntries(['inflId', 'inflName', 'inflKind', 'inflWhat', 'inflUnit', 'inflColumn', 'inflBy', 'inflBySlot', 'inflOn', 'inflSource', 'inflSizeSource', 'inflSecondsSource'].map((n) => [n, text(d, n)]));
  const n = Object.fromEntries(['inflEffect', 'inflFactor', 'inflAdd', 'inflFrom', 'inflTo', 'inflLevel', 'inflSeconds'].map((k) => [k, num(d, k)]));
  const joined = new Map<string, InfluenceSpan>();
  for (let r0 = 0; r0 < d.count; r0 += STEP) {
    const end = Math.min(d.count, r0 + STEP);
    for (let r = r0; r < end; r++) {
      if (!want[ids(r)]) continue;
      const person = d.personId ? d.personId[r] : -1;
      const id = s.inflId(r);
      const from = fin(n.inflFrom(r)) ?? (d.time ? d.time[r] : 0);
      const to = fin(n.inflTo(r));
      const key = `${d.sessionId ? d.sessionId[r] : 0}|${person}|${id}|${from}|${to}|${s.inflOn(r)}`;
      const what = s.inflWhat(r);
      const factor = size(n.inflFactor(r));
      const add = size(n.inflAdd(r));
      const change = { what, ...(factor !== null ? { factor } : {}), ...(add !== null ? { add } : {}), ...(s.inflUnit(r) ? { unit: s.inflUnit(r) } : {}) };
      const had = joined.get(key);
      if (had) {
        if (what || factor !== null || add !== null) had.changes.push(change);
        continue;
      }
      const e = n.inflEffect(r);
      const sizeSource = s.inflSizeSource(r);
      const span: InfluenceSpan = {
        row: r,
        session: d.sessionId ? d.sessionId[r] : 0,
        unit: person >= 0 ? (d.personLabels[person] ?? '') : '',
        person,
        id,
        name: s.inflName(r) || id,
        kind: s.inflKind(r),
        effect: (e > 0 ? 1 : e < 0 ? -1 : 0) as InfluenceEffect,
        from,
        to,
        by: s.inflBy(r),
        bySlot: s.inflBySlot(r),
        on: s.inflOn(r) === 'incoming' ? 'incoming' : 'own',
        source: s.inflSource(r) === 'worked' ? 'worked' : 'recorded',
        sizeSource: sizeSource === 'recorded' || sizeSource === 'game-files' || sizeSource === 'developer' ? sizeSource : '',
        level: fin(n.inflLevel(r)),
        levelUnit: s.inflUnit(r),
        levelColumn: s.inflColumn(r),
        changes: what || factor !== null || add !== null ? [change] : [],
        seconds: fin(n.inflSeconds(r)),
        secondsSource: s.inflSecondsSource(r) === 'simulated' ? 'simulated' : '',
      };
      joined.set(key, span);
      out.push(span);
    }
    yield;
  }
  columnsRead(INFLUENCE_COLUMNS);
  return out;
}

const cache = new WeakMap<Dataset, InfluenceSpan[]>();
const jobs = new WeakMap<Dataset, SliceJob<InfluenceSpan[]>>();

/** The dataset's influence rows as spans: undefined while being read, null when it has none. */
export function influenceRowSpans(d: Dataset): readonly InfluenceSpan[] | null | undefined {
  if (!hasInfluenceRows(d)) return null;
  return sliced(cache, jobs, d, () => readSteps(d));
}

registerInfluenceSource('rows', influenceRowSpans);
