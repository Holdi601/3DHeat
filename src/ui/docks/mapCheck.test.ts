import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { levelBox, mapCheck } from './mapCheck';

const bounds = (x0: number, z0: number, x1: number, z1: number) => ({ minX: x0, minY: 0, minZ: z0, maxX: x1, maxY: 1, maxZ: z1 });
const box = { minX: 0, maxX: 1000, minZ: 0, maxZ: 1000 };

describe('Map check, first version (R3-14)', () => {
  it('says the data lies on the level at about its size', () => {
    const px = new Float32Array([100, 500, 900, 400]);
    const pz = new Float32Array([100, 500, 900, 600]);
    const c = mapCheck(px, pz, 4, bounds(100, 100, 900, 900), box);
    expect(c.inside).toBe(1);
    expect(c.verdict).toEqual({ inside: 'ok', scale: 'ok' });
  });
  it('finds data in centimetres over a level in metres', () => {
    const px = new Float32Array([10_000, 90_000]);
    const pz = new Float32Array([10_000, 90_000]);
    const c = mapCheck(px, pz, 2, bounds(10_000, 10_000, 90_000, 90_000), box);
    expect(c.verdict).toEqual({ inside: 'bad', scale: 'big' });
  });
  it('says both sizes in metres, whatever the data counts in (a CS2 map of 4,000 units is about 100 m)', () => {
    const c = mapCheck(new Float32Array([0, 3000]), new Float32Array([0, 4000]), 2, bounds(0, 0, 3000, 4000), { minX: 0, maxX: 6000, minZ: 0, maxZ: 8000 }, 40);
    expect(c.spans).toEqual({ data: 125, level: 250 });
    expect(c.ratio).toBe(0.5);
    // The panel hands the data's own unit over.
    expect(readFileSync('src/ui/docks/MapCheckPanel.tsx', 'utf8')).toMatch(/mapCheck\([^;]*gameUnitsPerMetreOf\(d\)\)/);
  });
  it('says nothing to check without a level', () => {
    const c = mapCheck(new Float32Array(1), new Float32Array(1), 1, bounds(0, 0, 1, 1), null);
    expect(c).toMatchObject({ level: false, inside: null });
  });
  it("reads a map picture's box from its anchors", () => {
    const l = {
      kind: 'image',
      width: 100,
      height: 50,
      anchors: [
        { px: 0, py: 0, worldX: -500, worldZ: 250 },
        { px: 100, py: 50, worldX: 500, worldZ: -250 },
      ],
    };
    expect(levelBox(l as never)).toEqual({ minX: -500, maxX: 500, minZ: -250, maxZ: 250 });
  });
});
