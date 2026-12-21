/**
 * Siege's operators in their own look where the R6 model pack has them (`heat3d-r6-maps models`), and the pack's
 * joints (`rig`) taken for their animation; without the pack, or with the built-in figures chosen, the operator's
 * own built figure as before.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { ALIASES, CATALOG, FIGURES } from './catalog';
import { installModelPackIndex, removeFigurePack } from './figurepack';
import type { ModelPackIndex } from './modelpack';
import { operatorModel, teamRingMesh } from './replay';
import { MESH_STRIDE } from './instances';
import { tintOf } from './tint';
import { packRigOf } from './personRig';

const rig = {
  format: 1,
  pose: 'apose',
  armed: false,
  points: { pelvis: [0, 1, 0], neck: [0, 1.5, 0], hip_l: [0, 0.97, -0.09], hip_r: [0, 0.97, 0.09], knee_l: [0, 0.52, -0.16], knee_r: [0, 0.52, 0.16] },
};

const index: ModelPackIndex = {
  version: 1,
  packs: [
    {
      game: 'r6siege',
      units: {
        ash: { tag: 'a', domain: 'person', kind: 'operator', name: 'Ash', rig },
        capitao: { tag: 'b', domain: 'person', kind: 'operator', name: 'Capitão' },
      },
    },
  ],
};

afterEach(() => removeFigurePack(CATALOG, FIGURES));

describe('Siege operators from the R6 model pack', () => {
  it("draw the pack's operator by name, accents and case aside, with its joints", () => {
    installModelPackIndex(CATALOG, index, FIGURES, ALIASES);
    const ash = operatorModel('ASH');
    expect(ash).toMatch(/@model:r6siege:ash$/);
    expect(operatorModel('Capitão')).toMatch(/@model:r6siege:capitao$/);
    expect(operatorModel('Thermite')).toBeUndefined();
    expect(packRigOf(ash!)?.points.knee_l).toEqual([0, 0.52, -0.16]);
    expect(packRigOf(operatorModel('Capitão')!)).toBeUndefined();
  });

  it('without the pack stay their built figures', () => {
    expect(operatorModel('Ash')).toBeUndefined();
  });
});

describe('team ring', () => {
  it('lies flat on the ground in the team colour, thinner when subtle', () => {
    for (const level of [1, 2] as const) {
      const m = teamRingMesh(level);
      expect(m.person).toBeFalsy();
      let inner = Infinity;
      let outer = 0;
      for (let v = 0; v < m.count; v++) {
        const o = v * MESH_STRIDE;
        expect(tintOf(m.data[o + 11]).team).toBe(true);
        expect(Math.abs(m.data[o + 1])).toBeLessThan(0.03);
        const r = Math.hypot(m.data[o], m.data[o + 2]);
        inner = Math.min(inner, r);
        outer = Math.max(outer, r);
      }
      expect(outer).toBeCloseTo(0.5, 2);
      expect(inner).toBeGreaterThan(0.3);
    }
    const width = (l: 1 | 2) => {
      const m = teamRingMesh(l);
      let inner = Infinity;
      for (let v = 0; v < m.count; v++) inner = Math.min(inner, Math.hypot(m.data[v * MESH_STRIDE], m.data[v * MESH_STRIDE + 2]));
      return 0.5 - inner;
    };
    expect(width(2)).toBeGreaterThan(width(1));
  });
});
