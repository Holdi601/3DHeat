/** Which units a round has: each person's session from the load, not a pass over every row while the round plays. */
import { describe, expect, it } from 'vitest';
import { MANY_SESSIONS, type Dataset } from '../../state/types';
import { unitsInPlay } from './units';

/** Six units, three in each of two rounds, eight rows each. */
function rounds(): Dataset {
  const persons = 6;
  const n = persons * 8;
  const personId = Uint32Array.from({ length: n }, (_, i) => i % persons);
  return {
    id: 'rounds',
    name: 'rounds',
    count: n,
    px: Float32Array.from({ length: n }, (_, i) => i),
    py: new Float32Array(n),
    pz: new Float32Array(n),
    time: Float32Array.from({ length: n }, (_, i) => Math.floor(i / persons)),
    personId,
    personLabels: ['T-34 #0', 'Tiger #1', 'Sherman #2', 'KV-1 #3', 'Panther #4', 'M10 #5'],
    personShared: null,
    personTeam: null,
    personSlot: null,
    teamSizes: null,
    sessionId: Uint32Array.from(personId, (p) => (p < 3 ? 0 : 1)),
    sessionLabels: ['a', 'b'],
    lifetime: null,
    yaw: null,
    pitch: null,
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: n, maxY: 1, maxZ: 1 },
    timeRange: [0, 7],
    attrs: [],
    warnings: [],
  } as unknown as Dataset;
}

describe('the units of the round played', () => {
  it('come from each person’s session where the load has it, without reading the rows', () => {
    const rows = unitsInPlay(rounds(), 1, null);
    expect(rows?.size).toBe(3);
    // The rows say otherwise (all in round 0): the answer follows the persons' sessions, so the rows were not read.
    const d = { ...rounds(), personSession: Uint32Array.of(0, 0, 0, 1, 1, 1) };
    d.sessionId = new Uint32Array(d.count);
    expect(unitsInPlay(d, 1, null)).toEqual(rows);
  });

  it('read the rows of a person in more than one round', () => {
    const d = { ...rounds(), personSession: Uint32Array.of(0, 0, 0, 1, 1, MANY_SESSIONS) };
    expect(unitsInPlay(d, 1, null)?.size).toBe(3);
  });

  it('take a player of many rounds from the load’s pairs too, without reading the rows', () => {
    // Person 5 in rounds 0 and 1 by the load; the rows (all in round 0) say otherwise and are not read.
    const d = { ...rounds(), personSession: Uint32Array.of(0, 0, 0, 1, 1, MANY_SESSIONS), personManySessions: Uint32Array.of(5, 0, 5, 1) };
    d.sessionId = new Uint32Array(d.count);
    expect(unitsInPlay(d, 1, null)?.size).toBe(3);
    expect(unitsInPlay(d, 0, null)?.size).toBe(4);
  });
});
