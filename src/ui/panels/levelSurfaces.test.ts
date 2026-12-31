import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CatalogItem } from '../../data/catalogIndex';
import type { LoadedModel } from '../../data/modelLoader';
import type { ModelLevel } from '../../render/level';

const loads: Array<{ surfaces: unknown; sameShapeAs: unknown; resolve: (m: LoadedModel) => void }> = [];
vi.mock('../../data/modelLoader', () => ({
  ModelLoader: class {
    atlasMax: number | undefined;
    load(_f: unknown, _t: number, _p: unknown, _o: unknown, _only: unknown, surfaces: unknown, sameShapeAs: unknown) {
      return new Promise<LoadedModel>((resolve) => loads.push({ surfaces, sameShapeAs, resolve }));
    }
    cancel() {}
  },
}));

const { followLevelSurfaces, surfacedLevel, surfacesWanted, useLevelSurfaces } = await import('./levelSurfaces');
const { useStore } = await import('../../state/store');
const { notePickedLevel } = await import('../../state/catalogSelection');
const { useLevelDetail } = await import('../../render/levelDetail');
const { rememberShape } = await import('../../data/shapeHash');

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

  it('change only the textures of a level of the same shape, the whole level otherwise', async () => {
    const drawn = level('Test.glb', 'old');
    const again = level('Test.glb', 'new');
    const same = await surfacedLevel({ ...drawn, showTexture: false }, again);
    expect(same?.atlas).toBe(again.atlas);
    expect(Object.keys(same!)).not.toContain('vertices');
    // The person's choice to draw it untextured stands.
    expect(same?.showTexture).toBe(false);
    expect(await surfacedLevel(drawn, level('Test.glb', 'new', 12))).toBeNull();
    const moved = level('Test.glb', 'new');
    moved.uvs![4] = 0.5;
    expect(await surfacedLevel(drawn, moved)).toBeNull();
  });

  it("compare a big level a chunk at a time, the page's thread free between", async () => {
    const n = (1 << 21) + 5;
    const drawn = { ...level('Test.glb', 'old'), uvs: new Float32Array(n) };
    const again = { ...level('Test.glb', 'new'), uvs: new Float32Array(n) };
    let between = false;
    setTimeout(() => (between = true), 0);
    const patch = await surfacedLevel(drawn, again);
    expect(patch).not.toBeNull();
    expect(between).toBe(true);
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
      loads[0].resolve({ ...level('Test.glb', 'x'), atlas: finer } as unknown as LoadedModel);
      await tick();
      const now = useStore.getState().level as ModelLevel;
      expect(now.atlas).toBe(finer);
      expect(now.vertices).toBe(drawn.vertices);
      expect(useLevelSurfaces.getState()).toMatchObject({ loading: false, drawn: 'r6/Test.surfaces.glb' });

      useLevelDetail.getState().set('auto');
      await tick();
      expect(loads).toHaveLength(2);
      expect(loads[1].surfaces).toBeNull();
      loads[1].resolve({ ...level('Test.glb', 'x'), atlas: new Blob(['plain']) } as unknown as LoadedModel);
      await tick();
      expect(useLevelSurfaces.getState().drawn).toBeNull();
    } finally {
      stop();
    }
  });

  it("ask for the textures alone where the drawn level's shape is known, and put them on without its geometry", async () => {
    const stop = followLevelSurfaces({
      items: () => Promise.resolve([item()]),
      model: (path) => ({ name: path, url: `http://x/${path}` }),
      levelOf: () => {
        throw new Error('the whole level is never swapped for textures alone');
      },
      atlasMax: () => 8192,
    });
    try {
      const drawn = level('Test.glb', 'old');
      rememberShape(drawn.vertices, 'shape-1');
      useStore.getState().setLevel(drawn);
      useLevelDetail.getState().set('full');
      await tick();
      expect(loads).toHaveLength(1);
      expect(loads[0].sameShapeAs).toBe('shape-1');
      const finer = new Blob(['finer']);
      const rects = new Float32Array(4);
      // The worker found the same shape: empty geometry, the textures as made.
      loads[0].resolve({ sameShape: true, shape: 'shape-1', vertices: new Float32Array(0), indices: new Uint32Array(0), atlas: finer, surface: null, tileRects: rects } as unknown as LoadedModel);
      await tick();
      const now = useStore.getState().level as ModelLevel;
      expect(now.atlas).toBe(finer);
      expect(now.tileRects).toBe(rects);
      expect(now.vertices).toBe(drawn.vertices);
      expect(now.indices).toBe(drawn.indices);
      expect(useLevelSurfaces.getState()).toMatchObject({ loading: false, drawn: 'r6/Test.surfaces.glb' });
    } finally {
      stop();
    }
  });

  it("are the drawn map's own where two games have one of the same name", async () => {
    const [one, two] = [item({ game: 'one', path: 'one/Test.glb', surfaces: 'one/Test.surfaces.glb' }), item({ game: 'two', path: 'two/Test.glb', surfaces: 'two/Test.surfaces.glb' })];
    const stop = followLevelSurfaces({
      items: () => Promise.resolve([one, two]),
      model: (path) => ({ name: path, url: `http://x/${path}` }),
      levelOf: (name) => level(name, 'x'),
      atlasMax: () => undefined,
    });
    try {
      useLevelDetail.getState().set('full');
      useStore.getState().setLevel(level('Test.glb', 'old'));
      await tick();
      // Not known yet which it is: nothing of the other's is put on it.
      expect(loads).toHaveLength(0);
      notePickedLevel(two);
      await tick();
      expect(loads.map((l) => l.surfaces)).toEqual([{ name: 'two/Test.surfaces.glb', url: 'http://x/two/Test.surfaces.glb' }]);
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
