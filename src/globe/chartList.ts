/**
 * The World map's charts on the page's side: which ones the data can have and
 * which it starts with, what a click or a dragged range in one stands for,
 * and the counted numbers (`charts.ts`) as a chart that can be drawn
 * (`charts/ChartView.tsx`). The words come from the caller.
 */

import type { ChartData, ChartEntity, ValueFormat } from '../charts/types';
import type { AnyChart, ChartCount, ChartId, PathChart } from './charts';
import { measured, type AreaFilter, type MeasureKind, type Tally, type ValueFilter, type ValueId } from './data';
import type { PlacesMeta, TableMeta, TracksMeta } from './dataHost';
import type { Peek } from './layerStore';
import type { TrackCounts, TrackFilter } from './tracks';

export const isPathChart = (id: AnyChart): id is PathChart => id.startsWith('path');
export const isTableChart = (id: AnyChart): id is 'values' | 'years' => id === 'values' || id === 'years';
export const isRowChart = (id: AnyChart): id is ChartId => !isPathChart(id) && !isTableChart(id);

export interface ChartSource {
  data: PlacesMeta | null;
  tracks: TracksMeta | null;
  table: TableMeta | null;
  /** The countries are coloured by a value. */
  values: boolean;
}

/** Every chart there can be, the most telling first, and how many of them the bar begins with. */
export function chartsFor({ data, tracks, table, values }: ChartSource): { all: AnyChart[]; first: AnyChart[] } {
  const first: AnyChart[] = [];
  const more: AnyChart[] = [];
  if (values) first.push('values');
  if (values && table && table.times.length > 1) first.push('years');
  if (data) {
    const ofPaths = !!tracks?.places;
    if (ofPaths) {
      const { types, airlines, byHeight, from } = tracks!.info;
      if (airlines.length > 1) first.push('pathAirline');
      if (types.length > 1) first.push('pathType');
      if (from > 1e8) first.push('pathHour');
      if (byHeight.some((v, i) => i > 0 && v > 0)) first.push('pathHeight');
    }
    const cats = data.categories.map((c, i) => ({ ...c, id: `c${i}` as ValueId }));
    const teams = cats.filter((c) => c.is === 'team');
    const who = cats.filter((c) => c.is === 'who');
    // Columns with few different words say more at a glance.
    const words = cats.filter((c) => !c.is).sort((a, b) => Number(a.labels.length > 60) - Number(b.labels.length > 60));
    const wide = data.box[2] - data.box[0] > 4 || data.box[3] - data.box[1] > 6;
    if (wide) first.push('region');
    for (const c of teams) first.push(c.id);
    if (data.time) first.push('time');
    words.forEach((c, i) => (i < 2 && c.labels.length <= 200 ? first : more).push(c.id));
    data.columns.forEach((c, i) => {
      if (ofPaths || !(c.tally.max > c.tally.min)) return;
      (i < 2 ? first : more).push(`n${i}`);
    });
    if (data.alt) first.push('alt');
    for (const c of who) first.push(c.id);
    if (wide) first.push('lat');
    else more.push('region', 'lat');
  }
  return { all: [...first, ...more], first };
}

/** The step's own range: the outermost reach on, so nothing beyond the drawn ones is ever left out. */
export function stepRange(c: Extract<ChartCount, { kind: 'steps' }>, a: number, b: number): [number, number] {
  const n = c.tallies.length;
  const at = (i: number) => c.lo + ((c.hi - c.lo) * i) / n;
  const [from, to] = [Math.min(a, b), Math.max(a, b)];
  return [from === 0 ? -Infinity : at(from), to === n - 1 ? Infinity : at(to + 1)];
}

const same = (a: number, b: number) => a === b || Math.abs(a - b) < 1e-9 * Math.max(1, Math.abs(a));

/** What stays picked after a click on marks `from` to `to` of a chart: words are added and taken off, a range picked again lets go. */
export function pickIn(c: ChartCount, filters: readonly ValueFilter[], from: number, to = from): ValueFilter[] {
  const id = c.id as ValueId;
  const old = filters.find((f) => f.id === id);
  const rest = filters.filter((f) => f.id !== id);
  if (c.kind === 'bars') {
    const word = c.index[from];
    const had = old && 'of' in old ? old.of : [];
    const of = had.includes(word) ? had.filter((x) => x !== word) : [...had, word];
    return of.length ? [...rest, { id, of }] : rest;
  }
  const [lo, hi] = stepRange(c, from, to);
  if (old && 'lo' in old && same(old.lo, lo) && same(old.hi, hi)) return rest;
  return [...rest, { id, lo, hi }];
}

