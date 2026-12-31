/**
 * An insight's sentence in the viewer's language: its message with the
 * values formatted by what they are, told by their names - `ratio` a factor,
 * `...Pct` a share, `...Secs` a time (or samples, where the data has no time),
 * `kind`, `class`, `actor` a taxonomy value said the way the filters say it.
 */

import { CANON } from '../../data/canonical';
import { int, list, num, t } from '../../i18n';
import type { Insight } from '../../insights/types';
import { unitPrefs } from '../../state/unitsStore';
import { formatDistance, formatIn } from '../../units/format';
import { columnLabel, valueLabel } from '../panels/FilterPanel';

export function labelOf(column: string, value: string): string {
  return valueLabel(column, value);
}

const COLOURS = /^(blue|red|green|yellow)$/i;

/** A side as a reader names it: "Red" in their language for a bare colour, "side 2" for a bare number, else the data's own name. */
export function sideName(label: string): string {
  const s = label.trim();
  const colour = COLOURS.exec(s);
  if (colour) return t(`replay.teamColour.${colour[1].toLowerCase()}`);
  return /^\d+$/.test(s) ? t('analysis.ins.sideNo', { n: s }) : label;
}

export function secs(s: number): string {
  if (!Number.isFinite(s)) return '—';
  if (s <= 90) return `${num(s, s < 10 ? 1 : 0)} s`;
  if (s < 3600) return `${num(s / 60, s < 600 ? 1 : 0)} min`;
  return `${num(s / 3600, s < 36000 ? 1 : 0)} h`;
}

/** A share to two significant figures: "46%", "4.6%", "0.35%"; "under 0.1%" for less, never "0.0%", and "99.9%" where not all of it is. */
export function pctText(v: number): string {
  if (!Number.isFinite(v)) return '—';
  const p = v * 100;
  if (p === 0) return `${num(0)}%`;
  if (p < 0.1) return t('analysis.ins.under', { v: `${num(0.1, 1)}%` });
  const r = p < 100 && p >= 99.5 ? Math.min(99.9, Number(p.toFixed(1))) : Number(p.toFixed(p < 1 ? 2 : p < 10 ? 1 : 0));
  return `${num(r, String(r).split('.')[1]?.length ?? 0)}%`;
}

/** Factors above this are said as "over 20": against a baseline near nothing, the exact factor means nothing. */
export const RATIO_CAP = 20;

/** A factor to two significant figures: "7.6", "2.4"; "over 20" above `RATIO_CAP`. */
export function ratioText(v: number): string {
  if (v > RATIO_CAP) return t('analysis.ins.over', { v: num(RATIO_CAP) });
  return num(v, v >= 10 ? 0 : 1);
}

export function formatParam(name: string, v: number | string, samples: boolean): string {
  if (typeof v === 'string') {
    if (name === 'kind') return labelOf(CANON.event, v);
    if (name === 'class') return labelOf(CANON.vehicleClass, v);
    if (name === 'actor') return labelOf(CANON.actor, v);
    if (name === 'reasons') return list(v.split(',').filter(Boolean).map((s) => t(`suspicion.signal.${s}`)));
    if (name === 'team' || name === 'other') return sideName(v);
    if (name === 'column') return columnLabel(v);
    // An ability or item by the game's own id: its words.
    if (name === 'used') return v.replace(/_+/g, ' ').trim();
    return v;
  }
  if (name === 'ratio') return ratioText(v);
  // A time into the match as a clock (4:27), a distance in metres in the viewer's unit, to two figures.
  if (name.endsWith('Clock')) return clockText(v);
  if (name.endsWith('Metres')) return metresText(v);
  if (name.endsWith('Speed')) return formatIn('speed', v, unitPrefs(), v < 10 ? 1 : 0);
  // Points of win probability and their interval: whole points from ten up.
  if (name === 'diff' || name === 'lo' || name === 'hi' || name === 'perRound') return num(v, Math.abs(v) >= 10 ? 0 : 1);
  if (name.endsWith('Pct')) return pctText(v);
  if (name.endsWith('Secs')) return samples && name === 'timeSecs' ? t('insights.samples', { n: int(v) }) : secs(v);
  return Number.isInteger(v) ? int(v) : num(v, 1);
}

/** Seconds into a match as m:ss. */
export function clockText(s: number): string {
  if (!Number.isFinite(s)) return '—';
  const v = Math.max(0, Math.round(s));
  const two = (n: number) => String(n).padStart(2, '0');
  // Minutes as the games count them; a server's day in hours.
  return v < 7200 ? `${Math.floor(v / 60)}:${two(v % 60)}` : `${Math.floor(v / 3600)}:${two(Math.floor(v / 60) % 60)}:${two(v % 60)}`;
}

/** Metres to two significant figures in the viewer's unit: "about 250 m", never 252.01 m. */
export function metresText(m: number): string {
  if (!(m > 0)) return formatDistance(0, unitPrefs(), 0);
  const k = Math.pow(10, Math.floor(Math.log10(m)) - 1);
  const r = Math.round(m / k) * k;
  return formatDistance(r, unitPrefs(), r < 10 ? 1 : 0);
}

/** A finding's values as they are read, each number also as it is (`name#`): a sentence says "no fight" for none and "one" for one. */
export function sentenceValues(params: Insight['sentence']['params'], samples: boolean): Record<string, string | number> {
  const values: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(params)) {
    values[k] = formatParam(k, v, samples);
    if (typeof v === 'number') values[`${k}#`] = v;
  }
  return values;
}

export function insightText(ins: Insight, samples: boolean): string {
  return t(ins.sentence.key, sentenceValues(ins.sentence.params, samples));
}
