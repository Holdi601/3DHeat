import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CatalogItem } from '../../data/catalogIndex';
import type { LoadedModel } from '../../data/modelLoader';
import type { ModelLevel } from '../../render/level';

const loads: Array<{ surfaces: unknown; resolve: (m: LoadedModel) => void }> = [];
vi.mock('../../data/modelLoader', () => ({
  ModelLoader: class {
    atlasMax: number | undefined;
    load(_f: unknown, _t: number, _p: unknown, _o: unknown, _only: unknown, surfaces: unknown) {
      return new Promise<LoadedModel>((resolve) => loads.push({ surfaces, resolve }));
    }
    cancel() {}
  },
}));

const { followLevelSurfaces, surfacedLevel, surfacesWanted, useLevelSurfaces } = await import('./levelSurfaces');
const { useStore } = await import('../../state/store');
const { useLevelDetail } = await import('../../render/levelDetail');

function level(name: string, tag: string, n = 9): ModelLevel {
  return {
    kind: 'model',
    name,
    vertices: new Float32Array(n),
    indices: new Uint32Array(3),
    structureIndices: new Uint32Array(0),
    uvs: new Float32Array(6),
    uvTiles: null,
    tileRects: null,
    uvBlend: null,
    atlas: new Blob([tag]),
    surface: null,
    showTexture: true,
    showColours: false,
    bounds: { min: [0, 0, 0], max: [1, 1, 1] },
  } as unknown as ModelLevel;
}

const item = (over: Partial<CatalogItem> = {}): CatalogItem =>
  ({
    path: 'r6/Test.glb',
    game: 'r6',
    kind: 'level',
    name: 'Test',
    bytes: 1,
    mtime: 0,
    sha256: null,
    extractor: null,
    gameBuild: null,
    surfaces: 'r6/Test.surfaces.glb',
    ...over,
  }) as CatalogItem;

const tick = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  loads.length = 0;
  useStore.getState().setLevel(null);
  useLevelDetail.getState().set('auto');
});

describe("a level's surface maps beside it", () => {
  it('are wanted at Full detail only, with surface maps on, where the level has them', () => {
    expect(surfacesWanted('full', true, item())).toBe('r6/Test.surfaces.glb');
    expect(surfacesWanted('auto', true, item())).toBeNull();
    expect(surfacesWanted('simple', true, item())).toBeNull();
    expect(surfacesWanted('full', false, item())).toBeNull();
    expect(surfacesWanted('full', true, item({ surfaces: undefined }))).toBeNull();
    expect(surfacesWanted('full', true, null)).toBeNull();
  });

  it('change only the textures of a level of the same shape, the whole level otherwise', () => {
    const drawn = level('Test.glb', 'old');
    const again = level('Test.glb', 'new');
    const same = surfacedLevel(drawn, again);
    expect('patch' in same && same.patch.atlas).toBe(again.atlas);
    expect('patch' in same && Object.keys(same.patch)).not.toContain('vertices');
    const other = surfacedLevel({ ...drawn, showTexture: false }, level('Test.glb', 'new', 12));
    expect('whole' in other && other.whole.vertices.length).toBe(12);
    // The person's choice to draw it untextured stands.
    expect('whole' in other && other.whole.showTexture).toBe(false);
  });

  it('are read at Full with the level drawn all the while, then swapped in, and left again at Automatic', async () => {
    const stop = followLevelSurfaces({
      items: () => Promise.resolve([item()]),
      model: (path) => ({ name: path, url: `http://x/${path}` }),
      levelOf: (name, m) => ({ ...level(name, 'x'), atlas: m.atlas }) as ModelLevel,
      atlasMax: () => 8192,
    });
    try {
      const drawn = level('Test.glb', 'old');
      useStore.getState().setLevel(drawn);
      await tick();
      expect(useLevelSurfaces.getState().offered).toBe(true);
      expect(loads).toHaveLength(0);

      useLevelDetail.getState().set('full');
      await tick();
      expect(loads).toHaveLength(1);
      expect(loads[0].surfaces).toEqual({ name: 'r6/Test.surfaces.glb', url: 'http://x/r6/Test.surfaces.glb' });
      expect(useLevelSurfaces.getState().loading).toBe(true);
      // Still the level before, till the new one is read.
      expect(useStore.getState().level).toBe(drawn);

      const finer = new Blob(['finer']);
      loads[0].resolve({ atlas: finer } as unknown as LoadedModel);
      await tick();
      const now = useStore.getState().level as ModelLevel;
      expect(now.atlas).toBe(finer);
      expect(now.vertices).toBe(drawn.vertices);
      expect(useLevelSurfaces.getState()).toMatchObject({ loading: false, drawn: 'r6/Test.surfaces.glb' });

      useLevelDetail.getState().set('auto');
      await tick();
      expect(loads).toHaveLength(2);
      expect(loads[1].surfaces).toBeNull();
      loads[1].resolve({ atlas: new Blob(['plain']) } as unknown as LoadedModel);
      await tick();
      expect(useLevelSurfaces.getState().drawn).toBeNull();
    } finally {
      stop();
    }
  });

  it('are never put over another level picked while they were read', async () => {
    const stop = followLevelSurfaces({
      items: () => Promise.resolve([item()]),
      model: (path) => ({ name: path, url: `http://x/${path}` }),
      levelOf: (name, m) => ({ ...level(name, 'x'), atlas: m.atlas }) as ModelLevel,
      atlasMax: () => undefined,
    });
    try {
      useLevelDetail.getState().set('full');
      useStore.getState().setLevel(level('Test.glb', 'old'));
      await tick();
      expect(loads).toHaveLength(1);
      const other = level('Other.glb', 'other');
      useStore.getState().setLevel(other);
      loads[0].resolve({ atlas: new Blob(['finer']) } as unknown as LoadedModel);
      await tick();
      expect(useStore.getState().level).toBe(other);
    } finally {
      stop();
    }
  });
});