/** What pointing at a mark shows on the map. */
export function peekOf(c: ChartCount, g: number): Peek | null {
  if (c.id === 'region') return c.kind === 'bars' && c.keys[g] !== undefined ? { id: 'region', region: c.keys[g] } : null;
  if (c.kind === 'bars') return c.index[g] === undefined ? null : { id: c.id as ValueId, of: [c.index[g]] };
  if (g < 0 || g >= c.tallies.length) return null;
  const [lo, hi] = stepRange(c, g, g);
  return c.id === 'lat' ? { id: 'lat', lat: latBand(lo, hi) } : { id: c.id as ValueId, lo, hi };
}

/** A band of latitude from a chart's range. */
export const latBand = (lo: number, hi: number): [number, number] => [Math.max(-90, lo), Math.min(90, hi)];

/** Which marks of a chart are picked; null: none, so all are as bright. */
export function pickedMarks(c: ChartCount, f: AreaFilter, hovered: string | null = null): ((g: number) => boolean) | null {
  if (c.id === 'region') {
    const ids = [...f.regions, ...(hovered ? [hovered] : [])];
    if (c.kind !== 'bars' || !c.keys.some((k) => ids.includes(k))) return null;
    return (g) => ids.includes(c.keys[g]);
  }
  const n = c.kind === 'steps' ? c.tallies.length : 0;
  const mid = (g: number) => (c.kind === 'steps' ? c.lo + ((c.hi - c.lo) * (g + 0.5)) / n : 0);
  if (c.id === 'lat') return f.lat ? (g) => mid(g) >= f.lat![0] && mid(g) <= f.lat![1] : null;
  const v = f.values?.find((x) => x.id === c.id);
  if (!v) return null;
  if ('of' in v) return c.kind === 'bars' ? (g) => v.of.includes(c.index[g]) : null;
  return (g) => mid(g) >= v.lo && mid(g) < v.hi;
}

export interface ChartWords {
  /** What the bars stand for. */
  value: string;
  /** What the axis is. */
  axis: string;
  /** A region's or a word's name. */
  name: (c: Extract<ChartCount, { kind: 'bars' }>, i: number) => string;
}

export interface ChartLook {
  measure: MeasureKind;
  /** The numbers have no unit: shares of this are said instead. */
  whole: number | null;
  /** Seconds since 1970, not since a beginning. */
  date: boolean;
}

const one = (value: string): ChartEntity => ({ key: 'rows', label: value });

/** Counted numbers as a chart to draw; every mark carries a filter, so that it can be pointed at and clicked. */
export function chartOf(c: ChartCount, look: ChartLook, words: ChartWords): ChartData {
  const say = (x: Tally) => {
    const v = measured(x, look.measure);
    return look.whole === null || look.measure === 'count' ? v : look.whole > 0 ? v / look.whole : NaN;
  };
  const values = [c.tallies.map(say)];
  const whole = values[0].every((v) => !Number.isFinite(v) || Number.isInteger(v));
  const format: ValueFormat = look.whole !== null && look.measure !== 'count' ? 'pct' : whole || values[0].some((v) => v > 1000) ? 'int' : 'dec';
  const rows = c.tallies.reduce((a, x) => a + x.rows, 0);
  const base = { series: [one(words.value)], values, counts: [c.tallies.map((x) => x.rows)], format, valueLabel: words.value, rows, ...(rows ? {} : { empty: 'charts.empty.noRows' }) };
  if (c.kind === 'bars')
    return { ...base, kind: 'bar', groups: c.keys.map((key, i) => ({ key, label: words.name(c, i), filter: { kind: 'category', column: c.id, index: c.index[i] } })) };
  const n = c.tallies.length;
  const at = (i: number) => c.lo + ((c.hi - c.lo) * i) / n;
  return {
    ...base,
    kind: 'histogram',
    groups: c.tallies.map((_, i) => ({ key: String(i), label: '', filter: { kind: 'range', column: c.id, lo: at(i), hi: at(i + 1) } })),
    axis: { lo: c.lo, hi: c.hi, label: words.axis, open: [c.below, c.above], ...(c.id === 'time' ? { time: true, date: look.date } : {}) },
  };
}

