/**
 * A level's surface maps (`<Level>.surfaces.glb` beside it in the levels folder, any game: its materials' normal
 * and metal/roughness maps and its large surfaces' finer colour, `data/catalogIndex.ts` `CatalogItem.surfaces`),
 * read only at Level detail: Full, so Automatic and Simplified stay as light as the level alone.
 *
 * Read again in the model worker with the level, the level before drawn all the while; then swapped in: its
 * textures only where the shape is the same (it is: the file only adds maps), else the whole level. Leaving
 * Full reads the level alone again, the same way. Not when surface maps are off (`figureSkins.ts`
 * `surfaceMapsOn`, a machine with little memory).
 */

import { create } from 'zustand';
import type { CatalogItem } from '../../data/catalogIndex';
import { ModelLoader, type LoadedModel } from '../../data/modelLoader';
import { shapeOf } from '../../data/shapeHash';
import type { ModelUrl } from '../../data/modelParse';
import { IMPORT_DEFAULT_LOD, LOD_TARGETS } from '../../data/simplify';
import { surfaceMapsOn } from '../../render/figureSkins';
import type { ModelLevel } from '../../render/level';
import { retiledPlants, type LevelPlants } from '../../render/plants';
import { useLevelDetail, type LevelDetail } from '../../render/levelDetail';
import { sameLevel } from '../../session/levelRequest';
import { currentLevelId, subscribeCatalogSelection } from '../../state/catalogSelection';
import { useStore } from '../../state/store';

interface LevelSurfacesState {
  /** The level's surface maps being read (the level stays drawn meanwhile). */
  loading: boolean;
  /** The surface maps file the drawn level was read with, by path; null for the level alone. */
  drawn: string | null;
  /** The drawn level has surface maps beside it: Level detail is offered for it. */
  offered: boolean;
}

export const useLevelSurfaces = create<LevelSurfacesState>(() => ({
  loading: false,
  drawn: null,
  offered: false,
}));

/** The surface maps file a level should be read with now: its item's, at Full detail with surface maps on. */
export function surfacesWanted(detail: LevelDetail, mapsOn: boolean, item: Pick<CatalogItem, 'surfaces'> | null | undefined): string | null {
  return detail === 'full' && mapsOn && item?.surfaces ? item.surfaces : null;
}

/** Values compared between two pauses: a few milliseconds of the page's thread. */
const COMPARE_CHUNK = 1 << 20;

const pause = () => new Promise<void>((r) => setTimeout(r, 0));

/**
 * Whether two arrays hold the same values (a level's arrays read again: new arrays, maybe the same values). A
 * level's run to tens of millions: compared a chunk at a time with a pause between, so no frame waits on it.
 */
async function sameValues(a: ArrayLike<number> | null | undefined, b: ArrayLike<number> | null | undefined): Promise<boolean> {
  if (!a || !b) return !a && !b;
  if (a.length !== b.length) return false;
  for (let start = 0; start < a.length; start += COMPARE_CHUNK) {
    if (start > 0) await pause();
    const end = Math.min(a.length, start + COMPARE_CHUNK);
    for (let i = start; i < end; i++) if (a[i] !== b[i] && !(a[i] !== a[i] && b[i] !== b[i])) return false;
  }
  return true;
}

type TexturePatch = Pick<ModelLevel, 'tileRects' | 'atlas' | 'surface' | 'showTexture' | 'plants'>;

/** What of a level read again `surfacedLevel` looks at: its shape's sizes, its texture coordinates and textures. */
export type LevelReadAgain = Pick<ModelLevel, 'vertices' | 'indices' | 'structureIndices' | 'uvs' | 'uvTiles' | 'uvBlend' | 'tileRects' | 'atlas' | 'surface' | 'plants'>;

/** Whether a level's placed things read again are the same shapes at the same places, with the same texture coordinates. */
async function samePlaced(a: LevelPlants | null | undefined, b: LevelPlants | null | undefined): Promise<boolean> {
  if (!a || !b) return !a && !b;
  if (a.kinds.length !== b.kinds.length || !!a.tileRects !== !!b.tileRects || !(await sameValues(a.instances, b.instances))) return false;
  for (let k = 0; k < a.kinds.length; k++) {
    const [x, y] = [a.kinds[k].lods, b.kinds[k].lods];
    if (x.length !== y.length) return false;
    for (let i = 0; i < x.length; i++) {
      if (x[i].vertices.length !== y[i].vertices.length || x[i].indices.length !== y[i].indices.length) return false;
      if (!(await sameValues(x[i].uvs, y[i].uvs)) || !(await sameValues(x[i].tiles, y[i].tiles))) return false;
    }
  }
  return true;
}

/**
 * What a level read again changes on the one drawn: only its textures (atlas, surface atlas, the tiles' places)
 * where its shape and texture coordinates are the same values (they are: the surface maps file only adds maps, and
 * a vertex's UV does not move with its image's cell, `data/atlas.ts` `planTiling`), so the renderers put them on
 * the meshes drawn (`render/levelIndices.ts` `onlyTexturesChanged`); null where the whole level must be swapped.
 */
