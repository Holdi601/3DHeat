import { list, num, t } from '../../i18n';
import type { AnyChart } from '../../globe/charts';
import type { ValueFilter } from '../../globe/data';
import type { PlacesMeta } from '../../globe/dataHost';
import { momentText } from './GlobePlay';
import { valueText } from './valueText';

/** The words of the World map's charts: what each is called, and what was picked in it. */

/** The title of a chart of the rows or paths. */
export function chartTitle(id: AnyChart, data: PlacesMeta | null, set: string): string {
  if (id === 'region') return t(set === 'provinces' ? 'globe.charts.byProvince' : set === 'file' ? 'globe.charts.byArea' : 'globe.charts.byCountry');
  if (id[0] === 'c' && data?.categories[Number(id.slice(1))]) return data.categories[Number(id.slice(1))].name;
  if (/^n\d/.test(id) && data?.columns[Number(id.slice(1))]) return data.columns[Number(id.slice(1))].name;
  return t(`globe.charts.${id}`);
}

const height = (m: number) => t('globe.charts.metres', { n: num(m, Math.abs(m) >= 10 ? 0 : 1) });

/** A number of a chart's axis in words: a moment, metres, or as it is. */
function say(id: AnyChart, v: number, data: PlacesMeta | null): string {
  if (id === 'time') return momentText(v, data?.time?.[0] ?? 0, data?.time?.[1] ?? 0);
  if (id === 'alt' || id === 'pathHeight') return height(v);
  if (id === 'lat') return `${num(v, Number.isInteger(v) ? 0 : 2)}°`;
  return id === 'pathHour' ? `${v}:00` : valueText(v);
}

/** What was picked in a chart: "speed: 200 – 300", "Type: A320, B738". */
export function rangeText(id: AnyChart, lo: number, hi: number, data: PlacesMeta | null): string {
  const name = chartTitle(id, data, 'countries');
  if (lo === -Infinity) return hi === Infinity ? name : t('globe.charts.under', { name, b: say(id, hi, data) });
  if (hi === Infinity) return t('globe.charts.over', { name, a: say(id, lo, data) });
  return t('globe.charts.range', { name, a: say(id, lo, data), b: say(id, hi, data) });
}

export function wordsText(name: string, words: string[]): string {
  return t('globe.charts.words', { name, list: words.length > 4 ? `${list(words.slice(0, 3), 'unit')} +${words.length - 3}` : list(words, 'unit') });
}

export function filterText(f: ValueFilter, data: PlacesMeta | null): string {
  if (!('of' in f)) return rangeText(f.id, f.lo, f.hi, data);
  const c = data?.categories[Number(f.id.slice(1))];
  return wordsText(c?.name ?? '', f.of.map((i) => c?.labels[i] ?? ''));
}
