import { describe, expect, it } from 'vitest';
import { ALL, allVolume, makeSign } from './sign';
import { signsOfArea } from './store';
import { readFileSync } from 'node:fs';

describe('the signs an area carries (DESIGN.md RA-17)', () => {
  const area = { ...allVolume({ minX: 0, maxX: 10, minY: 0, maxY: 5, minZ: 0, maxZ: 10 }), id: 'a1', name: 'Area 1' };

  it('are its own charts and a chart of everything standing on its ground, never one in the bar or elsewhere', () => {
    const own = makeSign('a1', { kind: 'bar' }, 0);
    const other = makeSign('a2', { kind: 'bar' }, 1);
    const standing = { ...makeSign(ALL, { kind: 'bar' }, 2), at: [4, 5, 6] as [number, number, number] };
    const away = { ...makeSign(ALL, { kind: 'bar' }, 3), at: [40, 5, 6] as [number, number, number] };
    const inBar = { ...makeSign(ALL, { kind: 'bar' }, 4), at: [4, 5, 6] as [number, number, number], bar: true };
    expect(signsOfArea([own, other, standing, away, inBar], area).map((s) => s.id)).toEqual([own.id, standing.id]);
  });

  it('are the one list for the area page and the count on its button in the world', () => {
    const page = readFileSync(new URL('../../ui/signs/VolumeCharts.tsx', import.meta.url), 'utf8');
    const world = readFileSync(new URL('../../ui/signs/VolumeSigns.tsx', import.meta.url), 'utf8');
    expect(page).toContain('signsOfArea(useSignStore((s) => s.signs), volume)');
    expect(world).toContain('signsOfArea(signs, v).length');
  });
});
