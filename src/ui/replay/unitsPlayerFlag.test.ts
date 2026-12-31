import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../../state/types';
import { trackSlot, trackStart, unitsOf, vehicleOf, type Unit } from './units';

/**
 * Twenty Arma recordings at once, 51,000 units (2026-12-31): their "Player" column says whether a unit is a player's,
 * and was read as the player's name. All of them were lives of two people, "0" and "1", and each frame looked every
 * unit's life up among tens of thousands: one to two seconds a picture. Synthetic.
 */
const N = 5000;
function crowd(player: AttributeColumn, labels = Array.from({ length: N }, (_, i) => `Rifleman #${i}`)): Dataset {
  const n = labels.length;
  return {
    id: 'x', name: 'x', count: n,
    px: new Float32Array(n), py: new Float32Array(n), pz: new Float32Array(n), time: Float32Array.from({ length: n }, (_, i) => i / 10),
    personId: Uint32Array.from({ length: n }, (_, i) => i), personLabels: labels, personShared: null, personTeam: null, teamLabels: [], personSlot: null, teamSizes: null,
    sessionId: null, sessionLabels: [], lifetime: null, yaw: null, pitch: null, timeSorted: true, timeRange: [0, n / 10],
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: 1, maxY: 1, maxZ: 1 }, attrs: [player],
  } as unknown as Dataset;
}
const numbers = (f: (i: number) => number, n = N): AttributeColumn => {
  const data = Float32Array.from({ length: n }, (_, i) => f(i));
  return { name: 'Player', kind: 'number', data, min: Math.min(...data), max: Math.max(...data) } as AttributeColumn;
};

describe('a column "Player" that says whether, not who', () => {
  it('leaves every unit its own, and tells players from AI', () => {
    const x = unitsOf(crowd(numbers((i) => (i % 20 ? 0 : 1))));
    expect(x.units.length).toBe(N);
    expect(x.units[0].name).toBe('Rifleman');
    expect(x.units[0].kind).toBe('player');
    expect(x.units[1].kind).toBe('ai');
    expect(x.aiFrom).toBe('column');
  });

  it('said in words too', () => {
    const c = { name: 'player', kind: 'category', data: Uint8Array.from({ length: N }, (_, i) => i % 2), min: 0, max: 1, categories: ['no', 'yes'] } as unknown as AttributeColumn;
    const x = unitsOf(crowd(c));
    expect(x.units.length).toBe(N);
    expect(x.units[1].kind).toBe('player');
  });

  it('but numbers that count the players are their names, and two people may be called 0 and 1', () => {
    expect(unitsOf(crowd(numbers((i) => i % 30))).units.length).toBe(30);
    expect(unitsOf(crowd(numbers((i) => i, 2), ['0', '1'])).units.map((u) => u.name)).toEqual(['0', '1']);
  });
});

describe('a unit of many lives', () => {
  it('has each one found without a search', () => {
    const persons = Array.from({ length: N }, (_, i) => i * 3);
    let searched = 0;
    persons.indexOf = () => (searched++, -1);
    const u = { key: 'p', name: 'p', vehicle: 'first', vehicles: persons.map((p) => `v${p}`), kind: 'player', team: 0, persons, spans: persons.map((p) => [p, p + 1]) } as unknown as Unit;
    for (const p of [0, 3, 14997]) {
      expect(trackSlot(u, p)).toBe(p / 3);
      expect(trackStart(u, p)).toBe(p);
      expect(vehicleOf(u, p)).toBe(`v${p}`);
    }
    expect(trackSlot(u, 1)).toBe(-1);
    expect(vehicleOf(u, 1)).toBe('first');
    expect(searched).toBe(0);
  });
});
