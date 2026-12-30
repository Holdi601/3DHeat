import { list, num, t } from '../../i18n';
import { measured } from '../../globe/data';
import type { LayerState } from '../../globe/layerStore';
import type { StoryWords } from '../../globe/storyPicture';
import { legendNumber } from '../HeatLegend';
import { filterText } from './chartWords';
import { measureText } from './GlobeData';
import { valueText } from './valueText';

/** Where is counted, in words: in the picked countries, between two latitudes, in the drawn area, what was picked in the charts; nothing: everywhere. */
export function areaText(s: Pick<LayerState, 'totals' | 'regions' | 'data'>): string {
  const f = s.totals?.filter;
  if (!f) return '';
  const parts: string[] = [];
  if (f.regions.length) {
    const names = f.regions.map((id) => s.regions[f.set]?.find((r) => r.id === id)?.name ?? id);
    parts.push(t('globe.total.in', { area: names.length > 4 ? `${list(names.slice(0, 3), 'unit')} +${names.length - 3}` : list(names) }));
  }
  const deg = (v: number) => t(v < 0 ? 'globe.area.south' : 'globe.area.north', { n: num(Math.abs(v), 0) });
  if (f.lat) parts.push(t('globe.area.between', { a: deg(f.lat[0]), b: deg(f.lat[1]) }));
  if (f.lon) parts.push(t('globe.total.in', { area: t('globe.total.band') }));
  if (f.ring) parts.push(t('globe.total.in', { area: t('globe.total.drawn') }));
  for (const v of f.values ?? []) parts.push(filterText(v, s.data));
  return parts.join(', ');
}

/** What a story writes beside its own words: the total counted now, and the sources. */
export function storyWords(s: LayerState, source: string, credits: string[]): StoryWords {
  const { data, totals, height } = s;
  const from = [source, ...credits.filter((c) => !source.includes(c))].filter(Boolean).join(' · ');
  if (!data || !totals) return { total: '', of: '', area: '', share: '', percent: '', source: from };
  const kept = measured(totals.kept, height.kind);
  const all = measured(totals.all, height.kind);
  const added = height.kind === 'count' || height.kind === 'sum';
  const share = added && all > 0 ? num((kept / all) * 100, 1) : '';
  const area = areaText(s);
  const plain = !(s.grid ? s.grid.unitless : data.unitless) || height.kind === 'count';
  return {
    total: plain ? valueText(height.kind === 'sum' && Math.abs(kept) >= 1000 ? Math.round(kept) : kept) : area ? `${share} %` : '',
    of: measureText(height, data.columns),
    area: area || t('globe.total.all'),
    share: !area || !share ? '' : plain ? t('globe.total.of', { share, total: legendNumber(all) }) : t('globe.total.share'),
    percent: share,
    source: from,
  };
}