export async function surfacedLevel(drawn: ModelLevel, again: LevelReadAgain): Promise<TexturePatch | null> {
  const same =
    drawn.vertices.length === again.vertices.length &&
    drawn.indices.length === again.indices.length &&
    (drawn.structureIndices?.length ?? 0) === (again.structureIndices?.length ?? 0) &&
    !!drawn.atlas &&
    !!again.atlas &&
    !!drawn.tileRects === !!again.tileRects &&
    (await sameValues(drawn.uvTiles, again.uvTiles)) &&
    (await sameValues(drawn.uvBlend, again.uvBlend)) &&
    (await sameValues(drawn.uvs, again.uvs)) &&
    (await samePlaced(drawn.plants, again.plants));
  if (!same) return null;
  return {
    tileRects: again.tileRects,
    atlas: again.atlas,
    surface: again.surface ?? null,
    // A level drawn untextured stays so: the person's choice.
    showTexture: drawn.showTexture,
    ...(drawn.plants?.tileRects ? { plants: retiledPlants(drawn.plants, again.plants?.tileRects) } : {}),
  };
}

const loader = new ModelLoader({ id: 'surfaces', kind: 'surfaces' });

interface Hooks {
  items: () => Promise<CatalogItem[]>;
  model: (path: string) => ModelUrl;
  levelOf: (name: string, m: LoadedModel) => ModelLevel;
  atlasMax: () => number | undefined;
}

let hooks: Hooks | null = null;
let asked = '';

/** The drawn level's levels-folder item, or null (a level from elsewhere: a picked file, the library's own). */
async function itemOf(level: ModelLevel): Promise<CatalogItem | null> {
  const items = await hooks!.items().catch(() => [] as CatalogItem[]);
  const named = items.filter((i) => i.kind === 'level' && sameLevel(level.name, i));
  // Two games may have a map of one name: then only the one known to be on screen.
  return named.length > 1 ? (named.find((i) => i.path === currentLevelId()) ?? null) : (named[0] ?? null);
}

async function follow(): Promise<void> {
  const level = useStore.getState().level;
  if (!hooks || level?.kind !== 'model' || level.terrain) return;
  const item = await itemOf(level);
  if (useStore.getState().level !== level) return;
  if (useLevelSurfaces.getState().offered !== !!item?.surfaces) useLevelSurfaces.setState({ offered: !!item?.surfaces });
  if (!item?.surfaces) return;
  const want = surfacesWanted(useLevelDetail.getState().detail, surfaceMapsOn(), item);
  const drawn = useLevelSurfaces.getState().drawn;
  const key = `${item.path}|${want ?? ''}`;
  if (want === drawn || key === asked) return;
  asked = key;
  useLevelSurfaces.setState({ loading: true });
  try {
    loader.atlasMax = hooks.atlasMax();
    const src = hooks.model(item.path);
    // The drawn level's shape: where the level read again has the same, the worker sends its textures alone, so no
    // frame receives, compares or frees the geometry drawn already (`data/shapeHash.ts`).
    const shape = level.atlas ? shapeOf(level.vertices) : undefined;
    const m = await loader.load(src, LOD_TARGETS[IMPORT_DEFAULT_LOD], undefined, undefined, undefined, want ? hooks.model(want) : null, shape);
    const now = useStore.getState().level;
    // Another level picked meanwhile: this one is not put over it.
    if (now !== level) return;
    if (m.sameShape) {
      // Its textures only; without an atlas (it could not be packed) the level stays as it is drawn.
      if (m.atlas) useStore.getState().patchLevel({ tileRects: m.tileRects ?? null, atlas: m.atlas, surface: m.surface ?? null, showTexture: level.showTexture, ...(level.plants?.tileRects ? { plants: retiledPlants(level.plants, m.plantTileRects) } : {}) });
      useLevelSurfaces.setState({ drawn: want });
      return;
    }
    const patch = await surfacedLevel(level, {
      vertices: m.vertices,
      indices: m.indices,
      structureIndices: m.structureIndices,
      uvs: m.uvs,
      uvTiles: m.uvTiles ?? null,
      uvBlend: m.uvBlend ?? null,
      tileRects: m.tileRects ?? null,
      atlas: m.atlas,
      surface: m.surface ?? null,
      plants: m.plants ?? null,
    });
    if (useStore.getState().level !== level) return;
    if (patch) useStore.getState().patchLevel(patch);
    else {
      // Another shape: the whole level, as the person had it drawn.
      const again = hooks.levelOf(level.name, m);
      useStore.getState().setLevel({ ...again, showTexture: level.showTexture && again.showTexture, showColours: level.showColours });
    }
    useLevelSurfaces.setState({ drawn: want });
  } catch (e) {
    // Cancelled by a later change, or the file unreadable: the level stays as it is drawn.
    if (!/cancel/i.test(e instanceof Error ? e.message : '')) console.warn('3DHeat: surface maps', want, 'not read:', e);
  } finally {
    if (asked === key) {
      asked = '';
      useLevelSurfaces.setState({ loading: false });
    }
  }
}

/** Starts following the drawn level and Level detail; returns the stop. */
export function followLevelSurfaces(h: Hooks): () => void {
  hooks = h;
  let lastLevel = useStore.getState().level;
  const offStore = useStore.subscribe((s) => {
    if (s.level === lastLevel) return;
    const before = lastLevel;
    lastLevel = s.level;
    // A new level (not this module's own swap of the same one): read as it came, alone.
    if (!before || !s.level || before.name !== s.level.name) {
      loader.cancel();
      asked = '';
      useLevelSurfaces.setState({
        drawn: null,
        loading: false,
        offered: false,
      });
    }
    void follow();
  });
  const offDetail = useLevelDetail.subscribe(() => void follow());
  // Which of the folder's levels it is, is noted once it is on screen.
  const offPicked = subscribeCatalogSelection(() => void follow());
  void follow();
  return () => {
    offStore();
    offDetail();
    offPicked();
    loader.cancel();
    hooks = null;
  };
}
