import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../../state/types';
import { abilityParts } from './AbilityHeat';

function table(rows: { p: number; t: number; event: string; text: string; other?: string }[]): Dataset {
  const n = rows.length;
  const cat = (name: string, of: (r: (typeof rows)[number]) => string): AttributeColumn => {
    const c = [...new Set(rows.map(of))];
    return { name, kind: 'category', data: Uint32Array.from(rows, (r) => c.indexOf(of(r))), min: 0, max: c.length - 1, categories: c };
  };
  return {
    id: `parts${Math.random()}`, name: 'parts', count: n, px: new Float32Array(n), py: new Float32Array(n), pz: new Float32Array(n),
    time: Float32Array.from(rows, (r) => r.t), personId: Uint32Array.from(rows, (r) => r.p), personLabels: ['A', 'B'], timeSorted: true,
    attrs: [cat('event', (r) => r.event), cat('text', (r) => r.text), cat('other', (r) => r.other ?? '')],
  } as unknown as Dataset;
}

async function settled(d: Dataset) {
  for (let i = 0; i < 200; i++) {
    const p = abilityParts(d);
    if (p.ready) return p;
    await new Promise((r) => setTimeout(r, 5));
  }
  return abilityParts(d);
}

describe('which parts of the abilities a recording can fill', () => {
  it('none without abilities', () => {
    expect(abilityParts(null)).toMatchObject({ names: false, targets: false, rings: false, signs: false });
    expect(abilityParts(table([{ p: 0, t: 0, event: 'position', text: '' }]))).toMatchObject({ names: false, ready: true });
  });

  it('names only where nothing says a target, a place or a state', async () => {
    const d = table([{ p: 0, t: 1, event: 'ability', text: 'ember_ring' }, { p: 1, t: 2, event: 'position', text: '' }]);
    expect(await settled(d)).toEqual({ names: true, targets: false, rings: false, effects: false, ranges: false, signs: false, ready: true });
  });

  it('targets and signs where the rows name them', async () => {
    const d = table([
      { p: 0, t: 1, event: 'ability', text: 'gear_gust', other: 'hero_oskarine' },
      { p: 1, t: 1.2, event: 'modifier', text: 'modifier_gear_gust_stun' },
      { p: 1, t: 2.2, event: 'modifier_end', text: 'modifier_gear_gust_stun' },
    ]);
    expect(await settled(d)).toMatchObject({ names: true, targets: true, signs: true, ready: true });
  });
});
