import { describe, expect, it } from 'vitest';
import { emptyColumnMapping } from '../../state/types';
import type { SourcePreview } from '../../data/sourcePreview';
import { followSessionTiles, splitSpecKey, startTileHeat, stopTileHeat, tileColumns, tilePlacement, tileSplitOf, tilesPossible, useTileHeat, useTileHeatShare, type TileEngine } from './tileHeat';
import type { HeatTileSource, PyramidInfo, TileTransport } from './source';

const info: PyramidInfo = { key: 'k1', x0: 0, y0: 0, size: 100, leafLevel: 3, complete: true, estimateLevels: 0, levelMax: [], rowsCounted: 5, fraction: 1, how: 'full', error: '' };
const transport: TileTransport = { query: async () => info, read: async () => ({ tiles: [], empty: [], pending: [], deferred: [] }) };

function fakeEngine() {
  const e = { src: null as HeatTileSource | null, framed: 0 };
  const engine: TileEngine = {
    setHeatTiles: (s) => (e.src = s),
    heatTiles: () => e.src,
    invalidate: () => {},
    frameAround: () => e.framed++,
  };
  return { e, engine };
}

const preview = (rows: string[][]): SourcePreview => ({ format: 'parquet', fileName: 'a.parquet', columns: ['px', 'py', 'pz'], rows, numeric: [true, true, true], rowCount: 1, rowCountExact: true, fileBytes: 1, delimiter: ',', logicalTypes: {}, hints: null });

