import { describe, expect, it } from 'vitest';
import { deriveFrom, deriveHeights, heightsOnly, rootOf, rowsOf, sameData } from './lineage';
import type { Dataset } from './types';

const ds = (name: string): Dataset => ({ name, count: 4, px: new Float32Array(4), pz: new Float32Array(4) }) as unknown as Dataset;

describe('dataset lineage', () => {
  it("keeps the ground fit's dataset on its rows: only its heights are new", () => {
    const loaded = ds('a');
    const fitted = { ...loaded, py: new Float32Array(4) } as Dataset;
    deriveHeights(fitted, loaded);
    expect(rowsOf(fitted)).toBe(loaded);
    expect(rowsOf(loaded)).toBe(loaded);
    expect(rootOf(fitted)).toBe(loaded);
    expect(sameData(loaded, fitted)).toBe(true);
    expect(heightsOnly(loaded, fitted)).toBe(true);
    // Fitted again: still the loaded rows.
    const again = { ...fitted } as Dataset;
    deriveHeights(again, fitted);
    expect(rowsOf(again)).toBe(loaded);
    expect(heightsOnly(fitted, again)).toBe(true);
  });

  it('counts any other derived dataset as new rows', () => {
    const loaded = ds('b');
    const overlay = ds('overlay');
    deriveFrom(overlay, loaded);
    expect(rowsOf(overlay)).toBe(overlay);
    expect(heightsOnly(loaded, overlay)).toBe(false);
    expect(heightsOnly(null, loaded)).toBe(false);
    expect(heightsOnly(loaded, loaded)).toBe(false);
  });
});
