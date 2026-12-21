import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '../../state/store';
import type { ModelLevel } from '../../render/level';
import { applyBuildings, buildingsLook, WIRE_OFF_ABOVE_TRIANGLES } from './buildings';

const levelOf = (structureTriangles: number) => ({ kind: 'model', structureColours: true, structureTriangles }) as unknown as ModelLevel;

describe('how buildings are drawn in the match and in the heat views', () => {
  afterEach(() => useStore.setState({ level: null }));

  it('is solid in their own colours for the match, whatever their number', () => {
    expect(buildingsLook(true)).toEqual(buildingsLook(true, true));
    expect(buildingsLook(true).structureTexture).toBe(true);
  });

  it('draws no edges over a see-through level with very many structures (they ran together into cyan blocks)', () => {
    for (const [n, wire] of [
      [1000, true],
      [WIRE_OFF_ABOVE_TRIANGLES + 1, false],
    ] as const) {
      useStore.setState({ level: levelOf(n) });
      applyBuildings(false);
      expect((useStore.getState().level as ModelLevel).showStructureWire, `${n} triangles`).toBe(wire);
    }
  });
});
