import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { applyHints, type MappingHints } from './automap';
import { emptyColumnMapping } from '../state/types';
import { gameScaleOf, gameUnitsPerMetreOf, metresPerUnitOfHints, rulerMetresPerUnit, unitsPerMetreOf, WOWS_METRES_PER_UNIT, wargamingGameOf } from './worldUnits';
import { leanSpec } from '../overlay/lean/spec';

// A World of Warships table said `entity.size` 12 (a ship, 180 m) where the size is a person's (0.8 m): 15 units a
// metre, every ship drawn ~225x its length on the map (agent gpu-checks, 2026-12-13).

const columns = ['x', 'y', 'z', 'time', 'player'];
const numeric = [true, true, true, true, false];
const wows: MappingHints = { kind: 'wows-replay', axes: { up: 'y', flipZ: true, scale: 1 }, entity: { size: 12 }, columns: { x: 'x', y: 'y', z: 'z', time: 'time', personId: 'player' } };

describe('metres a world unit is', () => {
  it('a World of Warships table: 15 m a unit, its size hint read as no scale', () => {
    expect(metresPerUnitOfHints(wows)).toBe(WOWS_METRES_PER_UNIT);
    const m = applyHints(emptyColumnMapping(), wows, columns, numeric);
    expect(m.metresPerUnit).toBe(15);
    // A 180 m cruiser is 12 units long, as the game draws it against its islands.
    expect(180 * unitsPerMetreOf({ entitySize: m.entitySize, metresPerUnit: m.metresPerUnit })).toBeCloseTo(12, 6);
  });
  it('a converter that says it outright wins over the size', () => {
    expect(metresPerUnitOfHints({ kind: 'wows-replay', entity: { size: 12, metresPerUnit: 30 } })).toBe(30);
    expect(unitsPerMetreOf({ entitySize: 32, metresPerUnit: 0.025 })).toBeCloseTo(40, 9);
  });
  it('other tables as before: a person 0.8 m (CS2 32 units: 40 a metre), metres without either', () => {
    expect(metresPerUnitOfHints({ entity: { size: 32 } })).toBeUndefined();
    expect(unitsPerMetreOf({ entitySize: 32 })).toBeCloseTo(40, 9);
    expect(unitsPerMetreOf({})).toBe(1);
    // A person 0.6 wide in metres is no unit of 1.33 m (Rainbow Six: people and barricades at 3/4 of their size).
    for (const size of [0.5, 0.6, 0.8, 1]) expect(unitsPerMetreOf({ entitySize: size })).toBe(1);
    expect(metresPerUnitOfHints({ kind: 'wot-replay', entity: { size: 7 } })).toBe(1);
    expect(applyHints(emptyColumnMapping(), { entity: { size: 32 } }, columns, numeric).metresPerUnit).toBeUndefined();
  });
  it('a ruler on the map says real metres: an inch a CS2 unit, 30 m a World of Warships one, a metre where nothing says it', () => {
    expect(1000 * rulerMetresPerUnit({ entitySize: 32 })).toBeCloseTo(25.4, 6);
    expect(rulerMetresPerUnit({ metresPerUnit: 15, attrs: [{ name: 'battleTime' }] })).toBeCloseTo(30, 6);
    expect([rulerMetresPerUnit({}), rulerMetresPerUnit(null)]).toEqual([1, 1]);
    // Every length the ruler and the click's card say goes through it, and so does the ruler others see.
    for (const f of ['src/ui/panels/MeasurePanel.tsx', 'src/ui/PickCard.tsx'])
      for (const said of readFileSync(f, 'utf8').match(/formatLength\((?!\w+,$).*\)/g) ?? []) expect(said, f).toMatch(/formatLength\(k \*|rulerMetresPerUnit\(dataset\)/);
    expect(readFileSync('src/session/client.ts', 'utf8')).toContain('points: pts, u: 1 / rulerMetresPerUnit(');
  });
  it('tells World of Warships from World of Tanks: only the ships are sped up and at half scale', () => {
    const attrs = [{ name: 'battleTime' }];
    expect(wargamingGameOf({ metresPerUnit: 15, attrs })).toBe('wows');
    expect(wargamingGameOf({ metresPerUnit: 1, attrs })).toBe('wot');
    expect(wargamingGameOf({ attrs, axes: { game: 'World of Tanks' } })).toBe('wot');
    expect(wargamingGameOf({ metresPerUnit: 15, attrs: [] })).toBeNull();
    // A tank's metres are metres; a ship's speed in the figures' metres is 2 / 5.22 of the game's.
    expect(gameUnitsPerMetreOf({ metresPerUnit: 1, attrs })).toBe(1);
    expect(gameScaleOf({ metresPerUnit: 1, attrs })).toBeNull();
    const s = gameScaleOf({ metresPerUnit: 15, attrs })!;
    expect(s.length).toBe(2);
    expect((1 * 15 * s.speed) / 0.514444).toBeCloseTo(11.17, 2);
  });
  it('the overlay load sizes the figures by it too (scaled coordinates: a unit that many times smaller)', () => {
    const rows = [['1', '0', '2', '0', 'a'], ['2', '0', '3', '1', 'a']];
    const r = leanSpec({ columns, rows, numeric, hints: JSON.stringify({ ...wows, axes: { ...wows.axes, scale: 2 } }), timestamps: [] });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.metresPerUnit).toBe(7.5);
      expect(r.spec.units).toBeCloseTo(1 / 7.5, 9);
    }
  });
});
