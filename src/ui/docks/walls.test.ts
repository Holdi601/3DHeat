import { describe, expect, it } from 'vitest';
import type { ModelLevel } from '../../render/level';
import { hasBuildings, nextWalls, wallsOf, wallsPatch } from './walls';

const level = (p: Partial<ModelLevel>) => ({ kind: 'model', opacity: 1, structureIndices: new Uint32Array(3), structureEdges: new Uint32Array(2), ...p }) as unknown as ModelLevel;
const press = (l: ModelLevel): ModelLevel => ({ ...l, ...wallsPatch(l, nextWalls(l)) });

describe('how solid the map is', () => {
  it('goes from solid to glass to lines and back to the very look it had', () => {
    const solid = level({ structureOpacity: 0.85, showStructureWire: false, showStructureFaces: true });
    const glass = press(solid);
    const lines = press(glass);
    const again = press(lines);
    expect([solid, glass, lines, again].map(wallsOf)).toEqual(['solid', 'glass', 'lines', 'solid']);
    expect(lines).toMatchObject({ showStructureFaces: false, showStructureWire: true });
    expect(again).toMatchObject({ structureOpacity: 0.85, showStructureWire: false, showStructureFaces: true });
  });

  it('starts from glass on a map that is drawn as glass, and makes it solid', () => {
    const shell = level({ structureOpacity: 0.25 });
    expect(wallsOf(shell)).toBe('glass');
    const solid = press(press(shell));
    expect(wallsOf(solid)).toBe('solid');
    expect(solid.structureOpacity).toBe(1);
  });

  it('has no lines to show without edges', () => {
    const l = press(level({ structureOpacity: 1, structureEdges: undefined }));
    expect(wallsOf(l)).toBe('glass');
    expect(wallsOf(press(l))).toBe('solid');
  });

  it('has buildings when they are all placed kinds drawn as structures (cells with detail steps)', () => {
    const cells = level({ structureIndices: undefined, structureEdges: undefined, structureOpacity: 1, plants: { kinds: [{}], firstStructure: 0 } as unknown as ModelLevel['plants'] });
    expect(hasBuildings(cells)).toBe(true);
    // Their edges are built when first shown (`plantEdges.ts`): lines as any other building.
    const steps = [press(cells), press(press(cells)), press(press(press(cells)))];
    expect(steps.map(wallsOf)).toEqual(['glass', 'lines', 'solid']);
    expect(steps[1]).toMatchObject({ showStructureFaces: false, showStructureWire: true });
  });

  it('is the ground on a map without buildings', () => {
    const ground = level({ structureIndices: undefined, structureEdges: undefined, groundWireOpacity: 0.3 });
    const steps = [ground, press(ground), press(press(ground)), press(press(press(ground)))];
    expect(steps.map(wallsOf)).toEqual(['solid', 'glass', 'lines', 'solid']);
    expect(steps[3]).toMatchObject({ opacity: 1, groundWireOpacity: 0.3 });
  });
});
