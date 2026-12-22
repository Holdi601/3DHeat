import { describe, expect, it } from 'vitest';
import type { LoadedModel } from '../../data/modelLoader';
import { structureDraw } from '../../render/level';
import { modelLevelFrom } from './LevelPanel';

const model = (structureTriangles: number) =>
  ({
    // Three corners, position and normal each: a triangle of 1 unit sides in a level 1 unit across.
    vertices: Float32Array.from([0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0]),
    colours: null,
    uvs: null,
    atlas: null,
    indices: new Uint32Array([0, 1, 2]),
    structureIndices: new Uint32Array([0, 1, 2]),
    structureEdges: new Uint32Array([0, 1]),
    structureTriangles,
    triangles: 1,
    partNames: [],
    partClasses: [],
    partReasons: [],
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: 1, maxY: 1, maxZ: 1 },
    groundBand: { minY: 0, maxY: 1 },
  }) as unknown as LoadedModel;

describe('the first look of a level without colours of its own', () => {
  it('is a quiet grey without edges where there are very many walls, so people and heat stand out (Siege, Deadlock: cyan over everything)', () => {
    const l = modelLevelFrom('rooms', model(1_000_000));
    const d = structureDraw(l);
    expect(d.showWire).toBe(false);
    expect(l.groundWireOpacity).toBe(0);
    expect(d.faceOpacity).toBeLessThanOrEqual(0.25);
    expect(Math.max(...d.tint) - Math.min(...d.tint)).toBeLessThan(0.2);
  });

  it('keeps the edges and the cyan of a level of a few boxes', () => {
    const l = modelLevelFrom('boxes', model(1000));
    expect(structureDraw(l).showWire).toBe(true);
    expect(l.groundWireOpacity).toBeGreaterThan(0);
    expect(structureDraw(l).tint[2] - structureDraw(l).tint[0]).toBeGreaterThan(0.5);
  });
});
