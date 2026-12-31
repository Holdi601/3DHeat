import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

vi.hoisted(() => vi.stubGlobal('location', { search: '' }));

import { align } from '../../race/align';
import type { LapTrace } from '../../race/lap';
import { InfluenceTable } from './InfluencesSection';

const col = (f: (i: number) => number) => Float32Array.from({ length: 101 }, (_, i) => f(i));
const lap = (id: string, more: Record<string, Float32Array>): LapTrace => ({
  id, label: id, source: '', game: 'g', car: {}, seconds: 10, complete: true, count: 101,
  channels: { time: col((i) => i / 10), distance: col((i) => 5 * i), x: col((i) => 5 * i), y: col(() => 0), z: col(() => 0), speed: col(() => 50), ...more },
});

it('puts two laps side by side and names what no lap holds', () => {
  const [a, b] = [lap('Ann', { absActive: col((i) => (i >= 20 && i < 40 ? 1 : 0)), fuel: col(() => 12) }), lap('Bo', { absActive: col(() => 0) })];
  const html = renderToStaticMarkup(<InfluenceTable laps={align(a, [a, b]).laps} name={(l) => l.id} />);
  expect(html).toMatch(/ABS acting<\/td><td><button[^>]*>1 · 2\.0 s<\/button><\/td><td>—/);
  expect(html).toMatch(/Fuel at the start<\/td><td>12\.0 l<\/td><td>—/);
  expect(html).toContain('Not in these recordings: traction control, standing water, the car ahead, damage, tyre temperature, tyre pressure, and tyre wear.');
  expect(html).not.toContain('Rear wing');
});