/** The paths' counts as the same kind of numbers. */
export function pathCount(id: PathChart, n: TrackCounts, picked: readonly string[] = []): ChartCount {
  const tally = (v: number): Tally => ({ rows: Math.round(v), valued: v > 0 ? 1 : 0, sum: v, min: v, max: v });
  if (id === 'pathType' || id === 'pathAirline') {
    const list = id === 'pathType' ? n.types : n.airlines;
    const top = list.slice(0, 8);
    for (const p of picked) if (!top.some((x) => x.key === p)) top.push(list.find((x) => x.key === p) ?? { key: p, legs: 0 });
    const rest = list.slice(8).filter((x) => !picked.includes(x.key));
    return { id: id as never, kind: 'bars', index: top.map((_, i) => i), keys: top.map((x) => x.key), tallies: top.map((x) => tally(x.legs)), rest: tally(rest.reduce((a, x) => a + x.legs, 0)), others: rest.length };
  }
  if (id === 'pathHour') return { id: id as never, kind: 'steps', lo: 0, hi: 24, below: false, above: false, tallies: n.byHour.map(tally) };
  let top = n.byHeight.length;
  while (top > 2 && !n.byHeight[top - 1]) top--;
  return { id: id as never, kind: 'steps', lo: 0, hi: top * 1000, below: false, above: top === n.byHeight.length, tallies: n.byHeight.slice(0, top).map(tally) };
}

/** The paths' filter after marks `from` to `to` of one of their charts were clicked or dragged over. */
export function pickPaths(id: PathChart, c: ChartCount, f: TrackFilter, from: number, to = from): Partial<TrackFilter> {
  if (c.kind === 'bars') {
    const key = c.keys[from];
    const had = id === 'pathType' ? f.types : f.airlines;
    const of = had.includes(key) ? had.filter((x) => x !== key) : [...had, key];
    return id === 'pathType' ? { types: of } : { airlines: of };
  }
  const [a, b] = [Math.min(from, to), Math.max(from, to) + 1];
  const again = (old: [number, number] | null, now: [number, number] | null) => (old && now && old[0] === now[0] && old[1] === now[1] ? null : now);
  if (id === 'pathHour') return { hours: again(f.hours, a === 0 && b === 24 ? null : [a, b]) };
  const all = a === 0 && b === c.tallies.length;
  return { alt: again(f.alt, all ? null : [a === 0 ? -1000 : a * 1000, b === c.tallies.length ? 1e6 : b * 1000]) };
}

export function pickedPathMarks(id: PathChart, c: ChartCount, f: TrackFilter): ((g: number) => boolean) | null {
  if (id === 'pathType' || id === 'pathAirline') {
    const of = id === 'pathType' ? f.types : f.airlines;
    return of.length && c.kind === 'bars' ? (g) => of.includes(c.keys[g]) : null;
  }
  if (id === 'pathHour') {
    if (!f.hours) return null;
    const [a, b] = f.hours;
    return (g) => (a <= b ? g >= a && g < b : g >= a || g < b);
  }
  return f.alt ? (g) => (g + 0.5) * 1000 >= f.alt![0] && (g + 0.5) * 1000 <= f.alt![1] : null;
}

/** A table's numbers of some regions over its times: a line each. */
export function yearsChart(table: TableMeta, column: number, regions: ReadonlyArray<{ id: string; name: string }>, words: { value: string; axis: string }): ChartData {
  const values = regions.map(() => new Array<number>(table.times.length).fill(NaN));
  const at = new Map(regions.map((r, i) => [r.id, i]));
  for (const r of table.rows) {
    const i = at.get(r.region);
    const v = r.values[column];
    if (i === undefined || v !== v) continue;
    values[i][r.time] = (values[i][r.time] === values[i][r.time] ? values[i][r.time] : 0) + v;
  }
  const big = values.some((l) => l.some((v) => Math.abs(v) >= 1000));
  return {
    kind: 'line',
    series: regions.map((r) => ({ key: r.id, label: r.name })),
    groups: table.times.map((x, i) => ({ key: String(i), label: x, filter: { kind: 'category', column: 'years', index: i } })),
    values,
    format: big ? 'int' : 'dec',
    valueLabel: words.value,
    rows: table.rows.length,
  };
}
