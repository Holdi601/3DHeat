import { describe, expect, it } from 'vitest';
import { townLevel } from '../../tools/make-town-level.mjs';
import { plantShapes, plantStructures, plantsTextured, type PlantShape } from '../render/plants';
import { levelAtlas, plantCounts, plantsDraw, plantStructuresTextured, structureDraw } from '../render/level';
import type { ModelLevel } from '../render/level';
import { parseGlb } from './modelParse';
import { joinPlantUvs, splitPlantUvs, texturedShapes } from './plantAtlas';

const town = (o: Parameters<typeof townLevel>[0] = {}) => {
  const b = townLevel({ houses: 16, trees: 20, fences: 8, size: 200, ...o });
  return parseGlb(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
};

describe('placed models drawn as structures (a synthetic town)', () => {
  it('a kind with drawAs "structure" is a structure kind, after the plants', () => {
    const raw = town();
    const p = raw.plants!;
    expect(p.kinds.map((k) => k.name)).toEqual(['tree', 'house', 'fence']);
    expect(p.kinds.map((k) => !!k.structure)).toEqual([false, true, true]);
    expect(p.firstStructure).toBe(1);
    expect(plantStructures(p)).toBe(true);
    expect(p.count).toBe(16 + 20 + 8);
    // The houses keep the game's own switch distances and all three shapes.
    expect(p.kinds[1].lods.length).toBe(3);
    expect(p.kinds[1].lodDistances).toEqual([90, 260]);
    // Never melted into the level: the level is the ground and the hall.
    expect([...new Set(raw.parts.map((q) => q.name))].sort()).toEqual(['ground:town-test', 'structure:town-test hall']);
    expect(plantCounts(p)).toEqual({ plants: 20, plantKinds: 1, structures: 24, structureKinds: 2 });
  });

  it('lodSource "simplified": the coarser shapes are the extractor\'s, so Full keeps the finest (madeLods)', () => {
    expect(town().plants!.kinds[1].madeLods).toBeUndefined();
    const p = town({ simplifiedHouses: true }).plants!;
    expect(p.kinds[1].madeLods).toBe(true);
    expect(p.kinds[1].lodDistances).toEqual([90, 260]);
    expect(p.kinds[0].madeLods).toBeUndefined();
  });

  it('every primitive of a shape, not just the first; its glass last', () => {
    const p = town().plants!;
    const [near, mid, far] = p.kinds[1].lods;
    // Walls (4 sides), floor (6), roof (2 slopes + 2 gables), windows (2 a side a storey, 2 sides, 2 storeys).
    const tri = (s: PlantShape) => s.indices.length / 3;
    expect(tri(near)).toBe(4 * 2 + 6 * 2 + (2 * 2 + 2) + 8 * 2);
    expect(near.glass).toBe(8 * 2 * 3);
    expect(tri(mid)).toBe(4 * 2 + (2 * 2 + 2));
    expect(mid.glass).toBeUndefined();
    expect(tri(far)).toBe(12);
    // The glass's corners are the last ones: every glass index points past the solid parts' corners.
    const solidCorners = Math.max(...near.indices.subarray(0, near.indices.length - near.glass!)) + 1;
    expect(Math.min(...near.indices.subarray(near.indices.length - near.glass!))).toBeGreaterThanOrEqual(solidCorners);
    // Colours by material: the roof red, the floor grey.
    const reds = [];
    for (let v = 0; v < near.colours.length / 3; v++) if (near.colours[v * 3] > 0.5 && near.colours[v * 3 + 1] < 0.25) reds.push(v);
    expect(reds.length).toBe(14);
    // The spans: solid, then glass apart.
    const s = plantShapes(p);
    const at = s.kindAt[1] * 3;
    expect([s.spans[at + 1], s.spans[at + 2]]).toEqual([near.indices.length - near.glass!, near.glass]);
  });

  it('textured shapes: UVs for the walls and leaf cards, none for the rest; the leaves cut out', () => {
    const raw = town();
    const p = raw.plants!;
    const tree = p.kinds[0].lods[0];
    const house = p.kinds[1].lods[0];
    expect(tree.uvs).toBeDefined();
    expect(house.uvs).toBeDefined();
    expect(p.kinds[1].lods[2].uvs).toBeUndefined();
    expect(p.kinds[2].lods[0].uvs).toBeUndefined();
    // The trunk's corners have no image (-1), the cards' have the leaves' (image 1).
    const images = [...new Set(tree.imageOf!)].sort();
    expect(images).toEqual([-1, 1]);
    expect([...new Set(house.imageOf!)].sort()).toEqual([-1, 0]);
    // Walls repeat (UVs past 1).
    expect(Math.max(...house.uvs!)).toBeGreaterThan(1.5);
    // The images go to the atlas though the level's own ground has none of them.
    expect(raw.images?.length).toBe(2);
    expect(raw.images![1].cutoff).toBe(0.5);
    expect(raw.images![0].cutoff).toBeUndefined();
    expect(plantsTextured(p)).toBe(true);
  });

  it('the atlas: the shapes\' UVs after the level\'s, then back as atlas UVs and tiles', () => {
    const p = town().plants!;
    const shapes = texturedShapes(p);
    expect(shapes.length).toBe(4);
    const levelUvs = new Float32Array([0, 0, 1, 1]);
    const levelImages = new Int16Array([0, 0]);
    const joined = joinPlantUvs(levelUvs, levelImages, p)!;
    const n = shapes.reduce((a, s) => a + s.imageOf!.length, 0);
    expect(joined.level).toBe(2);
    expect(joined.imageOf.length).toBe(2 + n);
    expect([...joined.uvs.subarray(0, 4)]).toEqual([0, 0, 1, 1]);
    // What an atlas makes of it: halved UVs, tile 2 on the shapes' corners.
    const built = { uvs: joined.uvs.map((u) => u / 2), uvTiles: new Uint16Array(2 + n).fill(2, 2), tileRects: new Float32Array(12) };
    const level = splitPlantUvs(built, joined, p);
    expect([...level.uvs!]).toEqual([0, 0, 0.5, 0.5]);
    expect([...level.uvTiles!]).toEqual([0, 0]);
    for (const s of shapes) {
      expect(s.imageOf).toBeUndefined();
      expect(s.tiles!.every((t) => t === 2)).toBe(true);
    }
    expect(p.tileRects).toBe(built.tileRects);
  });

  it('no atlas (an image that will not decode): the shapes lose their UVs and are drawn plain', () => {
    const p = town().plants!;
    const joined = joinPlantUvs(null, null, p)!;
    expect(joined.level).toBe(0);
    expect(splitPlantUvs(null, joined, p)).toEqual({ uvs: null, uvTiles: null });
    expect(texturedShapes(p)).toEqual([]);
    expect(plantsTextured(p)).toBe(false);
  });

  it('a level whose only structures are placed ones still shows structures, textured from the atlas', () => {
    const p = town().plants!;
    const joined = joinPlantUvs(null, null, p)!;
    splitPlantUvs({ uvs: joined.uvs, uvTiles: null, tileRects: null }, joined, p);
    expect(plantStructuresTextured(p)).toBe(true);
    // A model level with an atlas but no UVs of its own and no structure triangles: the atlas is the plants'.
    const atlas = new Blob([new Uint8Array(4)]);
    const level = { kind: 'model', atlas, uvs: null, plants: p, structureTexture: true } as unknown as ModelLevel;
    expect(levelAtlas(level)).toBe(atlas);
    const st = structureDraw(level);
    expect(st.showFaces).toBe(true);
    expect(st.textured).toBe(true);
    // Its edges are built when shown (`plantEdges.ts`).
    expect(st.showWire).toBe(true);
    expect(structureDraw({ ...level, showStructureWire: false }).showWire).toBe(false);
    expect(plantsDraw(level, st)).toEqual({ show: true, colour: true, texture: true });
    // Without any placed kind drawn as a structure and nothing else: no structures to show.
    const bare = { kind: 'model', atlas: null, uvs: null, plants: null } as unknown as ModelLevel;
    expect(structureDraw(bare).showFaces).toBe(false);
    expect(levelAtlas(bare)).toBeNull();
  });
});
