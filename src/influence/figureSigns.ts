/**
 * What acts on a unit now, short enough for its label at the figure: a sign per influence (▲ helps, ▼ hinders, ◆ both,
 * ● not said) with its name, and where the strength changes from moment to moment (stamina, suppression, G) the value
 * at the playhead: the span's own level, else its `levelColumn` read on the unit's row now. The unit card reads the
 * same level (`withLevelNow`).
 */

import type { Dataset } from '../state/types';
import { rowReader } from '../data/packed';
import { influenceName, levelText } from './words';
import type { InfluenceSpan } from './types';

/** Signs shown at a figure at most; the rest as "+n". */
export const FIGURE_SIGNS = 3;

const readers = new WeakMap<Dataset, Map<string, ((row: number) => number) | null>>();

/** The value of a span's `levelColumn` on `row`; null where there is no such number. */
export function levelNow(d: Dataset, s: Pick<InfluenceSpan, 'level' | 'levelColumn'>, row: number): number | null {
  if (s.level !== null && s.level !== undefined && Number.isFinite(s.level)) return s.level;
  if (!s.levelColumn || row < 0) return null;
  let byName = readers.get(d);
  if (!byName) readers.set(d, (byName = new Map()));
  let read = byName.get(s.levelColumn);
  if (read === undefined) {
    const a = d.attrs.find((c) => c.name === s.levelColumn);
    read = a && a.kind !== 'category' ? rowReader(a) : null;
    byName.set(s.levelColumn, read);
  }
  const v = read ? read(row) : NaN;
  return Number.isFinite(v) ? v : null;
}

/** The spans with the level they have on `row` (copies only where it changes something). */
export function withLevelNow(d: Dataset, spans: readonly InfluenceSpan[], row: number): InfluenceSpan[] {
  return spans.map((s) => {
    if (!s.levelColumn || (s.level !== null && s.level !== undefined)) return s;
    const level = levelNow(d, s, row);
    return level === null ? s : { ...s, level };
  });
}

export function signOf(s: Pick<InfluenceSpan, 'effect'> & { mixed?: boolean }): string {
  return s.effect > 0 ? '▲' : s.effect < 0 ? '▼' : s.mixed ? '◆' : '●';
}

/**
 * A label line: own influences first (helping, then hindering, then the rest), each "▲ Name" with its level, at most
 * FIGURE_SIGNS and "+n" after; '' when nothing is on. One influence written as several rows (one per quantity) once.
 */
export function figureSignsText(spans: readonly InfluenceSpan[], levelOf: (s: InfluenceSpan) => number | null, max = FIGURE_SIGNS): string {
  const seen = new Set<string>();
  const list: InfluenceSpan[] = [];
  for (const s of spans) {
    if (seen.has(s.id)) continue;
    seen.add(s.id);
    list.push(s);
  }
  if (!list.length) return '';
  const rank = (s: InfluenceSpan) => (s.on === 'own' ? 0 : 3) + (s.effect > 0 ? 0 : s.effect < 0 ? 1 : 2);
  list.sort((a, b) => rank(a) - rank(b));
  const parts = list.slice(0, max).map((s) => {
    const level = levelOf(s);
    return `${signOf(s)} ${influenceName(s)}${level === null ? '' : ` ${levelText(level, s.levelUnit ?? '')}`}`;
  });
  if (list.length > max) parts.push(`+${list.length - max}`);
  return parts.join('  ');
}
