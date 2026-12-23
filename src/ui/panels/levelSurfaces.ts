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
import type { ModelUrl } from '../../data/modelParse';
import { IMPORT_DEFAULT_LOD, LOD_TARGETS } from '../../data/simplify';
import { surfaceMapsOn } from '../../render/figureSkins';
import type { ModelLevel } from '../../render/level';
import { useLevelDetail, type LevelDetail } from '../../render/levelDetail';
import { sameLevel } from '../../session/levelRequest';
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

/** Whether two arrays hold the same values (a level's arrays read again: new arrays, maybe the same values). */
function sameValues(a: ArrayLike<number> | null | undefined, b: ArrayLike<number> | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && !(a[i] !== a[i] && b[i] !== b[i])) return false;
  return true;
}

type TexturePatch = Pick<ModelLevel, 'tileRects' | 'atlas' | 'surface' | 'showTexture'>;

/**
 * What a level read again changes on the one drawn: only its textures (atlas, surface atlas, the tiles' places)
 * where its shape and texture coordinates are the same values (they are: the surface maps file only adds maps), so
 * the renderers put them on the meshes drawn (`render/levelIndices.ts` `onlyTexturesChanged`); else all of it.
 */
export function surfacedLevel(drawn: ModelLevel, again: ModelLevel): { patch: TexturePatch } | { whole: ModelLevel } {
  const same =
    drawn.vertices.length === again.vertices.length &&
    drawn.indices.length === again.indices.length &&
    (drawn.structureIndices?.length ?? 0) === (again.structureIndices?.length ?? 0) &&
    !!drawn.atlas &&
    !!again.atlas &&
    !!drawn.tileRects === !!again.tileRects &&
    sameValues(drawn.uvs, again.uvs) &&
    sameValues(drawn.uvTiles, again.uvTiles) &&
    sameValues(drawn.uvBlend, again.uvBlend);
  if (!same) return { whole: { ...again, showTexture: drawn.showTexture && again.showTexture, showColours: drawn.showColours } };
  return {
    patch: {
      tileRects: again.tileRects,
      atlas: again.atlas,
      surface: again.surface ?? null,
      // A level drawn untextured stays so: the person's choice.
      showTexture: drawn.showTexture,
    },
  };
}

const loader = new ModelLoader();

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
  return items.find((i) => i.kind === 'level' && sameLevel(level.name, i)) ?? null;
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
    const m = await loader.load(src, LOD_TARGETS[IMPORT_DEFAULT_LOD], undefined, undefined, undefined, want ? hooks.model(want) : null);
    const now = useStore.getState().level;
    // Another level picked meanwhile: this one is not put over it.
    if (now !== level) return;
    const again = hooks.levelOf(level.name, m);
    const change = surfacedLevel(level, again);
    if ('whole' in change) useStore.getState().setLevel(change.whole);
    else useStore.getState().patchLevel(change.patch);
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
  void follow();
  return () => {
    offStore();
    offDetail();
    loader.cancel();
    hooks = null;
  };
}
