/** Rows of things in the world, or of nobody, make no unit: Ready or Not's doors and score rows made an unnamed one. */
import { describe, expect, it } from 'vitest';
import type { Dataset } from '../../state/types';
import { unitsOf } from './units';

function recording(): Dataset {
  const persons = 4;
  const n = persons * 2;
  const personId = Uint32Array.from({ length: n }, (_, i) => i % persons);
  const cat = (name: string, categories: string[], per: number[]) => ({ name, kind: 'category', categories, data: Uint32Array.from(personId, (p) => per[p]), min: 0, max: categories.length - 1 });
  return {
    id: `things${Math.random()}`,
    name: 'things',
    count: n,
    px: new Float32Array(n),
    py: new Float32Array(n),
    pz: new Float32Array(n),
    time: Float32Array.from({ length: n }, (_, i) => Math.floor(i / persons)),
    personId,
    personLabels: ['Alpha', 'Suspect 1', 'door', ''],
    personShared: null,
    personTeam: null,
    personSlot: null,
    teamSizes: null,
    sessionId: null,
    sessionLabels: [],
    lifetime: null,
    yaw: null,
    pitch: null,
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: 1, maxY: 1, maxZ: 1 },
    timeRange: [0, 1],
    attrs: [cat('player', ['Alpha', 'Suspect 1', ''], [0, 1, 2, 2]), cat('kind', ['officer', 'suspect', 'object', ''], [0, 1, 2, 3])],
    warnings: [],
  } as unknown as Dataset;
}

describe('units of a recording with things in it', () => {
  it('lists the people only', () => {
    const idx = unitsOf(recording());
    expect(idx.units.map((u) => u.name)).toEqual(['Alpha', 'Suspect 1']);
    expect(Array.from(idx.personUnit)).toEqual([0, 1, -1, -1]);
  });
});
