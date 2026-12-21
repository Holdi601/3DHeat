/**
 * A level the host shared, made the level by itself once its files are here
 * and checked (`assets.ts`): its layouts first, its tiled terrain when it has
 * one (read from the shared tiles, a range at a time), else its model.
 */

import { modelLoader } from '../data/modelLoader';
import { IMPORT_DEFAULT_LOD, LOD_TARGETS } from '../data/simplify';
import { loadLayoutFiles, putBackLayouts, useLevelLayouts } from '../state/levelLayoutsStore';
import { useStore } from '../state/store';
import { blobReader } from '../world/terrainFormat';
import { sharedPath } from './assets';
import { noteHostLevel } from './sessionFiles';

/** Loads the shared level `name` (the item `manifest`) from its files; false when they hold no model or terrain. */
export async function loadSharedLevel(name: string, files: File[], manifest: string): Promise<boolean> {
  const layouts = files.find((f) => /\.layouts\.json$/i.test(f.name));
  const before = useLevelLayouts.getState().docs;
  if (layouts) await loadLayoutFiles([layouts]);
  const docs = useLevelLayouts.getState().docs;
  const added = Object.keys(docs).filter((k) => docs[k] !== before[k]);
  const undo = () => putBackLayouts(added, before);
  const index = files.find((f) => /\.terrain\.json$/i.test(f.name));
  if (index) {
    try {
      const text = await index.text();
      const bin = (JSON.parse(text) as { bin?: unknown }).bin;
      const tiles = typeof bin === 'string' ? files.find((f) => sharedPath(f) === bin || f.name === bin) : undefined;
      if (tiles) {
        const { loadTerrainObjects, openTerrainLevel } = await import('../ui/panels/terrainLevel');
        const lv = await openTerrainLevel(name, text, blobReader(tiles));
        useStore.getState().setLevel(lv);
        noteHostLevel(manifest, undo);
        // Its placed objects from the shared .glb, as their own models once loaded.
        const glb = files.find((f) => /\.(glb|gltf)$/i.test(f.name));
        if (glb) void loadTerrainObjects(lv, glb);
        return true;
      }
    } catch {
      // The tiles do not read: the model instead.
    }
  }
  const model = files.find((f) => /\.(glb|gltf)$/i.test(f.name));
  if (!model) return false;
  const m = await modelLoader.load(model, LOD_TARGETS[IMPORT_DEFAULT_LOD], () => undefined);
  const { modelLevelFrom } = await import('../ui/panels/LevelPanel');
  useStore.getState().setLevel(modelLevelFrom(model.name, m));
  noteHostLevel(manifest, undo);
  return true;
}
