import { afterEach, describe, expect, it } from 'vitest';
import type { Dataset } from '../state/types';
import { CUBE_STRIDE } from '../data/tracks';
import { ALIASES, CATALOG, FIGURES } from './catalog';
import { installModelPackIndex, removeFigurePack } from './figurepack';
import type { ModelPackIndex } from './modelpack';
import { packIndexUnit, type PackFileEntry } from './packIndexFiles';
import { movingFigure } from './personRig';
import { FigureReplay } from './replay';

/** A made-up pack: a gunner kneeling at a launcher, who walks as the pack's rifleman. */
const files: Record<string, PackFileEntry> = {
  'Kneeling Gunner': { file: 'a.glb', domain: 'person', type: 'soldier', kind: 'infantry', movingAs: 'Walker' },
  Walker: { file: 'b.glb', domain: 'person', type: 'soldier', kind: 'infantry' },
  Lost: { file: 'c.glb', domain: 'person', type: 'soldier', kind: 'infantry', movingAs: 'no such unit' },
  Truck: { file: 'd.glb', domain: 'ground', type: 'truck', movingAs: 'Walker' },
};

function install(): void {
  const units = Object.fromEntries(Object.entries(files).map(([id, e]) => [id.toLowerCase(), { tag: id, ...packIndexUnit(e) }]));
  installModelPackIndex(CATALOG, { version: 1, packs: [{ game: 'dcs', units }] } as ModelPackIndex, FIGURES, ALIASES);
}

afterEach(() => removeFigurePack(CATALOG, FIGURES));

describe('a pack person with no joints (`movingAs`)', () => {
  it('names the figure of the same pack to walk as; none for an unknown one or a vehicle', () => {
    expect(packIndexUnit(files['Kneeling Gunner']).movingAs).toBe('Walker');
    expect(packIndexUnit(files.Truck).movingAs).toBeUndefined();
    install();
    expect(movingFigure(ALIASES['kneeling gunner'])).toBe(ALIASES.walker);
    expect(movingFigure(ALIASES.lost)).toBeUndefined();
    expect(movingFigure(ALIASES.walker)).toBeUndefined();
  });

  it('is drawn as it while on the move and as itself a second after', () => {
    install();
    const n = 81;
    const d = {
      count: n,
      time: Float64Array.from({ length: n }, (_, i) => i / 4),
      px: Float32Array.from({ length: n }, (_, i) => 50 + 1.4 * Math.max(0, Math.min(5, i / 4 - 5))),
      py: new Float32Array(n),
      pz: new Float32Array(n),
      personId: new Uint32Array(n),
      personLabels: ['a'],
      timeSorted: true,
      attrs: [{ name: 'Unit', kind: 'category', data: new Uint32Array(n), min: 0, max: 0, categories: ['Kneeling Gunner'] }],
    } as unknown as Dataset;
    const fr = new FigureReplay();
    const cubes = new Float32Array(CUBE_STRIDE);
    const at = (t: number) => {
      const row = Math.min(n - 1, Math.floor(t * 4));
      cubes[0] = d.px[row];
      fr.build(d, cubes, 1, Int32Array.of(row), { scale: 1, unknown: 'soldier', time: t });
      return fr.kindsDrawn[0];
    };
    const own = ALIASES['kneeling gunner'];
    const walker = ALIASES.walker;
    expect(at(2)).toBe(own);
    expect(at(7)).toBe(walker);
    expect(at(12)).toBe(own);
    // Jumped back to the same moment: the same figure.
    expect(at(7)).toBe(walker);
  });
});
