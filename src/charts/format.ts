/**
 * Numbers and labels as a chart says them, in the viewer's language: values
 * by their format (counts compact past ten thousand, shares as percent, rates
 * a minute, ratios), axis ticks at clean steps, and the worker's `@` message
 * keys (`@other`, `@inside`, `@measure.median|speed`) as words.
 */

import { num, t } from '../i18n';
import { valueLabel } from '../data/valueWords';
import type { ChartData, ChartEntity, MeasureKind, ValueFormat } from './types';

/** A value as its format says it; `short` compacts big counts (12.9K). */
export function fmtValue(v: number, f: ValueFormat, short = false): string {
  if (v === Infinity) return '∞';
  if (!Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  switch (f) {
    case 'pct':
      return `${num(v * 100, a < 0.001 ? 2 : a < 0.1 ? 1 : 0)}%`;
    case 'int':
      if (short && a >= 10_000) return compact(v);
      return num(Math.round(v), 0);
    case 'rate':
      return t('charts.fmt.perMin', { v: a >= 10_000 && short ? compact(v) : num(v, a >= 100 ? 0 : a >= 10 ? 1 : 2) });
    case 'ratio':
      return num(v, 2);
    case 'seconds':
      return `${num(v, a >= 100 ? 0 : 1)} s`;
    default:
      if (short && a >= 10_000) return compact(v);
      return num(v, a >= 100 ? 0 : a >= 10 ? 1 : 2);
  }
}

/** A number in thousands, millions or billions: 12.9K, 4.2M. */
export function compact(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e9) return `${num(v / 1e9, 1)}B`;
  if (a >= 1e6) return `${num(v / 1e6, 1)}M`;
  return `${num(v / 1e3, a >= 1e5 ? 0 : 1)}K`;
}

/** Clean tick values from lo to hi, about `n` of them. */
export function niceTicks(lo: number, hi: number, n = 4): number[] {
  if (!(hi > lo)) return [lo];
  const raw = (hi - lo) / Math.max(1, n);
  const p = 10 ** Math.floor(Math.log10(raw));
  const m = raw / p;
  const step = (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-9; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  return out;
}

const DATE_STEPS = [1, 5, 15, 30, 60, 300, 900, 1800, 3600, 10_800, 21_600, 43_200, 86_400, 172_800, 604_800, 1_209_600];

/** Clean moments from lo to hi (seconds since 1970), about `n` of them: whole minutes, hours, days, months or years, in UTC. */
export function dateTicks(lo: number, hi: number, n = 4): number[] {
  const raw = (hi - lo) / Math.max(1, n);
  const step = DATE_STEPS.find((s) => s >= raw);
  const out: number[] = [];
  if (step) {
    for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) out.push(v);
    return out;
  }
  const months = [1, 2, 3, 6, 12, 24, 60, 120, 240].find((m) => m * 2_629_746 >= raw) ?? 600;
  const d = new Date(lo * 1000);
  for (let m = Math.ceil((d.getUTCFullYear() * 12 + d.getUTCMonth()) / months) * months; ; m += months) {
    const v = Date.UTC(Math.floor(m / 12), m % 12) / 1000;
    if (v > hi) return out;
    if (v >= lo) out.push(v);
  }
}

/** A moment (seconds since 1970, UTC) as finely as a stretch of `span` seconds needs it. */
export function dateText(s: number, span: number): string {
  const d = new Date(s * 1000);
  if (Number.isNaN(d.getTime())) return '';
  const iso = d.toISOString();
  if (span < 600) return iso.slice(11, 19);
  if (span < 86_400) return iso.slice(11, 16);
  if (span < 5 * 86_400) return `${iso.slice(5, 10)} ${iso.slice(11, 16)}`;
  if (span < 1000 * 86_400) return iso.slice(0, 10);
  return iso.slice(0, 7);
}

/** Seconds as m:ss or h:mm:ss, for time axes. */
export function clock(s: number): string {
  const neg = s < 0;
  const a = Math.abs(s);
  const h = Math.floor(a / 3600);
  const m = Math.floor((a % 3600) / 60);
  const sec = Math.floor(a % 60);
  const body = h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
  return neg ? `-${body}` : body;
}

/** A worker label in words: `@key|column|p` is `charts.label.key` (or a measure's message) with its values. */
export function sayLabel(label: string): string {
  if (!label.startsWith('@')) return label;
  const [key, column, p] = label.slice(1).split('|');
  if (key.startsWith('measure.')) return t(`charts.${key}`, { column: column ?? '', p: p ?? '' });
  if (key === 'tile.median') return t('charts.tile.median', { column: column ?? '' });
  return t(`charts.label.${key}`);
}

/** Rows a mean, a median, a won share or a kill rate should rest on. */
export const FEW = 30;

/**
 * Marks the values that rest on fewer than `FEW` rows, in place: drawn faint, with a star. A count is what it is,
 * however small. No interval is drawn for them: a match's rows are not independent of each other, and one worked out
 * from their number would say far too much is sure.
 */
export function markFew(d: ChartData, measure: MeasureKind): ChartData {
  if (!d.counts || d.low || measure === 'count' || measure === 'share' || measure === 'perMin' || d.kind === 'tiles') return d;
  d.low = d.counts.map((row, s) => row.map((n, g) => n < FEW && Number.isFinite(d.values[s]?.[g])));
  d.minN = FEW;
  return d;
}

/** A bar's or a series' name in words: a class value from the data ("tank") through the word list (DESIGN.md RA-14). */
function sayEntity(e: ChartEntity): string {
  return e.filter?.kind === 'category' ? valueLabel(e.filter.column, e.label) : sayLabel(e.label);
}

/** A chart's labels said in the viewer's language, in place. */
export function localizeChart(d: ChartData): ChartData {
  for (const e of d.groups) e.label = sayEntity(e);
  for (const e of d.series) e.label = sayEntity(e);
  d.valueLabel = sayLabel(d.valueLabel);
  if (d.axis) d.axis = { ...d.axis, label: sayLabel(d.axis.label) };
  if (d.yAxis) d.yAxis = { ...d.yAxis, label: sayLabel(d.yAxis.label) };
  return d;
}
