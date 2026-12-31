/**
 * The near misses' legend over the Vehicles view and the small chart of the miss distance (design review of the
 * re-taken pictures): the hit's mark stands apart from the kinds of miss, every kind has its count, and the chart
 * says what its axis and its bars are. Made-up numbers.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { t } from '../../i18n';
import type { MissSummary } from '../../nearmiss/stats';
import { Histogram } from './NearMissPanel';
import { MissLegendBody } from './UnitMisses';

describe('the legend of near misses round a unit', () => {
  const counts = { beside: 0, over: 0, under: 80, short: 40, cover: 0 };

  it('shows the hit mark before the title, not as a kind of miss without a count', () => {
    const html = renderToStaticMarkup(<MissLegendBody counts={counts} both />);
    const hit = html.indexOf(t('nearmiss.legend.hit'));
    const title = html.indexOf(t('nearmiss.legend.title'));
    expect(hit).toBeGreaterThan(-1);
    expect(hit).toBeLessThan(title);
    // Every line under the title is a kind of miss with its number.
    const under = html.slice(title);
    expect(under).toContain(`${t('nearmiss.legend.under')} <span class="vehicle-filter-n">80</span>`);
    expect(under).toContain(`${t('nearmiss.legend.short')} <span class="vehicle-filter-n">40</span>`);
    expect(under).not.toContain(t('nearmiss.legend.beside'));
    expect((under.match(/<svg/g) ?? []).length).toBe((under.match(/vehicle-filter-n/g) ?? []).length);
  });

  it('has no hit line while only misses are shown, and is not there without misses', () => {
    expect(renderToStaticMarkup(<MissLegendBody counts={counts} both={false} />)).not.toContain(t('nearmiss.legend.hit'));
    expect(renderToStaticMarkup(<MissLegendBody counts={{ beside: 0, over: 0, under: 0, short: 0, cover: 0 }} both />)).toBe('');
  });
});

describe('the chart of the miss distance', () => {
  it('names both ends of its axis and what a bar is', () => {
    const s = { hist: [3, 5, 0, 0, 1], far: 10 } as unknown as MissSummary;
    const html = renderToStaticMarkup(<Histogram s={s} />);
    expect(html).toContain(t('nearmiss.passBy.axis'));
    expect(html).toContain(`<span>${t('nearmiss.unit.m', { n: '0.0' })}</span>`);
    expect(html).toContain(`<span>${t('nearmiss.unit.m', { n: '10' })}</span>`);
  });
});
