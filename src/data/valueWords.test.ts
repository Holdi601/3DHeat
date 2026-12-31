import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { localizeChart } from '../charts/format';
import type { ChartData } from '../charts/types';
import { CANON } from './canonical';
import { lineWidthOf, LINE_WIDTHS } from '../ui/panels/VolumePanel';

const SRC = join(import.meta.dirname, '..');
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(f) && !/\.test\./.test(f) ? [p] : [];
  });

describe('words and numbers in the chosen language (DESIGN.md RA-14)', () => {
  it('says class values from the data through the word list in charts', () => {
    const d = {
      kind: 'bar',
      groups: [
        { key: 'c:0', label: 'tank', filter: { kind: 'category', column: CANON.vehicleClass, index: 0 } },
        { key: 'x', label: 'tank' },
      ],
      series: [],
      values: [],
      format: 'int',
      valueLabel: '',
      rows: 0,
    } as unknown as ChartData;
    localizeChart(d);
    expect(d.groups[0].label).toBe('Tank');
    // A name that is not a class value stays as the data has it.
    expect(d.groups[1].label).toBe('tank');
  });

  it("never writes numbers or times the browser's way instead of the chosen language's", () => {
    // The host speaker (data/msg.ts) speaks before any language is chosen; the globe's distance label is the globe's.
    const left = new Set(['data/msg.ts', 'ui/globe/GlobeView.tsx']);
    const bad = files(SRC)
      .map((p) => [p.slice(SRC.length + 1).replace(/\\/g, '/'), readFileSync(p, 'utf8')] as const)
      .filter(([rel, s]) => !left.has(rel) && /\.toLocale(Date|Time)?String\(\)/.test(s))
      .map(([rel]) => rel);
    expect(bad).toEqual([]);
  }, 60_000);

  it('gives the size of a marked area in metres in every language', () => {
    const dir = join(SRC, 'i18n', 'locales');
    for (const loc of readdirSync(dir)) {
      const tag = JSON.parse(readFileSync(join(dir, loc, 'docks.json'), 'utf8'))['docks.rail.areaTag'] as string;
      const metre = (JSON.parse(readFileSync(join(dir, loc, 'race-channels.json'), 'utf8'))['race.channel.unit.metre'] as string).split('{v}')[1];
      expect(tag.endsWith(`{short}${metre}`), loc).toBe(true);
    }
  });

  it('names the line width in words, each one width, and kept widths find their word', () => {
    expect(Object.keys(LINE_WIDTHS)).toEqual(['thin', 'normal', 'thick']);
    expect(lineWidthOf(1.5)).toBe('normal');
    expect(lineWidthOf(0.5)).toBe('thin');
    expect(lineWidthOf(6)).toBe('thick');
  });

  it('writes the numbers people read in the chosen language: the share in a chart tip, the live delay, the models\' scale, a route\'s times (RA-14)', () => {
    const read = (rel: string) => readFileSync(join(SRC, rel), 'utf8');
    expect(read('ui/versus/charts.tsx')).toContain('`${num(share * 100, 1)}%`');
    expect(read('ui/live/LiveCard.tsx')).toContain("seconds: num(delay, 1)");
    expect(read('ui/panels/UnitModels.tsx')).toContain('`${num(v, v < 1 ? 2 : 1)}×`');
    expect(read('ui/tactics/BoardGizmo.tsx')).toContain('+${num(t.arrive[i] - t.depart[i - 1], 1)} s');
  });
});