describe('heat from tiles', () => {
  it('puts the plane where the rows would go, per up axis and flips', () => {
    const m = { ...emptyColumnMapping(), x: 'px', y: 'py', z: 'pz' };
    m.axes = { up: 'z', flipX: false, flipY: true, flipZ: false, scale: 2 };
    const p = tilePlacement(m, preview([['1', '2', '5'], ['0', '0', '3']]));
    expect(p).toEqual({ x: 'px', y: 'py', place: { sx: 2, sz: -2, ground: 6 }, vertical: 'pz', sv: 2 });
    m.axes = { up: 'y', flipX: true, flipY: false, flipZ: false, scale: 1 };
    expect(tilePlacement(m, null)).toEqual({ x: 'px', y: 'pz', place: { sx: -1, sz: 1, ground: 0 }, vertical: 'py', sv: 1 });
    expect(tilesPossible(false, preview([]), m)).toBe(false);
    expect(tilesPossible(true, { ...preview([]), format: 'geo' }, m)).toBe(false);
    expect(tilesPossible(true, { ...preview([]), format: 'csv' }, m)).toBe(true);
    expect(tilesPossible(true, { ...preview([]), format: 'acmi' }, m)).toBe(true);
    expect(tilesPossible(true, preview([]), { ...m, z: null })).toBe(false);
    expect(tilesPossible(true, preview([]), m)).toBe(true);
  });

  it('starts, shares its key, and stops', async () => {
    const { e, engine } = fakeEngine();
    startTileHeat(engine, transport, { sx: 1, sz: 1, ground: 0 }, 'files', true);
    expect(useTileHeat.getState().on).toBe(true);
    await new Promise((r) => setTimeout(r, 300));
    expect(e.framed).toBe(1);
    expect(useTileHeatShare.getState().doc.key).toBe('k1');
    expect(useTileHeat.getState().key).toBe('k1');
    // The host's own window is not turned into a member by its own document.
    await followSessionTiles(engine, { key: 'other' }, { origin: 'http://h', token: 't' });
    expect(useTileHeat.getState().from).toBe('files');
    stopTileHeat();
    expect(e.src).toBe(null);
    expect(useTileHeat.getState().on).toBe(false);
    expect(useTileHeatShare.getState().doc).toEqual({});
  });

  it('lays the heat on the lowest row of all the files once the core says, and shares that ground', async () => {
    const { engine } = fakeEngine();
    const z: TileTransport = { ...transport, query: async () => ({ ...info, zRange: [-3, 40] }) };
    // A flipped vertical axis, scale 2: the lowest world height is the highest value's.
    const place = { sx: 1, sz: 1, ground: 7 };
    startTileHeat(engine, z, place, 'files', true, true, -2);
    await new Promise((r) => setTimeout(r, 300));
    expect(place.ground).toBe(-80);
    expect(useTileHeatShare.getState().doc.ground).toBe(-80);
    stopTileHeat();
  });

  it("follows the session host's key, and stops with it", async () => {
    const { e, engine } = fakeEngine();
    await followSessionTiles(engine, { key: 'k2', sx: 1, sz: 1, ground: 0 }, { origin: 'http://h', token: 't' });
    expect(useTileHeat.getState().from).toBe('session');
    const first = e.src;
    await followSessionTiles(engine, { key: 'k2' }, { origin: 'http://h', token: 't' });
    expect(e.src).toBe(first);
    await followSessionTiles(engine, {}, { origin: 'http://h', token: 't' });
    expect(useTileHeat.getState().on).toBe(false);
    expect(e.src).toBe(null);
  });

  it('asks for the split a difference by another column needs, and no new one while the values drawn hold its sides', () => {
    const m = { ...emptyColumnMapping(), x: 'px', y: 'py', teamId: 'team' };
    // A numeric column: by its two ranges, ends in order.
    expect(tileSplitOf('heat-difference', { kind: 'range', column: 'hp', positive: [5, 0], negative: [5, 9] }, m, null)).toEqual({ column: 'hp', group: false, values: [], ranges: [[0, 5], [5, 9]] });
    // A text column: the core's most common values first.
    const rule = { kind: 'categories' as const, column: 'weapon', positive: [0], negative: [1], labels: ['ak', 'awp'] };
    const first = tileSplitOf('heat-difference', rule, m, null)!;
    expect(first).toEqual({ column: 'weapon', group: false, values: [], ranges: [] });
    // Sides among the channels drawn: the same pyramid (the same key).
    const drawn = { spec: first, names: ['ak', 'awp', 'm4', ''] };
    expect(splitSpecKey(tileSplitOf('heat-difference', { ...rule, positive: [2], labels: ['ak', 'awp', 'm4'] }, m, drawn))).toBe(splitSpecKey(first));
    // A side's value not among them: by the sides' values (then the ones drawn), sorted.
    expect(tileSplitOf('heat-difference', { ...rule, positive: [2], labels: ['ak', 'awp', 'knife'] }, m, drawn)!.values).toEqual(['ak', 'awp', 'knife', 'm4']);
    // A load's rows name the values when the rule has no labels.
    expect(tileSplitOf('heat-difference', { kind: 'categories', column: 'weapon', positive: [1], negative: [] }, m, drawn, ['', 'knife'])!.values).toEqual(['ak', 'awp', 'knife', 'm4']);
    // By group in the modes that tell groups apart; none needed otherwise.
    expect(tileSplitOf('heat-teams', { kind: 'teams' }, m, null)).toEqual({ column: 'team', group: true, values: [], ranges: [] });
    expect(tileSplitOf('heat-simple', rule, m, null)).toBeNull();
    expect(tileSplitOf('heat-difference', { kind: 'teams' }, { ...m, teamId: null }, null)).toBeNull();
  });

  it('offers every column but the horizontal two, numbers with their span in the sample', () => {
    const p = { ...preview([['1', '2', '5', 'ak'], ['0', '0', '', 'm4'], ['3', '1', '-2', '']]), columns: ['px', 'py', 'hp', 'weapon'], numeric: [true, true, true, false] };
    expect(tileColumns(p, 'px', 'py')).toEqual([
      { name: 'hp', numeric: true, min: -2, max: 5 },
      { name: 'weapon', numeric: false, min: 0, max: 0 },
    ]);
  });
});
